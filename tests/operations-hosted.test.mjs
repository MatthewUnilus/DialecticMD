import test from 'node:test'
import assert from 'node:assert/strict'
import { createHostedCli, PIN } from '../scripts/lib/operations-hosted.mjs'
import { spawnSync } from 'node:child_process'
import { buildFixturePlan, withSafetyShutdown, sessionLoginRequest, assertScheduledExecution, assertReviewedDeploymentId, nextScheduledMinute } from '../scripts/hosted-operations-acceptance.mjs'

test('token login never puts secrets in URL, argv or a password grant', () => {
  const request = sessionLoginRequest({ userId: 'op22_admin', tokenId: 'token-owned', tokenSecret: 'private-token' })
  assert.equal(request.path, '/account/sessions/token'); assert.equal(request.method, 'PUT')
  assert.deepEqual(request.body, { tokenId: 'token-owned', secret: 'private-token' })
})


test('default harness is a zero-network, credential-free plan', () => {
  const result = spawnSync(process.execPath, ['scripts/hosted-operations-acceptance.mjs'], { encoding: 'utf8', env: { PATH: '/nonexistent', TMPDIR: process.env.TMPDIR } })
  assert.equal(result.status, 0)
  const output = JSON.parse(result.stdout)
  assert.equal(output.mode, 'plan'); assert.equal(output.mutations, false)
})

test('CLI rejects missing or malformed deployment before credential access', () => {
  for (const deploymentArg of [[], ['--deployment=bad/id']]) {
    const result = spawnSync(process.execPath, ['scripts/hosted-operations-acceptance.mjs', '--execute-synthetic',
      '--credentials=/root/.hermes/cache/scratch/no-such-credentials.json', ...deploymentArg],
    { encoding:'utf8', env:{...process.env, PATH:'/nonexistent'} })
    assert.equal(result.status, 1)
    assert.equal(result.stderr.trim(), 'reviewed_deployment_required')
  }
})

test('fixture plan owns exact IDs, covers discharged retained work and distinct result states', () => {
  const plan = buildFixturePlan('op22_ab12cd34', { admin: 'synthetic-admin', doctor: 'dev-doctor-user' })
  assert.equal(plan.encounterIds.length, 5)
  assert.equal(new Set(plan.rows.map(r => r.table + '/' + r.id)).size, plan.rows.length)
  for (const row of plan.rows) assert.ok(plan.ownedRows[row.table].includes(row.id))
  const work = plan.rows.find(r => r.id === plan.ids.workEncounter)
  assert.equal(work.data.status, 'discharged')
  assert.equal(plan.rows.find(r => r.id === plan.ids.reviewTask).data.status, 'queued')
  assert.equal(plan.rows.filter(r => r.table === 'result_acknowledgements').length, 0)
  assert.ok(plan.ownedRows.result_acknowledgements.includes(plan.ids.ack))
})

test('shutdown attempts every safety action even after run and cleanup failures', async () => {
  const attempts = [], failures = []
  await assert.rejects(withSafetyShutdown(async () => { throw new Error('fixture failed') }, [
    async () => { attempts.push('gate'); throw new Error('gate failed') },
    async () => { attempts.push('rules') },
    async () => { attempts.push('function') },
  ], failure => failures.push(failure)), /acceptance_or_cleanup_failed/)
  assert.deepEqual(failures, ['run', 'shutdown_0'])
  assert.deepEqual(attempts, ['gate', 'rules', 'function'])
})


test('fixture datetime readback compares instants across Appwrite timezone normalization', async () => {
  let created = false
  const { cli } = harness({ runner: async args => {
    if (args[0] === 'client') return config
    if (args.includes('list-rows')) return { rows: [] }
    if (args.includes('create-row')) { created = true; return { $id:'op22_owned' } }
    assert.equal(created, true)
    return { $id:'op22_owned', $permissions:[], arrival_at:'2026-12-11T18:00:00.000+00:00' }
  } })
  await assert.doesNotReject(cli.createRow('tasks','op22_owned',{arrival_at:'2026-12-11T18:00:00.000Z'}))
})

