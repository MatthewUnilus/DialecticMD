import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { afterEach, test } from 'node:test'

const originalFetch = globalThis.fetch
const originalEnv = {
  endpoint: process.env.APPWRITE_FUNCTION_API_ENDPOINT,
  project: process.env.APPWRITE_FUNCTION_PROJECT_ID,
  database: process.env.DIALECTICMD_DATABASE_ID,
}

afterEach(() => {
  globalThis.fetch = originalFetch
  restoreEnv('APPWRITE_FUNCTION_API_ENDPOINT', originalEnv.endpoint)
  restoreEnv('APPWRITE_FUNCTION_PROJECT_ID', originalEnv.project)
  restoreEnv('DIALECTICMD_DATABASE_ID', originalEnv.database)
})

test('a triage nurse claims a task and confirms urgency with the configured scheme', async () => {
  process.env.APPWRITE_FUNCTION_API_ENDPOINT = 'https://appwrite.test/v1'
  process.env.APPWRITE_FUNCTION_PROJECT_ID = 'test-project'
  process.env.DIALECTICMD_DATABASE_ID = 'test-database'
  const { default: intake } = await import('../src/main.js')
  const appwrite = createStub()
  globalThis.fetch = appwrite.fetch

  const claim = await invoke(intake, 'triage_test',
    '/triage-tasks/tsk_triage/claim', 'POST', { requestId: 'claim-1' })
  assert.equal(claim.status, 201, JSON.stringify(claim.body))
  assert.equal(appwrite.tables.tasks[0].data.status, 'claimed')
  assert.equal(appwrite.tables.tasks[0].data.claimed_by, 'triage_test')

  const replay = await invoke(intake, 'triage_test',
    '/triage-tasks/tsk_triage/claim', 'POST', { requestId: 'claim-1' })
  assert.equal(replay.status, 200)
  assert.equal(replay.body.replayed, true)

  const other = await invoke(intake, 'triage_other',
    '/triage-tasks/tsk_triage/claim', 'POST', { requestId: 'claim-2' })
  assert.equal(other.status, 409)
  assert.equal(other.body.error, 'claimed_by_another_nurse')

  const detail = await invoke(intake, 'triage_test', '/triage/enc_triage', 'GET')
  assert.equal(detail.status, 200, JSON.stringify(detail.body))
  assert.equal(detail.body.patientName, 'Synthetic Triage Patient')

  const confirm = await invoke(intake, 'triage_test',
    '/triage/enc_triage/assessment', 'POST', {
      requestId: 'confirm-1',
      complaint: 'Fever and cough',
      measurements: '38.4 C, HR 98',
      urgency: 'urgent',
    })
  assert.equal(confirm.status, 201, JSON.stringify(confirm.body))
  assert.equal(appwrite.tables.encounters[0].data.status, 'awaiting_consultation')
  assert.equal(appwrite.tables.encounters[0].data.queue_urgency, 'urgent')
  assert.equal(appwrite.tables.triage_assessments[0].data.confirmed_urgency, 'urgent')
  assert.ok(appwrite.tables.audit_events.some((event) => event.data.action === 'triage_urgency_confirmed'))
  assert.ok(appwrite.tables.user_signals.some((signal) => signal.data.recipient_user_id === 'triage_test'))
})

