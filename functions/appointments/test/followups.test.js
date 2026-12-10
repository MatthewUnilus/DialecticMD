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

test('reception schedules a doctor follow-up once and preserves the timing intent', async () => {
  process.env.APPWRITE_FUNCTION_API_ENDPOINT = 'https://appwrite.test/v1'
  process.env.APPWRITE_FUNCTION_PROJECT_ID = 'test-project'
  process.env.DIALECTICMD_DATABASE_ID = 'test-database'
  const { default: appointments } = await import('../src/main.js')
  const appwrite = createStub()
  globalThis.fetch = appwrite.fetch

  const worklist = await invoke(appointments, 'reception_test', '/follow-ups', 'GET')
  assert.equal(worklist.status, 200)
  assert.equal(worklist.body.followups.length, 1)
  assert.equal(worklist.body.followups[0].timingIntent, 'Within 7 days')

  const body = {
    requestId: 'schedule-followup-1',
    startsAt: '2026-12-10T09:14:00.000Z',
  }
  const booked = await invoke(appointments, 'reception_test',
    '/follow-ups/fup_test/schedule', 'POST', body)
  assert.equal(booked.status, 201, JSON.stringify(booked.body))
  assert.equal(booked.body.appointment.sourceFollowUpId, 'fup_test')
  assert.equal(booked.body.appointment.startsAt, '2026-12-10T09:00:00.000Z')

  const followup = appwrite.tables.followups[0].data
  assert.equal(followup.timing_text, 'Within 7 days')
  assert.equal(followup.status, 'scheduled')
  assert.equal(followup.appointment_id, booked.body.appointment.id)
  assert.equal(appwrite.tables.appointments.length, 1)
  assert.equal(appwrite.tables.notifications.length, 1)
  assert.equal(appwrite.tables.notifications[0].data.status, 'sent_in_app')
  assert.equal(appwrite.tables.outbox_jobs.length, 0)
  assert.ok(appwrite.tables.audit_events.some((row) => row.data.action === 'followup_scheduled'))
  assert.ok(appwrite.tables.user_signals[0].data.revision > 1)

  const patientView = await invoke(appointments, 'patient_user', '/mine', 'GET')
  assert.equal(patientView.status, 200)
  assert.equal(patientView.body.appointments.length, 1)
  assert.equal(patientView.body.appointments[0].sourceFollowUpId, 'fup_test',
    JSON.stringify({ patientAppointments: patientView.body.appointments, stored: appwrite.tables.appointments }))
  assert.ok(patientView.body.notifications.some((notice) => notice.message.includes('follow-up appointment is confirmed')))

  const replay = await invoke(appointments, 'reception_test',
    '/follow-ups/fup_test/schedule', 'POST', body)
  assert.equal(replay.status, 200)
  assert.equal(replay.body.replayed, true)
  assert.equal(replay.body.appointment.sourceFollowUpId, 'fup_test')
  assert.equal(replay.body.appointment.startsAt, '2026-12-10T09:00:00.000Z')
  assert.equal(appwrite.tables.appointments.length, 1)

  const conflict = await invoke(appointments, 'reception_test',
    '/follow-ups/fup_test/schedule', 'POST', {
      requestId: 'schedule-followup-2',
      startsAt: '2026-12-11T09:00:00.000Z',
    })
  assert.equal(conflict.status, 409)
  assert.equal(conflict.body.error, 'followup_already_scheduled')
  assert.equal(appwrite.tables.appointments.length, 1)

  appwrite.tables.followups.push(row('fup_race', {
    facility_id: 'facility_test', encounter_id: 'enc_test', requested_by: 'doctor_test',
    timing_text: 'Within 2 weeks', department_id: 'doctor_dept',
    assigned_doctor_id: 'doctor_test', status: 'requested', appointment_id: '',
    revision: 1, created_at: '2026-12-07T12:00:00.000Z', updated_at: '2026-12-07T12:00:00.000Z',
  }))
  const race = await Promise.all([
    invoke(appointments, 'reception_test', '/follow-ups/fup_race/schedule', 'POST', {
      requestId: 'race-followup-a', startsAt: '2026-12-15T09:00:00.000Z',
    }),
    invoke(appointments, 'reception_test', '/follow-ups/fup_race/schedule', 'POST', {
      requestId: 'race-followup-b', startsAt: '2026-12-16T09:00:00.000Z',
    }),
  ])
  assert.deepEqual(race.map((result) => result.status).sort(), [201, 409])
  assert.equal(appwrite.tables.appointments.filter((item) =>
    item.data.source_followup_id === 'fup_race').length, 1)

  const denied = await invoke(appointments, 'unassigned_test',
    '/follow-ups', 'GET')
  assert.equal(denied.status, 403)

  const worker = await invoke(appointments, 'reception_test', '/worker/tick', 'POST', {}, {
    'x-appwrite-trigger': 'schedule',
  })
  assert.equal(worker.status, 200)
  assert.equal(worker.body.processed, 0)
})

