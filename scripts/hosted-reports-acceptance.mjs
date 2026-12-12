// Explicit synthetic-only Slice 23 acceptance. Session secrets stay in memory.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomBytes, createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHostedCli, PIN, equal } from './lib/operations-hosted.mjs'

const exec = promisify(execFile)
const root = fileURLToPath(new URL('../', import.meta.url))
const config = join(root, 'appwrite.config.json')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const doctorId = 'dev-doctor-user', doctor2Id = 'dev-doctor-user-2'
const sourceFiles = ['package.json', 'src/main.js', 'src/alerts.js', 'src/reports.js', 'src/synthetic.js']
export function fixturePlan(runId, at = new Date().toISOString()) {
  assert.match(runId, /^op23_[a-f0-9]{8}$/)
  const id = suffix => `${runId}_${suffix}`, f = { facility_id: PIN.facility }
  const ids = Object.fromEntries(['admin', 'head', 'adminMember', 'headMember', 'patient', 'encounter', 'excluded', 'task', 'outsideTask', 'assignment', 'note'].map(name => [name, id(name)]))
  const rows = [
    ['staff_profiles', ids.head, { ...f, user_id: ids.head, display_name: 'Synthetic operations head', active: true, provisioning_state: 'active' }],
    ['patients', ids.patient, { ...f, display_name: 'PRIVATE SYNTHETIC NAME', name_search: 'private synthetic name', phone: '260000000023', phone_search: '260000000023', created_by: ids.admin, version: 1 }],
    ...['encounter', 'excluded'].map(name => ['encounters', ids[name], { ...f, patient_id: ids.patient, kind: 'walk_in', created_by: ids.admin, arrival_at: at, queue_timing_at: at, status: 'in_consultation', care_stage: 'in_consultation', treating_doctor_user_id: doctorId, version: 1 }]),
    ['tasks', ids.task, { ...f, encounter_id: ids.encounter, kind: 'lab', department_id: 'dev-lab-dept', responsible_department_id: 'dev-lab-dept', source_type: 'encounter', source_id: ids.encounter, status: 'queued', version: 1 }],
    ['tasks', ids.outsideTask, { ...f, encounter_id: ids.excluded, kind: 'lab', department_id: 'dev-lab-dept', responsible_department_id: 'dev-lab-dept', source_type: 'encounter', source_id: ids.excluded, status: 'blocked', version: 1 }],
    ['care_assignments', ids.assignment, { ...f, encounter_id: ids.encounter, user_id: doctorId, role: 'doctor', department_id: 'dev-doctor-dept', scope: 'encounter', started_at: at }],
    ['consultation_notes', ids.note, { ...f, patient_id: ids.patient, encounter_id: ids.encounter, author_user_id: doctorId, status: 'signed', revision: 1, recorded_at: at, signed_by: doctorId, signed_at: at, complaint: 'PRIVATE SYNTHETIC NOTE' }],
  ]
  const ownedRows = {}
  for (const [table, rowId] of rows) (ownedRows[table] ||= []).push(rowId)
  // Typed synthetic audit fixtures test the reader, not the upstream sign/order commands.
  for (let i = 0; i < 28; i++) {
    const rowId = id(`audit${i}`)
    rows.push(['audit_events', rowId, { actor_user_id: doctorId, action: i === 0 ? 'consultation_note_signed' : 'consultation_detail_viewed', resource_type: i === 0 ? 'consultation_note' : 'encounter', resource_id: i === 0 ? ids.note : ids.encounter, occurred_at: at, outcome: 'success', reason_code: 'synthetic_reader_fixture' }])
    ;(ownedRows.audit_events ||= []).push(rowId)
  }
  const securityId = id('security')
  rows.push(['audit_events', securityId, { actor_user_id: ids.admin, action: 'staff_role_changed', resource_type: 'staff_profile', resource_id: ids.head, occurred_at: at, outcome: 'success', reason_code: 'synthetic_reader_fixture' }])
  ownedRows.audit_events.push(securityId)
  return { runId, ids, rows, ownedRows, encounterIds: [ids.encounter] }
}