test('a confirmed assessment records AI provenance without letting the suggestion set urgency', async () => {
  process.env.APPWRITE_FUNCTION_API_ENDPOINT = 'https://appwrite.test/v1'
  process.env.APPWRITE_FUNCTION_PROJECT_ID = 'test-project'
  process.env.DIALECTICMD_DATABASE_ID = 'test-database'
  const { default: intake } = await import('../src/main.js')
  const appwrite = createStub()
  globalThis.fetch = appwrite.fetch
  appwrite.tables.ai_runs.push(
    row('air_valid', {
      facility_id: 'facility_test', encounter_id: 'enc_triage', kind: 'triage_suggestion',
      status: 'completed',
      requester_user_id: 'triage_test', prompt_version: 'triage-suggestion-v1',
      input_record_versions: JSON.stringify({ encounterVersion: 1, taskVersion: 2 }),
      request_fingerprint: createHash('sha256').update(JSON.stringify({
        encounterId: 'enc_triage', complaint: 'Fever and cough', measurements: '38.4 C', promptVersion: 'triage-suggestion-v1',
      })).digest('hex'),
      output_reference: JSON.stringify({
        structuredComplaint: 'Fever and cough',
        suggestedUrgency: 'routine',
        rationale: 'Synthetic rationale.',
      }),
    }),
    row('air_other_encounter', {
      facility_id: 'facility_test', encounter_id: 'enc_other', kind: 'triage_suggestion',
      status: 'completed',
      output_reference: JSON.stringify({
        structuredComplaint: 'Other', suggestedUrgency: 'urgent', rationale: 'Other.',
      }),
    }),
  )

  const claim = await invoke(intake, 'triage_test',
    '/triage-tasks/tsk_triage/claim', 'POST', { requestId: 'claim-ai-1' })
  assert.equal(claim.status, 201, JSON.stringify(claim.body))

  const foreign = await invoke(intake, 'triage_test',
    '/triage/enc_triage/assessment', 'POST', {
      requestId: 'confirm-ai-foreign',
      complaint: 'Fever and cough',
      measurements: '38.4 C',
      urgency: 'urgent',
      aiRunId: 'air_other_encounter',
    })
  assert.equal(foreign.status, 400)
  assert.equal(foreign.body.error, 'ai_run_not_available')

  const stale = await invoke(intake, 'triage_test', '/triage/enc_triage/assessment', 'POST', {
    requestId: 'confirm-ai-stale', complaint: 'Changed complaint', measurements: '38.4 C',
    urgency: 'urgent', aiRunId: 'air_valid',
  })
  assert.equal(stale.status, 409)
  assert.equal(stale.body.error, 'ai_run_stale')
  assert.equal(appwrite.tables.triage_assessments.length, 0)
  appwrite.tables.tasks[0].data.version += 1
  const changedTask = await invoke(intake, 'triage_test', '/triage/enc_triage/assessment', 'POST', {
    requestId: 'confirm-ai-task-stale', complaint: 'Fever and cough', measurements: '38.4 C',
    urgency: 'urgent', aiRunId: 'air_valid',
  })
  assert.equal(changedTask.status, 409)
  appwrite.tables.tasks[0].data.version -= 1

  const confirm = await invoke(intake, 'triage_test',
    '/triage/enc_triage/assessment', 'POST', {
      requestId: 'confirm-ai-1',
      complaint: 'Fever and cough',
      measurements: '38.4 C',
      urgency: 'urgent',
      aiRunId: 'air_valid',
    })
  assert.equal(confirm.status, 201, JSON.stringify(confirm.body))
  const assessment = appwrite.tables.triage_assessments[0].data
  assert.equal(assessment.ai_run_id, 'air_valid')
  assert.equal(assessment.suggested_urgency, 'routine')
  assert.equal(assessment.confirmed_urgency, 'urgent')
  assert.equal(appwrite.tables.encounters[0].data.queue_urgency, 'urgent')
})

test('released triage task is claimable by another nurse with assignment history retained', async () => {
  process.env.APPWRITE_FUNCTION_API_ENDPOINT = 'https://appwrite.test/v1'
  process.env.APPWRITE_FUNCTION_PROJECT_ID = 'test-project'
  process.env.DIALECTICMD_DATABASE_ID = 'test-database'
  const { default: intake } = await import('../src/main.js')
  const appwrite = createStub()
  globalThis.fetch = appwrite.fetch
  const claim = '/triage-tasks/tsk_triage/claim'
  const release = '/triage-tasks/tsk_triage/release'
  assert.equal((await invoke(intake, 'triage_test', claim, 'POST', { requestId: 'first' })).status, 201)
  assert.equal((await invoke(intake, 'triage_test', release, 'POST', { requestId: 'release' })).status, 200)
  assert.equal((await invoke(intake, 'triage_test', claim, 'POST', { requestId: 'first' })).status, 409)
  assert.equal((await invoke(intake, 'triage_other', claim, 'POST', { requestId: 'second' })).status, 201)
  assert.equal(appwrite.tables.care_assignments.length, 2)
  assert.ok(appwrite.tables.care_assignments[0].data.ended_at)
  assert.equal(appwrite.tables.care_assignments[1].data.user_id, 'triage_other')
  assert.equal((await invoke(intake, 'triage_test', '/triage/enc_triage', 'GET')).status, 403)
  assert.equal((await invoke(intake, 'triage_other', '/triage/enc_triage', 'GET')).status, 200)
})

