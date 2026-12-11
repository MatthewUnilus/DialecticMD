// Synthetic browser contracts only: no credentials, hosted calls or provider use.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chromium } from 'playwright'

const origin = 'http://127.0.0.1:5186'
const remote = 'https://synthetic-appwrite.invalid/v1'
const time = '2026-12-09T10:00:00.000Z'
const selectedCase = process.argv.find(arg => arg.startsWith('--case='))?.split('=')[1] || 'all'
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const user = { $id: 'synthetic-user', name: 'Synthetic doctor', email: 'fixture@example.test', status: true, prefs: {}, labels: [] }
const claim = { encounterId: 'synthetic-encounter', taskId: 'synthetic-task', label: 'Synthetic encounter', patientName: 'Synthetic patient', urgency: 'Routine', claimedAt: time, noteStatus: 'signed' }
const note = revision => ({ id: `synthetic-note-${revision}`, revision, status: 'signed', complaint: `Synthetic complaint ${revision}`, findings: `Synthetic findings ${revision}`, assessment: `Synthetic assessment ${revision}`, plan: `Synthetic plan ${revision}`, recordedAt: time, baseRecordedAt: time, signedBy: user.$id, signedAt: time, amendmentReason: '' })
const draft = (revision = 1, sourceRevision = 1) => ({ id: `synthetic-summary-${revision}`, status: 'draft', revision, summaryText: `Synthetic approved draft ${revision}`, noteVersionId: note(sourceRevision).id, noteRevision: sourceRevision, stale: false })
let server, browser, step = 'setup', passed = 0
const state = { role: 'doctor', note: note(1), summary: draft(), denied: false, publications: [], reads: 0, posts: [], sockets: new Set(), unexpected: [] }
const check = async (label, run) => { step = label; await run(); passed++; console.log(`PASS ${label}`) }
const button = (page, name) => page.getByRole('button', { name, exact: true })
async function openDoctor(page) {
  state.role = 'doctor'; state.note = note(1); state.summary = draft(); state.denied = false
  await page.goto(origin)
  await button(page, 'Open').click()
  await page.getByText('Draft · clinician review required · v1', { exact: true }).waitFor()
  await button(page, 'Refresh summary').waitFor()
  await page.waitForFunction(() => ![...document.querySelectorAll('button')].find(b => b.textContent === 'Refresh summary')?.disabled)
}
try {
  assert.equal(await fetch(origin).then(r => r.ok).catch(() => false), false, 'test port already occupied')
  const env = { ...process.env, VITE_APPWRITE_ENDPOINT: remote }
  for (const key of ['PROJECT', 'DATABASE', 'SESSION_FUNCTION', 'STAFF_ADMIN_FUNCTION', 'RECEPTION_FUNCTION', 'PATIENT_FUNCTION', 'APPOINTMENTS_FUNCTION', 'INTAKE_FUNCTION', 'AI_FUNCTION', 'OPERATIONS_FUNCTION']) env[`VITE_APPWRITE_${key}_ID`] = `synthetic-${key.toLowerCase().replaceAll('_', '-')}`
  server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '5186', '--strictPort'], { env, stdio: 'ignore', windowsHide: true })
  for (let i = 0; i < 60; i++) { if (await fetch(origin).then(r => r.ok).catch(() => false)) break; await delay(200) }
  assert.ok(await fetch(origin).then(r => r.ok).catch(() => false), 'Vite unavailable')
  browser = await chromium.launch({ headless: true })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, serviceWorkers: 'block' })
  // Never connect intercepted sockets to their real upstream (including Vite HMR).
  await context.routeWebSocket('**/*', socket => {
    state.sockets.add(socket)
    socket.onClose(() => state.sockets.delete(socket))
  })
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
    let body = {}, status = 200
    if (url.pathname.includes('synthetic-session-function')) body = { authorized: state.role === 'doctor', displayName: user.name, roles: state.role === 'doctor' ? [{ department: 'Consultation', role: 'doctor' }] : [] }
    else if (path === '/doctor/queue') body = { queue: [] }
    else if (path === '/consultation/claims') body = { claims: [claim] }
    else if (path === '/signal') body = { signalId: 'synthetic-signal' }
    else if (path === '/consultation/synthetic-encounter') body = { ...claim, patientId: 'synthetic-patient', arrivalType: 'walk_in', arrivalAt: time, careStage: 'consultation_signed', status: 'in_consultation', triage: null, submittedComplaint: '', note: state.note, noteHistory: [], relevantHistory: [] }
    else if (path.endsWith('/orders')) body = { orders: [] }
    else if (path.endsWith('/lab-results')) body = { versions: [] }
    else if (path.startsWith('/discharge-preparation/')) { status = 404; body = { error: 'discharge_preparation_not_available' } }
    else if (path.startsWith('/consultation-summary/')) {
      if (method === 'GET') state.reads++
      if (state.denied) { status = 403; body = { error: 'active_care_required' } }
      else {
        if (method === 'POST') {
          const payload = JSON.parse(input.body); state.posts.push({ path, ...payload })
          if (path.endsWith('/request')) state.summary = draft(state.summary.revision + 1, state.note.revision)
          if (path.endsWith('/edit')) state.summary = { ...state.summary, id: 'synthetic-edit', revision: state.summary.revision + 1, summaryText: payload.summaryText }
          if (path.endsWith('/sign')) state.summary = { ...state.summary, status: 'signed' }
        }
        body = { summary: state.summary, canWrite: true, sourceReady: true, providerConfigured: true }
      }
    }
    else if (path === '/me') body = { userId: user.$id, email: user.email, name: 'Synthetic patient', link: { patientId: 'synthetic-patient', displayName: 'Synthetic patient', verifiedAt: time } }
    else if (path === '/submissions') body = { submissions: [] }
    else if (path === '/publications') body = { publications: state.publications }
    else if (path === '/progress') body = { stageLabel: 'Synthetic care stage', estimate: null, estimateStatus: 'unavailable', lastUpdatedAt: time, hasActiveEncounter: true }
    else if (path === '/mine') body = { appointments: [], notifications: [] }
    else if (path === '/appointments') body = { appointments: [] }
    else if (path === '/notifications') body = { notifications: [] }
    else if (path.startsWith('/activity/')) body = { events: [] }
    else { state.unexpected.push(path); status = 404; body = { error: 'unexpected_synthetic_route' } }
    const response = { $id: 'synthetic-execution', status: 'completed', responseStatusCode: status, responseBody: JSON.stringify(body), responseHeaders: [] }
    if (method === 'POST' && path.startsWith('/consultation-summary/') && state.commandGate) await state.commandGate
    if (method === 'GET' && path.startsWith('/consultation-summary/') && state.summaryGate) await state.summaryGate
    return respond(response, 201)
  })
  const page = await context.newPage()
  page.setDefaultTimeout(7000)
  page.on('pageerror', error => console.error('BROWSER ERROR', error.message))
  if (selectedCase === 'all' || selectedCase === 'online') {
    await openDoctor(page)
    await check('online refresh invalidates approval and replaces the saved revision', async () => {
      await page.getByRole('checkbox').check()
      assert.ok(await button(page, 'Sign and release summary').isEnabled())
      state.summary = draft(2)
      await page.evaluate(() => window.dispatchEvent(new Event('online')))
      await page.getByText('Draft · clinician review required · v2', { exact: true }).waitFor()
      assert.equal(await page.getByRole('checkbox').isChecked(), false)
      assert.ok(await button(page, 'Sign and release summary').isDisabled())
    })
  }
  if (selectedCase === 'all' || selectedCase === 'source') {
    await openDoctor(page)
    await check('refresh reviews the exact current source without discarding the note editor', async () => {
      await page.locator('textarea').nth(3).fill('Unsaved clinician note editor')
      state.note = note(2); state.summary = draft(2, 2)
      await button(page, 'Refresh summary').click()
      await page.getByText('Draft · clinician review required · v2', { exact: true }).waitFor()
      await page.getByText('Review source consultation note · v2', { exact: true }).waitFor()
      for (const field of ['complaint', 'findings', 'assessment', 'plan']) await page.getByText(`${field[0].toUpperCase() + field.slice(1)}: ${state.note[field]}`, { exact: true }).waitFor()
      assert.equal(await page.locator('textarea').nth(3).inputValue(), 'Unsaved clinician note editor')
      await page.getByRole('checkbox').check()
      assert.ok(await button(page, 'Sign and release summary').isEnabled())
      await button(page, 'Sign and release summary').click()
      await page.getByText('Signed and released · v2', { exact: true }).waitFor()
      assert.equal(state.posts.at(-1).baseRevision, 2)
      assert.equal(state.posts.at(-1).reviewed, true)
    })
  }
  if (selectedCase === 'all' || selectedCase === 'poll') {
    await page.clock.install()
    await openDoctor(page)
    await check('bounded polling refreshes summary and invalidates approval', async () => {
      await page.getByRole('checkbox').check()
      const before = state.reads
      state.summary = draft(3)
      await page.clock.fastForward(60_000)
      await page.getByText('Draft · clinician review required · v3', { exact: true }).waitFor()
      assert.ok(state.reads > before)
      assert.ok(state.reads - before <= 2, 'polling must be bounded')
      assert.equal(await page.getByRole('checkbox').isChecked(), false)
      assert.ok(await button(page, 'Sign and release summary').isDisabled())
    })
    await page.clock.resume()
  }
  if (selectedCase === 'all' || selectedCase === 'edit') {
    await openDoctor(page)
    await check('unchanged refresh preserves unsaved summary edits but resets approval', async () => {
      const text = page.getByRole('textbox', { name: 'Patient-facing summary' })
      await page.getByRole('checkbox').check()
      await text.fill('Synthetic local edit')
      assert.equal(await page.getByRole('checkbox').isChecked(), false)
      await button(page, 'Refresh summary').click()
      await button(page, 'Refresh summary').waitFor({ state: 'visible' })
      await page.waitForFunction(() => ![...document.querySelectorAll('button')].find(b => b.textContent === 'Refresh summary')?.disabled)
      assert.equal(await text.inputValue(), 'Synthetic local edit')
      assert.ok(await button(page, 'Sign and release summary').isDisabled())
      await button(page, 'Save summary edit').click()
      await page.getByText('Draft · clinician review required · v2', { exact: true }).waitFor()
      assert.equal(await page.getByRole('checkbox').isChecked(), false)
      assert.ok(await button(page, 'Sign and release summary').isDisabled())
      assert.equal(state.posts.at(-1).baseRevision, 1)
      assert.equal(state.posts.at(-1).summaryText, 'Synthetic local edit')
    })
  }
  if (selectedCase === 'all' || selectedCase === 'pending') {
    await openDoctor(page)
    await check('background refresh cannot cancel or unlock a pending summary command', async () => {
      let release
      state.commandGate = new Promise(resolve => { release = resolve })
      const before = state.posts.length
      await page.getByRole('textbox', { name: 'Patient-facing summary' }).fill('Synthetic pending edit')
      await button(page, 'Save summary edit').click()
      for (let i = 0; i < 100 && state.posts.length === before; i++) await delay(20)
      assert.equal(state.posts.length, before + 1)
      const reads = state.reads
      await page.evaluate(() => window.dispatchEvent(new Event('online')))
      for (let i = 0; i < 100 && state.reads === reads; i++) await delay(20)
      await delay(150)
      assert.ok(await button(page, 'Request AI draft').isDisabled(), 'refresh must not unlock while command is pending')
      release(); state.commandGate = null
      await page.getByText('Draft · clinician review required · v2', { exact: true }).waitFor()
      await page.waitForFunction(() => ![...document.querySelectorAll('button')].find(b => b.textContent === 'Request AI draft')?.disabled)
      assert.equal(await page.getByRole('textbox', { name: 'Patient-facing summary' }).inputValue(), 'Synthetic pending edit')
    })
  }
  if (selectedCase === 'all' || selectedCase === 'regenerate') {
    await openDoctor(page)
    await check('pre-commit background read of an already stale draft cannot cancel regeneration', async () => {
      state.note = note(2)
      state.summary = { ...draft(), stale: true }
      await button(page, 'Refresh summary').click()
      await page.getByText('Review source consultation note · v2', { exact: true }).waitFor()
      await page.waitForFunction(() => ![...document.querySelectorAll('button')].find(b => b.textContent === 'Request AI draft')?.disabled)
      assert.ok(await button(page, 'Save summary edit').isDisabled())
      assert.ok(await button(page, 'Sign and release summary').isDisabled())
      const oldSummary = state.summary
      let release
      state.commandGate = new Promise(resolve => { release = resolve })
      const posts = state.posts.length
      await button(page, 'Request AI draft').click()
      for (let i = 0; i < 100 && state.posts.length === posts; i++) await delay(20)
      assert.equal(state.posts.length, posts + 1)
      assert.ok(state.posts.at(-1).path.endsWith('/request'))
      // The POST response contains the regenerated draft, but a background read
      // still sees the old stale draft before that command commits.
      state.summary = oldSummary
      const read = page.waitForResponse(response => {
        const input = response.request().postDataJSON()
        return (input?.path || input?.xpath || '').split('?')[0] === '/consultation-summary/synthetic-encounter' && input.method === 'GET'
      })
      await page.evaluate(() => window.dispatchEvent(new Event('online')))
      await read
      await delay(150)
      assert.ok(await button(page, 'Request AI draft').isDisabled(), 'regeneration remains locked during background read')
      assert.equal(state.posts.length, posts + 1, 'background read must not submit another command')
      release(); state.commandGate = null
      await page.getByText('Draft · clinician review required · v2', { exact: true }).waitFor()
      await page.getByText('Source consultation note v2', { exact: true }).waitFor()
      assert.equal(await page.getByRole('textbox', { name: 'Patient-facing summary' }).inputValue(), 'Synthetic approved draft 2')
      assert.equal(await page.getByRole('checkbox').isChecked(), false)
      assert.ok(await button(page, 'Sign and release summary').isDisabled())
      assert.equal(await page.getByText('The summary is unavailable. Manual consultation notes remain available.', { exact: true }).count(), 0)
    })
  }
  if (selectedCase === 'all' || selectedCase === 'stale') {
    await openDoctor(page)
    await check('stale source clears summary text and disables signing', async () => {
      await page.getByRole('checkbox').check()
      state.summary = { ...state.summary, stale: true }
      state.note = note(2)
      await button(page, 'Refresh summary').click()
      await page.getByText('Source consultation note v1 · Source changed; draft is stale.', { exact: true }).waitFor()
      const text = page.getByRole('textbox', { name: 'Patient-facing summary' })
      assert.equal(await text.inputValue(), '')
      assert.ok(await text.isDisabled())
      assert.ok(await page.getByRole('checkbox').isDisabled())
      assert.ok(await button(page, 'Sign and release summary').isDisabled())
    })
  }
  if (selectedCase === 'all' || selectedCase === 'patient') {
    state.role = 'patient'; state.publications = []
    await page.goto(origin)
    await page.getByText('No released instructions yet.', { exact: true }).waitFor()
    await page.getByText('Synthetic care stage', { exact: true }).waitFor()
    await check('recipient signal refreshes released patient publications without remount loops', async () => {
      await page.locator('textarea').first().fill('Unsaved patient submission')
      assert.equal(await page.getByText('Synthetic approved draft 1', { exact: true }).count(), 0)
      state.publications = [{ id: 'synthetic-publication', encounterId: claim.encounterId, kind: 'consultation_summary', title: 'Signed consultation summary', releasedContent: 'Synthetic released text only', publishedAt: time }]
      for (let i = 0; i < 100 && ![...state.sockets].some(socket => socket.url().startsWith('wss://synthetic-appwrite.invalid/')); i++) await delay(20)
      const sockets = [...state.sockets].filter(socket => socket.url().startsWith('wss://synthetic-appwrite.invalid/'))
      assert.ok(sockets.length, 'synthetic recipient socket established')
      for (const socket of sockets) socket.send(JSON.stringify({ type: 'event', data: { channels: ['databases.synthetic-database.tables.user_signals.rows.synthetic-signal'], events: ['synthetic-signal.update'], payload: { revision: 2 }, timestamp: time } }))
      await page.getByText('Synthetic released text only', { exact: true }).waitFor()
      assert.equal(await page.locator('textarea').first().inputValue(), 'Unsaved patient submission')
      assert.equal(await page.getByRole('textbox', { name: 'Patient-facing summary' }).count(), 0)
      await delay(250)
      assert.equal(await page.getByText('Synthetic released text only', { exact: true }).count(), 1)
    })
  }
  if (selectedCase === 'all' || selectedCase === 'denied') {
    await openDoctor(page)
    await check('denied command clears both summary and review source', async () => {
      await page.getByRole('checkbox').check()
      state.denied = true
      await button(page, 'Sign and release summary').click()
      await page.getByText('Summary action could not be confirmed. Refresh before retrying. No unsigned text is released.', { exact: true }).waitFor()
      assert.equal(await page.getByRole('textbox', { name: 'Patient-facing summary' }).count(), 0)
      assert.equal(await page.getByText('Review source consultation note · v1', { exact: true }).count(), 0)
      assert.equal(await button(page, 'Sign and release summary').count(), 0)
      assert.ok(await button(page, 'Request AI draft').isDisabled())
    })
  }
  if (selectedCase === 'all' || selectedCase === 'read-race') {
    await openDoctor(page)
    await check('delayed pre-commit refresh cannot replace a completed command revision', async () => {
      let releaseCommand, releaseRead
      state.commandGate = new Promise(resolve => { releaseCommand = resolve })
      const posts = state.posts.length
      await page.getByRole('textbox', { name: 'Patient-facing summary' }).fill('Synthetic new committed revision')
      await button(page, 'Save summary edit').click()
      for (let i = 0; i < 100 && state.posts.length === posts; i++) await delay(20)
      assert.equal(state.posts.length, posts + 1)
      // Hold a read of the old committed state while the write is in flight.
      state.summary = draft(1)
      state.summaryGate = new Promise(resolve => { releaseRead = resolve })
      const reads = state.reads
      await page.evaluate(() => window.dispatchEvent(new Event('online')))
      for (let i = 0; i < 100 && state.reads === reads; i++) await delay(20)
      assert.ok(state.reads > reads)
      releaseCommand(); state.commandGate = null
      await page.getByText('Draft · clinician review required · v2', { exact: true }).waitFor()
      releaseRead(); state.summaryGate = null
      await page.waitForFunction(() => ![...document.querySelectorAll('button')].find(b => b.textContent === 'Refresh summary')?.disabled)
      assert.equal(await page.getByRole('textbox', { name: 'Patient-facing summary' }).inputValue(), 'Synthetic new committed revision')
    })
  }
  if (selectedCase === 'all' || selectedCase === 'access-race') {
    await openDoctor(page)
    await check('access denial dominates delayed successful sign response', async () => {
      let release
      state.commandGate = new Promise(resolve => { release = resolve })
      const posts = state.posts.length
      await page.getByRole('checkbox').check()
      await button(page, 'Sign and release summary').click()
      for (let i = 0; i < 100 && state.posts.length === posts; i++) await delay(20)
      assert.equal(state.posts.length, posts + 1)
      state.denied = true
      await page.evaluate(() => window.dispatchEvent(new Event('online')))
      await page.getByText('The summary is unavailable. Manual consultation notes remain available.', { exact: true }).waitFor()
      release(); state.commandGate = null
      await page.waitForFunction(() => ![...document.querySelectorAll('button')].find(b => b.textContent === 'Refresh summary')?.disabled)
      assert.equal(await page.getByRole('textbox', { name: 'Patient-facing summary' }).count(), 0)
      assert.equal(await page.getByText('Signed and released · v1', { exact: true }).count(), 0)
      assert.equal(await page.getByText('Review source consultation note · v1', { exact: true }).count(), 0)
      assert.ok(await button(page, 'Request AI draft').isDisabled())
    })
  }
  assert.deepEqual(state.unexpected, [], 'all nonlocal routes must be explicit synthetic responses')
  console.log(JSON.stringify({ passed, unexpectedNetwork: state.unexpected.length, mode: 'synthetic intercepted browser; no hosted acceptance' }))
} catch (error) {
  console.error(`FAIL ${step}: ${error.message}`)
  process.exitCode = 1
} finally {
  if (browser) await browser.close()
  if (server) {
    server.kill()
    await Promise.race([new Promise(resolve => server.once('exit', resolve)), delay(5000)])
    if (server.exitCode === null && server.signalCode === null) server.kill('SIGKILL')
  }
}
