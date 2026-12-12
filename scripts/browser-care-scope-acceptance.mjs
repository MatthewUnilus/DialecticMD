// Credential-free synthetic browser contracts; every nonlocal HTTP/WS is intercepted.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chromium } from 'playwright'

const origin = 'http://127.0.0.1:5190'
const remote = 'https://synthetic-care.invalid/v1'
const time = '2026-12-11T10:00:00.000Z'
const selected = process.argv.find(arg => arg.startsWith('--case='))?.slice(7) || 'all'
const roleFilter = process.argv.find(arg => arg.startsWith('--role='))?.slice(7)
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const user = { $id: 'synthetic-user', name: 'Synthetic care reader', email: 'fixture@example.test', status: true, prefs: {}, labels: [] }
const roles = { lab: 'lab_staff', pharmacy: 'pharmacist', ward: 'ward_nurse' }
const titles = { lab: 'Laboratory worklist', pharmacy: 'Pharmacy worklist', ward: 'Ward admissions' }
const state = { role: 'lab', gates: [], requests: [], unexpected: [], errors: [], denied: false, failCommand: false, commitBeforeFailCommand: false, labResults: {}, dischargePreparations: {}, sdkDenied: false, sockets: new Set() }
let server, browser, passed = 0, step = 'setup'
const button = (page, name) => page.getByRole('button', { name, exact: true })
const taskPath = (role, id) => `/${role}/tasks/task-${id}`
const queue = () => ['A', 'B'].map(id => ({ taskId: `task-${id}`, encounterId: `encounter-${id}`, parentEncounterId: `parent-${id}`, patientName: `Synthetic patient ${id}`, urgency: 'Routine', status: 'claimed', placedAt: time, arrivalAt: time, careStage: 'admitted', bedId: '', bedLabel: '', bedState: '' }))
const detail = id => ({ ...queue(state.role).find(row => row.taskId === `task-${id}`), orderId: `order-${id}`, requestText: `Synthetic request ${id}`, clinicalContext: '', blockedReason: '', versions: [] })
function hold(path, method = 'GET') {
  let release, received
  const gate = { path, method, used: false, wait: new Promise(resolve => { release = resolve }), received: new Promise(resolve => { received = resolve }), release: () => release(), mark: () => received() }
  state.gates.push(gate)
  return gate
}
async function settle(gate) { gate.release(); await delay(250) }
async function openWorkspace(page, role) {
  state.role = role; state.denied = false; state.gates = []
  await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 30_000 })
  await page.getByRole('heading', { name: titles[role], exact: true }).waitFor()
  await page.getByRole('row').filter({ hasText: 'Synthetic patient B' }).getByRole('button', { name: 'Open', exact: true }).waitFor()
}
async function openTask(page, id) {
  await page.getByRole('row').filter({ hasText: `Synthetic patient ${id}` }).getByRole('button', { name: 'Open', exact: true }).click()
}
async function visibleDetail(page, id) { await page.getByText(`Synthetic summary ${id}`, { exact: true }).waitFor() }
async function absentDetail(page) {
  assert.equal(await page.getByText(/Synthetic request [AB]/).count(), 0, 'revoked task narrative must stay cleared')
  assert.equal(await page.getByText(/Synthetic summary [AB]/).count(), 0, 'revoked summary must stay cleared')
}
async function signal() {
  for (let i = 0; i < 100 && ![...state.sockets].some(socket => socket.url().startsWith('wss://synthetic-care.invalid/')); i++) await delay(20)
  const sockets = [...state.sockets].filter(socket => socket.url().startsWith('wss://synthetic-care.invalid/'))
  assert.ok(sockets.length, 'synthetic recipient signal socket established')
  for (const socket of sockets) socket.send(JSON.stringify({ type: 'event', data: { channels: ['databases.synthetic-database.tables.user_signals.rows.synthetic-signal'], events: ['synthetic-signal.update'], payload: { revision: 2 }, timestamp: time } }))
}
const check = async (label, run) => { step = label; await run(); passed++; console.log(`PASS ${label}`) }
try {
  assert.equal(await fetch(origin).then(r => r.ok).catch(() => false), false, 'strict test port already occupied')
  const env = { ...process.env, VITE_APPWRITE_ENDPOINT: remote }
  for (const key of ['PROJECT', 'DATABASE', 'SESSION_FUNCTION', 'STAFF_ADMIN_FUNCTION', 'RECEPTION_FUNCTION', 'PATIENT_FUNCTION', 'APPOINTMENTS_FUNCTION', 'INTAKE_FUNCTION', 'AI_FUNCTION', 'OPERATIONS_FUNCTION']) env[`VITE_APPWRITE_${key}_ID`] = `synthetic-${key.toLowerCase().replaceAll('_', '-')}`
  server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '5190', '--strictPort'], { env, stdio: 'ignore', windowsHide: true })
  for (let i = 0; i < 60; i++) { if (await fetch(origin).then(r => r.ok).catch(() => false)) break; await delay(200) }
  assert.ok(await fetch(origin).then(r => r.ok).catch(() => false), 'Vite unavailable')
  browser = await chromium.launch({ headless: true })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1100 }, serviceWorkers: 'block' })
  await context.routeWebSocket('**/*', socket => { state.sockets.add(socket); socket.onClose(() => state.sockets.delete(socket)) })
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url())
    if (url.origin === origin) return route.continue()
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS', 'content-type': 'application/json' }
    const respond = (body, status = 200) => route.fulfill({ status, headers, body: JSON.stringify(body) })
    if (url.origin !== new URL(remote).origin) { state.unexpected.push(url.origin); return route.abort() }
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    if (url.pathname.endsWith('/account')) return respond(user)
    if (!url.pathname.endsWith('/executions')) { state.unexpected.push(url.pathname); return route.abort() }
    const input = request.postDataJSON(), path = (input.path || input.xpath || '/').split('?')[0], method = String(input.method || 'GET').toUpperCase()
    const requestBody = input.body ? JSON.parse(input.body) : null
    state.requests.push({ path, method, body: requestBody })
    if (state.sdkDenied && method === 'POST') return respond({ message: 'Synthetic account access ended', code: 403, type: 'user_unauthorized' }, 403)
    let body = {}, status = 200
    const match = path.match(/^\/(lab|pharmacy|ward)\/tasks\/task-([AB])(.*)$/)
    if (url.pathname.includes('synthetic-session-function')) body = { authorized: true, displayName: user.name, roles: [{ department: 'Synthetic department', role: roles[state.role] }] }
    else if (path === '/signal') body = { signalId: 'synthetic-signal' }
    else if (path === `/${state.role}/queue`) body = { queue: queue(state.role) }
    else if (path === '/ward/beds') body = { beds: [], suitabilityStatus: 'synthetic_unvalidated' }
    else if (match && method === 'GET') {
      if (!match[3]) body = detail(match[2])
      else if (match[3] === '/results') body = { versions: state.labResults[match[2]] ? [state.labResults[match[2]]] : [], canVerify: true }
      else if (match[3] === '/observations') body = { plan: null, observations: [] }
      else if (match[3] === '/discharge-preparation') body = { preparation: state.dischargePreparations[match[2]] || { id: 'synthetic-preparation', revision: 1, status: 'preparing', checklist: {} } }
      else { state.unexpected.push(path); status = 404 }
    } else if (match && method === 'POST') {
      body = { committed: true }
      if (state.commitBeforeFailCommand && match[1] === 'lab' && match[3] === '/results/draft') {
        state.labResults[match[2]] = { id: 'synthetic-result', revision: requestBody.baseRevision + 1, status: 'draft', ...requestBody }
      }
      if (state.commitBeforeFailCommand && match[1] === 'ward' && match[3] === '/discharge-preparation') {
        state.dischargePreparations[match[2]] = { id: 'synthetic-preparation', revision: requestBody.baseRevision + 1, status: 'preparing', checklist: requestBody.checklist }
      }
    } else if (path.startsWith('/consultation-summary/')) {
      const id = path.slice('/consultation-summary/encounter-'.length)
      body = { summary: { id: `summary-${id}`, status: 'draft', revision: 1, summaryText: `Synthetic summary ${id}`, stale: false }, canWrite: false }
    } else if (path.startsWith('/activity/')) body = { events: [], generatedAt: time, page: 1, hasNext: false }
    else if (path === '/alerts') body = { alerts: [] }
    else if (path === '/alert-rules') body = { rules: [] }
    else { state.unexpected.push(path); status = 404; body = { error: 'unexpected_synthetic_route' } }
    if (state.denied && !url.pathname.includes('synthetic-session-function') && path !== '/signal') { status = 403; body = { error: 'active_care_required' } }
    if (method === 'POST' && match && state.failCommand) {
      state.failCommand = false
      state.commitBeforeFailCommand = false
      status = 503; body = { error: 'synthetic_uncertain_commit' }
    }
    // Capture authorization and body before holding: delayed success really predates denial.
    const response = { $id: 'synthetic-execution', status: 'completed', responseStatusCode: status, responseBody: JSON.stringify(body), responseHeaders: [] }
    const gate = state.gates.find(g => !g.used && g.path === path && g.method === method)
    if (gate) { gate.used = true; gate.mark(); await gate.wait }
    await respond(response, 201)
  })
  const page = await context.newPage()
  page.setDefaultTimeout(6000)
  page.on('pageerror', error => state.errors.push(error.message))
  for (const role of Object.keys(roles).filter(role => !roleFilter || role === roleFilter)) {
    if (selected === 'all' || selected === 'command-queue-denial') {
      await openWorkspace(page, role)
      await check(`${role}: current command denial clears the queue scope`, async () => {
        await openTask(page, 'A'); await visibleDetail(page, 'A')
        const suffix = role === 'lab' ? '/results/draft' : role === 'pharmacy' ? '/dispense' : '/discharge-preparation'
        const command = hold(taskPath(role, 'A') + suffix, 'POST')
        if (role === 'lab') await page.getByRole('textbox', { name: 'Result text', exact: true }).fill('Synthetic draft')
        state.denied = true
        await button(page, role === 'lab' ? 'Save lab draft' : role === 'pharmacy' ? 'Accept request' : 'Save checklist').click()
        await command.received
        state.denied = false

        await settle(command)
        await page.getByRole('alert').filter({ hasText: /\S/ }).waitFor()
        await absentDetail(page)
        assert.equal(await button(page, 'Open').count(), 0, 'access loss also clears queue scope')
      })
    }
    if (selected === 'all' || selected === 'pending-lock') {
      await openWorkspace(page, role)
      await check(`${role}: changing selection cannot unlock an in-flight command`, async () => {
        await openTask(page, 'A'); await visibleDetail(page, 'A')
        const suffix = role === 'lab' ? '/results/draft' : role === 'pharmacy' ? '/dispense' : '/discharge-preparation'
        const name = role === 'lab' ? 'Save lab draft' : role === 'pharmacy' ? 'Accept request' : 'Save checklist'
        const gate = hold(taskPath(role, 'A') + suffix, 'POST')
        if (role === 'lab') await page.getByRole('textbox', { name: 'Result text', exact: true }).fill('Synthetic pending draft')
        const before = state.requests.length
        await button(page, name).click(); await gate.received
        await openTask(page, 'B'); await visibleDetail(page, 'B')
        await openTask(page, 'A'); await visibleDetail(page, 'A')
        if (role === 'lab') await page.getByRole('textbox', { name: 'Result text', exact: true }).fill('Synthetic pending draft')
        await button(page, name).click()
        await delay(150)
        assert.equal(state.requests.slice(before).filter(r => r.method === 'POST').length, 1, 'selection changes cannot submit a duplicate pending command')
        await settle(gate)
      })
    }
    if (selected === 'all' || selected === 'retry') {
      await openWorkspace(page, role)
      await check(`${role}: unchanged uncertain command retry retains request ID`, async () => {
        await openTask(page, 'A'); await visibleDetail(page, 'A')
        if (role === 'lab') await page.getByRole('textbox', { name: 'Result text', exact: true }).fill('Synthetic draft')
        const name = role === 'lab' ? 'Save lab draft' : role === 'pharmacy' ? 'Accept request' : 'Save checklist'
        state.failCommand = true
        const before = state.requests.length
        await button(page, name).click()
        await page.getByRole('alert').filter({ hasText: /\S/ }).waitFor()
        await button(page, name).click()
        await visibleDetail(page, 'A')
        const writes = state.requests.slice(before).filter(r => r.method === 'POST')
        assert.equal(writes.length, 2)
        assert.ok(writes[0].body.requestId)
        assert.deepEqual(writes[1], writes[0], 'retry must keep request ID, base revision and exact payload')
      })
    }
    if ((selected === 'all' || selected === 'post-commit-retry') && ['lab', 'ward'].includes(role)) {
      await openWorkspace(page, role)
      await check(`${role}: committed write with lost response replays the original revision`, async () => {
        await openTask(page, 'A'); await visibleDetail(page, 'A')
        if (role === 'lab') await page.getByRole('textbox', { name: 'Result text', exact: true }).fill('Synthetic committed retry')
        const suffix = role === 'lab' ? '/results/draft' : '/discharge-preparation'
        const name = role === 'lab' ? 'Save lab draft' : 'Save checklist'
        const before = state.requests.length
        state.failCommand = true
        state.commitBeforeFailCommand = true
        await button(page, name).click()
        await page.getByRole('alert').filter({ hasText: /\S/ }).waitFor()
        await page.evaluate(() => window.dispatchEvent(new Event('focus')))
        await absentDetail(page)
        await openTask(page, 'A'); await visibleDetail(page, 'A')
        await button(page, name).click()
        await delay(200)
        const writes = state.requests.slice(before).filter(r => r.path === taskPath(role, 'A') + suffix && r.method === 'POST')
        assert.equal(writes.length, 2, 'one committed-but-unconfirmed command and one idempotent retry expected')
        assert.ok(writes[0].body.requestId)
        assert.deepEqual(writes[1], writes[0], 'retry must preserve original request ID, base revision, and payload')
      })
    }
    if (selected === 'all' || selected === 'invalidation-retry') {
      await openWorkspace(page, role)
      await check(`${role}: invalidation preserves uncertain command replay`, async () => {
        await openTask(page, 'A'); await visibleDetail(page, 'A')
        const suffix = role === 'lab' ? '/results/draft' : role === 'pharmacy' ? '/dispense' : '/discharge-preparation'
        const name = role === 'lab' ? 'Save lab draft' : role === 'pharmacy' ? 'Accept request' : 'Save checklist'
        const gate = hold(taskPath(role, 'A') + suffix, 'POST')
        if (role === 'lab') await page.getByRole('textbox', { name: 'Result text', exact: true }).fill('Synthetic retry draft')
        state.failCommand = true
        const before = state.requests.length
        await button(page, name).click(); await gate.received
        await page.evaluate(() => window.dispatchEvent(new Event('focus')))
        await settle(gate)
        await absentDetail(page)
        await openTask(page, 'A'); await visibleDetail(page, 'A')
        if (role === 'lab') await page.getByRole('textbox', { name: 'Result text', exact: true }).fill('Synthetic retry draft')
        await button(page, name).click()
        await delay(150)
        const writes = state.requests.slice(before).filter(r => r.path === taskPath(role, 'A') + suffix && r.method === 'POST')
        assert.equal(writes.length, 2, 'one uncertain command and one exact replay expected')
        assert.ok(writes[0].body.requestId)
        assert.deepEqual(writes[1], writes[0], 'focus invalidation must preserve request ID and exact payload')
      })
    }
    if (selected === 'all' || selected === 'invalidation-unmount-retry') {
      await openWorkspace(page, role)
      await check(`${role}: unmount preserves uncertain command replay`, async () => {
        await openTask(page, 'A'); await visibleDetail(page, 'A')
        const suffix = role === 'lab' ? '/results/draft' : role === 'pharmacy' ? '/dispense' : '/discharge-preparation'
        const name = role === 'lab' ? 'Save lab draft' : role === 'pharmacy' ? 'Accept request' : 'Save checklist'
        const nav = role === 'lab' ? 'Laboratory' : role === 'pharmacy' ? 'Pharmacy' : 'Ward admissions'
        const gate = hold(taskPath(role, 'A') + suffix, 'POST')
        if (role === 'lab') await page.getByRole('textbox', { name: 'Result text', exact: true }).fill('Synthetic unmount retry draft')
        state.failCommand = true
        const before = state.requests.length
        await button(page, name).click(); await gate.received
        await page.getByText('Operational alerts', { exact: true }).click()
        await page.locator('#workspace-alerts').waitFor()
        await settle(gate)
        await page.getByText(nav, { exact: true }).click()
        await page.getByRole('heading', { name: titles[role], exact: true }).waitFor()
        await openTask(page, 'A'); await visibleDetail(page, 'A')
        if (role === 'lab') await page.getByRole('textbox', { name: 'Result text', exact: true }).fill('Synthetic unmount retry draft')
        await button(page, name).click()
        await delay(150)
        const writes = state.requests.slice(before).filter(r => r.path === taskPath(role, 'A') + suffix && r.method === 'POST')
        assert.equal(writes.length, 2, 'one uncertain command and one exact replay expected')
        assert.ok(writes[0].body.requestId)
        assert.deepEqual(writes[1], writes[0], 'unmount must preserve request ID and exact payload')
      })
    }
    if (selected === 'all' || selected === 'readonly') {
      await openWorkspace(page, role)
      await check(`${role}: summary is read-only and bound to exact selected encounter`, async () => {
        const before = state.requests.length
        await openTask(page, 'A'); await visibleDetail(page, 'A')
        await page.getByText('Draft · clinician review required · v1', { exact: true }).waitFor()
        await openTask(page, 'B'); await visibleDetail(page, 'B')
        const requests = state.requests.slice(before).filter(r => r.path.startsWith('/consultation-summary/'))
        assert.deepEqual([...new Set(requests.map(r => r.path))].sort(), ['/consultation-summary/encounter-A', '/consultation-summary/encounter-B'])
        assert.ok(requests.every(r => r.method === 'GET'))
        for (const name of ['Request AI draft', 'Save summary edit', 'Sign and release summary']) assert.equal(await button(page, name).count(), 0)
        assert.equal(await page.getByRole('textbox', { name: 'Patient-facing summary' }).count(), 0)
        assert.equal(await page.getByText('Synthetic summary A', { exact: true }).count(), 0)
      })
    }
    for (const action of ['refresh', 'unmount']) {
      if (selected !== 'all' && selected !== `command-${action}`) continue
      await openWorkspace(page, role)
      await check(`${role}: ${action} invalidates held successful command`, async () => {
        await openTask(page, 'A'); await visibleDetail(page, 'A')
        const suffix = role === 'lab' ? '/results/draft' : role === 'pharmacy' ? '/dispense' : '/discharge-preparation'
        const gate = hold(taskPath(role, 'A') + suffix, 'POST')
        if (role === 'lab') await page.getByRole('textbox', { name: 'Result text', exact: true }).fill('Synthetic draft')
        await button(page, role === 'lab' ? 'Save lab draft' : role === 'pharmacy' ? 'Accept request' : 'Save checklist').click()
        await gate.received
        if (action === 'refresh') {
          state.denied = true
          await button(page, 'Refresh').click()
          await page.getByRole('alert').filter({ hasText: /\S/ }).waitFor()
        } else {
          await page.getByText('Operational alerts', { exact: true }).click()
          await page.locator('#workspace-alerts').waitFor()
        }
        const before = state.requests.length
        await settle(gate)
        await absentDetail(page)
        assert.equal(state.requests.slice(before).filter(r => r.path.startsWith(taskPath(role, 'A'))).length, 0, 'old command must not restart a task read')
      })
    }
    if (selected === 'all' || selected === 'focus') {
      for (const event of ['focus', 'online']) {
        await openWorkspace(page, role)
        await check(`${role}: ${event} invalidates pending task detail`, async () => {
          const gate = hold(taskPath(role, 'A') + (role === 'lab' ? '/results' : role === 'ward' ? '/discharge-preparation' : ''))
          await openTask(page, 'A'); await gate.received
          state.denied = true
          await page.evaluate(event => window.dispatchEvent(new Event(event)), event)
          await settle(gate)
          await absentDetail(page)
        })
      }
    }
    if (selected === 'all' || selected === 'command-denied') {
      for (const sdkDenied of [false, true]) {
        await openWorkspace(page, role)
        await check(`${role}: ${sdkDenied ? 'SDK' : 'Function'} denied task command clears narrative and summary`, async () => {
        await openTask(page, 'A'); await visibleDetail(page, 'A')
        if (role === 'lab') await page.getByRole('textbox', { name: 'Result text', exact: true }).fill('Synthetic draft')
        state.denied = !sdkDenied; state.sdkDenied = sdkDenied
        await button(page, role === 'lab' ? 'Save lab draft' : role === 'pharmacy' ? 'Accept request' : 'Save checklist').click()
        await page.getByRole('alert').filter({ hasText: /\S/ }).waitFor()
        await absentDetail(page)
        })
        state.sdkDenied = false
      }
    }
    if ((selected === 'all' || selected === 'ward-sdk-denial-recovery') && role === 'ward') {
      await openWorkspace(page, role)
      await check('ward: SDK 403 clears the denied checklist retry snapshot', async () => {
        await openTask(page, 'A'); await visibleDetail(page, 'A')
        state.sdkDenied = true
        await button(page, 'Save checklist').click()
        await page.getByRole('alert').filter({ hasText: /\S/ }).waitFor()
        await absentDetail(page)
        assert.equal(await button(page, 'Open').count(), 0, 'SDK denial must clear the ward queue')
        state.sdkDenied = false
        await page.evaluate(() => window.dispatchEvent(new Event('focus')))
        await page.locator('tr').filter({ hasText: 'Synthetic patient A' }).getByRole('button', { name: 'Open', exact: true }).waitFor()
        await openTask(page, 'A'); await visibleDetail(page, 'A')
        await page.getByRole('checkbox', { name: 'Identity verified', exact: true }).check()
        const beforeRetry = state.requests.filter(r => r.path === `${taskPath(role, 'A')}/discharge-preparation` && r.method === 'POST').length
        await button(page, 'Save checklist').click()
        await delay(200)
        const writes = state.requests.filter(r => r.path === `${taskPath(role, 'A')}/discharge-preparation` && r.method === 'POST')
        assert.equal(writes.length, beforeRetry + 1, 'a fresh checklist command should be sent after definitive denial')
      })
      state.sdkDenied = false
    }
    if (selected === 'all' || selected === 'command') {
      await openWorkspace(page, role)
      await check(`${role}: held task A command cannot replace or clear selected B`, async () => {
        await openTask(page, 'A'); await visibleDetail(page, 'A')
        const suffix = role === 'lab' ? '/results/draft' : role === 'pharmacy' ? '/dispense' : '/release'
        const gate = hold(taskPath(role, 'A') + suffix, 'POST')
        if (role === 'lab') await page.getByRole('textbox', { name: 'Result text', exact: true }).fill('Synthetic draft')
        await button(page, role === 'lab' ? 'Save lab draft' : role === 'pharmacy' ? 'Accept request' : 'Release claim').click()
        await gate.received
        await openTask(page, 'B'); await visibleDetail(page, 'B')
        await settle(gate)
        assert.equal(await page.getByText('Synthetic summary A', { exact: true }).count(), 0)
        assert.equal(await page.getByText('Synthetic summary B', { exact: true }).count(), 1, 'command belongs only to originating selection')
      })
    }
    if (selected === 'all' || selected === 'unmount') {
      await openWorkspace(page, role)
      await check(`${role}: unmount invalidates held reads before chained requests`, async () => {
        const gate = hold(taskPath(role, 'A'))
        await openTask(page, 'A'); await gate.received
        await page.getByText('Operational alerts', { exact: true }).click()
        await page.locator('#workspace-alerts').waitFor()
        const before = state.requests.length
        await settle(gate)
        assert.equal(state.requests.slice(before).filter(r => r.path.startsWith(taskPath(role, 'A')) || r.path === '/consultation-summary/encounter-A').length, 0, 'unmounted read must not continue its chain')
        await absentDetail(page)
      })
    }
    if (selected === 'all' || selected === 'queue-race') {
      await openWorkspace(page, role)
      await check(`${role}: newer denied queue beats held older successful queue`, async () => {
        const gate = hold(`/${role}/queue`)
        await button(page, 'Refresh').click(); await gate.received
        state.denied = true
        await signal()
        await page.getByRole('alert').filter({ hasText: /\S/ }).waitFor()
        await settle(gate)
        assert.equal(await button(page, 'Open').count(), 0, 'old queue cannot restore revoked worklist')
        await absentDetail(page)
      })
    }
    if (selected === 'all' || selected === 'denial') {
      await openWorkspace(page, role)
      await check(`${role}: queue denial beats held authorized task detail`, async () => {
        const gate = hold(taskPath(role, 'A') + (role === 'lab' ? '/results' : role === 'ward' ? '/discharge-preparation' : ''))
        await openTask(page, 'A'); await gate.received
        state.denied = true
        await button(page, 'Refresh').click()
        await page.getByRole('alert').filter({ hasText: /\S/ }).waitFor()
        await settle(gate)
        await absentDetail(page)
        assert.equal(await button(page, 'Open').count(), 0)
      })
    }
    if (selected === 'all' || selected === 'selection') {
      await openWorkspace(page, role)
      await check(`${role}: task B selection beats held task A detail`, async () => {
        const gate = hold(taskPath(role, 'A'))
        await openTask(page, 'A'); await gate.received
        await openTask(page, 'B'); await visibleDetail(page, 'B')
        await settle(gate)
        assert.equal(await page.getByText('Synthetic summary A', { exact: true }).count(), 0, 'older A must not overwrite selected B')
        assert.equal(await page.getByText('Synthetic summary B', { exact: true }).count(), 1)
      })
    }
  }
  assert.deepEqual(state.unexpected, [], 'all nonlocal routes must have explicit synthetic responses')
  assert.deepEqual(state.errors, [], 'no browser runtime errors')
  assert.ok(passed > 0, 'no matching browser checks selected')
  console.log(JSON.stringify({ passed, unexpectedNetwork: state.unexpected.length, browserErrors: state.errors.length, mode: 'synthetic intercepted browser; no hosted acceptance' }))
} catch (error) { console.error(`FAIL ${step}: ${error.message}`); process.exitCode = 1 }
finally {
  for (const gate of state.gates) gate.release()
  if (browser) await browser.close()
  if (server) { server.kill(); await Promise.race([new Promise(resolve => server.once('exit', resolve)), delay(5000)]); if (server.exitCode === null && server.signalCode === null) server.kill('SIGKILL') }
}