const config = { endpoint: PIN.endpoint, projectId: PIN.project, environmentId: '' }
const harness = (overrides = {}) => {
  const calls = []
  const cli = createHostedCli({ execute: true, ownedRows: { tasks: ['op22_owned'] }, runner: async args => {
    calls.push(args)
    if (args[0] === 'client') return config
    if (args.includes('list-rows')) return { rows: [] }
    if (args.includes('get-row')) throw Object.assign(new Error('missing'), { status: 404 })
    if (args.includes('create-row')) return { $id: 'op22_owned', $permissions: [], status: 'queued' }
    return {}
  }, ...overrides })
  return { cli, calls }
}

test('console-global CLI endpoint is allowed only after exact project FRA lookup', async () => {
  const calls = []
  const { cli } = harness({ runner: async args => {
    calls.push(args)
    if (args[0] === 'client') return { ...config, endpoint: 'https://cloud.appwrite.io/v1' }
    return { $id: PIN.project, region: 'fra' }
  } })
  await cli.preflight()
  assert.equal(calls[1][0], 'project'); assert.ok(calls[1].includes(PIN.project))
  const bad = harness({ runner: async args => args[0] === 'client' ? { ...config, endpoint: 'https://cloud.appwrite.io/v1' } : { $id: PIN.project, region: 'nyc' } })
  await assert.rejects(bad.cli.preflight(), /pinned_configuration_required/)
})

test('CLI refuses wrong endpoint, project, or environment before mutation', async () => {
  for (const bad of [{ endpoint: PIN.endpoint + '.evil' }, { projectId: 'production' }, { environmentId: 'branch' }]) {
    const calls = []
    const { cli } = harness({ runner: async args => { calls.push(args); return { ...config, ...bad } } })
    await assert.rejects(cli.createRow('tasks', 'op22_owned', {}), /pinned_configuration_required/)
    assert.equal(calls.length, 1)
  }
})

test('prefix matches and existing historical rows never authorize writes', async () => {
  const { cli, calls } = harness()
  await assert.rejects(cli.createRow('tasks', 'op22_other', {}), /exact_fixture_allowlist_required/)
  await assert.rejects(cli.updateRow('tasks', 'op22_owned', { status: 'done' }), /created_this_run_required/)
  assert.equal(calls.length, 0)
  const existing = harness({ runner: async args => args[0] === 'client' ? config : { rows: [{ $id: 'op22_owned' }] } })
  await assert.rejects(existing.cli.createRow('tasks', 'op22_owned', {}), /fixture_already_exists/)
})

test('creates force explicit empty permissions and verify exact target readback', async () => {
  let created = false
  const calls = []
  const { cli } = harness({ runner: async args => {
    calls.push(args)
    if (args[0] === 'client') return config
    if (args.includes('list-rows')) return { rows: [] }
    if (args.includes('create-row')) { created = true; return { $id: 'op22_owned' } }
    if (!created) throw Object.assign(new Error('missing'), { status: 404 })
    return { $id: 'op22_owned', $permissions: [], status: 'queued' }
  } })
  await cli.createRow('tasks', 'op22_owned', { status: 'queued' })
  const write = calls.find(args => args.includes('create-row'))
  assert.equal(write[write.indexOf('--permissions') + 1], '[]')
  assert.equal(write[write.indexOf('--database-id') + 1], PIN.database)
  assert.ok(write.includes('--raw'))
  assert.equal(calls.at(-1)[1], 'get-row')
})


test('gate writes reject unknown keys and foreign encounter IDs without transport', async () => {
  const { cli, calls } = harness()
  await assert.rejects(cli.setGate('AI_API_KEY', 'anything'), /gate_key_not_allowed/)
  await assert.rejects(cli.setGate('DIALECTICMD_OPERATIONS_SYNTHETIC_ENCOUNTERS', '["op22_foreign"]'), /exact_encounter_allowlist_required/)
  await assert.rejects(cli.setGate('DIALECTICMD_OPERATIONS_SYNTHETIC_ENABLED', 'yes'), /invalid_gate_value/)
  assert.equal(calls.length, 0)
})

