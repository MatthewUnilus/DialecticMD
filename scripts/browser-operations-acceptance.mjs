// Credential-free component contracts, not hosted acceptance or backend authorization tests.
// Vite serves the real component through an in-memory entry; only explicit synthetic HTTP
// replies are allowed remotely. No browser socket ever connects to an upstream server.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const origin = 'http://127.0.0.1:5193'
const remote = 'https://synthetic-operations.invalid/v1'
const time = '2026-12-11T10:00:00.000Z'
const freshTime = '2026-12-11T11:00:00.000Z'
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const button = (page, name) => page.getByRole('button', { name, exact: true })
const errorText = 'This information could not be verified. Recheck access and refresh.'
const state = { requests: [], unexpected: [], errors: [], gates: [], reply: null }
let server, browser, page, passed = 0, step = 'setup'

const harness = `
import React, { Profiler, StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { AppwriteProvider } from '@appwrite.io/react'
import { Theme } from '@astryxdesign/core/theme'
import { themes, defaultThemeSlug } from '/src/astryx-themes'
import { OperationsWorkspace, EncounterActivity } from '/src/components/OperationsWorkspace'
import '@astryxdesign/core/reset.css'
import '@astryxdesign/core/astryx.css'
window.operationsCommits = []
function Harness() {
  const [props, setProps] = useState({ mode: 'off' })
  window.operationsMount = next => flushSync(() => setProps(next))
  return <AppwriteProvider endpoint=${JSON.stringify(remote)} projectId="synthetic-project">
    <Theme theme={themes[defaultThemeSlug]} mode="light">
      <Profiler id="operations" onRender={() => window.operationsCommits.push(document.getElementById('root').textContent)}>
        {props.mode === 'operations' && <OperationsWorkspace functionId={props.functionId} isAdmin={props.isAdmin} />}
        {props.mode === 'activity' && <EncounterActivity functionId={props.functionId} encounterId={props.encounterId} />}
      </Profiler>
    </Theme>
  </AppwriteProvider>
}
createRoot(document.getElementById('root')).render(<StrictMode><Harness /></StrictMode>)
`

function hold(functionId, path) {
  let release, received
  const gate = {
    functionId, path, used: false,
    wait: new Promise(resolve => { release = resolve }),
    received: new Promise(resolve => { received = resolve }),
    release: () => release(), mark: () => received(),
  }
  state.gates.push(gate)
  return gate
}
async function received(gate) {
  let timer
  try { await Promise.race([gate.received, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`request not received: ${gate.path}`)), 6000) })]) }
  finally { clearTimeout(timer) }
}
async function settle(gate) { gate.release(); await delay(150) }
async function mount(props) {
  await page.evaluate(props => { window.operationsCommits = []; window.operationsMount(props) }, props)
}
async function reset(props, reply = defaultReply) {
  state.reply = reply
  await mount({ mode: 'off' })
  await mount(props)
}
const operations = (functionId = 'synthetic-admin', isAdmin = true) => ({ mode: 'operations', functionId, isAdmin })
const activity = (encounterId = 'encounter-A', functionId = 'synthetic-care') => ({ mode: 'activity', functionId, encounterId })
const eventPage = (action, pageNumber = 1, hasNext = false, generatedAt = time) => ({
  events: [{ id: `event-${action}`, action, outcome: 'success', occurredAt: time }],
  generatedAt, page: pageNumber, hasNext,
})
const report = (name, scope = 'facility', generatedAt = time) => ({
  departments: [{ id: `department-${name}`, department: name, waiting: 2, claimed: 3, blocked: 4, completed: 5 }], scope, generatedAt,
})
function defaultReply({ functionId, path }) {
  if (path === '/reports') return { body: report(functionId === 'synthetic-head' ? 'Synthetic laboratory' : 'Synthetic facility department', functionId === 'synthetic-head' ? 'department' : 'facility') }
  if (path.startsWith('/security-audit?page=')) {
    if (functionId !== 'synthetic-admin') return { status: 403, body: { error: 'central_admin_required' } }
    const number = Number(new URL(path, remote).searchParams.get('page'))
    return { body: eventPage(number === 1 ? 'staff_role_changed' : 'staff_deactivated', number, number === 1) }
  }
  if (path.startsWith('/activity/')) {
    const number = Number(new URL(path, remote).searchParams.get('page'))
    return { body: eventPage(path.includes('encounter-B') ? 'lab_handoff_sent' : number === 1 ? 'consultation_detail_viewed' : 'consultation_note_signed', number, number === 1) }
  }
  throw new Error(`No synthetic contract for ${functionId} ${path}`)
}
async function absent(text) { assert.equal(await page.getByText(text, { exact: true }).count(), 0, `must not render ${text}`) }
async function noCommit(text) {
  const commits = await page.evaluate(() => window.operationsCommits)
  assert.ok(commits.length > 0, 'must inspect actual committed renders')
  assert.ok(commits.every(commit => !commit.includes(text)), `stale snapshot flashed in a committed render: ${text}`)
}
const check = async (label, run) => { step = label; await run(); passed++; console.log(`PASS ${label}`) }

