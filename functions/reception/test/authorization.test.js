import assert from 'node:assert/strict'
import { test } from 'node:test'

test('reception only lists and revokes links in its own facility and audits returned links', async () => {
  process.env.APPWRITE_FUNCTION_API_ENDPOINT = 'https://appwrite.test/v1'
  process.env.APPWRITE_FUNCTION_PROJECT_ID = 'test-project'
  process.env.DIALECTICMD_DATABASE_ID = 'test-db'
  const { default: handler } = await import('../src/main.js')
  const row = ($id, data) => ({ $id, data })
  const tables = {
    staff_profiles: [row('staff', { user_id: 'reception', facility_id: 'facility-a', active: true, provisioning_state: 'active' })],
    facilities: [row('facility-a', { active: true })],
    departments: [row('reception-dept', { facility_id: 'facility-a', active: true, claim_role: 'reception', team_id: 'reception-team' })],
    patients: [row('p-a', { facility_id: 'facility-a', display_name: 'Local patient' }), row('p-b', { facility_id: 'facility-b', display_name: 'Other patient' }), row('p-c', { facility_id: 'facility-a', display_name: 'Third patient' })],
    patient_account_links: [row('link-a', { patient_id: 'p-a', user_id: 'u-a', status: 'active' }), row('link-b', { patient_id: 'p-b', user_id: 'u-b', status: 'active' })],
    audit_events: [],
    user_signals: [],
    command_receipts: [],
  }
  const oldFetch = globalThis.fetch
  const ok = (data) => Response.json(data)
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input)
    const method = init.method || 'GET'
    if (url.pathname === '/v1/account') return ok({ $id: 'reception' })
    if (url.pathname.includes('/memberships')) return ok({ memberships: [{ roles: ['reception'] }] })
    if (url.pathname.startsWith('/v1/users/')) return ok({ email: 'synthetic@example.test' })
    if (url.pathname === '/v1/users') return ok({ users: [{ $id: 'new-user', email: 'new@example.test' }] })
    if (url.pathname.includes('/transactions')) return ok({ $id: 'transaction' })
    const match = url.pathname.match(/\/tables\/([^/]+)\/rows(?:\/([^/]+))?$/)
    assert.ok(match, url.pathname)
    const [, table, id] = match
    const rows = tables[table]
    if (method === 'GET' && id) {
      const found = rows.find((item) => item.$id === id)
      return found ? ok(found) : Response.json({}, { status: 404 })
    }
    if (method === 'GET') {
      const filters = url.searchParams.getAll('queries[]').map(JSON.parse)
      return ok({ rows: rows.filter((item) => filters.every((filter) => filter.method !== 'equal' || filter.values.includes(item.data[filter.attribute]))) })
    }
    if (method === 'DELETE') {
      const index = rows.findIndex((item) => item.$id === id)
      if (index < 0) return Response.json({}, { status: 404 })
      rows.splice(index, 1)
      return ok({})
    }
    const body = JSON.parse(init.body)
    if (method === 'POST') {
      if (rows.some((item) => item.$id === body.rowId)) return Response.json({}, { status: 409 })
      const created = row(body.rowId, body.data)
      rows.push(created)
      return ok(created)
    }
    if (method === 'PATCH') {
      const item = rows.find((entry) => entry.$id === id)
      item.data = { ...item.data, ...body.data }
      return ok(item)
    }
    throw new Error('Unexpected request')
  }
  const invoke = async (path, method, body = {}) => {
    let result
    await handler({
      req: { path, method, headers: { 'x-appwrite-user-jwt': 'jwt', 'x-appwrite-key': 'mock-key' }, body: JSON.stringify(body) },
      res: { json(body, status) { result = { body, status }; return result } },
      error() {},
    })
    return result
  }
  try {
    const list = await invoke('/account-links', 'GET')
    assert.equal(list.status, 200)
    assert.deepEqual(list.body.links.map((link) => link.id), ['link-a'])
    assert.ok(tables.audit_events.some((event) => event.data.resource_id === 'link-a'))
    const denied = await invoke('/links/link-b/revoke', 'PATCH')
    assert.equal(denied.status, 404)
    assert.equal(tables.patient_account_links[1].data.status, 'active')
    const link = (patient) => invoke(`/patients/${patient}/link`, 'POST', { email: 'new@example.test' })
    const competing = await Promise.all([link('p-a'), link('p-c')])
    assert.deepEqual(competing.map((result) => result.status).sort(), [201, 409])
    const active = tables.patient_account_links.filter((entry) => entry.data.user_id === 'new-user' && entry.data.status === 'active')
    assert.equal(active.length, 1)
    assert.equal(tables.command_receipts.length, 0)
    const retry = await link(active[0].data.patient_id)
    assert.equal(retry.status, 200)
  } finally {
    globalThis.fetch = oldFetch
  }
})