test('gate writes target the discovered exact variable and verify its value', async () => {
  let value = 'false'
  const writes = []
  const { cli } = harness({ runner: async args => {
    if (args[0] === 'client') return config
    if (args.includes('list-variables')) return { total: 2, variables: [
      { $id: 'gate-enabled', key: 'DIALECTICMD_OPERATIONS_SYNTHETIC_ENABLED', secret: false, value },
      { $id: 'gate-ids', key: 'DIALECTICMD_OPERATIONS_SYNTHETIC_ENCOUNTERS', secret: false, value: '[]' },
    ] }
    writes.push(args); value = args[args.indexOf('--value') + 1]; return {}
  } })
  await cli.setGate('DIALECTICMD_OPERATIONS_SYNTHETIC_ENABLED', 'true')
  assert.equal(writes.length, 1)
  assert.equal(writes[0][writes[0].indexOf('--variable-id') + 1], 'gate-enabled')
})

test('fixture writes reject foreign facility or system attribute injection', async () => {
  const { cli, calls } = harness()
  await assert.rejects(cli.createRow('tasks', 'op22_owned', { facility_id: 'production' }), /pinned_fixture_data_required/)
  await assert.rejects(cli.createRow('tasks', 'op22_owned', { $createdAt: '2000-01-01' }), /pinned_fixture_data_required/)
  assert.equal(calls.length, 0)
})

test('hosted acceptance requires a reviewed deployment ID rather than trusting current selection', () => {
  assert.throws(() => assertReviewedDeploymentId(undefined), /reviewed_deployment_required/)
  assert.throws(() => assertReviewedDeploymentId('bad/id'), /reviewed_deployment_required/)
  assert.equal(assertReviewedDeploymentId('6b1c7cc9507144237bb8'), '6b1c7cc9507144237bb8')
})

test('scheduled acceptance leaves enough margin for CLI preflight and network latency', () => {
  const now = Date.parse('2026-12-11T22:00:30.000Z')
  const scheduledAt = Date.parse(nextScheduledMinute(now))
  assert.equal(scheduledAt % 60000, 0)
  assert.ok(scheduledAt - now >= 90000)
  assert.ok(scheduledAt - now < 150000)
})

test('scheduled execution metadata is accepted without responseBody when persisted readbacks follow', () => {
  assert.doesNotThrow(() => assertScheduledExecution({ status:'completed', trigger:'schedule', responseStatusCode:200, userId:null, responseBody:'' }))
  assert.throws(() => assertScheduledExecution({ status:'completed', trigger:'http', responseStatusCode:200, userId:'user' }), /real_schedule_trigger_required/)
  assert.throws(() => assertScheduledExecution({ status:'failed', trigger:'schedule', responseStatusCode:500 }), /scheduled_execution_incomplete/)
})

test('activation refuses non-approved runtime, entrypoint, commands, schedule, or initial state', async () => {
  const approved = { $id:PIN.function, name:'Operations', runtime:'node-22', entrypoint:'src/main.js', commands:'npm install --omit=dev',
    enabled:false, interval:0, schedule:'', live:true, logging:false, execute:['users'],
    scopes:['tables.read','rows.read','rows.write','teams.read'], events:[], timeout:120 }
  const cases = [
    [{...approved,runtime:'python-3.12'}, /function_runtime_mismatch/],
    [{...approved,entrypoint:'other.js'}, /function_entrypoint_mismatch/],
    [{...approved,commands:'unsafe command'}, /function_commands_mismatch/],
    [{...approved,schedule:'* * * * *'}, /function_schedule_mismatch/],
    [{...approved,enabled:true,interval:60}, /function_must_be_disabled_for_activation/],
  ]
  for (const [current, error] of cases) {
    let updated = false
    const { cli } = harness({ runner: async args => {
      if (args[0] === 'client') return config
      if (args[1] === 'get') return { ...current }
      if (args[1] === 'update') { updated = true; return {} }
      return {}
    } })
    await assert.rejects(cli.setFunctionActive(true), error)
    assert.equal(updated, false)
  }
})