export function assertSafeFunction(fn, enabled = false) {
  assert.equal(fn.$id, PIN.function, 'function_id_mismatch'); assert.equal(fn.enabled, enabled, 'enabled_state_mismatch'); assert.equal(fn.interval, 0, 'zero_interval_required')
  assert.equal(fn.runtime, 'node-22'); assert.equal(fn.entrypoint, 'src/main.js')
  assert.equal(fn.commands, 'npm install --omit=dev'); assert.equal(fn.timeout, 120)
  assert.equal(fn.logging, false); assert.equal(fn.schedule || '', ''); assert.deepEqual(fn.events, [])
  assert.deepEqual(fn.execute, ['users']); assert.deepEqual([...fn.scopes].sort(), ['rows.read', 'rows.write', 'tables.read', 'teams.read'])
}
export async function runReportsAcceptance(expectedDeployment) {
  assert.match(expectedDeployment || '', /^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/, 'reviewed_deployment_required')
  const plan = fixturePlan(`op23_${randomBytes(4).toString('hex')}`)
  const dir = mkdtempSync(join(tmpdir(), `${plan.runId}-`)), manifestPath = join(dir, 'manifest.json')
  const manifest = { runId: plan.runId, pin: PIN, ids: plan.ids, ownedRows: plan.ownedRows, checks: [], cleanupFailures: [], sourceHashes: {}, stage: 'preflight', status: 'running', finalSafetyVerified: false }
  const save = () => writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 })
  const pass = label => { manifest.checks.push(label); save(); console.log(`PASS ${label}`) }
  const cli = createHostedCli({ execute: true, ownedRows: plan.ownedRows })
  const sessions = {}, users = [], members = []
  let mutationStarted = false, failed = false
  save()
  async function command(args, cwd = root, secrets = false) {
    try {
      const { stdout } = await exec('appwrite', [...args, '--config-file', config, '--raw', ...(secrets ? ['--show-secrets'] : [])], { cwd, timeout: 120000, maxBuffer: 8 * 1024 * 1024 })
      return JSON.parse(stdout)
    } catch { throw new Error('appwrite_command_failed_output_withheld') }
  }

  async function api(role, path, method = 'GET', body) {
    const r = await fetch(PIN.endpoint + path, { method, headers: { 'X-Appwrite-Project': PIN.project, 'Content-Type': 'application/json', ...(sessions[role] ? { 'X-Appwrite-Session': sessions[role].secret } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(150000) })
    return { status: r.status, data: await r.json().catch(() => ({})) }
  }
  async function execute(role, path) {
    const r = await api(role, `/functions/${PIN.function}/executions`, 'POST', { async: false, path, method: 'GET', body: '' })
    if (r.status !== 201) return { status: r.status, data: {} }
    for (let i = 0; !['completed', 'failed'].includes(r.data.status) && i < 75; i++) {
      await sleep(2000)
      const current = await api(role, `/functions/${PIN.function}/executions/${r.data.$id}`)
      assert.equal(current.status, 200, 'execution_poll_failed'); r.data = current.data
    }
    assert.equal(r.data.status, 'completed', 'execution_incomplete')
    return { status: r.data.responseStatusCode, data: JSON.parse(r.data.responseBody) }
  }
  const expect = (r, status) => { assert.equal(r.status, status, `unexpected_status_${status}`); return r.data }
  async function waitReady(id) {
    for (let i = 0; i < 80; i++) {
      const dep = await cli.deploymentMetadata(id)
      if (dep.status === 'ready') return
      if (dep.status === 'failed') throw new Error('deployment_failed')
      await sleep(3000)
    }
    throw new Error('deployment_timeout')
  }
  async function userSession(role, userId) {
    const session = await command(['users', 'create-session', '--user-id', userId], root, true)
    assert.ok(session.secret && session.$id, 'session_secret_missing')
    sessions[role] = { secret: session.secret, id: session.$id, userId }
    const account = expect(await api(role, '/account'), 200)
    assert.equal(account.$id, userId, 'session_identity_mismatch')
  }
  async function freshUser(role, team, membershipId) {
    const userId = plan.ids[role]
    const existing = await command(['users', 'list', '--queries', equal('$id', userId), '--limit', '1'])
    assert.deepEqual(existing.users, [], 'fresh_user_required')
    users.push(userId); save()
    await command(['users', 'create', '--user-id', userId, '--name', `Synthetic Slice23 ${role}`])
    assert.equal((await command(['users', 'get', '--user-id', userId])).$id, userId)
    members.push({ team, membershipId, userId }); save()
    await command(['teams', 'create-membership', '--team-id', team, '--membership-id', membershipId, '--user-id', userId, '--roles', role === 'admin' ? 'central_admin' : 'department_head'])
    const member = await command(['teams', 'get-membership', '--team-id', team, '--membership-id', membershipId])
    assert.equal(member.userId, userId); assert.equal(member.confirm, true)
    assert.deepEqual(member.roles, [role === 'admin' ? 'central_admin' : 'department_head'])
    await userSession(role, userId)
  }
  try {
    await cli.preflight()
    const fn = await cli.functionMetadata(); assertSafeFunction(fn)
    assert.equal(fn.deploymentId, expectedDeployment); assert.equal(fn.live, true)
    assert.equal((await cli.deploymentMetadata(expectedDeployment)).status, 'ready')
    const gates = await cli.gates()
    assert.equal(gates.find(v => v.key.endsWith('_ENABLED')).value, 'false')
    assert.equal(gates.find(v => v.key.endsWith('_ENCOUNTERS')).value, '[]')
    const configuration = await cli.configurationVariables()
    assert.equal(configuration.find(v => v.key === 'DIALECTICMD_DATABASE_ID')?.value, PIN.database)
    assert.equal(configuration.find(v => v.key === 'DIALECTICMD_OPERATIONS_FACILITY_ID')?.value, PIN.facility)
    for (const table of ['staff_profiles', 'access_requests', 'encounters', 'tasks', 'care_assignments', 'consultation_notes', 'consultation_summaries', 'handoffs', 'orders', 'lab_results', 'dispenses', 'observations', 'bed_assignments', 'discharges', 'patient_publications', 'patients', 'audit_events']) {
      const metadata = await cli.metadata(table)
      assert.equal(metadata.enabled, true); assert.equal(metadata.rowSecurity, true); assert.deepEqual(metadata.$permissions, [])
      assert.ok(metadata.columns.every(c => c.status === 'available'), 'columns_unavailable')
      for (const [, , payload] of plan.rows.filter(r => r[0] === table)) for (const column of metadata.columns.filter(c => c.required)) assert.ok(column.key in payload, 'required_fixture_column_missing')
    }
    const lab = await cli.getRow('departments', 'dev-lab-dept')
    assert.equal(lab.facility_id, PIN.facility); assert.equal(lab.active, true); assert.equal(lab.claim_role, 'lab_staff')
    assert.match(lab.team_id, /^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/)
    const latestRules = await cli.listRows('alert_rules', [equal('facility_id', PIN.facility)])
    // No worker is enabled; still refuse any currently enabled threshold configuration.
    const latest = new Map()
    for (const r of latestRules) if (!latest.has(r.scope_key) || latest.get(r.scope_key).version < r.version) latest.set(r.scope_key, r)
    assert.ok([...latest.values()].every(r => !r.enabled), 'enabled_rule_refused')
    pass('trusted project, disabled runtime, private schemas and safe gates')
    mutationStarted = true
    manifest.stage = 'synthetic_accounts'; save()
    await freshUser('admin', 'central-admin', plan.ids.adminMember)
    await freshUser('head', lab.team_id, plan.ids.headMember)
    await userSession('doctor', doctorId); await userSession('doctor2', doctor2Id)
    for (const [table, id, payload] of plan.rows) await cli.createRow(table, id, payload)
    pass('exact private synthetic rows and separate authenticated user sessions')
    manifest.stage = 'deployment'; save()
    const packageDir = join(dir, 'package'); mkdirSync(join(packageDir, 'src'), { recursive: true })
    for (const file of sourceFiles) {
      copyFileSync(join(root, 'functions/operations', file), join(packageDir, file))
      manifest.sourceHashes[file] = createHash('sha256').update(readFileSync(join(packageDir, file))).digest('hex')
    }
    await cli.setGate('DIALECTICMD_OPERATIONS_SYNTHETIC_ENCOUNTERS', JSON.stringify(plan.encounterIds))
    await cli.setGate('DIALECTICMD_OPERATIONS_SYNTHETIC_ENABLED', 'true')
    assertSafeFunction(await cli.functionMetadata())
    const deployment = await command(['functions', 'create-deployment', '--function-id', PIN.function, '--code', 'package', '--entrypoint', 'src/main.js', '--commands', 'npm install --omit=dev', '--activate=false'], dir)
    manifest.deploymentId = deployment.$id; save()
    await waitReady(deployment.$id)
    manifest.stage = 'select_reports_deployment'; save()
    // A fresh upload can leave live=false after selecting it, even when ready.
    // As with Slice22 configuration changes, rebuild a duplicate while disabled
    // and require that exact rebuilt configuration to read back live.
    await command(['functions', 'update-function-deployment', '--function-id', PIN.function, '--deployment-id', deployment.$id])
    const selected = await cli.functionMetadata(); assertSafeFunction(selected)
    assert.equal(selected.deploymentId, deployment.$id, 'uploaded_deployment_selection_failed')
    const rebuilt = await cli.createDuplicateDeployment(deployment.$id)
    await waitReady(rebuilt.$id); await cli.selectDeployment(rebuilt.$id)
    manifest.rebuiltDeploymentId = rebuilt.$id; save()
    manifest.stage = 'activate_reports'; save()
    assertSafeFunction(await cli.functionMetadata())
    await command(['functions', 'update', '--function-id', PIN.function, '--name', fn.name, '--enabled=true', '--interval', '0', '--logging=false', '--execute', 'users', '--timeout', '120', ...fn.scopes.flatMap(s => ['--scopes', s])])
    assertSafeFunction(await cli.functionMetadata(), true)
    pass('reviewed source-only deployment enabled without any schedule or worker invocation')
    manifest.stage = 'report_checks'; save()
    const admin = expect(await execute('admin', '/reports'), 200)
    const head = expect(await execute('head', '/reports'), 200)
    assert.equal(admin.scope, 'facility'); assert.equal(head.scope, 'department')
    assert.deepEqual(head.departments.map(d => d.id), ['dev-lab-dept'])
    for (const data of [admin, head]) {
      assert.ok(Date.parse(data.generatedAt))
      for (const d of data.departments) assert.deepEqual(Object.keys(d).sort(), ['blocked', 'claimed', 'completed', 'department', 'id', 'waiting'])
      const labCounts = data.departments.find(d => d.id === 'dev-lab-dept')
      assert.equal(labCounts.waiting, 1); assert.equal(labCounts.blocked, 0)
      assert.ok(!JSON.stringify(data).includes('PRIVATE'))
    }
    expect(await execute('doctor', '/reports'), 403)
    expect(await execute('head', '/security-audit'), 403)
    expect(await execute('admin', `/activity/${plan.ids.encounter}`), 403)
    expect(await execute('doctor2', `/activity/${plan.ids.encounter}`), 403)
    expect(await execute('doctor', `/activity/${plan.ids.excluded}`), 404)
    pass('admin/head aggregates, same-facility exclusion and unauthorized audit denial')
    const first = expect(await execute('doctor', `/activity/${plan.ids.encounter}?page=1`), 200)
    const second = expect(await execute('doctor', `/activity/${plan.ids.encounter}?page=2`), 200)
    assert.equal(first.events.length, 25, 'first_page_count'); assert.equal(first.hasNext, true, 'first_page_next')
    assert.equal(second.events.length, 3, 'second_page_count'); assert.equal(second.hasNext, false, 'second_page_end')
    assert.equal(new Set([...first.events, ...second.events].map(e => e.id)).size, 28, 'pagination_unique_count')
    assert.ok([...first.events, ...second.events].some(e => e.action === 'consultation_note_signed'), 'signature_missing')
    const security = expect(await execute('admin', '/security-audit'), 200)
    assert.ok(security.events.some(e => e.id === `${plan.runId}_security`), 'security_fixture_missing')
    for (const event of [...first.events, ...second.events, ...security.events]) assert.deepEqual(Object.keys(event).sort(), ['action', 'id', 'occurredAt', 'outcome'])
    expect(await execute('doctor', `/activity/${plan.ids.encounter}?page=0`), 400)
    for (const [table, id] of [['audit_events', `${plan.runId}_audit0`], ['consultation_notes', plan.ids.note]]) {
      const denied = await api('doctor', `/tablesdb/${PIN.database}/tables/${table}/rows/${id}`)
      assert.ok([401, 403, 404].includes(denied.status), 'direct_private_access_must_fail')
    }
    pass('authenticated 25-row activity pagination, signature trace, security redaction and direct row denial')
    await cli.updateRow('care_assignments', plan.ids.assignment, { ended_at: new Date().toISOString() })
    expect(await execute('doctor', `/activity/${plan.ids.encounter}`), 403)
    await cli.updateRow('staff_profiles', plan.ids.head, { active: false })
    expect(await execute('head', '/reports'), 403)
    const auditRows = await cli.listRows('audit_events', [equal('resource_id', plan.ids.encounter), equal('action', 'encounter_activity_viewed')])
    assert.equal(auditRows.length, 2)
    assert.ok(auditRows.every(a => a.actor_user_id === doctorId && a.$permissions.length === 0))
    pass('assignment ending and staff deactivation revoke next read; persisted view audits verified')
  } catch (cause) {
    failed = true
    // Assertion messages/actuals can contain data. Export only a fixed phase and safe code.
    const diagnostic = cause.message?.split('\n')[0]
    manifest.failure = { stage: manifest.stage, code: cause.code === 'ERR_ASSERTION' ? 'assertion_failed' : 'execution_failed',
      diagnostic: /^[a-z_0-9]+$/.test(diagnostic || '') ? diagnostic : undefined,
      counts: typeof cause.actual === 'number' && typeof cause.expected === 'number' ? { actual: cause.actual, expected: cause.expected } : undefined }; save()
  } finally {
    const cleanup = async (label, action) => { try { await action() } catch { failed = true; manifest.cleanupFailures.push(label) } save() }
    if (mutationStarted) {
      await cleanup('disable_function', () => cli.setFunctionActive(false))
      await cleanup('clear_gate', () => cli.setGate('DIALECTICMD_OPERATIONS_SYNTHETIC_ENABLED', 'false'))
      await cleanup('clear_allowlist', () => cli.setGate('DIALECTICMD_OPERATIONS_SYNTHETIC_ENCOUNTERS', '[]'))
      await cleanup('restore_safe_deployment', async () => {
        const duplicate = await cli.createDuplicateDeployment((await cli.functionMetadata()).deploymentId)
        await waitReady(duplicate.$id); await cli.selectDeployment(duplicate.$id)
        manifest.finalDeploymentId = duplicate.$id
      })
      for (const table of ['audit_events', 'consultation_notes', 'care_assignments', 'tasks', 'encounters', 'patients', 'staff_profiles']) for (const id of plan.ownedRows[table] || []) await cleanup(`row:${table}/${id}`, () => cli.deleteCreatedRow(table, id))
      for (const [role, session] of Object.entries(sessions)) await cleanup(`session:${role}`, async () => {
        const deleted = await api(role, `/account/sessions/${session.id}`, 'DELETE')
        assert.equal(deleted.status, 204)
        assert.ok([401, 403, 404].includes((await api(role, '/account')).status))
      })
      for (const { team, membershipId } of members) await cleanup(`membership:${membershipId}`, async () => {
        await command(['teams', 'delete-membership', '--team-id', team, '--membership-id', membershipId])
        const result = await command(['teams', 'list-memberships', '--team-id', team, '--queries', equal('$id', membershipId), '--limit', '1'])
        assert.deepEqual(result.memberships, [])
      })
      for (const userId of users) await cleanup(`user:${userId}`, async () => {
        await command(['users', 'delete', '--user-id', userId])
        const result = await command(['users', 'list', '--queries', equal('$id', userId), '--limit', '1'])
        assert.deepEqual(result.users, [])
      })
      await cleanup('final_safety', async () => {
        const fn = await cli.functionMetadata(); assertSafeFunction(fn); assert.equal(fn.live, true)
        const gates = await cli.gates()
        assert.equal(gates.find(v => v.key.endsWith('_ENABLED')).value, 'false')
        assert.equal(gates.find(v => v.key.endsWith('_ENCOUNTERS')).value, '[]')
        assert.equal((await cli.deploymentMetadata(fn.deploymentId)).status, 'ready')
        manifest.finalSafetyVerified = true
      })
    }
    manifest.status = failed ? 'failed' : 'passed'; save()
    console.log(JSON.stringify({ status: manifest.status, checks: manifest.checks.length, finalSafetyVerified: manifest.finalSafetyVerified, manifestPath }))
  }
  if (failed) throw new Error('reports_acceptance_failed_see_safe_manifest')
  return manifest
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.argv.includes('--execute-synthetic')) console.log(JSON.stringify({ mode: 'plan', mutations: false, pin: PIN, required: '--execute-synthetic --deployment=<reviewed-current-ready-id>', effects: 'Fresh admin/head accounts, exact synthetic rows, memory-only sessions; source-only reports deployment; no scheduler/provider; finally disables Function, clears gates, rebuilds safe configuration and deletes exact fixtures/accounts/sessions.' }))
  else runReportsAcceptance(process.argv.find(a => a.startsWith('--deployment='))?.slice(13)).catch(() => { process.exitCode = 1 })
}