test('consultation ranking considers patients beyond the first 100', async () => {
  process.env.APPWRITE_FUNCTION_API_ENDPOINT = 'https://appwrite.test/v1'
  process.env.APPWRITE_FUNCTION_PROJECT_ID = 'test-project'
  process.env.DIALECTICMD_DATABASE_ID = 'test-database'
  const { default: intake } = await import('../src/main.js')
  const appwrite = createStub()
  globalThis.fetch = appwrite.fetch
  for (let index = 0; index < 101; index += 1) {
    appwrite.tables.encounters.push(row('queue_' + String(index).padStart(3, '0'), {
      facility_id: 'facility_test', patient_id: 'patient_triage', status: 'awaiting_consultation',
      queue_urgency: index === 100 ? 'urgent' : 'routine', arrival_at: '2026-12-08T10:00:00.000Z',
      queue_timing_at: '2026-12-08T10:00:00.000Z',
    }))
  }
  const result = await invoke(intake, 'triage_test', '/consultation-queue', 'GET')
  assert.equal(result.status, 200)
  assert.equal(result.body.queue.length, 101)
  assert.equal(result.body.queue[0].id, 'queue_100')
})

test('released consultation can be claimed by a different doctor without rewriting history', async () => {
  process.env.APPWRITE_FUNCTION_API_ENDPOINT = 'https://appwrite.test/v1'
  process.env.APPWRITE_FUNCTION_PROJECT_ID = 'test-project'
  process.env.DIALECTICMD_DATABASE_ID = 'test-database'
  const { default: intake } = await import('../src/main.js')
  const appwrite = createStub()
  globalThis.fetch = appwrite.fetch
  appwrite.tables.encounters[0].data.status = 'awaiting_consultation'
  const claim = '/consultation-tasks/enc_triage/claim'
  const release = '/consultation-tasks/enc_triage/release'
  assert.equal((await invoke(intake, 'doctor_test', claim, 'POST', { requestId: 'doc-first' })).status, 201)
  assert.equal((await invoke(intake, 'doctor_test', release, 'POST', { requestId: 'doc-release' })).status, 200)
  assert.equal((await invoke(intake, 'doctor_test', claim, 'POST', { requestId: 'doc-first' })).status, 409)
  assert.equal((await invoke(intake, 'doctor_other', claim, 'POST', { requestId: 'doc-second' })).status, 201)
  assert.equal(appwrite.tables.care_assignments.length, 2)
  assert.ok(appwrite.tables.care_assignments[0].data.ended_at)
  assert.equal(appwrite.tables.care_assignments[1].data.user_id, 'doctor_other')
  assert.equal(appwrite.tables.encounters[0].data.treating_doctor_user_id, 'doctor_other')
})