test('function activation preserves execution policy and configures the hourly interval', async () => {
  const current = { $id: PIN.function, name: 'Operations', runtime: 'node-22', entrypoint:'src/main.js', commands:'npm install --omit=dev', schedule:'', enabled: false, interval: 0, live: true, logging: false, execute: ['users'], scopes: ['tables.read', 'rows.read', 'rows.write', 'teams.read'], events: [], timeout: 120 }
  const calls = []
  const { cli } = harness({ runner: async args => {
    calls.push(args)
    if (args[0] === 'client') return config
    if (args[1] === 'get') return { ...current }
    current.enabled = args.includes('--enabled=true'); current.interval = Number(args[args.indexOf('--interval') + 1]); return {}
  } })
  await cli.setFunctionActive(true)
  assert.equal(current.enabled, true); assert.equal(current.interval, 60)
  await cli.setFunctionActive(false)
  assert.equal(current.enabled, false); assert.equal(current.interval, 0)
  assert.equal(calls.filter(args => args[1] === 'update').length, 2)
  assert.ok(calls.filter(args => args[1] === 'update').every(args => args.includes('--logging=false')))
})

test('deactivation is attempted even when Function policy metadata has drifted', async () => {
  const current = { $id:PIN.function, name:'Operations', runtime:'node-22', entrypoint:'src/main.js', commands:'npm install --omit=dev',
    enabled:true, interval:60, schedule:'', live:true, logging:false, execute:['any'], scopes:['rows.read'], events:['unexpected'], timeout:120 }
  let updated = false
  const { cli } = harness({ runner: async args => {
    if (args[0] === 'client') return config
    if (args[1] === 'get') return { ...current }
    if (args[1] === 'update') {
      updated = true; current.enabled = false; current.interval = 0
      current.execute = ['users']; current.scopes = ['tables.read','rows.read','rows.write','teams.read']
      return {}
    }
    return {}
  } })
  await assert.rejects(cli.setFunctionActive(false), /unexpected_function_events/)
  assert.equal(updated, true)
  assert.equal(current.enabled, false)
  assert.equal(current.interval, 0)
})

test('synthetic activation refuses a function deployment with stale configuration', async () => {
  const current = { $id: PIN.function, name: 'Operations', runtime: 'node-22', entrypoint:'src/main.js', commands:'npm install --omit=dev', schedule:'', enabled: false, interval: 0, live: false, logging: false, execute: ['users'], scopes: ['tables.read', 'rows.read', 'rows.write', 'teams.read'], events: [], timeout: 120 }
  let updated = false
  const { cli } = harness({ runner: async args => {
    if (args[0] === 'client') return config
    if (args[1] === 'get') return { ...current }
    if (args[1] === 'update') { updated = true; return {} }
    return {}
  } })
  await assert.rejects(cli.setFunctionActive(true), /function_configuration_not_deployed/)
  assert.equal(updated, false)
})

test('safe synthetic configuration can be redeployed and selected only while disabled', async () => {
  const current = { $id: PIN.function, name: 'Operations', runtime: 'node-22', deploymentId: 'source-deployment', enabled: false, interval: 0, live: false, logging: false, execute: ['users'], scopes: ['tables.read', 'rows.read', 'rows.write', 'teams.read'], events: [], timeout: 120 }
  const calls = []
  const { cli } = harness({ runner: async args => {
    calls.push(args)
    if (args[0] === 'client') return config
    if (args[1] === 'get') return { ...current }
    if (args[1] === 'get-deployment') return { $id: args[args.indexOf('--deployment-id') + 1], status: 'ready' }
    if (args[1] === 'create-duplicate-deployment') return { $id: 'safe-deployment' }
    if (args[1] === 'update-function-deployment') { current.deploymentId = 'safe-deployment'; current.live = true; return {} }
    return {}
  } })
  const created = await cli.createDuplicateDeployment('source-deployment')
  assert.equal(created.$id, 'safe-deployment')
  const selected = await cli.selectDeployment(created.$id)
  assert.equal(selected.deploymentId, 'safe-deployment')
  assert.equal(selected.live, true)
  assert.ok(calls.some(args => args[1] === 'create-duplicate-deployment' && args.includes('source-deployment')))
  assert.ok(calls.some(args => args[1] === 'update-function-deployment' && args.includes('safe-deployment')))
})

