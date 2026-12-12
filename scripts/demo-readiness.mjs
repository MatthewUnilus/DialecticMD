import { readFileSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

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
  const records = new Map()
  let current
  for (const line of source.split(/\r?\n/)) {
    const heading = /^## (\d{2}) — /.exec(line)
    if (/^## /.test(line)) current = undefined
    if (heading) {
      current = []
      const entries = records.get(heading[1]) || []
      entries.push(current)
      records.set(heading[1], entries)
    }
    const status = /\*\*Status:\*\*\s*(.+)/.exec(line)
    if (current && status) current.push(status[1])
  }
  return Array.from({ length: 24 }, (_, i) => String(i + 1).padStart(2, '0')).filter(number => {
    const entries = records.get(number)
    if (entries?.length !== 1 || entries[0].length !== 1) return true
    const status = entries[0][0]
    // Closed grammar: new qualifiers need explicit review, not a negative-word list.
    const date = '(?:[1-9]|[12][0-9]|3[01]) (?:January|February|March|April|May|June|July|August|September|October|November|December) [0-9]{4}'
    const ordinary = new RegExp(`^complete(?: for synthetic development)?(?:, ${date})?\\.$`)
    const summary = new RegExp(`^synthetic development acceptance complete, ${date}; separate clinical/provider approval remains pending\\.$`)
    const clinical = new RegExp(`^complete for synthetic development, ${date}; clinical validation remains out of scope\\.$`)
    const recordedEvidence = new RegExp(`^complete(?: for synthetic development)?, ${date} \\((?:synthetic development acceptance only; no clinical approval|hosted API, authenticated browser workflow and local stale-plan UI regression)\\)\\.$`)
    return ![ordinary, summary, clinical, recordedEvidence].some(pattern => pattern.test(status))
  })
}

async function run() {
  const args = process.argv.slice(2)
  if (args.length > 1 || args.some(arg => !arg.startsWith('--artifact='))) throw new Error('usage: demo:preflight [--artifact=/absolute/package/directory]')
  let blocked = false
  function check(label, ok, detail = '') {
    console.log(`${ok ? 'PASS' : 'BLOCKED'} ${label}${detail ? ': ' + detail : ''}`)
    if (!ok) blocked = true
  }
  // Never open local dotenv or credential files. This manifest contains identifiers only.
  const settings = JSON.parse(readFileSync(join(root, 'deployment/development-public.json'), 'utf8'))
  const { validatePublicSettings, verifyDemoPackage } = await import('./lib/demo-artifact.mjs')
  validatePublicSettings(settings)
  const environment = Object.entries(settings).map(([key, value]) => `${key}=${value}`).join('\n')
  const config = inspectPublicEnvironment(environment)
  check('public development configuration', !config.invalid.length && !config.unexpected.length,
    [...config.invalid, ...config.unexpected].join(', '))
  check('all public Function identifiers configured', config.missing.length === 0, config.missing.join(', '))
  check('private local files ignored by git (not an upload boundary)', ['.env.local', 'test-credentials.local'].every(path => readFileSync(join(root, '.gitignore'), 'utf8').includes(path) ||
    readFileSync(join(root, '.gitignore'), 'utf8').includes('*.local')))
  const unfinished = unfinishedSlices(readFileSync(join(root, 'slices.md'), 'utf8')).filter(n => n !== '24')
  check('prior slice acceptance complete', unfinished.length === 0, unfinished.join(', '))
  if (args.length) {
    const directory = args[0].slice('--artifact='.length)
    try {
      const manifest = verifyDemoPackage(directory)
      check('frontend-only static artifact, integrity and known-pattern scan', true, `${manifest.files.length} files`)
      check('artifact public identifiers match current release settings', isDeepStrictEqual(manifest.publicSettings, settings))
    } catch { check('frontend-only static artifact and known-pattern scan', false) }
  } else check('explicit isolated static artifact required', false, 'run npm run demo:package, then pass --artifact=<printed directory>')
  console.log('NOT CHECKED hosted Site state, origins, authenticated journey or provider/scheduler acceptance.')
  console.log('Local preflight only. No hosted resources created or changed. No values printed.')
  if (blocked) process.exitCode = 2
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) run().catch(() => {
  console.error('BLOCKED local preflight failed; details withheld')
  process.exitCode = 2
})
