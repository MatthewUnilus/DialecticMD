// Credential-free patient publication UI contract; all remotes are synthetic.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chromium } from 'playwright'

const origin = 'http://127.0.0.1:5191'
const remote = 'https://synthetic-care.invalid/v1'
const state = { unexpected: [], errors: [], requests: [] }
const user = { $id: 'synthetic-patient-user', name: 'Synthetic linked patient', email: 'patient@example.test', status: true, prefs: {}, labels: [] }
const publication = {
  id: 'pub-synthetic-summary', encounterId: 'enc-synthetic-summary', kind: 'consultation_summary',
  title: 'Consultation summary', releasedContent: 'Synthetic Slice 21 doctor-reviewed summary only.',
  publishedAt: '2026-12-11T10:00:00.000Z',
}
let server, browser, step = 'setup'
try {
  assert.equal(await fetch(origin).then(response => response.ok).catch(() => false), false, 'strict test port already occupied')
  const env = { ...process.env, VITE_APPWRITE_ENDPOINT: remote }
  for (const key of ['PROJECT', 'DATABASE', 'SESSION_FUNCTION', 'STAFF_ADMIN_FUNCTION', 'RECEPTION_FUNCTION', 'PATIENT_FUNCTION', 'APPOINTMENTS_FUNCTION', 'INTAKE_FUNCTION', 'AI_FUNCTION', 'OPERATIONS_FUNCTION']) env[`VITE_APPWRITE_${key}_ID`] = `synthetic-${key.toLowerCase().replaceAll('_', '-')}`
  server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '5191', '--strictPort'], { env, stdio: 'ignore', windowsHide: true })
  for (let i = 0; i < 60; i++) { if (await fetch(origin).then(response => response.ok).catch(() => false)) break; await new Promise(resolve => setTimeout(resolve, 200)) }
  assert.ok(await fetch(origin).then(response => response.ok).catch(() => false), 'Vite unavailable')
  browser = await chromium.launch({ headless: true })
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' })
  await context.routeWebSocket('**/*', socket => socket.close())
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url())
    if (url.origin === origin) return route.continue()
    const cors = { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS', 'content-type': 'application/json' }
    const fulfill = (body, status = 200) => route.fulfill({ status, headers: cors, body: JSON.stringify(body) })
    if (url.origin !== new URL(remote).origin) { state.unexpected.push(url.origin); return route.abort() }
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    if (url.pathname.endsWith('/account')) return fulfill(user)
    if (!url.pathname.endsWith('/executions')) { state.unexpected.push(url.pathname); return route.abort() }
    const input = request.postDataJSON(), path = (input.path || '/').split('?')[0], method = String(input.method || 'GET').toUpperCase()
    state.requests.push({ path, method })
    let body, status = 200
    if (url.pathname.includes('synthetic-session-function')) {
      status = 403; body = { error: 'staff_access_denied' }
    } else if (path === '/me') {
      body = { $id: 'synthetic-patient-user', name: 'Synthetic linked patient', email: user.email,
        link: { patientId: 'pat-synthetic-only', displayName: 'Synthetic linked record', verifiedAt: publication.publishedAt } }
    } else if (path === '/submissions') body = { submissions: [] }
    else if (path === '/publications') body = { publications: [publication] }
    else if (path === '/progress') body = { stage: 'in_consultation', stageLabel: 'Care in progress', waitEstimate: null, updatedAt: publication.publishedAt }
    else if (path === '/appointments') body = { appointments: [] }
    else if (path === '/signal') body = { signalId: 'synthetic-signal' }
    else if (path === '/mine') body = { appointments: [], notifications: [] }
    else { state.unexpected.push(path); return fulfill({ error: 'unexpected_synthetic_route' }, 404) }
    const execution = { $id: 'synthetic-execution', status: 'completed', responseStatusCode: status,
      responseBody: JSON.stringify(body), responseHeaders: [] }
    return fulfill(execution, 201)
  })
  const page = await context.newPage()
  page.setDefaultTimeout(6000)
  page.on('pageerror', error => state.errors.push(error.message))
  step = 'patient publication card'
  await page.goto(origin)
  await page.getByRole('heading', { name: 'Your patient account', exact: true }).waitFor()
  await page.getByRole('heading', { name: 'Released patient information', exact: true }).waitFor()
  await page.getByText('Consultation summary', { exact: true }).waitFor()
  await page.getByText(publication.releasedContent, { exact: true }).waitFor()
  assert.ok(state.requests.some(request => request.path === '/publications' && request.method === 'GET'))
  assert.deepEqual(state.unexpected, [], 'all nonlocal HTTP routes must be explicitly synthetic')
  assert.deepEqual(state.errors, [], 'no browser runtime errors')
  console.log(JSON.stringify({ passed: true, summaryRendered: true, unexpectedNetwork: 0, browserErrors: 0,
    mode: 'synthetic intercepted browser; no hosted acceptance' }, null, 2))
} catch (error) { console.error(`FAIL ${step}: ${error.message}`); process.exitCode = 1 }
finally {
  if (browser) await browser.close()
  if (server) { server.kill(); await Promise.race([new Promise(resolve => server.once('exit', resolve)), new Promise(resolve => setTimeout(resolve, 5000))]); if (server.exitCode === null && server.signalCode === null) server.kill('SIGKILL') }
}
