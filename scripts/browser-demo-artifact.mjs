// Exercises compiled static files, not Vite dev transforms or hosted Appwrite.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { buildDemoPackage } from './demo-package.mjs'
import { verifyDemoPackage } from './lib/demo-artifact.mjs'

let browser, server
let stage = 'build'
const checks = [], unexpected = [], errors = [], remoteRequests = []
try {
  assert.equal(process.argv.length, 2, 'no_arguments_expected')
  const result = await buildDemoPackage()
  const manifest = verifyDemoPackage(result.artifact)
  const allowed = new Map(manifest.files.map(file => ['/' + file.path, file]))
  const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff' }
  server = createServer((req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname
    // Emulates the documented index.html SPA fallback, without exposing siblings.
    const file = allowed.get(pathname) || allowed.get('/index.html')
    const extension = file.path.slice(file.path.lastIndexOf('.'))
    res.writeHead(200, { 'content-type': mime[extension], 'cache-control': 'no-store' })
    res.end(readFileSync(join(result.artifact, file.path)))
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const origin = `http://127.0.0.1:${server.address().port}`
  stage = 'browser_launch'
  browser = await chromium.launch({ headless: true })
  const context = await browser.newContext({ serviceWorkers: 'block' })
  await context.routeWebSocket('**/*', socket => { unexpected.push('websocket'); socket.close() })
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url())
    if (url.origin === origin) return route.continue()
    const expected = new URL(manifest.publicSettings.VITE_APPWRITE_ENDPOINT)
    if (url.origin !== expected.origin || url.pathname !== '/v1/account' || !['GET', 'OPTIONS'].includes(request.method()) ||
        (request.method() === 'GET' && request.headers()['x-appwrite-project'] !== manifest.publicSettings.VITE_APPWRITE_PROJECT_ID)) {
      unexpected.push('unapproved_remote_request'); return route.abort()
    }
    remoteRequests.push(request.method())
    const headers = { 'content-type': 'application/json', 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,OPTIONS' }
    return route.fulfill(request.method() === 'OPTIONS' ? { status: 204, headers } : {
      status: 401, headers, body: JSON.stringify({ code: 401, type: 'user_unauthorized', message: 'Synthetic signed-out browser contract' }),
    })
  })
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  page.on('pageerror', () => errors.push('browser_runtime_error'))
  stage = 'compiled_login'
  await page.goto(origin + '/synthetic-spa-fallback', { waitUntil: 'domcontentloaded', timeout: 30000 })
  await page.getByRole('heading', { name: 'Welcome back', exact: true }).waitFor()
  assert.ok(remoteRequests.includes('GET'))
  checks.push('compiled login and pinned-project signed-out transport')
  stage = 'signup_navigation'
  await page.getByRole('button', { name: 'Create a patient account', exact: true }).click()
  await page.getByRole('heading', { name: 'Create your patient account', exact: true }).waitFor()
  await page.getByRole('textbox', { name: 'Full name' }).waitFor()
  checks.push('patient-only signup navigation (no account created)')
  stage = 'recovery_navigation'
  await page.getByRole('button', { name: 'Return to sign in', exact: true }).click()
  await page.getByRole('button', { name: 'Forgot password?', exact: true }).click()
  await page.getByRole('heading', { name: 'Reset your password', exact: true }).waitFor()
  checks.push('recovery navigation (no email sent)')
  await page.getByRole('button', { name: 'Return to sign in', exact: true }).click()
  stage = 'information_reload'
  await page.getByRole('button', { name: 'General health information', exact: true }).click()
  await page.getByRole('heading', { name: 'General health information', exact: true }).waitFor()
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.getByRole('heading', { name: 'General health information', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Back to sign in', exact: true }).click()
  await page.getByRole('heading', { name: 'Welcome back', exact: true }).waitFor()
  checks.push('static SPA fallback, information hash reload and return')
  assert.deepEqual(unexpected, [])
  assert.deepEqual(errors, [])
  checks.push('zero unexpected HTTP/WebSocket routes or runtime errors')
  console.log(JSON.stringify({ mode: 'compiled artifact; intercepted synthetic signed-out transport, NOT hosted acceptance', checks, passed: checks.length, unexpectedNetwork: unexpected.length, browserErrors: errors.length, ...result }, null, 2))
} catch {
  console.error(`FAIL compiled demo artifact browser contract at ${stage}; details withheld`)
  process.exitCode = 1
} finally {
  if (browser) await browser.close()
  if (server) await new Promise(resolve => server.close(resolve))
}
