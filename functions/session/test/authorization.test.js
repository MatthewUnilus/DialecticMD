import test from 'node:test'
import assert from 'node:assert/strict'
import handler from '../src/main.js'

test('session rejects disabled accounts and unconfirmed staff membership', async (t) => {
  const previousFetch = globalThis.fetch
  const env = { APPWRITE_FUNCTION_API_ENDPOINT: 'https://appwrite.example/v1', APPWRITE_FUNCTION_PROJECT_ID: 'synthetic', DIALECTICMD_DATABASE_ID: 'synthetic' }
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]))
  Object.assign(process.env, env)
  t.after(() => {
    globalThis.fetch = previousFetch
    for (const key of Object.keys(env)) {
      if (previous[key] === undefined) delete process.env[key]
      else process.env[key] = previous[key]
    }
  })
  let disabled = true
  let confirmed = false
  let central = false
  let profile = true
  globalThis.fetch = async (url) => {
    const path = new URL(url).pathname
    let body
    if (path.endsWith('/account')) body = { $id: 'user', name: 'Synthetic', status: !disabled }
    else if (path.endsWith('/staff_profiles/rows')) body = { rows: profile ? [{ facility_id: 'facility', active: true, provisioning_state: 'active', display_name: 'Synthetic' }] : [] }
    else if (path.endsWith('/teams/central-admin/memberships')) body = { memberships: central ? [{ roles: ['central_admin'], confirm: confirmed }] : [] }
    else if (path.endsWith('/facilities/rows/facility')) body = { active: true }
    else if (path.endsWith('/departments/rows')) body = { rows: [{ team_id: 'triage', name: 'Triage', claim_role: 'triage_nurse' }] }
    else if (path.endsWith('/teams/triage/memberships')) body = { memberships: [{ roles: ['triage_nurse'], confirm: confirmed }] }
    else throw new Error('Unexpected mock request')
    return new Response(JSON.stringify(body), { status: 200 })
  }
  const execute = () => handler({
    req: { method: 'GET', headers: { 'x-appwrite-user-jwt': 'synthetic', 'x-appwrite-key': 'synthetic' } },
    res: { json: (body, status) => ({ body, status }) },
    error: () => {},
  })
  assert.equal((await execute()).status, 403)
  disabled = false
  assert.equal((await execute()).status, 403)
  confirmed = true
  assert.deepEqual((await execute()).body.roles, [{ department: 'Triage', role: 'triage_nurse' }])
  profile = false
  central = true
  confirmed = false
  assert.equal((await execute()).status, 403)
  confirmed = true
  assert.deepEqual((await execute()).body.roles, [{ department: 'Central administration', role: 'central_admin' }])
})
