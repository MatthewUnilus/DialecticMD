// Synthetic development acceptance only. Never print credentials or clinical text.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'

if (!process.argv.includes('--execute-synthetic')) {
  console.log('Dry run: use --execute-synthetic only in the pinned development project; creates a new synthetic encounter. Add --require-provider to stop before fixture creation if the provider is not configured.')
  process.exit(0)
}
const endpoint = 'https://fra.cloud.appwrite.io/v1'
const project = '6b12ecac002e36749ae7'
const headers = { 'X-Appwrite-Project': project, Origin: 'http://localhost:5174', 'Content-Type': 'application/json' }
const creds = JSON.parse(readFileSync('test-credentials.local', 'utf8').replace(/^\uFEFF/, ''))
const sessions = []
let count = 0

async function signIn(userId) {
  const cred = creds.find((item) => item.userId === userId)
  assert.ok(cred, 'synthetic fixture credential is missing')
  const response = await fetch(endpoint + '/account/sessions/email', {
    method: 'POST', headers, body: JSON.stringify({ email: cred.email, password: cred.password }),
  })
  assert.ok(response.ok, 'synthetic account login failed: ' + response.status)
  const cookie = response.headers.getSetCookie().map((item) => item.split(';')[0]).join('; ')
  assert.ok(cookie, 'session cookie is missing')
  const authHeaders = { ...headers, Cookie: cookie }
  sessions.push(authHeaders)
  return authHeaders
}

async function execute(auth, fn, path, method = 'GET', body) {
  const response = await fetch(endpoint + '/functions/dialecticmd-' + fn + '/executions', {
    method: 'POST', headers: auth, body: JSON.stringify({ async: false, path, method, body: body ? JSON.stringify(body) : '' }),
  })
  const execution = await response.json()
  if (!response.ok) return { status: response.status, data: { error: 'execution_denied' } }
  let data = {}
  try { data = JSON.parse(execution.responseBody) } catch {}
  return { status: execution.responseStatusCode, data }
}

async function dischargeAcceptance(encounterId, firstDoctor, secondDoctor) {
  const claimPath = '/consultation-tasks/' + encounterId + '/claim'
  const releasePath = '/consultation-tasks/' + encounterId + '/release'
  const preparationPath = '/discharge-preparation/' + encounterId
  const firstClaim = { requestId: randomUUID() }
  check('first doctor claims consultation', await execute(firstDoctor, 'intake', claimPath, 'POST', firstClaim), [201])
  check('first doctor releases consultation', await execute(firstDoctor, 'intake', releasePath, 'POST', { requestId: randomUUID() }), [200])
  check('old claim receipt cannot reacquire a released task', await execute(firstDoctor, 'intake', claimPath, 'POST', firstClaim), [409])
  check('different doctor reclaims consultation', await execute(secondDoctor, 'intake', claimPath, 'POST', { requestId: randomUUID() }), [201])
  check('former doctor cannot read discharge preparation', await execute(firstDoctor, 'intake', preparationPath), [403])
  const prep = check('current doctor reads discharge preparation', await execute(secondDoctor, 'intake', preparationPath), [200])
  const save = { requestId: randomUUID(), baseRevision: prep.preparation.revision, summary: 'Synthetic test summary only', followupNeeded: false, followupTiming: '', dispositions: prep.pendingWork.map((item) => ({ itemId: item.id, disposition: item.ownerUserId || item.ownerDepartmentId ? 'retain_current_owner' : 'treating_doctor_follow_up' })) }
  check('current doctor saves discharge draft', await execute(secondDoctor, 'intake', preparationPath, 'POST', save), [201])
  const final = { requestId: randomUUID(), baseRevision: save.baseRevision + 1, patientInstructions: 'Synthetic acceptance instructions only; not medical advice.' }
  check('current doctor finalizes discharge', await execute(secondDoctor, 'intake', preparationPath + '/finalize', 'POST', final), [201])
  const replay = check('original signer receives minimal replay after discharge', await execute(secondDoctor, 'intake', preparationPath + '/finalize', 'POST', final), [200])
  assert.equal(replay.replayed, true)
  assert.equal('releasedContent' in replay, false)
  check('other doctor cannot replay finalization', await execute(firstDoctor, 'intake', preparationPath + '/finalize', 'POST', final), [403, 404])
}