test('doctor department check-in routes to triage and conflicting requests do not replay another patient', async () => {
  process.env.APPWRITE_FUNCTION_API_ENDPOINT = 'https://appwrite.test/v1'
  process.env.APPWRITE_FUNCTION_PROJECT_ID = 'test-project'
  process.env.DIALECTICMD_DATABASE_ID = 'test-database'
  const { default: intake } = await import('../src/main.js')
  const appwrite = createStub()
  globalThis.fetch = appwrite.fetch
  appwrite.tables.patients.push(row('patient_other', { facility_id: 'facility_test', display_name: 'Synthetic Other' }))
  const body = { requestId: 'check-in', patientId: 'patient_triage', arrivalType: 'walk_in', departmentId: 'doctor_dept' }
  const first = await invoke(intake, 'reception_test', '/check-ins', 'POST', body)
  assert.equal(first.status, 201, JSON.stringify(first.body))
  assert.equal(appwrite.tables.tasks.find((task) => task.$id === first.body.taskId).data.department_id, 'triage_dept')
  assert.equal((await invoke(intake, 'reception_test', '/check-ins', 'POST', body)).status, 200)
  assert.equal((await invoke(intake, 'reception_test', '/check-ins', 'POST', { ...body, patientId: 'patient_other' })).status, 409)
  assert.equal(appwrite.tables.encounters.length, 2)
})

test('check-in recovers only a matching receipt after an ambiguous commit response', async () => {
  process.env.APPWRITE_FUNCTION_API_ENDPOINT = 'https://appwrite.test/v1'
  process.env.APPWRITE_FUNCTION_PROJECT_ID = 'test-project'
  process.env.DIALECTICMD_DATABASE_ID = 'test-database'
  const { default: intake } = await import('../src/main.js')
  const appwrite = createStub()
  let loseCommitResponse = true
  globalThis.fetch = async (input, init) => {
    const result = await appwrite.fetch(input, init)
    if (loseCommitResponse && new URL(input).pathname.includes('/transactions/')
      && init.method === 'PATCH' && JSON.parse(init.body).commit) {
      loseCommitResponse = false
      return fail(500, 'lost_commit_response')
    }
    return result
  }
  const body = { requestId: 'ambiguous-check-in', patientId: 'patient_triage', arrivalType: 'walk_in', departmentId: 'doctor_dept' }
  const recovered = await invoke(intake, 'reception_test', '/check-ins', 'POST', body)
  assert.equal(recovered.status, 200)
  assert.equal(recovered.body.replayed, true)
  assert.equal(appwrite.tables.encounters.length, 2)
  assert.equal(appwrite.tables.command_receipts.length, 1)
  assert.equal(recovered.body.encounterId, appwrite.tables.encounters[1].$id)
})

test('intake denies explicit inactive accounts and unconfirmed triage memberships', async () => {
  process.env.APPWRITE_FUNCTION_API_ENDPOINT = 'https://appwrite.test/v1'
  process.env.APPWRITE_FUNCTION_PROJECT_ID = 'test-project'
  process.env.DIALECTICMD_DATABASE_ID = 'test-database'
  const { default: intake } = await import('../src/main.js')
  const appwrite = createStub()
  let active = false, confirmed = true
  globalThis.fetch = async (input, init) => {
    const url = new URL(input)
    if (url.pathname === '/v1/account') return ok({ $id: 'triage_test', status: active })
    if (url.pathname === '/v1/teams/triage_team/memberships') return ok({ memberships: [{ userId: 'triage_test', roles: ['triage_nurse'], confirm: confirmed }] })
    return appwrite.fetch(input, init)
  }
  const claim = '/triage-tasks/tsk_triage/claim'
  const body = { requestId: 'denied' }
  assert.equal((await invoke(intake, 'triage_test', '/queue', 'GET')).status, 403)
  assert.equal((await invoke(intake, 'triage_test', claim, 'POST', body)).status, 403)
  active = true
  confirmed = false
  assert.equal((await invoke(intake, 'triage_test', '/queue', 'GET')).status, 403)
  assert.equal((await invoke(intake, 'triage_test', claim, 'POST', body)).status, 403)
  assert.equal(appwrite.tables.care_assignments.length, 0)
  confirmed = true
  assert.equal((await invoke(intake, 'triage_test', claim, 'POST', body)).status, 201)
  globalThis.fetch = appwrite.fetch
  assert.equal((await invoke(intake, 'doctor_test', '/queue', 'GET')).status, 403)
})

