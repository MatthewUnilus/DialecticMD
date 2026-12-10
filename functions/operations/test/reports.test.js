import test from 'node:test'
import assert from 'node:assert/strict'
import { createReports } from '../src/reports.js'

const row = ($id, data) => ({ $id, ...data })
const facility_id = 'synthetic'
const now = () => '2026-12-09T12:00:00.000Z'
const departments = [
  row('doctor', { facility_id, name: 'Consultation' }),
  row('lab', { facility_id, name: 'Laboratory' }),
  row('foreign', { facility_id: 'other', name: 'Other' }),
]
const base = { facilityId: facility_id, departments, headDepartmentIds: [], roleDepartmentIds: {}, isAdmin: false }
function fixture(staff, query = '', additions = {}) {
  const tables = {
    tasks: [row('t1', { facility_id, encounter_id: 'enc', responsible_department_id: 'doctor', department_id: 'doctor', status: 'claimed', claimed_by: 'actor' }),
      row('t2', { facility_id, encounter_id: 'enc', responsible_department_id: 'lab', status: 'awaiting' }),
      row('t3', { facility_id: 'other', encounter_id: 'foreign', responsible_department_id: 'doctor', status: 'awaiting' })],
    encounters: [row('enc', { facility_id, treating_doctor_user_id: 'actor' }), row('foreign', { facility_id: 'other' })],
    care_assignments: [row('a1', { facility_id, encounter_id: 'enc', user_id: 'actor', role: 'doctor', department_id: 'doctor', scope: 'encounter' })],
    staff_profiles: [row('profile', { facility_id, user_id: 'actor', display_name: 'PRIVATE NAME' })],
    access_requests: [],
    audit_events: [
      row('e1', { resource_type: 'task', resource_id: 't2', action: 'lab_task_viewed', occurred_at: now(), outcome: 'success', reason_code: 'PRIVATE TEXT', actor_user_id: 'private-person' }),
      row('e2', { resource_type: 'staff_profile', resource_id: 'actor', action: 'staff_role_changed', occurred_at: now(), outcome: 'success', reason_code: 'PRIVATE TEXT' }),
      row('e3', { resource_type: 'staff_profile', resource_id: 'other', action: 'staff_role_changed', occurred_at: now(), outcome: 'success' }),
      row('e4', { resource_type: 'staff_profile', resource_id: 'actor', action: 'patient_publication_viewed', occurred_at: now(), outcome: 'success' }),
    ],
    ...additions,
  }
  const auditCalls = []
  const queries = []
  const handler = createReports({
    staff, actorId: 'actor', params: new URLSearchParams(query), now,
    res: { json: (body, status) => ({ status, body }) },
    listRows: async (table, filters) => {
      queries.push(table)
      return (tables[table] || []).filter(item => filters.every(filter => filter.values.includes(item[filter.attribute])))
    },
    getRow: async (table, id) => (tables[table] || []).find(item => item.$id === id) || null,
    audit: async (...args) => auditCalls.push(args),
  })
  return { handler, auditCalls, queries }
}

test('head receives own aggregate counts only, without patient or chart identifiers', async () => {
  const f = fixture({ ...base, headDepartmentIds: ['doctor', 'foreign'] })
  const result = await f.handler('/reports')
  assert.equal(result.status, 200)
  assert.deepEqual(result.body.departments, [{ id: 'doctor', department: 'Consultation', waiting: 0, claimed: 1, blocked: 0, completed: 0 }])
  assert.equal(f.auditCalls.length, 1)
  assert.ok(!JSON.stringify(result.body).includes('enc'))
  assert.equal((await f.handler('/security-audit')).status, 403)
})

test('admin security projection is redacted and facility scoped; admin alone cannot open activity', async () => {
  const f = fixture({ ...base, isAdmin: true })
  const result = await f.handler('/security-audit')
  assert.equal(result.status, 200)
  assert.deepEqual(result.body.events, [{ id: 'e2', action: 'staff_role_changed', occurredAt: now(), outcome: 'success' }])
  assert.equal((await f.handler('/activity/enc')).status, 403)
  assert.equal((await f.handler('/activity/foreign')).status, 403)
})

test('current treating doctor sees relevant metadata; revoked claim loses access', async () => {
  const staff = { ...base, roleDepartmentIds: { doctor: ['doctor'] } }
  const f = fixture(staff)
  assert.equal((await f.handler('/activity/foreign')).status, 404)
  const result = await f.handler('/activity/enc')
  assert.equal(result.status, 200)
  assert.equal(result.body.events.length, 1)
  assert.equal(result.body.events[0].action, 'lab_task_viewed')
  assert.ok(!JSON.stringify(result).includes('PRIVATE'))
  const ended = fixture(staff, '', { care_assignments: [row('ended', { facility_id, encounter_id: 'enc', user_id: 'actor', role: 'doctor', department_id: 'doctor', scope: 'encounter', ended_at: now() })] })
  assert.equal((await ended.handler('/activity/enc')).status, 403)
})

test('task-only role does not see unrelated department task activity', async () => {
  const f = fixture({ ...base, roleDepartmentIds: { ward_nurse: ['doctor'] } }, '', {
    care_assignments: [row('a1', { facility_id, encounter_id: 'enc', user_id: 'actor', role: 'ward_nurse', department_id: 'doctor', scope: 'task', source_task_id: 't1' })],
  })
  const result = await f.handler('/activity/enc')
  assert.equal(result.status, 200)
  assert.deepEqual(result.body.events, [])
})

test('security activity pages are bounded and invalid pages are rejected', async () => {
  const audit_events = Array.from({ length: 28 }, (_, i) => row('event' + i, {
    resource_type: 'staff_profile', resource_id: 'actor', action: 'staff_role_changed',
    occurred_at: now(), outcome: 'success',
  }))
  const staff = { ...base, isAdmin: true }
  const first = await fixture(staff, 'page=1', { audit_events }).handler('/security-audit')
  const second = await fixture(staff, 'page=2', { audit_events }).handler('/security-audit')
  assert.equal(first.body.events.length, 25)
  assert.equal(first.body.hasNext, true)
  assert.equal(second.body.events.length, 3)
  assert.equal(second.body.hasNext, false)
  assert.equal(new Set([...first.body.events, ...second.body.events].map(item => item.id)).size, 28)
  assert.equal((await fixture(staff, 'page=0').handler('/security-audit')).status, 400)
})
