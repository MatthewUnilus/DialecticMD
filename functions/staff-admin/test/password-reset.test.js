import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'

const originalFetch = globalThis.fetch
const originalEnv = {
  endpoint: process.env.APPWRITE_FUNCTION_API_ENDPOINT,
  project: process.env.APPWRITE_FUNCTION_PROJECT_ID,
  database: process.env.DIALECTICMD_DATABASE_ID,
}
const NEW_PASSWORD = 'Correct-Horse-Temporary-42'

afterEach(() => {
  globalThis.fetch = originalFetch
  restoreEnv('APPWRITE_FUNCTION_API_ENDPOINT', originalEnv.endpoint)
  restoreEnv('APPWRITE_FUNCTION_PROJECT_ID', originalEnv.project)
  restoreEnv('DIALECTICMD_DATABASE_ID', originalEnv.database)
})

test('central admin resets a staff password server-side and revokes existing sessions', async () => {
  process.env.APPWRITE_FUNCTION_API_ENDPOINT = 'https://appwrite.test/v1'
  process.env.APPWRITE_FUNCTION_PROJECT_ID = 'test-project'
  process.env.DIALECTICMD_DATABASE_ID = 'test-db'
  const { default: handler } = await import('../src/main.js')
  const stub = createStub({ actorRoles: ['central_admin'] })
  globalThis.fetch = stub.fetch

  const result = await invoke(handler, 'admin_actor', '/staff/staff_target/password', 'PATCH', {
    newPassword: NEW_PASSWORD,
    requestId: 'reset-request-1',
  })

  assert.equal(result.status, 200, JSON.stringify(result.body))
  assert.deepEqual(result.body, {
    userId: 'staff_target',
    displayName: 'Synthetic Staff',
    passwordReset: true,
    sessionsRevoked: true,
  })
  assert.equal(stub.passwordUpdates.length, 1)
  assert.equal(stub.passwordUpdates[0].userId, 'staff_target')
  assert.equal(stub.passwordUpdates[0].password, NEW_PASSWORD)
  assert.equal(stub.sessionDeletions, 1)
  assert.ok(stub.auditEvents.some((event) => event.data.action === 'staff_password_reset_started'))
  assert.ok(stub.auditEvents.some((event) => event.data.action === 'staff_password_reset'))
  assert.ok(!JSON.stringify({ result: result.body, audits: stub.auditEvents }).includes(NEW_PASSWORD))
})

test('department heads and non-admins cannot reset staff passwords', async () => {
  process.env.APPWRITE_FUNCTION_API_ENDPOINT = 'https://appwrite.test/v1'
  process.env.APPWRITE_FUNCTION_PROJECT_ID = 'test-project'
  process.env.DIALECTICMD_DATABASE_ID = 'test-db'
  const { default: handler } = await import('../src/main.js')
  const stub = createStub({ actorRoles: [], head: true })
  globalThis.fetch = stub.fetch

  const result = await invoke(handler, 'head_actor', '/staff/staff_target/password', 'PATCH', {
    newPassword: NEW_PASSWORD,
    requestId: 'reset-request-denied',
  })

  assert.equal(result.status, 403)
  assert.equal(result.body.error, 'central_admin_required')
  assert.equal(stub.passwordUpdates.length, 0)
  assert.equal(stub.sessionDeletions, 0)
})

test('password reset validates length, self/other-admin targets, profiles, and session revocation', async () => {
  process.env.APPWRITE_FUNCTION_API_ENDPOINT = 'https://appwrite.test/v1'
  process.env.APPWRITE_FUNCTION_PROJECT_ID = 'test-project'
  process.env.DIALECTICMD_DATABASE_ID = 'test-db'
  const { default: handler } = await import('../src/main.js')
  const stub = createStub({ actorRoles: ['central_admin'] })
  globalThis.fetch = stub.fetch

  const short = await invoke(handler, 'admin_actor', '/staff/staff_target/password', 'PATCH', {
    newPassword: 'short',
    requestId: 'reset-short',
  })
  assert.equal(short.status, 400)
  assert.equal(short.body.error, 'password_too_short')

  const self = await invoke(handler, 'admin_actor', '/staff/admin_actor/password', 'PATCH', {
    newPassword: NEW_PASSWORD,
    requestId: 'reset-self',
  })
  assert.equal(self.status, 409)
  assert.equal(self.body.error, 'cannot_reset_current_admin_password')

  const otherAdmin = await invoke(handler, 'admin_actor', '/staff/other_admin/password', 'PATCH', {
    newPassword: NEW_PASSWORD,
    requestId: 'reset-other-admin',
  })
  assert.equal(otherAdmin.status, 409)
  assert.equal(otherAdmin.body.error, 'central_admin_requires_separate_recovery')

  const missing = await invoke(handler, 'admin_actor', '/staff/missing_staff/password', 'PATCH', {
    newPassword: NEW_PASSWORD,
    requestId: 'reset-missing',
  })
  assert.equal(missing.status, 404)
  assert.equal(missing.body.error, 'staff_profile_not_found')
  assert.equal(stub.passwordUpdates.length, 0)

  stub.failSessionDeletion = true
  const sessions = await invoke(handler, 'admin_actor', '/staff/staff_target/password', 'PATCH', {
    newPassword: NEW_PASSWORD,
    requestId: 'reset-sessions-fail',
  })
  assert.equal(sessions.status, 502)
  assert.equal(sessions.body.error, 'password_reset_sessions_not_revoked')
  assert.equal(stub.passwordUpdates.length, 1)
  assert.ok(stub.auditEvents.some((event) => event.data.action === 'staff_password_reset_sessions_not_revoked'))
  assert.ok(!JSON.stringify(stub.auditEvents).includes(NEW_PASSWORD))
})