try {
  assert.equal(await fetch(origin).then(response => response.ok).catch(() => false), false, 'strict test port already occupied')
  process.env.VITE_APPWRITE_ENDPOINT = remote
  for (const key of ['PROJECT', 'DATABASE', 'SESSION_FUNCTION', 'STAFF_ADMIN_FUNCTION', 'RECEPTION_FUNCTION', 'PATIENT_FUNCTION', 'APPOINTMENTS_FUNCTION', 'INTAKE_FUNCTION', 'AI_FUNCTION', 'OPERATIONS_FUNCTION']) process.env[`VITE_APPWRITE_${key}_ID`] = `synthetic-${key.toLowerCase().replaceAll('_', '-')}`
  server = await createServer({
    server: { host: '127.0.0.1', port: 5193, strictPort: true, hmr: false },
    plugins: [{
      name: 'synthetic-operations-entry',
      resolveId(id) { if (id === '/__operations_harness.tsx') return id },
      load(id) { if (id === '/__operations_harness.tsx') return harness },
    }],
  })
  await server.listen()
  // Playwright's installed browser is the default on every OS; opt-in executable
  // override and common Linux system fallbacks avoid version-pinned local paths.
  const executablePath = [process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find(candidate => candidate && existsSync(candidate))
  assert.ok(executablePath, 'Chromium missing: run npx playwright install chromium or set PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH')
  browser = await chromium.launch({ headless: true, executablePath })
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' })
  await context.routeWebSocket('**/*', socket => {
    // Vite's injected local development client can attempt HMR even with hmr
    // disabled. Close that socket as well; never connect any socket upstream.
    if (new URL(socket.url()).origin !== origin.replace('http:', 'ws:')) state.unexpected.push(`WebSocket ${new URL(socket.url()).origin}`)
    socket.close()
  })
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url())
    if (url.origin === origin) {
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: await server.transformIndexHtml('/', '<!doctype html><html lang="en"><head><title>Synthetic operations acceptance</title></head><body><main id="root"></main><script type="module" src="/__operations_harness.tsx"></script></body></html>') })
      return route.continue()
    }
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST,OPTIONS', 'content-type': 'application/json' }
    const respond = (body, status = 200) => route.fulfill({ status, headers, body: JSON.stringify(body) })
    const match = /^\/v1\/functions\/(synthetic-(?:admin|head|care|other))\/executions$/.exec(url.pathname)
    if (url.origin !== new URL(remote).origin || !match) { state.unexpected.push(`${request.method()} ${url.origin}${url.pathname}`); return route.abort() }
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    if (request.method() !== 'POST') { state.unexpected.push(`unexpected method ${request.method()}`); return route.abort() }
    const input = request.postDataJSON()
    const descriptor = { functionId: match[1], path: input.path || input.xpath, method: String(input.method).toUpperCase() }
    state.requests.push(descriptor)
    if (descriptor.method !== 'GET' || !/^\/(reports|security-audit\?page=\d+|activity\/[^?]+\?page=\d+)$/.test(descriptor.path)) {
      state.unexpected.push(`unexpected Function request ${JSON.stringify(descriptor)}`); return route.abort()
    }
    // Snapshot the response before blocking, so a late success really predates
    // a denial, scope change or more recent successful refresh.
    let reply
    try { reply = state.reply(descriptor) }
    catch (error) { state.unexpected.push(error.message); return route.abort() }
    const gate = state.gates.find(gate => !gate.used && gate.functionId === descriptor.functionId && gate.path === descriptor.path)
    if (gate) { gate.used = true; gate.mark(); await gate.wait }
    if (reply.networkError) return route.abort('failed')
    if (reply.sdkStatus) return respond({ message: 'Synthetic denied request', code: reply.sdkStatus, type: 'user_unauthorized' }, reply.sdkStatus)
    return respond({ $id: 'synthetic-execution', status: 'completed', responseStatusCode: reply.status || 200,
      responseBody: reply.raw ?? JSON.stringify(reply.body), responseHeaders: [] }, 201)
  })
  page = await context.newPage()
  page.setDefaultTimeout(6000)
  await page.clock.install()
  page.on('pageerror', error => state.errors.push(error.message))
  await page.goto(origin, { timeout: 30_000 })
  await page.waitForFunction(() => typeof window.operationsMount === 'function')

  await check('admin aggregates and safe redacted security projection', async () => {
    await reset(operations(), request => {
      const reply = defaultReply(request)
      return { body: { ...reply.body, patientName: 'FORBIDDEN_PATIENT', note: 'FORBIDDEN_NOTE', resultValue: 'FORBIDDEN_RESULT', chartUrl: '/FORBIDDEN_CHART',
        ...(reply.body.events ? { events: reply.body.events.map(event => ({ ...event, actorId: 'FORBIDDEN_ACTOR', resourceId: 'FORBIDDEN_RESOURCE', reason: 'FORBIDDEN_REASON' })) } : {}) } }
    })
    await page.getByText('Synthetic facility department', { exact: true }).waitFor()
    await page.getByRole('heading', { name: 'Redacted security activity', exact: true }).waitFor()
    await page.getByText('staff role changed', { exact: true }).waitFor()
    const row = page.getByRole('row').filter({ hasText: 'Synthetic facility department' })
    assert.deepEqual(await row.getByRole('cell').allTextContents(), ['Synthetic facility department', '2', '3', '4', '5'])
    assert.match(await page.locator('#root').innerText(), /Facility overview · Snapshot/)
    assert.match(await page.locator('#root').innerText(), /Verified .*Redacted metadata only/)
    assert.doesNotMatch(await page.locator('#root').innerText(), /FORBIDDEN_/)
    assert.equal(await page.getByRole('link').count(), 0, 'aggregate rows must not offer chart drill-through')
  })

  await check('department head displays only server-scoped aggregate; no security request', async () => {
    state.reply = defaultReply
    const before = state.requests.length
    const gate = hold('synthetic-head', '/reports')
    await mount(operations('synthetic-head', false)); await received(gate)
    await noCommit('Synthetic facility department')
    await absent('staff role changed')
    await settle(gate)
    await page.getByText('Synthetic laboratory', { exact: true }).waitFor()
    assert.match(await page.locator('#root').innerText(), /Your departments · Snapshot/)
    assert.equal(await page.getByRole('heading', { name: 'Redacted security activity' }).count(), 0)
    assert.deepEqual(state.requests.slice(before), [{ functionId: 'synthetic-head', path: '/reports', method: 'GET' }])
  })

  await check('admin-to-head role change with same Function hides prior facility snapshot synchronously', async () => {
    await reset(operations()); await page.getByText('Synthetic facility department', { exact: true }).waitFor()
    state.reply = request => request.path === '/reports' ? { body: report('Synthetic scoped ward', 'department') } : defaultReply(request)
    const gate = hold('synthetic-admin', '/reports')
    await mount(operations('synthetic-admin', false)); await received(gate)
    await noCommit('Synthetic facility department'); await absent('staff role changed')
    await settle(gate); await page.getByText('Synthetic scoped ward', { exact: true }).waitFor()
  })

  await check('security paging has no stale rows, hasNext boundaries and verification timestamp', async () => {
    await reset(operations()); await page.getByText('staff role changed', { exact: true }).waitFor()
    assert.equal(await button(page, 'Previous page').isDisabled(), true)
    const gate = hold('synthetic-admin', '/security-audit?page=2')
    await page.evaluate(() => { window.operationsCommits = [] })
    await button(page, 'Next page').click(); await received(gate)
    await noCommit('staff role changed')
    await page.getByText('Checking current access and activity…', { exact: true }).waitFor()
    await settle(gate); await page.getByText('staff deactivated', { exact: true }).waitFor()
    await page.getByText('Page 2', { exact: true }).waitFor()
    assert.equal(await button(page, 'Next page').isDisabled(), true)
    assert.equal(await button(page, 'Previous page').isEnabled(), true)
    await button(page, 'Previous page').click(); await page.getByText('Page 1', { exact: true }).waitFor()
    await page.getByText('staff role changed', { exact: true }).waitFor()
  })

  await check('encounter switch resets paging, hides old scope at every commit and encodes IDs', async () => {
    await reset(activity()); await page.getByText('consultation detail viewed', { exact: true }).waitFor()
    await button(page, 'Next page').click(); await page.getByText('consultation note signed', { exact: true }).waitFor()
    const gate = hold('synthetic-care', '/activity/encounter-B?page=1')
    await mount(activity('encounter-B')); await received(gate)
    await noCommit('consultation note signed')
    await settle(gate); await page.getByText('lab handoff sent', { exact: true }).waitFor()
    await page.getByText('Page 1', { exact: true }).waitFor()
    await mount(activity('encounter / C'))
    await page.getByText('consultation detail viewed', { exact: true }).waitFor()
    assert.ok(state.requests.some(request => request.path === '/activity/encounter%20%2F%20C?page=1'))
  })

  await check('Function switch resets activity page and excludes delayed former Function response', async () => {
    await reset(activity()); await page.getByText('consultation detail viewed', { exact: true }).waitFor()
    await button(page, 'Next page').click(); await page.getByText('consultation note signed', { exact: true }).waitFor()
    const old = hold('synthetic-care', '/activity/encounter-A?page=2')
    await button(page, 'Refresh activity').click(); await received(old)
    state.reply = request => request.functionId === 'synthetic-other' ? { body: eventPage('new_function_activity') } : defaultReply(request)
    const current = hold('synthetic-other', '/activity/encounter-A?page=1')
    await mount(activity('encounter-A', 'synthetic-other')); await received(current)
    await noCommit('consultation note signed')
    await settle(current); await page.getByText('new function activity', { exact: true }).waitFor()
    await settle(old); await absent('consultation note signed')
    await page.getByText('Page 1', { exact: true }).waitFor()
  })

  await check('delayed old encounter success cannot replace selected encounter', async () => {
    await reset(activity()); await page.getByText('consultation detail viewed', { exact: true }).waitFor()
    const old = hold('synthetic-care', '/activity/encounter-A?page=1')
    await button(page, 'Refresh activity').click(); await received(old)
    await mount(activity('encounter-B')); await page.getByText('lab handoff sent', { exact: true }).waitFor()
    await settle(old); await absent('consultation detail viewed')
    await page.getByText('lab handoff sent', { exact: true }).waitFor()
  })

  for (const mode of ['Function', 'SDK', 'network', 'malformed']) {
    await check(`${mode} activity failure clears rows/freshness and supports explicit recovery`, async () => {
      await reset(activity()); await page.getByText('consultation detail viewed', { exact: true }).waitFor()
      state.reply = () => mode === 'SDK' ? { sdkStatus: 403 } : mode === 'network' ? { networkError: true } : mode === 'malformed' ? { raw: '{not-json' } : { status: 403, body: { error: 'active_assignment_required' } }
      await button(page, 'Refresh activity').click()
      await page.getByRole('alert').filter({ hasText: errorText }).waitFor()
      await absent('consultation detail viewed')
      assert.doesNotMatch(await page.locator('#root').innerText(), /Verified|Page 1/)
      state.reply = () => ({ body: eventPage('reverified_activity', 1, false, freshTime) })
      await button(page, 'Refresh activity').click(); await page.getByText('reverified activity', { exact: true }).waitFor()
      assert.equal(await page.getByRole('alert').filter({ hasText: errorText }).count(), 0)
      const verified = await page.getByText(/^Verified /).innerText()
      assert.ok(verified.includes(await page.evaluate(time => new Date(time).toLocaleString(), freshTime)))
    })
  }

  for (const event of ['focus', 'online', 'poll']) {
    await check(`${event} refresh: newer denied activity wins over held older success`, async () => {
      await reset(activity()); await page.getByText('consultation detail viewed', { exact: true }).waitFor()
      const old = hold('synthetic-care', '/activity/encounter-A?page=1')
      await button(page, 'Refresh activity').click(); await received(old)
      state.reply = () => ({ status: 403, body: { error: 'active_assignment_required' } })
      if (event === 'poll') await page.clock.fastForward(60_000)
      else await page.evaluate(event => window.dispatchEvent(new Event(event)), event)
      await page.getByRole('alert').filter({ hasText: errorText }).waitFor()
      await settle(old); await absent('consultation detail viewed')
      await page.getByRole('alert').filter({ hasText: errorText }).waitFor()
    })
  }

  await check('newer aggregate denial wins over held success; recovered snapshot has new freshness', async () => {
    await reset(operations('synthetic-head', false)); await page.getByText('Synthetic laboratory', { exact: true }).waitFor()
    const old = hold('synthetic-head', '/reports')
    await button(page, 'Refresh').click(); await received(old)
    state.reply = () => ({ status: 403, body: { error: 'operations_access_required' } })
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await page.getByRole('alert').filter({ hasText: errorText }).waitFor()
    await settle(old); await absent('Synthetic laboratory')
    assert.doesNotMatch(await page.locator('#root').innerText(), /Snapshot/)
    state.reply = () => ({ body: report('Synthetic recovered department', 'department', freshTime) })
    await button(page, 'Refresh').click(); await page.getByText('Synthetic recovered department', { exact: true }).waitFor()
    assert.ok((await page.getByText(/Your departments · Snapshot/).innerText()).includes(await page.evaluate(time => new Date(time).toLocaleString(), freshTime)))
  })

  await check('aggregate Function switch hides old snapshot at commit and rejects its delayed response', async () => {
    await reset(operations('synthetic-head', false)); await page.getByText('Synthetic laboratory', { exact: true }).waitFor()
    const old = hold('synthetic-head', '/reports')
    await button(page, 'Refresh').click(); await received(old)
    state.reply = () => ({ body: report('Synthetic new Function department', 'department') })
    const current = hold('synthetic-other', '/reports')
    await mount(operations('synthetic-other', false)); await received(current)
    await noCommit('Synthetic laboratory')
    await settle(current); await page.getByText('Synthetic new Function department', { exact: true }).waitFor()
    await settle(old); await absent('Synthetic laboratory')
    await page.getByText('Synthetic new Function department', { exact: true }).waitFor()
  })

  await check('new resource hides former scope error immediately while its read is pending', async () => {
    await reset(activity(), () => ({ status: 403, body: { error: 'active_assignment_required' } }))
    await page.getByRole('alert').filter({ hasText: errorText }).waitFor()
    state.reply = defaultReply
    const current = hold('synthetic-care', '/activity/encounter-B?page=1')
    await mount(activity('encounter-B')); await received(current)
    await noCommit(errorText)
    await page.getByText('Checking current access and activity…', { exact: true }).waitFor()
    await settle(current); await page.getByText('lab handoff sent', { exact: true }).waitFor()
  })

  await check('empty scoped results retain verification and bounded pagination without invented activity', async () => {
    await reset(activity(), () => ({ body: { events: [], generatedAt: time, page: 1, hasNext: false } }))
    await page.getByText('Page 1', { exact: true }).waitFor()
    assert.equal(await button(page, 'Previous page').isDisabled(), true)
    assert.equal(await button(page, 'Next page').isDisabled(), true)
    // Astryx Table's empty state has its own alert role; it is not a failed read.
    assert.equal(await page.getByRole('alert').filter({ hasText: errorText }).count(), 0)
    assert.match(await page.locator('#root').innerText(), /Verified .*Redacted metadata only/)
    await reset(operations('synthetic-head', false), () => ({ body: { departments: [], generatedAt: time, scope: 'department' } }))
    await page.getByText(/Your departments · Snapshot/).waitFor()
    assert.equal(await page.getByRole('alert').filter({ hasText: errorText }).count(), 0)
    assert.equal(await page.getByRole('link').count(), 0)
  })

  await check('newer successful refresh beats held older activity error', async () => {
    await reset(activity()); await page.getByText('consultation detail viewed', { exact: true }).waitFor()
    state.reply = () => ({ status: 403, body: { error: 'old_denial' } })
    const old = hold('synthetic-care', '/activity/encounter-A?page=1')
    await button(page, 'Refresh activity').click(); await received(old)
    state.reply = () => ({ body: eventPage('current_verified_activity') })
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await page.getByText('current verified activity', { exact: true }).waitFor()
    await settle(old)
    assert.equal(await page.getByRole('alert').filter({ hasText: errorText }).count(), 0)
    await page.getByText('current verified activity', { exact: true }).waitFor()
  })

  await check('unconfigured Function clears aggregate immediately without a request; empty encounter renders nothing', async () => {
    await reset(operations('synthetic-head', false)); await page.getByText('Synthetic laboratory', { exact: true }).waitFor()
    const before = state.requests.length
    await mount(operations('', false)); await noCommit('Synthetic laboratory')
    await page.getByRole('alert').filter({ hasText: errorText }).waitFor()
    assert.equal(state.requests.length, before)
    await mount(activity(''))
    assert.equal(await page.locator('#root').innerText(), '')
    assert.equal(state.requests.length, before)
  })

  await check('unmount excludes delayed reads and removes refresh subscriptions', async () => {
    await reset(activity()); await page.getByText('consultation detail viewed', { exact: true }).waitFor()
    const old = hold('synthetic-care', '/activity/encounter-A?page=1')
    await button(page, 'Refresh activity').click(); await received(old)
    await mount({ mode: 'off' })
    const before = state.requests.length
    await settle(old)
    await page.evaluate(() => { window.dispatchEvent(new Event('focus')); window.dispatchEvent(new Event('online')) })
    await page.clock.fastForward(60_000)
    assert.equal(state.requests.length, before, 'unmounted component must not refresh')
    assert.equal(await page.locator('#root').innerText(), '')
  })

  assert.deepEqual(state.unexpected, [], 'all remote HTTP/WS must have explicit synthetic contracts')
  assert.deepEqual(state.errors, [], 'no browser runtime errors')
  console.log(JSON.stringify({ passed, unexpectedNetwork: state.unexpected.length, browserErrors: state.errors.length, mode: 'synthetic intercepted component browser; no hosted acceptance' }))
} catch (error) {
  console.error(`FAIL ${step}: ${error.stack || error.message}`)
  process.exitCode = 1
} finally {
  for (const gate of state.gates) gate.release()
  if (browser) await browser.close()
  if (server) await server.close()
}