function createStub() {
  const tables = {
    staff_profiles: [
      row('triage_profile', { user_id: 'triage_test', facility_id: 'facility_test', active: true, provisioning_state: 'active' }),
      row('triage_other_profile', { user_id: 'triage_other', facility_id: 'facility_test', active: true, provisioning_state: 'active' }),
      row('doctor_profile', { user_id: 'doctor_test', facility_id: 'facility_test', active: true, provisioning_state: 'active' }),
      row('doctor_other_profile', { user_id: 'doctor_other', facility_id: 'facility_test', active: true, provisioning_state: 'active' }),
      row('reception_profile', { user_id: 'reception_test', facility_id: 'facility_test', active: true, provisioning_state: 'active' }),
    ],
    facilities: [row('facility_test', {
      active: true,
      urgency_scheme: JSON.stringify({
        label: 'Synthetic urgency scheme',
        status: 'synthetic_unvalidated',
        levels: [
          { key: 'routine', label: 'Routine', rank: 10 },
          { key: 'urgent', label: 'Urgent', rank: 20 },
        ],
      }),
      wait_estimate_config: JSON.stringify({
        status: 'synthetic_unvalidated',
        method: 'configured_stage_band',
        stages: { awaiting_triage: { minMinutes: 15, maxMinutes: 45 } },
      }),
    })],
    departments: [
      row('triage_dept', { facility_id: 'facility_test', active: true, claim_role: 'triage_nurse', team_id: 'triage_team' }),
      row('doctor_dept', { facility_id: 'facility_test', active: true, claim_role: 'doctor', team_id: 'doctor_team' }),
      row('reception_dept', { facility_id: 'facility_test', active: true, claim_role: 'reception', team_id: 'reception_team' }),
    ],
    encounters: [row('enc_triage', {
      facility_id: 'facility_test', status: 'awaiting_triage', care_stage: 'awaiting_triage',
      patient_id: 'patient_triage', kind: 'walk_in', version: 1,
      arrival_at: '2026-12-08T10:00:00.000Z',
    })],
    patients: [row('patient_triage', { facility_id: 'facility_test', display_name: 'Synthetic Triage Patient' })],
    tasks: [row('tsk_triage', {
      facility_id: 'facility_test', encounter_id: 'enc_triage', kind: 'triage',
      department_id: 'triage_dept', responsible_department_id: 'triage_dept',
      source_type: 'encounter', source_id: 'enc_triage', status: 'awaiting',
      claimed_by: null, claimed_at: null, version: 1,
    })],
    care_assignments: [],
    triage_assessments: [],
    ai_runs: [],
    patient_submissions: [],
    command_receipts: [],
    audit_events: [],
    user_signals: [],
  }
  const teamRoles = {
    triage_test: { triage_team: ['triage_nurse'] },
    triage_other: { triage_team: ['triage_nurse'] },
    doctor_test: { doctor_team: ['doctor'] },
    doctor_other: { doctor_team: ['doctor'] },
    reception_test: { reception_team: ['reception'] },
  }
  const transactions = new Map()
  let nextTransaction = 0

  async function fetch(input, init = {}) {
    const url = new URL(input)
    const path = url.pathname
    const method = init.method || 'GET'
    const body = init.body ? JSON.parse(init.body) : {}
    if (path === '/v1/account' && method === 'GET') {
      const jwt = new Headers(init.headers).get('X-Appwrite-JWT')
      return ok({ $id: jwt.replace(/-jwt$/, '') })
    }
    const teamMatch = path.match(/^\/v1\/teams\/([^/]+)\/memberships$/)
    if (teamMatch && method === 'GET') {
      const teamId = teamMatch[1]
      const userQuery = url.searchParams.getAll('queries[]').map((query) => JSON.parse(query))
        .find((query) => query.attribute === 'userId')
      const members = Object.entries(teamRoles)
        .filter(([userId, roles]) => (!userQuery || userQuery.values.includes(userId)) && roles[teamId])
        .map(([userId, roles]) => ({ userId, roles: roles[teamId] }))
      return ok({ memberships: members })
    }
    if (path === '/v1/tablesdb/transactions' && method === 'POST') {
      const id = `tx_${++nextTransaction}`
      transactions.set(id, [])
      return ok({ $id: id })
    }
    const txPath = path.match(/^\/v1\/tablesdb\/transactions\/([^/]+)$/)
    if (txPath && method === 'PATCH') {
      const writes = transactions.get(txPath[1]) || []
      if (body.commit) {
        for (const write of writes) {
          if (write.operation === 'update') {
            const found = tables[write.table].find((item) => item.$id === write.rowId)
            if (found) found.data = { ...found.data, ...write.data }
          } else {
            tables[write.table].push(write.row)
          }
        }
      }
      transactions.delete(txPath[1])
      return ok({ $id: txPath[1] })
    }
    const tableMatch = path.match(/^\/v1\/tablesdb\/test-database\/tables\/([^/]+)\/rows(?:\/([^/]+))?$/)
    if (!tableMatch) return fail(404, 'not_found')
    const [, table, rowId] = tableMatch
    tables[table] ||= []
    const stagedWrites = Array.from(transactions.values()).flat().filter((write) => write.table === table)
    const staged = [...tables[table], ...stagedWrites.filter((write) => write.operation !== 'update').map((write) => write.row)]
    if (method === 'GET' && rowId) {
      const found = staged.find((item) => item.$id === rowId)
      return found ? ok(found) : fail(404, 'row_not_found')
    }
    if (method === 'GET') {
      const queries = url.searchParams.getAll('queries[]').map((query) => JSON.parse(query))
      const rows = [...staged.filter((item) => matches(item, queries))]
      for (const write of stagedWrites.filter((item) => item.operation === 'update')) {
        const index = rows.findIndex((item) => item.$id === write.rowId)
        if (index >= 0) rows[index] = { ...rows[index], data: { ...(rows[index].data ?? rows[index]), ...write.data } }
      }
      const limit = queries.find((query) => query.method === 'limit')
      const cursor = queries.find((query) => query.method === 'cursorAfter')
      if (cursor) rows.splice(0, rows.findIndex((item) => item.$id === cursor.values[0]) + 1)
      if (limit) rows.splice(Number(limit.values[0]))
      return ok({ rows, total: rows.length })
    }
    const transactionId = body.transactionId || url.searchParams.get('transactionId')
    if (method === 'POST') {
      const created = row(body.rowId, body.data)
      if (transactionId) transactions.get(transactionId).push({ operation: 'create', table, row: created })
      else tables[table].push(created)
      return ok(created)
    }
    if (method === 'PATCH' && rowId) {
      if (transactionId) transactions.get(transactionId).push({ operation: 'update', table, rowId, data: body.data })
      else {
        const found = tables[table].find((item) => item.$id === rowId)
        if (found) found.data = { ...found.data, ...body.data }
      }
      return ok({ $id: rowId })
    }
    return fail(405, 'method_not_allowed')
  }
  return { fetch, tables }
}

function matches(item, queries) {
  const data = item.data ?? item
  return queries.every((filter) => {
    if (filter.method === 'equal') return filter.values.includes(data[filter.attribute])
    if (filter.method === 'isNull') return data[filter.attribute] === null || data[filter.attribute] === undefined
    if (filter.method === 'orderDesc' || filter.method === 'orderAsc' || filter.method === 'limit') return true
    return true
  })
}

async function invoke(fn, userId, path, method, body = {}, extraHeaders = {}) {
  let result
  await fn({
    req: {
      method, path,
      headers: {
        'x-appwrite-user-jwt': `${userId}-jwt`,
        'x-appwrite-key': 'function-key',
        ...extraHeaders,
      },
      body: JSON.stringify(body), bodyJson: body,
    },
    res: { json(payload, status) { result = { body: payload, status }; return result } },
    error(message) { throw new Error(message) },
  })
  return result
}

function row($id, data) { return { $id, data } }

function ok(payload) {
  return new Response(JSON.stringify(payload), { status: 200 })
}

function fail(status, type) {
  return new Response(JSON.stringify({ type }), { status })
}

function restoreEnv(key, value) {
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
}