function createStub({ actorRoles = [], head = false } = {}) {
  const profiles = [
    row('admin_profile', {
      user_id: 'admin_actor', display_name: 'Synthetic Admin', facility_id: 'facility_test',
      active: true, provisioning_state: 'active',
    }),
    row('head_profile', {
      user_id: 'head_actor', display_name: 'Synthetic Head', facility_id: 'facility_test',
      active: true, provisioning_state: 'active',
    }),
    row('target_profile', {
      user_id: 'staff_target', display_name: 'Synthetic Staff', facility_id: 'facility_test',
      active: true, provisioning_state: 'active',
    }),
    row('other_admin_profile', {
      user_id: 'other_admin', display_name: 'Synthetic Other Admin', facility_id: 'facility_test',
      active: true, provisioning_state: 'active',
    }),
  ]
  const departments = [row('dept_test', {
    facility_id: 'facility_test', active: true, team_id: 'dept_team', claim_role: 'doctor',
  })]
  const passwordUpdates = []
  const auditEvents = []
  const stub = { passwordUpdates, auditEvents, sessionDeletions: 0, failSessionDeletion: false, fetch }

  async function fetch(input, init = {}) {
    const url = new URL(input)
    const path = url.pathname
    const method = init.method || 'GET'
    const body = init.body ? JSON.parse(init.body) : {}

    if (path === '/v1/account' && method === 'GET') {
      const jwt = new Headers(init.headers).get('X-Appwrite-JWT') || ''
      return ok({ $id: jwt.replace(/-jwt$/, '') })
    }

    if (path.includes('/teams/central-admin/memberships')) {
      const userId = queryValue(url, 'userId')
      if (userId === 'admin_actor') return ok({ memberships: membershipsFor(actorRoles) })
      if (userId === 'other_admin') return ok({ memberships: membershipsFor(['central_admin']) })
      return ok({ memberships: [] })
    }

    if (path.includes('/teams/dept_team/memberships')) {
      const userId = queryValue(url, 'userId')
      return ok({ memberships: userId === 'head_actor' && head ? membershipsFor(['department_head']) : [] })
    }

    if (path === '/v1/tablesdb/test-db/tables/departments/rows' && method === 'GET') {
      return ok({ rows: departments })
    }

    const rowMatch = path.match(/^\/v1\/tablesdb\/test-db\/tables\/([^/]+)\/rows(?:\/([^/]+))?$/)
    if (rowMatch) {
      const [, table, rowId] = rowMatch
      if (method === 'GET' && table === 'staff_profiles') {
        const queries = queriesFrom(url)
        const userId = queries.find((query) => query.attribute === 'user_id')?.values[0]
        const rows = profiles.filter((profile) => !userId || profile.data.user_id === userId)
        return ok({ rows, total: rows.length })
      }
      if (method === 'GET' && table === 'facilities' && rowId === 'facility_test') {
        return ok(row('facility_test', { active: true }))
      }
      if (method === 'POST' && table === 'audit_events') {
        const created = row(body.rowId, body.data)
        auditEvents.push(created)
        return ok(created)
      }
    }

    const passwordMatch = path.match(/^\/v1\/users\/([^/]+)\/password$/)
    if (passwordMatch && method === 'PUT') {
      passwordUpdates.push({ userId: decodeURIComponent(passwordMatch[1]), password: body.password })
      return ok({ $id: passwordMatch[1] })
    }

    const sessionsMatch = path.match(/^\/v1\/users\/([^/]+)\/sessions$/)
    if (sessionsMatch && method === 'DELETE') {
      stub.sessionDeletions += 1
      if (stub.failSessionDeletion) return fail(502)
      return new Response(null, { status: 204 })
    }

    throw new Error(`Unexpected request: ${method} ${path}`)
  }

  return stub
}

function membershipsFor(roles) {
  return roles.length ? [{ roles, confirm: true }] : []
}

function queriesFrom(url) {
  return url.searchParams.getAll('queries[]').map((query) => {
    try { return JSON.parse(query) } catch { return {} }
  })
}

function queryValue(url, attribute) {
  return queriesFrom(url).find((query) => query.attribute === attribute)?.values?.[0] || ''
}

async function invoke(fn, userId, path, method, body = {}) {
  let result
  await fn({
    req: {
      method,
      path,
      headers: {
        'x-appwrite-user-jwt': `${userId}-jwt`,
        'x-appwrite-key': 'function-key',
      },
      body: JSON.stringify(body),
      bodyJson: body,
    },
    res: {
      json(payload, status) {
        result = { body: payload, status }
        return result
      },
    },
    error() {},
  })
  return result
}

function row($id, data) { return { $id, data } }
function ok(payload) { return Response.json(payload) }
function fail(status) { return Response.json({}, { status }) }
function restoreEnv(key, value) {
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
}