test('appointment conflicts never return another patient and invalid department or doctor is denied', async () => {
  process.env.APPWRITE_FUNCTION_API_ENDPOINT = 'https://appwrite.test/v1'
  process.env.APPWRITE_FUNCTION_PROJECT_ID = 'test-project'
  process.env.DIALECTICMD_DATABASE_ID = 'test-database'
  const { default: appointments } = await import('../src/main.js')
  const appwrite = createStub()
  globalThis.fetch = appwrite.fetch
  appwrite.tables.patients.push(row('other_patient', { facility_id: 'facility_test', display_name: 'Other synthetic patient' }))
  appwrite.tables.appointments.push(row('requested', { facility_id: 'facility_test', patient_id: 'patient_test', status: 'requested', version: 1 }))
  const invalid = await invoke(appointments, 'reception_test', '/appointments/requested/confirm', 'PATCH', {
    requestId: 'invalid-department', departmentId: 'missing_dept', startsAt: '2026-12-10T09:00:00Z',
  })
  assert.equal(invalid.status, 404)
  const invalidDoctor = await invoke(appointments, 'reception_test', '/appointments', 'POST', {
    requestId: 'invalid-doctor', patientId: 'patient_test', departmentId: 'doctor_dept', doctorUserId: 'unassigned_test', startsAt: '2026-12-10T09:00:00Z',
  })
  assert.equal(invalidDoctor.status, 404)
  const book = (patientId, requestId) => invoke(appointments, 'reception_test', '/appointments', 'POST', {
    requestId, patientId, departmentId: 'doctor_dept', startsAt: '2026-12-11T09:00:00Z',
  })
  const results = await Promise.all([book('patient_test', 'race-a'), book('other_patient', 'race-b')])
  assert.deepEqual(results.map((item) => item.status).sort(), [201, 409])
  assert.equal(results.find((item) => item.status === 409).body.appointment, undefined)
  const winner = results.find((item) => item.status === 201).body.appointment
  const winnerRequestId = winner.patientId === 'patient_test' ? 'race-a' : 'race-b'
  const exactReplay = await book(winner.patientId, winnerRequestId)
  assert.equal(exactReplay.status, 200)
  assert.equal(exactReplay.body.appointmentId, winner.id)
  assert.equal(exactReplay.body.replayed, true)
  const replay = await book(winner.patientId === 'patient_test' ? 'other_patient' : 'patient_test', winner.patientId === 'patient_test' ? 'race-a' : 'race-b')
  assert.equal(replay.status, 409)
  const booked = appwrite.tables.appointments.find((item) => item.$id === winner.id)
  booked.data.facility_id = 'other_facility'
  assert.equal((await book(winner.patientId, winnerRequestId)).status, 404)
})

test('ambiguous active patient links deny appointment data', async () => {
  process.env.APPWRITE_FUNCTION_API_ENDPOINT = 'https://appwrite.test/v1'
  process.env.APPWRITE_FUNCTION_PROJECT_ID = 'test-project'
  process.env.DIALECTICMD_DATABASE_ID = 'test-database'
  const { default: appointments } = await import('../src/main.js')
  const appwrite = createStub()
  globalThis.fetch = appwrite.fetch
  appwrite.tables.patient_account_links.push(row('link_other', { patient_id: 'other_patient', user_id: 'patient_user', status: 'active' }))
  assert.equal((await invoke(appointments, 'patient_user', '/mine', 'GET')).status, 403)
  assert.equal((await invoke(appointments, 'patient_user', '/requests', 'POST', { requestId: 'ambiguous', preferredWindow: 'Morning' })).status, 403)
})

