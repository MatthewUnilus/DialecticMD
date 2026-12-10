import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

const project = '6b12ecac002e36749ae7'
const endpoint = 'https://fra.cloud.appwrite.io/v1'
const database = 'dialecticmd'
const facility = 'dev-facility'
const department = 'dev-doctor-dept'
const headers = { 'X-Appwrite-Project': project, Origin: 'http://localhost:5174', 'Content-Type': 'application/json' }
const run = randomBytes(5).toString('hex')
const credentialsFile = `hosted-access-${run}.local`
const fixtures = [
  ['reception', 'dev-reception', 'reception'],
  ['triage', 'dev-triage', 'triage_nurse'],
  ['portal-a', '', ''],
  ['portal-b', '', ''],
].map(([label, team, role]) => ({
  label, team, role, userId: `ha-${run}-${label}`, name: `Synthetic acceptance ${run} ${label}`,
  email: `ha-${run}-${label}@example.test`, password: randomBytes(24).toString('base64url'),
}))
let passed = 0
let failed = 0
let currentStep = 'initialization'

function check(label, condition, status) {
  const ok = Boolean(condition)
  console.log(JSON.stringify({ check: label, result: ok ? 'PASS' : 'FAIL', ...(status === undefined ? {} : { status }) }))
  if (ok) passed++
  else failed++
  if (!ok) throw new Error('acceptance_failed')
}

function cli(args) {
  const cliPath = process.env.APPWRITE_CLI_JS || join(process.env.APPDATA || '', 'npm', 'node_modules', 'appwrite-cli', 'run.js')
  const useJs = existsSync(cliPath)
  const result = spawnSync(useJs ? process.execPath : 'appwrite', [...(useJs ? [cliPath] : []), ...args, '--json', '--force'], {
    encoding: 'utf8', windowsHide: true, shell: false, timeout: 60000,
  })
  if (result.status !== 0) throw new Error('cli_failed')
  // Never emit CLI stdout/stderr; user creation may contain credentials or identifiers.
  return JSON.parse(result.stdout)
}

async function login(fixture) {
  const result = await fetch(`${endpoint}/account/sessions/email`, {
    method: 'POST', headers, body: JSON.stringify({ email: fixture.email, password: fixture.password }),
  })
  check(`login ${fixture.label}`, result.ok, result.status)
  const cookie = result.headers.getSetCookie().map((item) => item.split(';')[0]).join('; ')
  if (!cookie) throw new Error('missing_session')
  return async (service, path, method = 'GET', body) => {
    const response = await fetch(`${endpoint}/functions/dialecticmd-${service}/executions`, {
      method: 'POST', headers: { ...headers, Cookie: cookie },
      body: JSON.stringify({ path, method, body: body === undefined ? '' : JSON.stringify(body), async: false }),
    })
    if (!response.ok) return { status: response.status, body: {} }
    const execution = await response.json()
    let payload = {}
    try { payload = JSON.parse(execution.responseBody || '{}') } catch { /* status only */ }
    return { status: execution.responseStatusCode, body: payload }
  }
}

