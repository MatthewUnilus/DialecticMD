import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'

const base = 'http://localhost:5174'
const creds = JSON.parse(readFileSync('hosted-access-c9cf2fce50.local', 'utf8'))
const cache = join(process.env.LOCALAPPDATA, 'npm-cache', '_npx')
const candidates = readdirSync(cache).map((id) => join(cache, id, 'node_modules', 'playwright-core', 'package.json')).filter(existsSync)
if (!candidates.length) throw new Error('Cached browser driver missing')
const { chromium } = createRequire(import.meta.url)(join(candidates[0], '..'))
const executablePath = join(process.env.LOCALAPPDATA, 'ms-playwright', 'chromium-1255', 'chrome-win64', 'chrome.exe')
let server, browser, passed = 0, failed = 0, blocked = 0
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const report = (check, result) => {
  console.log(JSON.stringify({ check, result }))
  if (result === 'PASS') passed++
  else if (result === 'FAIL') failed++
  else blocked++
}
async function verify(label, callback) {
  try { report(label, await callback() === false ? 'FAIL' : 'PASS') }
  catch { report(label, 'FAIL') }
}
async function visible(locator) { await locator.waitFor({ state: 'visible', timeout: 20000 }); return true }
async function login(page, label) {
  const fixture = creds.find((entry) => entry.label === label)
  await page.goto(base)
  await page.locator('input[type=email]').fill(fixture.email)
  await page.locator('input[type=password]').fill(fixture.password)
  await page.locator('form button[type=submit]').click()
}
async function logout(page) {
  await page.getByText('Sign out', { exact: true }).first().click()
  await visible(page.getByRole('button', { name: 'Sign in', exact: true }))
}
async function session(label, callback) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  try {
    await login(page, label)
    await callback(page)
  } catch {
    console.log(JSON.stringify({ check: label + ' login diagnostics', signInForm: await page.locator('form').count(), emailInputs: await page.locator('input[type=email]').count(), passwordInputs: await page.locator('input[type=password]').count(), rootChildren: await page.locator('#root > *').count() }))
    report(label + ' session', 'FAIL')
  }
  finally {
    if (await page.getByText('Sign out', { exact: true }).count()) await verify(label + ' logout', () => logout(page))
    else report(label + ' logout (no sign-out control)', 'BLOCKED')
    await context.close()
  }
}
try {
  // The current source is served directly rather than assuming dist is fresh.
  const existingServer = await fetch(base).then((response) => response.ok).catch(() => false)
  if (existingServer && !process.argv.includes('--shared-server')) throw new Error('Port already in use')
  if (!existingServer) {
    if (process.argv.includes('--shared-server')) throw new Error('Shared server not available')
    server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', 'localhost', '--port', '5174', '--strictPort'], { stdio: 'ignore', windowsHide: true })
  }
  let ready = false
  for (let i = 0; i < 40; i++) {
    if (await fetch(base).then((res) => res.ok).catch(() => false)) { ready = true; break }
    await delay(250)
  }
  if (!ready) throw new Error('Vite failed')
  browser = await chromium.launch({ executablePath, headless: true })
  if (process.argv.includes('--reception-diagnostic')) {
    await session('reception', async (page) => {
      const statuses = []
      const required = ['appointments/schedule', 'appointments/options', 'appointments/signal', 'appointments/follow-ups', 'intake/queue', 'intake/signal']
      page.on('response', async (response) => {
        try {
          const match = response.url().match(/\/functions\/dialecticmd-(appointments|intake)\/executions$/)
          if (!match) return
          const request = response.request().postDataJSON()
          const path = request.path
          if (!['/schedule', '/options', '/signal', '/queue', '/follow-ups'].includes(path)) return
          const payload = await response.json()
          const status = { diagnostic: match[1] + path, transportStatus: response.status(), functionStatus: payload.responseStatusCode ?? null }
          statuses.push(status)
          console.log(JSON.stringify(status))
        } catch { /* never output raw response */ }
      })
      await visible(page.getByText('Appointments', { exact: true }))
      await page.getByText('Appointments', { exact: true }).click()
      await visible(page.getByRole('heading', { name: 'Appointments and check-in', exact: true }))
      const waitForEndpoints = async (offset) => {
        const deadline = Date.now() + 25000
        while (Date.now() < deadline && !required.every((route) => statuses.slice(offset).some((entry) => entry.diagnostic === route))) await delay(100)
        await page.getByText('Loading the schedule…', { exact: true }).waitFor({ state: 'hidden', timeout: 25000 })
        await delay(200)
        const received = statuses.slice(offset)
        return required.every((route) => received.some((entry) => entry.diagnostic === route && entry.functionStatus === 200)) &&
          await page.getByText('The appointment schedule could not be loaded.', { exact: false }).count() === 0
      }
      await verify('reception diagnostic schedule', () => waitForEndpoints(0))
      await verify('reception manual refresh', async () => {
        const offset = statuses.length
        await page.getByRole('button', { name: 'Refresh', exact: true }).click()
        return await waitForEndpoints(offset)
      })
    })
  } else {
  await session('portal-a', async (page) => {
    await verify('unlinked portal account loads', () => visible(page.getByText('Not linked', { exact: true })))
    await verify('unlinked own submission visible', () => visible(page.getByText('Synthetic acceptance only', { exact: true })))
    await verify('unlinked appointments and request hidden', async () =>
      await page.getByRole('heading', { name: 'Your appointments', exact: true }).count() === 0 &&
      await page.getByRole('button', { name: 'Request an appointment', exact: true }).count() === 0)
    await verify('unlinked account refresh preserves own submission', async () => {
      await page.getByRole('button', { name: 'Refresh account', exact: true }).click()
      await visible(page.getByText('Synthetic acceptance only', { exact: true }))
      return await page.getByRole('heading', { name: 'Your appointments', exact: true }).count() === 0
    })
    await verify('unlinked reload stays isolated', async () => {
      await page.reload()
      await visible(page.getByText('Not linked', { exact: true }))
      await visible(page.getByText('Synthetic acceptance only', { exact: true }))
      return await page.getByRole('heading', { name: 'Your appointments', exact: true }).count() === 0
    })
  })
  await session('portal-b', async (page) => {
    await verify('linked portal account loads', () => visible(page.getByText('Linked', { exact: true })))
    await verify('linked appointments visible', () => visible(page.getByRole('heading', { name: 'Your appointments', exact: true })))
    await verify('linked appointments finish loading', async () => {
      await visible(page.getByRole('button', { name: 'Request an appointment', exact: true }))
      await page.getByText('Loading your appointments…', { exact: true }).waitFor({ state: 'hidden', timeout: 20000 })
      return !await page.getByText('Your appointments could not be loaded', { exact: false }).count()
    })
    await verify('linked account never shows other portal submission', async () => await page.getByText('Synthetic acceptance only', { exact: true }).count() === 0)
    await verify('linked appointment refresh', async () => {
      await page.getByRole('button', { name: 'Refresh', exact: true }).last().click()
      await page.getByText('Loading your appointments…', { exact: true }).waitFor({ state: 'hidden', timeout: 20000 })
      return !await page.getByText('Your appointments could not be loaded', { exact: false }).count()
    })
    if (await page.getByRole('heading', { name: 'Appointment updates', exact: true }).count()) {
      await verify('linked current notice visible', () => visible(page.getByText('Your appointment is confirmed for', { exact: false }).first()))
    } else {
      await verify('linked empty appointment state (other portal booked)', () => visible(page.getByText('No appointments yet.', { exact: true })))
      report('positive appointment notice rendering (linked fixture has no appointment)', 'BLOCKED')
    }
  })
  await session('reception', async (page) => {
    await verify('reception workspace', () => visible(page.getByRole('heading', { name: 'Reception', exact: true })))
    await verify('reception role navigation restricted', async () => {
      await visible(page.getByText('Appointments', { exact: true }))
      return await page.getByText('Patient triage', { exact: true }).count() === 0 &&
        await page.getByText('Access requests', { exact: true }).count() === 0 &&
        await page.getByText('Consultation', { exact: true }).count() === 0
    })
    await verify('appointment workspace opens', async () => {
      await page.getByText('Appointments', { exact: true }).click()
      await visible(page.getByRole('heading', { name: 'Appointments and check-in', exact: true }))
    })
    await verify('appointment schedule loads', async () => {
      await page.getByText('Loading the schedule…', { exact: true }).waitFor({ state: 'hidden', timeout: 20000 })
      return await page.getByRole('heading', { name: 'Schedule', exact: true }).isVisible() &&
        await page.getByRole('alert').count() === 0
    })
    await verify('appointment booking form opens without submitting', async () => {
      await page.getByRole('button', { name: 'Book appointment', exact: true }).click()
      await visible(page.getByRole('heading', { name: 'Book an appointment', exact: true }))
      return await page.getByRole('button', { name: 'Confirm appointment', exact: true }).isDisabled()
    })
    await verify('reception schedule refresh', async () => {
      await page.getByRole('button', { name: 'Refresh', exact: true }).click()
      await page.getByText('Loading the schedule…', { exact: true }).waitFor({ state: 'hidden', timeout: 20000 })
      return await page.getByRole('alert').count() === 0
    })
    await verify('reception reload preserves role boundaries', async () => {
      await page.reload()
      await visible(page.getByRole('heading', { name: 'Reception', exact: true }))
      return await page.getByText('Patient triage', { exact: true }).count() === 0
    })
  })
  await session('triage', async (page) => {
    await verify('triage role navigation restricted', async () => {
      await visible(page.getByText('Patient triage', { exact: true }).first())
      return await page.getByText('Appointments', { exact: true }).count() === 0 &&
        await page.getByText('Access requests', { exact: true }).count() === 0
    })
  })
  }
} catch { report('browser or local server setup', 'BLOCKED') }
finally {
  if (browser) await browser.close()
  if (server) {
    server.kill()
    await new Promise((resolve) => { if (server.exitCode !== null || server.signalCode !== null) resolve(); else server.once('exit', resolve) })
  }
  console.log(JSON.stringify({ passed, failed, blocked }))
  if (failed || blocked) process.exitCode = 1
}