function createStub() {
  const tables = {
    staff_profiles: [row('profile', {
      user_id: 'reception_test', facility_id: 'facility_test', active: true, provisioning_state: 'active',
    })],
    facilities: [row('facility_test', { active: true })],
    departments: [
      row('reception_dept', { facility_id: 'facility_test', active: true, claim_role: 'reception', team_id: 'reception_team', name: 'Reception' }),
      row('doctor_dept', { facility_id: 'facility_test', active: true, claim_role: 'doctor', team_id: 'doctor_team', name: 'General care' }),
    ],
    followups: [row('fup_test', {
      facility_id: 'facility_test', encounter_id: 'enc_test', requested_by: 'doctor_test',
      timing_text: 'Within 7 days', department_id: 'doctor_dept',
      assigned_doctor_id: 'doctor_test', status: 'requested', appointment_id: '',
      revision: 1, created_at: '2026-12-07T12:00:00.000Z', updated_at: '2026-12-07T12:00:00.000Z',
    })],
    encounters: [row('enc_test', { facility_id: 'facility_test', patient_id: 'patient_test' })],
    patients: [row('patient_test', { facility_id: 'facility_test', display_name: 'Synthetic Patient' })],
    patient_account_links: [row('link_test', { patient_id: 'patient_test', user_id: 'patient_user', status: 'active' })],
    appointments: [],
    notifications: [],
    outbox_jobs: [],
    user_signals: [],
    command_receipts: [],
    audit_events: [],
  }
  const transactions = new Map()
  let transactionNumber = 0

  async function fetch(input, init = {}) {
    const url = new URL(input)
    const method = init.method || 'GET'
    const body = init.body ? JSON.parse(init.body) : {}
    if (url.pathname === '/v1/account') {
      const jwt = new Headers(init.headers).get('X-Appwrite-JWT')
      const userId = jwt === 'unassigned_test-jwt' ? 'unassigned_test'
        : jwt === 'patient_user-jwt' ? 'patient_user' : 'reception_test'
      return ok({ $id: userId })
    }
    const membership = url.pathname.match(/^\/v1\/teams\/([^/]+)\/memberships$/)
    if (membership) {
      const teamId = membership[1]
      const query = url.searchParams.getAll('queries[]').map(JSON.parse)
        .find((item) => item.attribute === 'userId')
      const userId = query?.values[0]
      return ok({ memberships: userId === 'reception_test' && teamId === 'reception_team'
        ? [{ userId, roles: ['reception'] }] : [] })
    }
    if (url.pathname === '/v1/tablesdb/transactions' && method === 'POST') {
      const id = `tx_${++transactionNumber}`
      transactions.set(id, [])
      return ok({ $id: id })
    }
    const transactionMatch = url.pathname.match(/^\/v1\/tablesdb\/transactions\/([^/]+)$/)
    if (transactionMatch && method === 'PATCH') {
      const id = transactionMatch[1]
      const writes = transactions.get(id) || []
      if (body.commit) {
        if (writes.some((write) => write.operation === 'create' && tables[write.table].some((item) => item.$id === write.row.$id))) {
          transactions.delete(id)
          return fail(409, 'row_conflict')
        }
        const newFollowUpIds = writes
          .filter((write) => write.operation === 'create' && write.table === 'appointments')
          .map((write) => write.row.data.source_followup_id)
          .filter(Boolean)
        if (newFollowUpIds.some((followUpId) => tables.appointments.some((item) =>
          item.data.source_followup_id === followUpId))) {
          transactions.delete(id)
          return fail(409, 'unique_conflict')
        }
        for (const write of writes) {
          if (write.operation === 'create') tables[write.table].push(write.row)
          else {
            const current = tables[write.table].find((item) => item.$id === write.rowId)
            if (current) current.data = { ...current.data, ...write.data }
          }
        }
      }
      transactions.delete(id)
      return ok({ $id: id })
    }
    const tableMatch = url.pathname.match(/^\/v1\/tablesdb\/test-database\/tables\/([^/]+)\/rows(?:\/([^/]+))?$/)
    if (!tableMatch) return fail(404, 'not_found')
    const [, table, encodedId] = tableMatch
    tables[table] ||= []
    const rowId = encodedId ? decodeURIComponent(encodedId) : ''
    const query = url.searchParams.getAll('queries[]').map(JSON.parse)
    const matches = (item) => query.every((filter) => {
      const data = item.data ?? item
      if (filter.method === 'equal') return filter.values.includes(data[filter.attribute])
      return true
    })
    if (method === 'GET' && rowId) {
      const found = tables[table].find((item) => item.$id === rowId)
      return found ? ok(found) : fail(404, 'not_found')
    }
    if (method === 'GET') {
      const rows = tables[table].filter(matches)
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
        const current = tables[table].find((item) => item.$id === rowId)
        if (current) current.data = { ...current.data, ...body.data }
      }
      return ok({ $id: rowId })
    }
    return fail(405, 'method_not_allowed')
  }
  return { fetch, tables }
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
