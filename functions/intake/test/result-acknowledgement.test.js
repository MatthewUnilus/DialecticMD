import assert from 'node:assert/strict'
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

test('preview does not acknowledge; explicit open and replay return one opened version', async () => {
  process.env.APPWRITE_FUNCTION_API_ENDPOINT = 'https://appwrite.test/v1'
  process.env.APPWRITE_FUNCTION_PROJECT_ID = 'test-project'
  process.env.DIALECTICMD_DATABASE_ID = 'test-database'

  const { default: intake } = await import('../src/main.js')
  const appwrite = createAppwriteStub()
  globalThis.fetch = appwrite.fetch

  const preview = await invoke(intake, '/consultation/enc_test/lab-results', 'GET')
  assert.equal(preview.status, 200)
  assert.equal(preview.body.versions.length, 1)
  assert.equal(preview.body.versions[0].openedAt, '')
  assert.equal('resultText' in preview.body.versions[0], false)
  assert.equal(appwrite.tables.result_acknowledgements.length, 0)
  assert.equal(appwrite.tables.audit_events.filter((row) =>
    row.data.action === 'final_lab_result_previewed').length, 1)

  const requestId = 'open-command-1'
  const first = await invoke(intake, `/consultation/enc_test/lab-results/lr_test/open`, 'POST', { requestId })
  assert.equal(first.status, 201, JSON.stringify(first.body))
  assert.equal(first.body.resultText, 'Synthetic final result')
  assert.equal(first.body.replayed, false)
  assert.equal(appwrite.tables.result_acknowledgements.length, 1)
  assert.equal(appwrite.tables.audit_events.filter((row) =>
    row.data.action === 'final_lab_result_opened').length, 1)

  const replay = await invoke(intake, `/consultation/enc_test/lab-results/lr_test/open`, 'POST', { requestId })
  assert.equal(replay.status, 200)
  assert.equal(replay.body.replayed, true)
  assert.equal(replay.body.openedAt, first.body.openedAt)
  assert.equal(appwrite.tables.result_acknowledgements.length, 1)
  assert.equal(appwrite.tables.audit_events.filter((row) =>
    row.data.action === 'final_lab_result_opened').length, 1)

  const reopen = await invoke(intake, `/consultation/enc_test/lab-results/lr_test/open`, 'POST', { requestId: 'open-command-2' })
  assert.equal(reopen.status, 200)
  assert.equal(reopen.body.openedAt, first.body.openedAt)
  assert.equal(appwrite.tables.result_acknowledgements.length, 1)
  assert.equal(appwrite.tables.audit_events.filter((row) =>
    row.data.action === 'final_lab_result_opened').length, 2)

  appwrite.tables.lab_results.push(row('lr_corrected', {
    facility_id: 'facility_test', encounter_id: 'enc_test',
    order_id: 'order_test', task_id: 'lab_task_test',
    result_text: 'Synthetic corrected final result', measurements: '',
    specimen_reference: 'SYN-1', status: 'final', revision: 2,
    entered_by: 'lab_test', entered_at: '2026-12-06T12:03:00.000Z',
    verified_by: 'verifier_test', verified_at: '2026-12-06T12:04:00.000Z',
    previous_version_id: 'lr_test', correction_reason: 'Synthetic correction',
  }))
  const correctedPreview = await invoke(intake, '/consultation/enc_test/lab-results', 'GET')
  assert.equal(correctedPreview.body.versions.find((version) => version.id === 'lr_corrected').openedAt, '')
  assert.equal(appwrite.tables.result_acknowledgements.length, 1)

  const correctedOpen = await invoke(intake,
    '/consultation/enc_test/lab-results/lr_corrected/open', 'POST', { requestId: 'open-command-3' })
  assert.equal(correctedOpen.status, 201)
  assert.equal(correctedOpen.body.openedAt === first.body.openedAt, false)
  assert.equal(appwrite.tables.result_acknowledgements.length, 2)
})