test('scheduled execution has no injected trigger headers and fences exact execution readbacks', async () => {
  const calls = []
  const { cli } = harness({ runner: async args => {
    calls.push(args)
    if (args[0] === 'client') return config
    return { $id: 'owned-execution', trigger: 'schedule' }
  } })
  const date = new Date(Math.ceil((Date.now() + 60000) / 60000) * 60000).toISOString()
  const id = await cli.scheduleTick(date)
  await cli.getExecution(id)
  await assert.rejects(cli.getExecution('historical-execution'), /owned_execution_required/)
  const scheduled = calls.find(args => args[1] === 'create-execution')
  assert.ok(scheduled.includes('--scheduled-at'))
  assert.ok(scheduled.includes('--async'))
  assert.equal(scheduled.includes('--headers'), false)
  assert.equal(scheduled[scheduled.indexOf('--path') + 1], '/')
})

test('cleanup deletes only rows created here and verifies exact absence', async () => {
  let exists = false
  const calls = []
  const { cli } = harness({ runner: async args => {
    calls.push(args)
    if (args[0] === 'client') return config
    if (args[1] === 'list-rows') return { rows: exists ? [{ $id: 'op22_owned' }] : [] }
    if (args[1] === 'create-row') { exists = true; return {} }
    if (args[1] === 'delete-row') { exists = false; return {} }
    return { $id: 'op22_owned', $permissions: [], status: 'queued' }
  } })
  assert.equal(await cli.deleteCreatedRow('tasks', 'op22_owned'), false)
  await cli.createRow('tasks', 'op22_owned', { status: 'queued' })
  assert.equal(await cli.deleteCreatedRow('tasks', 'op22_owned'), true)
  assert.equal(exists, false)
  await assert.rejects(cli.deleteCreatedRow('tasks', 'op22_other'), /exact_fixture_allowlist_required/)
  assert.equal(calls.filter(a => a[1] === 'delete-row').length, 1)
  assert.equal(calls.at(-1)[1], 'list-rows')
})

test('uncertain committed create is cleaned only after exact private payload readback', async () => {
  let deleted = false
  const { cli } = harness({ runner: async args => {
    if (args[0] === 'client') return config
    if (args[1] === 'list-rows') return { rows: [] }
    if (args[1] === 'create-row') throw new Error('transport uncertainty')
    if (args[1] === 'get-row') return { $id: 'op22_owned', $permissions: [], status: 'queued' }
    if (args[1] === 'delete-row') { deleted = true; return {} }
  } })
  await assert.rejects(cli.createRow('tasks', 'op22_owned', { status: 'queued' }), /transport uncertainty/)
  await cli.deleteCreatedRow('tasks', 'op22_owned')
  assert.equal(deleted, true)
})

test('CLI redacted secret marker permits only readable gate values', async () => {
  const { cli } = harness({ runner: async args => args[0] === 'client' ? config : { total: 2, variables: [
    { $id: 'enabled', key: 'DIALECTICMD_OPERATIONS_SYNTHETIC_ENABLED', secret: '[hidden]', value: 'false' },
    { $id: 'encounters', key: 'DIALECTICMD_OPERATIONS_SYNTHETIC_ENCOUNTERS', secret: '[hidden]', value: '[]' },
  ] } })
  assert.deepEqual((await cli.gates()).map(v => v.value), ['false', '[]'])
})

test('hosted CLI fails closed before any write without explicit execution', async () => {
  const calls = []
  const cli = createHostedCli({ runner: async args => { calls.push(args); return {} } })
  await assert.rejects(cli.createRow('tasks', 'op22_task', {}), /execution_required/)
  assert.equal(calls.length, 0)
})
