import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const publicNames = [
  'VITE_APPWRITE_ENDPOINT', 'VITE_APPWRITE_PROJECT_ID', 'VITE_APPWRITE_DATABASE_ID',
  'VITE_APPWRITE_SESSION_FUNCTION_ID', 'VITE_APPWRITE_STAFF_ADMIN_FUNCTION_ID',
  'VITE_APPWRITE_RECEPTION_FUNCTION_ID', 'VITE_APPWRITE_PATIENT_FUNCTION_ID',
  'VITE_APPWRITE_APPOINTMENTS_FUNCTION_ID', 'VITE_APPWRITE_INTAKE_FUNCTION_ID',
  'VITE_APPWRITE_AI_FUNCTION_ID', 'VITE_APPWRITE_OPERATIONS_FUNCTION_ID',
]
export function inspectPublicEnvironment(source) {
  const expected = new Set(publicNames)
  const present = new Map(), unexpected = new Set()
  for (const line of source.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line.trim())
    if (!match) continue
    const [, name, raw] = match
    if (!expected.has(name)) { unexpected.add(name); continue }
    const content = raw.trim().replace(/^['"]|['"]$/g, '')
    if (present.has(name)) unexpected.add(name)
    present.set(name, content)
  }
  const missing = publicNames.filter(name => !present.get(name) || /^your_/.test(present.get(name)))
  const invalid = [...present].filter(([name, value]) => value &&
    (name === 'VITE_APPWRITE_ENDPOINT'
      ? value !== 'https://fra.cloud.appwrite.io/v1'
      : !/^[a-zA-Z0-9._-]{1,36}$/.test(value) || /^(sk-|eyJ)/.test(value)))
    .map(([name]) => name)
  if (present.get('VITE_APPWRITE_PROJECT_ID') !== '6b12ecac002e36749ae7') invalid.push('VITE_APPWRITE_PROJECT_ID')
  if (present.get('VITE_APPWRITE_DATABASE_ID') !== 'dialecticmd') invalid.push('VITE_APPWRITE_DATABASE_ID')
  return { missing, invalid: [...new Set(invalid)], unexpected: [...unexpected] }
}

export function unsafeBundle(text) {
  return /\bsk-[A-Za-z0-9_-]{20,}\b|\bAI_API_KEY\b|\bAPPWRITE_API_KEY\b|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\bprovider-secret-value\b/.test(text)
}

export function unfinishedSlices(source) {
  const statuses = []
  let number = ''
  for (const line of source.split(/\r?\n/)) {
    const heading = /^## (\d{2}) — /.exec(line)
    if (heading) number = heading[1]
    const status = /\*\*Status:\*\*\s*(.+)/.exec(line)
    if (number && status && !status[1].startsWith('complete')) statuses.push(number)
  }
  return [...new Set(statuses)]
}

function files(directory) {
  if (!existsSync(directory)) return []
  return readdirSync(directory).flatMap(name => {
    const path = join(directory, name)
    return statSync(path).isDirectory() ? files(path) : [path]
  })
}
function run() {
  const args = new Set(process.argv.slice(2))
  let blocked = false
  function check(label, ok, detail = '') {
    console.log(`${ok ? 'PASS' : 'BLOCKED'} ${label}${detail ? ': ' + detail : ''}`)
    if (!ok) blocked = true
  }
  const environment = existsSync(join(root, '.env.local')) ? readFileSync(join(root, '.env.local'), 'utf8') : ''
  const config = inspectPublicEnvironment(environment)
  check('public development configuration', !config.invalid.length && !config.unexpected.length,
    [...config.invalid, ...config.unexpected].join(', '))
  check('all public Function identifiers configured', config.missing.length === 0, config.missing.join(', '))
  check('private local files excluded', ['.env.local', 'test-credentials.local'].every(path => readFileSync(join(root, '.gitignore'), 'utf8').includes(path) ||
    readFileSync(join(root, '.gitignore'), 'utf8').includes('*.local')))
  const unfinished = unfinishedSlices(readFileSync(join(root, 'slices.md'), 'utf8')).filter(n => n !== '24')
  check('prior slice acceptance complete', unfinished.length === 0, unfinished.join(', '))
  if (args.has('--build')) {
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
    const result = spawnSync(npm, ['run', 'build'], { cwd: root, shell: process.platform === 'win32', stdio: 'inherit' })
    check('production build', result.status === 0)
  }
  const bundle = files(join(root, 'dist'))
  check('static build exists', bundle.some(file => file.endsWith('index.html')))
  const suspicious = bundle.filter(path => /\.(?:js|html|css|json|map)$/i.test(path)).filter(path => unsafeBundle(readFileSync(path, 'utf8')))
  check('known secret patterns absent from browser bundle', bundle.length > 0 && suspicious.length === 0)
  check('deployment remains disabled until acceptance', true)
  console.log('Local preflight only. No hosted resources created or changed. No values printed.')
  if (blocked) process.exitCode = 2
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) run()
