// Synthetic development acceptance for Slices 14–15. Never print response bodies,
// credentials, session headers, or unfiltered database rows.
import { existsSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const flags = new Set(process.argv.slice(2))
const run = `ward${randomUUID().replaceAll('-', '').slice(0, 12)}`
const project = '6b12ecac002e36749ae7'
const facility = 'dev-facility', ward = 'dev-ward-dept', db = 'dialecticmd'
const knownBeds = new Set(['DEV-101', 'DEV-102'])
const report = (name) => console.log(`PASS ${name}`)
function check(condition, label) { if (!condition) throw new Error(label); report(label) }
const jsonFile = (name) => JSON.parse(readFileSync(resolve(root, name), 'utf8').replace(/^\uFEFF/, ''))
const env = Object.fromEntries(readFileSync(resolve(root, '.env.local'), 'utf8').split(/\r?\n/)
  .filter((line) => /^VITE_APPWRITE_[A-Z_]+=/.test(line)).map((line) => {
    const i = line.indexOf('='); return [line.slice(0, i), line.slice(i + 1).trim().replace(/^['"]|['"]$/g, '')]
  }))
const endpoint = env.VITE_APPWRITE_ENDPOINT?.replace(/\/$/, '')
const functionId = env.VITE_APPWRITE_INTAKE_FUNCTION_ID

// Invoke the installed npm CLI entry point directly on Windows to preserve JSON arguments.
function cli(args) {
  const windowsEntry = process.platform === 'win32' ? resolve(process.env.APPDATA || '', 'npm/node_modules/appwrite-cli/run.js') : ''
  if (process.platform === 'win32' && !existsSync(windowsEntry)) throw new Error('CLI Windows npm entry point unavailable')
  const result = process.platform === 'win32'
    ? spawnSync(process.execPath, [windowsEntry, ...args, '--raw'], { cwd: root, encoding: 'utf8', timeout: 60000 })
    : spawnSync('appwrite', [...args, '--raw'], { cwd: root, encoding: 'utf8', timeout: 60000 })
  if (result.status !== 0) {
    const diagnostic = `${result.stderr ?? ''}\n${result.stdout ?? ''}`
    const code = diagnostic.match(/\b(?:row_already_exists|row_not_found|column_unknown|row_invalid_structure|invalid_argument|user_unauthorized|general_argument_invalid|general_bad_request)\b/)?.[0] || 'unclassified'
    throw new Error(`CLI ${args[0]} ${args[1]} failed (status ${result.status ?? 'unknown'}, ${code})`)
  }
  try { return JSON.parse(result.stdout.replace(/^\uFEFF/, '')) } catch { throw new Error(`CLI ${args[1]} returned invalid JSON`) }
}
function rows(table, filters = [], limit = 100) {
  return cli(['tablesdb', 'list-rows', '--database-id', db, '--table-id', table, '--limit', String(limit), ...filters.flatMap((value) => ['--filter', value])]).rows
}
function get(table, id) { return cli(['tablesdb', 'get-row', '--database-id', db, '--table-id', table, '--row-id', id]) }
function create(table, id, data) {
  if (!flags.has('--execute') || !id.startsWith(run)) throw new Error('fixture write guard')
  return cli(['tablesdb', 'create-row', '--database-id', db, '--table-id', table, '--row-id', id, '--data', JSON.stringify(data), '--force'])
}
function inventory() { return rows('beds', [`facility_id=${facility}`, `ward_department_id=${ward}`], 201) }
function inspectInventory() {
  const beds = inventory()
  check(beds.length === 2 && beds.every((bed) => knownBeds.has(bed.label) && bed.state === 'available'
    && !bed.current_encounter_id && bed.facility_id === facility && bed.ward_department_id === ward), 'only the two explicitly allowlisted synthetic beds are available and unlinked')
  const indexes = cli(['tablesdb', 'list-indexes', '--database-id', db, '--table-id', 'bed_assignments']).indexes
  check(indexes.some((index) => index.type === 'unique' && index.status === 'available' && index.columns?.join(',') === 'active_bed_id'), 'unique active-bed index available')
  const config = JSON.parse(get('facilities', facility).bed_suitability_config)
  check(config.status === 'synthetic_unvalidated' && config.selection === 'label_asc' && config.allowCrossWard === false
    && Array.isArray(config.requiredTags) && beds.every((bed) => config.requiredTags.every((tag) => bed.suitability_tags?.includes(tag))), 'synthetic-only bed suitability configuration')
  return { beds, config }
}

async function login(userId) {
  const credential = jsonFile('test-credentials.local').find((entry) => entry.userId === userId)
  if (!credential?.email || !credential.password) throw new Error('required synthetic credential unavailable')
  const baseHeaders = { 'X-Appwrite-Project': project, 'Content-Type': 'application/json' }
  const response = await fetch(`${endpoint}/account/sessions/email`, { method: 'POST', headers: baseHeaders,
    body: JSON.stringify({ email: credential.email, password: credential.password }) })
  if (!response.ok) throw new Error(`synthetic login failed (${response.status})`)
  const fallback = response.headers.get('x-fallback-cookies')
  const cookies = response.headers.getSetCookie().map((cookie) => cookie.split(';')[0]).join('; ')
  if (!fallback && !cookies) throw new Error('session transport unavailable')
  const headers = { ...baseHeaders, ...(fallback ? { 'X-Fallback-Cookies': fallback } : {}), ...(cookies ? { Cookie: cookies } : {}) }
  const account = await fetch(`${endpoint}/account`, { headers })
  if (!account.ok || (await account.json()).$id !== userId) throw new Error('synthetic account identity mismatch')
  return { userId, headers }
}
async function invoke(actor, path, method = 'GET', body) {
  const response = await fetch(`${endpoint}/functions/${functionId}/executions`, { method: 'POST', headers: actor.headers,
    body: JSON.stringify({ async: false, path, method, ...(body ? { body: JSON.stringify(body) } : {}) }), signal: AbortSignal.timeout(90000) })
  if (!response.ok) throw new Error(`function execution transport failed (${response.status})`)
  const execution = await response.json()
  if (typeof execution.responseStatusCode !== 'number') throw new Error('function execution did not return status')
  let payload
  try { payload = JSON.parse(execution.responseBody) } catch { throw new Error(`function returned invalid JSON (${execution.responseStatusCode})`) }
  return { status: execution.responseStatusCode, body: payload }
}
async function expect(actor, path, method, body, status, label, errorCode) {
  const result = await invoke(actor, path, method, body)
  check(result.status === status && (!errorCode || result.body.error === errorCode), `${label} (HTTP ${result.status})`)
  return result.body
}
const req = (suffix) => `${run}-${suffix}`
const now = () => new Date().toISOString()
async function source(actor, suffix) {
  const patientId = `${run}-p${suffix}`, encounterId = `${run}-e${suffix}`
  const name = `SYNTHETIC S14 S15 ${run} ${suffix}`
  create('patients', patientId, { facility_id: facility, display_name: name, name_search: name.toLowerCase(),
    phone: '0000000000', phone_search: '0000000000', created_by: actor.userId, version: 1, demographic_details: 'Synthetic acceptance fixture only' })
  create('encounters', encounterId, { facility_id: facility, patient_id: patientId, kind: 'outpatient',
    created_by: actor.userId, arrival_at: now(), status: 'awaiting_consultation', care_stage: 'awaiting_consultation', queue_timing_at: now(), version: 1 })
  await expect(actor, `/consultation-tasks/${encounterId}/claim`, 'POST', { requestId: req(`claim${suffix}`) }, 201, `doctor claims fresh source ${suffix}`)
  return encounterId
}
function admission(actor, sourceId, suffix) {
  return invoke(actor, `/consultation/${sourceId}/orders/admission`, 'POST', { requestId: req(`admit${suffix}`), requestText: 'Synthetic acceptance workflow, not clinical instructions' })
}
function activeAssignments(encounterId) { return rows('bed_assignments', [`encounter_id=${encounterId}`]).filter((row) => row.active_bed_id && !row.released_at) }

async function main() {
  check(jsonFile('appwrite.config.json').projectId === project && env.VITE_APPWRITE_PROJECT_ID === project
    && env.VITE_APPWRITE_DATABASE_ID === db && endpoint?.startsWith('https://fra.cloud.appwrite.io/v1') && !!functionId, 'intended development project and endpoint')
  const initial = inspectInventory()
  if (!flags.has('--execute')) { console.log('Read-only preflight complete; no writes.'); return }
  if (!flags.has('--deployments-active') || !flags.has('--allow-dev-beds') || !flags.has('--provision-move-bed')) {
    throw new Error('execution requires deployment, existing synthetic bed, and new move-bed approvals')
  }
  console.log(`Synthetic run ${run}`)
  const [doctor, doctor2, nurse] = await Promise.all(['dev-doctor-user', 'dev-doctor-user-2', 'dev-nurse-user'].map(login))
  await expect(doctor2, '/ward/beds', 'GET', null, 403, 'non-ward account denied bed board')
  const initialBoard = await expect(nurse, '/ward/beds', 'GET', null, 200, 'ward member reads bed board')
  check(initialBoard.beds.length === 2 && initialBoard.beds.every((bed) => knownBeds.has(bed.label) && bed.state === 'available' && bed.isSuitable), 'authenticated synthetic bed inventory matches preflight')
  const sources = [await source(doctor, 'a'), await source(doctor, 'b'), await source(doctor2, 'c')]
  const first = await admission(doctor, sources[0], 'a')
  check(first.status === 201 && first.body.status === 'bed_reserved' && initial.beds.some((bed) => bed.$id === first.body.bedId), 'first admission reserves allowlisted synthetic bed')
  check(inventory().filter((bed) => bed.state === 'available' && !bed.current_encounter_id).length === 1, 'exactly one bed remains before concurrent admission')
  const race = await Promise.all([admission(doctor, sources[1], 'b'), admission(doctor2, sources[2], 'c')])
  check(race.every((result) => result.status === 201), 'both competing admissions commit')
  check(race.map((result) => result.body.status).sort().join(',') === 'awaiting_bed,bed_reserved', 'one competing reservation wins, one queues without bed')
  const admitted = [first, ...race].map((result) => result.body)
  for (const item of admitted) {
    const encounter = get('encounters', item.encounterId), task = get('tasks', item.taskId)
    check(encounter.facility_id === facility && sources.includes(encounter.parent_encounter_id) && task.encounter_id === item.encounterId
      && task.status === 'queued' && encounter.care_stage === item.status, 'persisted linked synthetic encounter and queued ward task')
    check(activeAssignments(item.encounterId).length === (item.status === 'bed_reserved' ? 1 : 0), 'persisted reservation matches outcome')
  }
  const occupied = inventory()
  check(occupied.length === 2 && occupied.every((bed) => bed.state === 'reserved' && admitted.some((item) => item.encounterId === bed.current_encounter_id))
    && new Set(occupied.map((bed) => bed.current_encounter_id)).size === 2, 'two unique active reservations only')
  const queued = admitted.find((item) => item.status === 'awaiting_bed')
  const queue = await expect(nurse, '/ward/queue', 'GET', null, 200, 'ward queue reload')
  check(queue.queue.some((item) => item.taskId === queued.taskId && item.careStage === 'awaiting_bed' && !item.bedLabel), 'no-bed encounter remains visible after reload')

  const subject = first.body, detailPath = `/ward/tasks/${subject.taskId}`
  await expect(nurse, detailPath, 'GET', null, 403, 'unclaimed ward detail denied')
  await expect(nurse, `${detailPath}/claim`, 'POST', { requestId: req('wardclaim') }, 201, 'ward claims fresh admission')
  await expect(doctor2, detailPath, 'GET', null, 403, 'non-ward detail denied')
  const targetId = `${run}-movebed`, targetLabel = `SYNTHETIC-${run}`
  create('beds', targetId, { facility_id: facility, ward_department_id: ward, label: targetLabel,
    suitability_tags: initial.config.requiredTags, state: 'available', current_encounter_id: null, version: 1 })
  const movePath = `${detailPath}/bed/move`, moveBody = { requestId: req('move'), bedId: targetId, reason: 'Synthetic acceptance correction' }
  await expect(nurse, movePath, 'POST', { ...moveBody, reason: '' }, 400, 'bed move requires reason')
  await expect(doctor2, movePath, 'POST', moveBody, 403, 'non-ward move denied')
  const moved = await expect(nurse, movePath, 'POST', moveBody, 201, 'reasoned synthetic bed move')
  const moveReplay = await expect(nurse, movePath, 'POST', moveBody, 200, 'move replay')
  check(moveReplay.replayed && moveReplay.assignmentId === moved.assignmentId, 'move replay preserves assignment identity')
  const history = rows('bed_assignments', [`encounter_id=${subject.encounterId}`])
  check(history.length === 2 && history.some((row) => row.bed_id === subject.bedId && row.released_at && !row.active_bed_id)
    && history.some((row) => row.active_bed_id === targetId && row.change_reason === moveBody.reason), 'move preserves ended assignment and new reasoned assignment')
  const reloaded = await login(nurse.userId)
  const board = await expect(reloaded, '/ward/beds', 'GET', null, 200, 'fresh ward session reload')
  check(board.beds.some((bed) => bed.id === targetId && bed.state === 'reserved') && board.beds.some((bed) => bed.id === subject.bedId && bed.state === 'available'), 'move persists across fresh session')

  const planPath = `/inpatient/${subject.encounterId}/observation-plan`, obsPath = `${detailPath}/observations`
  const empty = await expect(reloaded, obsPath, 'GET', null, 200, 'ward observations before plan')
  check(empty.plan === null && empty.observations.length === 0, 'no plan and no measurements')
  const observation = { requestId: req('obs1'), planId: 'missing', type: 'Synthetic measurement', value: '12.3', note: 'Synthetic numeric fixture only' }
  await expect(reloaded, obsPath, 'POST', observation, 409, 'measurement without plan denied', 'observation_plan_required')
  const planBody = { requestId: req('plan1'), basePlanId: '', items: [{ type: 'Synthetic measurement', unit: 'test-unit', frequency: 'synthetic schedule' }], instructions: 'Synthetic test fixture only' }
  await expect(doctor2, planPath, 'GET', null, 403, 'unassigned doctor plan read denied')
  await expect(doctor2, planPath, 'POST', planBody, 403, 'unassigned doctor plan write denied')
  await expect(reloaded, planPath, 'POST', planBody, 403, 'ward cannot author plan')
  const saved = await expect(doctor, planPath, 'POST', planBody, 201, 'treating doctor creates plan')
  const plan = saved.plan
  const replay = await expect(doctor, planPath, 'POST', planBody, 200, 'doctor plan replay')
  check(replay.replayed && replay.plan.id === plan.id && plan.revision === 1, 'plan replay preserves revision')
  await expect(doctor, obsPath, 'GET', null, 403, 'non-ward observation route denied')
  const savedObs = await expect(reloaded, obsPath, 'POST', { ...observation, planId: plan.id }, 201, 'ward records synthetic measurement')
  const obsReplay = await expect(reloaded, obsPath, 'POST', { ...observation, planId: plan.id }, 200, 'measurement replay')
  check(obsReplay.replayed && obsReplay.observation.id === savedObs.observation.id, 'measurement replay preserves identity')
  const amendments = await Promise.all(['a', 'b'].map((suffix, index) => invoke(reloaded, obsPath, 'POST', {
    ...observation, requestId: req(`obs-amend-${suffix}`), planId: plan.id, value: String(12.4 + index / 10), previousVersionId: savedObs.observation.id,
  })))
  check(amendments.map((result) => result.status).sort().join(',') === '201,409', 'concurrent observation amendments produce one winner')
  const planRace = await Promise.all(['a', 'b'].map((suffix) => invoke(doctor, planPath, 'POST', { ...planBody,
    requestId: req(`plan-amend-${suffix}`), basePlanId: plan.id, instructions: `Synthetic revision ${suffix}` })))
  check(planRace.map((result) => result.status).sort().join(',') === '201,409', 'concurrent plan amendments produce one winner')
  const current = planRace.find((result) => result.status === 201).body.plan
  check(current.revision === 2, 'plan amendment is append-only revision two')
  await expect(reloaded, obsPath, 'POST', { ...observation, requestId: req('stale'), planId: plan.id }, 409, 'stale plan measurement denied', 'observation_plan_stale')
  const after = await expect(await login(nurse.userId), obsPath, 'GET', null, 200, 'fresh-session observation reload')
  check(after.plan.id === current.id && after.observations.length === 2 && after.observations.some((entry) => entry.id === savedObs.observation.id)
    && after.observations.some((entry) => entry.previousVersionId === savedObs.observation.id && entry.revision === 2), 'active plan and immutable measurement history persist')
  const plans = rows('observation_plans', [`encounter_id=${subject.encounterId}`])
  check(plans.length === 2 && plans.some((entry) => entry.$id === plan.id && entry.status === 'superseded' && !entry.active_encounter_id)
    && plans.some((entry) => entry.$id === current.id && entry.active_encounter_id === subject.encounterId), 'exactly one active plan and preserved superseded plan')
  await expect(reloaded, `${detailPath}/release`, 'POST', { requestId: req('release') }, 200, 'ward releases own synthetic claim')
  await expect(reloaded, obsPath, 'GET', null, 403, 'ward observation access revoked after release')
  console.log(`Completed synthetic run ${run}; fixtures retained for review, no historical encounter edited. Two synthetic beds remain reserved.`)
}

main().catch((error) => {
  // Only messages authored here or safe generic transport messages; never log stack/response.
  console.error(`FAIL ${run}: ${error instanceof Error && /^(?:CLI |fixture write guard|function |required synthetic|synthetic |session transport|execution requires|intended |only |unique |authenticated |first |exactly |both |one |persisted |two |no-bed |unclaimed |non-ward |ward |bed |reasoned |move |fresh |no plan|measurement |unassigned |treating |doctor |plan |concurrent |stale |active )/.test(error.message) ? error.message : 'unexpected failure; inspect locally without printing credentials or records'}`)
  process.exitCode = 1
})