async function main() {
  if (!process.argv.includes('--execute-synthetic')) {
    console.log('Dry run: no network calls or files written. Explicit --execute-synthetic is required after deployment activation.')
    return
  }
  if (JSON.parse(readFileSync('appwrite.config.json', 'utf8')).projectId !== project) throw new Error('wrong_project')
  // Store newly generated credentials before provisioning, so a partial run is recoverable.
  writeFileSync(credentialsFile, JSON.stringify(fixtures, null, 2), { flag: 'wx', mode: 0o600 })
  console.log(JSON.stringify({ run, credentialsFile, project, fixtureCount: fixtures.length }))

  for (const fixture of fixtures) {
    currentStep = `provision ${fixture.label}`
    cli(['users', 'create', '--user-id', fixture.userId, '--email', fixture.email, '--name', fixture.name, '--password', fixture.password])
    if (fixture.team) {
      const dept = cli(['tablesdb', 'get-row', '--database-id', database, '--table-id', 'departments', '--row-id', fixture.team + '-dept'])
      if (dept.facility_id !== facility || dept.team_id !== fixture.team || dept.claim_role !== fixture.role || !dept.active) throw new Error('unexpected_department')
      cli(['teams', 'create-membership', '--team-id', fixture.team, '--user-id', fixture.userId, '--membership-id', fixture.userId, '--roles', fixture.role])
      const profile = cli(['tablesdb', 'create-row', '--database-id', database, '--table-id', 'staff_profiles', '--row-id', fixture.userId,
        '--data', JSON.stringify({ facility_id: facility, user_id: fixture.userId, display_name: fixture.name, active: true, provisioning_state: 'active' })])
      check(`private profile ${fixture.label}`, Array.isArray(profile.$permissions) && profile.$permissions.length === 0)
    }
    check(currentStep, true)
  }
  const [reception, triage, portalA, portalB] = await Promise.all(fixtures.map(login))
  currentStep = 'role denial'
  for (const [label, actor] of [['triage', triage], ['portal', portalA]]) {
    const result = await actor('reception', '/patients?q=Synthetic', 'GET')
    check(`${label} denied reception`, result.status === 403, result.status)
    const admin = await actor('staff-admin', '/workspace')
    check(`${label} denied staff admin`, admin.status === 403, admin.status)
  }
  const receptionRole = await reception('session', '/')
  check('reception session role', receptionRole.status === 200 && receptionRole.body.roles?.some((role) => role.role === 'reception'), receptionRole.status)
  const triageRole = await triage('session', '/')
  check('triage session role', triageRole.status === 200 && triageRole.body.roles?.some((role) => role.role === 'triage_nurse'), triageRole.status)

  currentStep = 'unlinked portal'
  for (const [label, actor] of [['a', portalA], ['b', portalB]]) {
    const me = await actor('patient', '/me')
    check(`unlinked ${label} own account`, me.status === 200 && me.body.link === null, me.status)
    const publications = await actor('patient', '/publications')
    check(`unlinked ${label} publications denied`, publications.status === 403, publications.status)
    const mine = await actor('appointments', '/mine')
    check(`unlinked ${label} appointments denied`, mine.status === 403, mine.status)
  }
  const submissionInput = { requestId: randomUUID(), complaintText: 'Synthetic acceptance only', details: 'No clinical information' }
  const submitted = await portalA('patient', '/submissions', 'POST', submissionInput)
  check('unlinked own submission created', submitted.status === 201 && Boolean(submitted.body.submission?.id), submitted.status)
  const submission = submitted.body.submission.id
  const own = await portalA('patient', '/submissions')
  check('unlinked own submission list', own.status === 200 && own.body.submissions?.some((item) => item.id === submission), own.status)
  const denied = await portalB('patient', `/submissions/${submission}`)
  check('cross-account submission denied', denied.status === 404, denied.status)

  currentStep = 'register synthetic patients'
  const ids = []
  for (const index of [1, 2]) {
    const registration = await reception('reception', '/patients', 'POST', {
      requestId: randomUUID(), displayName: `Synthetic access ${run} patient ${index}`,
      phone: `000${run.replace(/[^0-9]/g, '0')}${index}`, demographicDetails: 'Synthetic acceptance fixture only',
    })
    check(`synthetic patient ${index} registered`, registration.status === 201 && Boolean(registration.body.patient?.id), registration.status)
    ids.push(registration.body.patient.id)
  }
  currentStep = 'patient account link race'
  const link = (patient, fixture) => reception('reception', `/patients/${patient}/link`, 'POST', { email: fixture.email })
  const race = await Promise.all(ids.map((id) => link(id, fixtures[2])))
  check('one competing link accepted', race.filter((result) => result.status === 201).length === 1 && race.filter((result) => result.status === 409).length === 1, race.map((result) => result.status))
  const winner = race.findIndex((result) => result.status === 201)
  const patientA = ids[winner], patientB = ids[1 - winner]
  const linkA = race[winner].body.link.id
  const retryLink = await link(patientA, fixtures[2])
  check('same patient link retry', retryLink.status === 200 && retryLink.body.link?.id === linkA, retryLink.status)
  const second = await link(patientB, fixtures[3])
  check('second portal linked independently', second.status === 201, second.status)
  const accountA = await portalA('patient', '/me')
  const accountB = await portalB('patient', '/me')
  check('portal links isolated', accountA.status === 200 && accountA.body.link?.patientId === patientA && accountB.status === 200 && accountB.body.link?.patientId === patientB)

  currentStep = 'appointment validation'
  const start = new Date(Date.now() + (14 + Number.parseInt(run.slice(0, 4), 16) % 365) * 86400000)
  start.setUTCHours(8 + Number.parseInt(run.slice(4, 6), 16) % 8, Number.parseInt(run.slice(6, 8), 16) % 2 * 30, 0, 0)
  const input = { requestId: randomUUID(), patientId: patientA, departmentId: department, startsAt: start.toISOString() }
  const wrongDoctor = await reception('appointments', '/appointments', 'POST', { ...input, doctorUserId: fixtures[1].userId })
  check('invalid doctor denied', wrongDoctor.status === 404, wrongDoctor.status)
  const invalidDept = await reception('appointments', '/appointments', 'POST', { ...input, departmentId: 'synthetic-missing-department' })
  check('invalid department denied', invalidDept.status === 404, invalidDept.status)
  const inputs = [input, { ...input, patientId: patientB, requestId: randomUUID() }]
  const bookings = await Promise.all(inputs.map((item) => reception('appointments', '/appointments', 'POST', item)))
  check('competing appointment has one winner', bookings.filter((result) => result.status === 201).length === 1 && bookings.filter((result) => result.status === 409).length === 1, bookings.map((result) => result.status))
  const bookedIndex = bookings.findIndex((result) => result.status === 201)
  const appointmentId = bookings[bookedIndex].body.appointment.id
  check('losing appointment discloses no record', bookings[1 - bookedIndex].body.appointment === undefined)
  const retry = await reception('appointments', '/appointments', 'POST', inputs[bookedIndex])
  check('exact booking retry', retry.status === 200 && retry.body.replayed === true && retry.body.appointmentId === appointmentId, retry.status)
  const changed = await reception('appointments', '/appointments', 'POST', { ...inputs[bookedIndex], patientId: inputs[1 - bookedIndex].patientId })
  check('changed booking retry rejected', changed.status === 409, changed.status)
  for (const [index, actor] of [portalA, portalB].entries()) {
    const schedule = await actor('appointments', '/mine')
    check(`portal ${index + 1} appointment isolation`, schedule.status === 200 && Boolean(schedule.body.appointments?.some((item) => item.id === appointmentId)) === (index === bookedIndex), schedule.status)
  }

  currentStep = 'revoke link'
  const revoked = await reception('reception', `/links/${linkA}/revoke`, 'PATCH', { reason: 'Synthetic acceptance revocation' })
  check('link revoked', revoked.status === 200, revoked.status)
  const after = await portalA('patient', '/me')
  check('revoked link removed', after.status === 200 && after.body.link === null, after.status)
  const afterMine = await portalA('appointments', '/mine')
  check('revoked appointment access denied', afterMine.status === 403, afterMine.status)
  const afterPublications = await portalA('patient', '/publications')
  check('revoked publication access denied', afterPublications.status === 403, afterPublications.status)
  const ownAfter = await portalA('patient', `/submissions/${submission}`)
  check('revoked portal retains own submission', ownAfter.status === 200, ownAfter.status)
  const otherAfter = await portalB('patient', '/me')
  check('other portal unaffected', otherAfter.status === 200 && otherAfter.body.link?.patientId === patientB, otherAfter.status)
}

try {
  await main()
} catch {
  console.log(JSON.stringify({ result: 'BLOCKED', step: currentStep, passed, failed }))
  process.exitCode = 1
} finally {
  if (process.argv.includes('--execute-synthetic')) console.log(JSON.stringify({ run, passed, failed, result: process.exitCode ? 'INCOMPLETE' : 'COMPLETE' }))
}