function check(label, result, statuses, code) {
  assert.ok(statuses.includes(result.status), label + ': expected ' + statuses.join('/') + ', received ' + result.status + ' (' + (result.data.error || 'unknown') + ')')
  if (code) assert.equal(result.data.error, code, label)
  console.log('PASS', ++count, label, result.status)
  return result.data
}

try {
  const nurse = await signIn('dev-nurse-user')
  const doctor = await signIn('dev-doctor-user')
  const secondDoctor = await signIn('dev-doctor-user-2')
  const patient = await signIn('6b13474d0027f146a8d2')
  const health = check('nurse AI health', await execute(nurse, 'ai', '/health'), [200])
  assert.equal(health.manualTriageAvailable, true)
  console.log('Provider configured:', health.configured === true)
  if (process.argv.includes('--require-provider') && !health.configured) {
    throw new Error('Provider acceptance blocked: install rotated AI_API_KEY; no fixtures created.')
  }
  if (health.configured) {
    assert.equal(health.provider, 'openai-compatible', 'unexpected configured provider')
    assert.equal(health.model, 'deepseek/deepseek-v4.1-flash-1017-free', 'unexpected configured model')
  }
  check('doctor cannot access AI health', await execute(doctor, 'ai', '/health'), [403], 'triage_access_required')
  check('patient cannot access AI health', await execute(patient, 'ai', '/health'), [403], 'triage_access_required')
  const label = randomUUID().slice(0, 8)
  const registration = { requestId: randomUUID(), displayName: 'Synthetic AI Acceptance ' + label, phone: '260000000000', demographicDetails: 'Synthetic test fixture only' }
  const registered = check('register synthetic patient', await execute(nurse, 'reception', '/patients', 'POST', registration), [201])
  const patientId = registered.patient.id
  const denied = await fetch(endpoint + '/tablesdb/dialecticmd/tables/patients/rows/' + patientId, { headers: patient })
  assert.ok([401, 403, 404].includes(denied.status), 'private row unexpectedly readable')
  console.log('PASS', ++count, 'direct patient-table read denied', denied.status)
  const checkIn = { requestId: randomUUID(), patientId, arrivalType: 'walk_in', departmentId: 'dev-doctor-dept' }
  const visit = check('walk-in routed to triage', await execute(nurse, 'intake', '/check-ins', 'POST', checkIn), [201])
  const encounterId = visit.encounterId ?? visit.encounter?.id
  const taskId = visit.taskId
  assert.ok(encounterId && taskId, 'check-in response missing encounter or task')
  console.log('Synthetic fixture:', patientId, encounterId, taskId)
  const replay = check('exact check-in replay', await execute(nurse, 'intake', '/check-ins', 'POST', checkIn), [200])
  assert.equal(replay.encounterId, encounterId)
  assert.equal(replay.replayed, true)
  const input = { requestId: randomUUID(), encounterId, complaint: 'Synthetic acceptance test complaint; not a real patient', measurements: 'Synthetic test measurements only' }
  check('unclaimed draft read denied', await execute(nurse, 'ai', '/triage-suggestion?encounterId=' + encounterId), [403], 'active_assignment_required')
  check('unclaimed provider request denied', await execute(nurse, 'ai', '/triage-suggestion', 'POST', input), [403], 'active_assignment_required')
  check('claim synthetic encounter', await execute(nurse, 'intake', '/triage-tasks/' + taskId + '/claim', 'POST', { requestId: randomUUID() }), [201])
  const empty = check('claimed draft lookup', await execute(nurse, 'ai', '/triage-suggestion?encounterId=' + encounterId), [200])
  assert.equal(empty.suggestion, null)
  check('other role denied claimed draft', await execute(doctor, 'ai', '/triage-suggestion?encounterId=' + encounterId), [403], 'triage_access_required')
  const before = check('read unconfirmed assessment', await execute(nurse, 'intake', '/triage/' + encounterId), [200])
  assert.equal(before.urgency, '')
  assert.equal(before.assessments.length, 0)
  const request = await execute(nurse, 'ai', '/triage-suggestion', 'POST', input)
  const assessment = { requestId: randomUUID(), complaint: input.complaint, measurements: input.measurements, urgency: 'routine' }
  if (health.configured) {
    const draft = check('provider-backed AI suggestion', request, [201]).suggestion
    assert.ok(draft?.runId, 'AI provenance missing')
    const returned = check('exact AI replay', await execute(nurse, 'ai', '/triage-suggestion', 'POST', input), [200])
    assert.equal(returned.suggestion.runId, draft.runId)
    const latest = check('latest claimed AI draft', await execute(nurse, 'ai', '/triage-suggestion?encounterId=' + encounterId), [200])
    assert.equal(latest.suggestion.runId, draft.runId)
    check('changed inputs reject stale provenance', await execute(nurse, 'intake', '/triage/' + encounterId + '/assessment', 'POST', { ...assessment, requestId: randomUUID(), complaint: 'Changed synthetic input', aiRunId: draft.runId }), [409], 'ai_run_stale')
    assessment.aiRunId = draft.runId
    // Synthetic workflow confirmation only; no clinical advice is issued.
    assessment.urgency = draft.suggestedUrgency === 'routine' ? 'urgent' : 'routine'
    assessment.changeReason = 'Synthetic acceptance: deliberate nurse override'
    const direct = await fetch(endpoint + '/tablesdb/dialecticmd/tables/ai_runs/rows/' + draft.runId, { headers: patient })
    assert.ok([401, 403, 404].includes(direct.status), 'private AI run unexpectedly readable')
    console.log('PASS', ++count, 'direct patient AI-run read denied', direct.status)
  } else {
    const unavailable = check('unconfigured provider preserves fallback', request, [503], 'ai_provider_not_configured')
    assert.equal(unavailable.manualTriageAvailable, true)
    const duplicate = check('unavailable request replays', await execute(nurse, 'ai', '/triage-suggestion', 'POST', input), [503], 'ai_provider_not_configured')
    assert.equal(duplicate.runId, unavailable.runId)
  }
  check('changed request fingerprint rejected', await execute(nurse, 'ai', '/triage-suggestion', 'POST', { ...input, complaint: 'Changed synthetic input' }), [409], 'request_id_conflict')
  const after = check('draft or fallback leaves assessment unconfirmed', await execute(nurse, 'intake', '/triage/' + encounterId), [200])
  assert.equal(after.urgency, before.urgency)
  assert.equal(after.careStage, before.careStage)
  assert.deepEqual(after.assessments, before.assessments)
  const confirmed = check('nurse explicitly confirms urgency', await execute(nurse, 'intake', '/triage/' + encounterId + '/assessment', 'POST', assessment), [201])
  assert.equal(confirmed.urgency, assessment.urgency)
  const retry = check('exact confirmation replay', await execute(nurse, 'intake', '/triage/' + encounterId + '/assessment', 'POST', assessment), [200])
  assert.equal(retry.assessmentId, confirmed.assessmentId)
  assert.equal(retry.replayed, true)
  check('ended claim cannot retrieve AI draft', await execute(nurse, 'ai', '/triage-suggestion?encounterId=' + encounterId), [403, 409])
  if (!process.argv.includes('--slice20-only')) await dischargeAcceptance(encounterId, doctor, secondDoctor)
  console.log('Completed checks:', count, '| real provider acceptance:', health.configured ? 'passed' : 'blocked: replacement secret missing')
} catch (cause) {
  console.error('Acceptance failed:', cause.message)
  process.exitCode = 1
} finally {
  await Promise.allSettled(sessions.map((auth) => fetch(endpoint + '/account/sessions/current', { method: 'DELETE', headers: auth })))
}