function createAppwriteStub() {
  const tables = {
    staff_profiles: [row('staff_test', {
      user_id: 'doctor_test', facility_id: 'facility_test',
      active: true, provisioning_state: 'active',
    })],
    facilities: [row('facility_test', { active: true, urgency_scheme: '{}' })],
    departments: [row('doctor_dept', {
      facility_id: 'facility_test', active: true,
      claim_role: 'doctor', team_id: 'doctor_team',
    })],
    encounters: [row('enc_test', {
      facility_id: 'facility_test', status: 'in_consultation',
      treating_doctor_user_id: 'doctor_test', patient_id: 'patient_test',
    })],
    care_assignments: [row('assignment_test', {
      facility_id: 'facility_test', encounter_id: 'enc_test',
      user_id: 'doctor_test', role: 'doctor', department_id: 'doctor_dept',
      scope: 'encounter', started_at: '2026-12-06T12:00:00.000Z',
    })],
    lab_results: [row('lr_test', {
      facility_id: 'facility_test', encounter_id: 'enc_test',
      order_id: 'order_test', task_id: 'lab_task_test',
      result_text: 'Synthetic final result', measurements: '',
      specimen_reference: 'SYN-1', status: 'final', revision: 1,
      entered_by: 'lab_test', entered_at: '2026-12-06T12:01:00.000Z',
      verified_by: 'verifier_test', verified_at: '2026-12-06T12:02:00.000Z',
    })],
    orders: [row('order_test', {
      facility_id: 'facility_test', encounter_id: 'enc_test',
      type: 'lab', ordering_doctor_id: 'doctor_test',
      request_text: 'Synthetic test order',
    })],
    tasks: [
      row('lab_task_test', {
        facility_id: 'facility_test', encounter_id: 'enc_test',
        kind: 'lab', source_type: 'order', source_id: 'order_test',
      }),
      row('review_task_test', {
        facility_id: 'facility_test', encounter_id: 'enc_test',
        kind: 'result_review', source_type: 'lab_result', source_id: 'lr_test',
        status: 'queued',
      }),
    ],
    result_acknowledgements: [],
    command_receipts: [],
    audit_events: [],
    user_signals: [],
  }
  const transactions = new Map()
  let nextTransaction = 0

  async function fetch(input, init = {}) {
    const url = new URL(input)
    const path = url.pathname
    const method = init.method || 'GET'
    const body = init.body ? JSON.parse(init.body) : {}
    if (path === '/v1/account' && method === 'GET') {
      return ok({ $id: 'doctor_test' })
    }
    if (path === '/v1/teams/doctor_team/memberships') {
      return ok({ memberships: [{ userId: 'doctor_test', roles: ['doctor'], confirm: true }] })
    }
    if (path === '/v1/tablesdb/transactions' && method === 'POST') {
      const id = `tx_${++nextTransaction}`
      transactions.set(id, [])
      return ok({ $id: id })
    }
    const txId = body.transactionId || url.searchParams.get('transactionId')
    const txPath = path.match(/^\/v1\/tablesdb\/transactions\/([^/]+)$/)
    if (txPath && method === 'PATCH') {
      const writes = transactions.get(txPath[1]) || []
      if (body.commit) {
        for (const write of writes) tables[write.table].push(write.row)
      }
      transactions.delete(txPath[1])
      return ok({ $id: txPath[1] })
    }
    const tableMatch = path.match(/^\/v1\/tablesdb\/test-database\/tables\/([^/]+)\/rows(?:\/([^/]+))?$/)
    if (!tableMatch) return fail(404, 'not_found')
    const [, table, rowId] = tableMatch
    tables[table] ||= []
    const staged = [...tables[table], ...Array.from(transactions.values()).flat()
      .filter((write) => write.table === table).map((write) => write.row)]
    if (method === 'GET' && rowId) {
      const found = staged.find((item) => item.$id === rowId)
      return found ? ok(found) : fail(404, 'row_not_found')
    }
    if (method === 'GET') {
      const queries = url.searchParams.getAll('queries[]').map((query) => JSON.parse(query))
      const rows = staged.filter((item) => matches(item, queries))
      return ok({ rows, total: rows.length })
    }
    if (method === 'POST') {
      const row = { $id: body.rowId, data: body.data }
      if (txId) transactions.get(txId).push({ table, row })
      else tables[table].push(row)
      return ok(row)
    }
    return fail(405, 'method_not_allowed')
  }

  return { fetch, tables }
}

async function invoke(intake, path, method, body) {
  let result
  await intake({
    req: {
      method, path, headers: {
        'x-appwrite-user-jwt': 'synthetic-jwt',
        'x-appwrite-key': 'synthetic-function-key',
      },
      body: JSON.stringify(body || {}),
      bodyJson: body || {},
    },
    res: {
      json(payload, status) {
        result = { body: payload, status }
        return result
      },
    },
    error(message) {
      throw new Error(message)
    },
  })
  return result
}

function matches(item, queries) {
  const data = item.data ?? item
  return queries.every((query) => {
    if (query.method === 'equal') return query.values.includes(data[query.attribute])
    if (query.method === 'isNull') return data[query.attribute] == null
    return true
  })
}

function row(id, data) {
  return { $id: id, data }
}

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
