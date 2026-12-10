import assert from 'node:assert/strict'
import { test } from 'node:test'

test('ambiguous patient link never grants chart access but preserves own submissions', async () => {
  process.env.APPWRITE_FUNCTION_API_ENDPOINT = 'https://appwrite.test/v1'
  process.env.APPWRITE_FUNCTION_PROJECT_ID = 'test-project'
  process.env.DIALECTICMD_DATABASE_ID = 'test-db'
  const { default: handler } = await import('../src/main.js')
  const oldFetch = globalThis.fetch
  const row = ($id, data) => ({ $id, data })
  let links = [row('one', { user_id: 'user', status: 'active', patient_id: 'p1' }),
    row('two', { user_id: 'user', status: 'active', patient_id: 'p2' })]
  const seen = []
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input)
    seen.push(url.pathname)
    if (url.pathname === '/v1/account') return Response.json({ $id: 'user' })
    if (url.pathname.endsWith('/tables/patient_account_links/rows')) return Response.json({ rows: links })
    if (url.pathname.endsWith('/tables/patients/rows/p1')) return Response.json(row('p1', { facility_id: 'facility', display_name: 'Synthetic patient' }))
    if (url.pathname.endsWith('/tables/patient_submissions/rows')) return Response.json({ rows: [row('own', { submitter_user_id: 'user', complaint_text: 'Synthetic submission' })] })
    if (url.pathname.endsWith('/tables/audit_events/rows')) return Response.json(JSON.parse(init.body))
    if (url.pathname.endsWith('/tables/patient_publications/rows')) return Response.json({ rows: [] })
    throw new Error('Unexpected request: ' + url.pathname)
  }
  const invoke = async (path) => {
    let result
    await handler({ req: { method: 'GET', path, headers: { 'x-appwrite-user-jwt': 'jwt', 'x-appwrite-key': 'mock-key' }, body: '{}' },
      res: { json(body, status) { result = { body, status }; return result } }, error() {} })
    return result
  }
  try {
    const me = await invoke('/me')
    assert.equal(me.status, 200)
    assert.equal(me.body.link, null)
    assert.equal((await invoke('/publications')).status, 403)
    assert.equal((await invoke('/progress')).status, 403)
    assert.equal((await invoke('/signal')).status, 403)
    const submissions = await invoke('/submissions')
    assert.equal(submissions.status, 200)
    assert.equal(submissions.body.submissions[0].id, 'own')
    assert.equal(seen.some((path) => path.includes('/tables/patients/')), false)
    links = []
    assert.equal((await invoke('/me')).body.link, null)
  } finally {
    globalThis.fetch = oldFetch
  }
})
