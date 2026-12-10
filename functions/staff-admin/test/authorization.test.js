import assert from 'node:assert/strict'
import { test } from 'node:test'

test('inactive facility and unconfirmed department membership deny staff administration', async () => {
  process.env.APPWRITE_FUNCTION_API_ENDPOINT = 'https://appwrite.test/v1'
  process.env.APPWRITE_FUNCTION_PROJECT_ID = 'test-project'
  process.env.DIALECTICMD_DATABASE_ID = 'test-db'
  const { default: handler } = await import('../src/main.js')
  let active = false
  let confirm = true
  const oldFetch = globalThis.fetch
  const ok = (data) => Response.json(data)
  globalThis.fetch = async (input) => {
    const url = new URL(input)
    if (url.pathname === '/v1/account') return ok({ $id: 'head' })
    if (url.pathname.includes('/teams/central-admin/')) return ok({ memberships: [] })
    if (url.pathname.includes('/teams/dept-team/')) return ok({ memberships: [{ roles: ['department_head'], confirm }] })
    if (url.pathname.endsWith('/tables/staff_profiles/rows')) return ok({ rows: [{ $id: 'staff', data: { user_id: 'head', active: true, provisioning_state: 'active', facility_id: 'facility' } }] })
    if (url.pathname.endsWith('/tables/facilities/rows/facility')) return ok({ $id: 'facility', data: { active } })
    if (url.pathname.endsWith('/tables/departments/rows')) return ok({ rows: [{ $id: 'dept', data: { facility_id: 'facility', active: true, team_id: 'dept-team', claim_role: 'doctor' } }] })
    if (url.pathname.endsWith('/tables/access_requests/rows')) return ok({ rows: [] })
    throw new Error('Unexpected request: ' + url.pathname)
  }
  const invoke = async () => {
    let result
    await handler({ req: { method: 'GET', path: '/workspace', headers: { 'x-appwrite-user-jwt': 'jwt', 'x-appwrite-key': 'mock-key' }, body: '{}' },
      res: { json(body, status) { result = { body, status }; return result } }, error() {} })
    return result
  }
  try {
    assert.equal((await invoke()).status, 403)
    active = true
    confirm = false
    assert.equal((await invoke()).status, 403)
    confirm = true
    assert.equal((await invoke()).status, 200)
  } finally {
    globalThis.fetch = oldFetch
  }
})
