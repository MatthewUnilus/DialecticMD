// Synthetic development acceptance only. No clinical use, provider calls, or API keys.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHostedCli, PIN, equal } from './lib/operations-hosted.mjs'
import { kinds, hash, ruleKey, latestRules } from '../functions/operations/src/alerts.js'

const departments = Object.freeze({ triage_nurse: 'dev-triage-dept', doctor: 'dev-doctor-dept', lab_staff: 'dev-lab-dept', reception: 'dev-reception-dept' })
const kindDepartment = Object.freeze({ waiting_triage: departments.triage_nurse, waiting_consultation: departments.doctor, unclaimed_work: departments.lab_staff, unopened_result: departments.doctor, result_review_pending: departments.doctor, followup_pending: departments.reception })
const enabledKey = 'DIALECTICMD_OPERATIONS_SYNTHETIC_ENABLED'
const encountersKey = 'DIALECTICMD_OPERATIONS_SYNTHETIC_ENCOUNTERS'
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
export const nextScheduledMinute = (now = Date.now()) => new Date(Math.ceil((now + 90000) / 60000) * 60000).toISOString()

export function buildFixturePlan(runId, actors, at = Date.now()) {
  assert.match(runId, /^op22_[a-f0-9]{8,16}$/, 'invalid_run_id')
  const id = name => `${runId}_${name}`
  const ids = Object.fromEntries(['patient', 'triageEncounter', 'consultEncounter', 'workEncounter', 'resultEncounter', 'followupEncounter', 'triageTask', 'workTask', 'originalTask', 'reviewTask', 'order', 'result', 'assignment', 'followup'].map(name => [name, id(name)]))
  ids.ack = `ack_${hash(`${ids.result}:${actors.doctor}`)}`
  const old = new Date(at - 120000).toISOString(), rows = []
  const add = (table, id, data) => rows.push({ table, id, data })
  const f = { facility_id: PIN.facility }
  add('patients', ids.patient, { ...f, display_name: 'Synthetic operations acceptance', name_search: 'synthetic operations acceptance', phone: '260000000022', phone_search: '260000000022', created_by: actors.admin, version: 1 })
  for (const [name, status] of [['triageEncounter', 'awaiting_triage'], ['consultEncounter', 'awaiting_consultation'], ['workEncounter', 'discharged'], ['resultEncounter', 'discharged'], ['followupEncounter', 'discharged']]) {
    add('encounters', ids[name], { ...f, patient_id: ids.patient, kind: 'walk_in', created_by: actors.admin, arrival_at: old, queue_timing_at: old, status, care_stage: status === 'discharged' ? 'discharged' : 'outpatient', treating_doctor_user_id: name === 'resultEncounter' ? actors.doctor : null, version: 1 })
  }
  const task = (name, encounter, kind, department, status, sourceType, sourceId) => add('tasks', ids[name], { ...f, encounter_id: ids[encounter], kind, department_id: department, responsible_department_id: department, source_type: sourceType, source_id: sourceId, status, version: 1 })
  task('triageTask', 'triageEncounter', 'triage', departments.triage_nurse, 'queued', 'encounter', ids.triageEncounter)
  task('workTask', 'workEncounter', 'lab', departments.lab_staff, 'queued', 'order', ids.order)
  task('originalTask', 'resultEncounter', 'lab', departments.lab_staff, 'completed', 'order', ids.order)
  task('reviewTask', 'resultEncounter', 'result_review', departments.doctor, 'queued', 'lab_result', ids.result)
  add('orders', ids.order, { ...f, encounter_id: ids.resultEncounter, ordering_doctor_id: actors.doctor, type: 'lab', destination_department_id: departments.lab_staff, request_text: 'SYNTHETIC ACCEPTANCE ONLY', status: 'completed', placed_at: old })
  add('lab_results', ids.result, { ...f, encounter_id: ids.resultEncounter, order_id: ids.order, task_id: ids.originalTask, result_text: 'SYNTHETIC ACCEPTANCE ONLY', status: 'final', revision: 1, entered_by: actors.admin, entered_at: old, verified_by: actors.admin, verified_at: old })
  add('care_assignments', ids.assignment, { ...f, encounter_id: ids.resultEncounter, user_id: actors.doctor, role: 'doctor', department_id: departments.doctor, scope: 'encounter', started_at: old })
  add('followups', ids.followup, { ...f, encounter_id: ids.followupEncounter, requested_by: actors.doctor, department_id: departments.doctor, assigned_doctor_id: actors.doctor, status: 'requested', revision: 1, created_at: old, updated_at: old })
  const ownedRows = {}
  for (const row of rows) (ownedRows[row.table] ||= []).push(row.id)
  ownedRows.result_acknowledgements = [ids.ack]
  const encounterIds = ownedRows.encounters
  assert.ok(rows.every(row => row.id.length <= 36), 'fixture_id_too_long')
  return { runId, ids, rows, ownedRows, encounterIds }
}

// All shutdown steps are attempted. Only fixed safe errors escape to stdout/stderr.
export async function withSafetyShutdown(run, shutdown, onFailure = () => {}) {
  let failed = false, result
  const report = (label, cause) => { try {
    const first = cause?.message?.split('\n')[0] || ''
    const diagnostic = cause?.diagnostic || (/^[a-z_]+(?::[A-Za-z_]+)?$/.test(first) ? first : undefined)
    const counts = cause?.code === 'ERR_ASSERTION' && typeof cause.actual === 'number' && typeof cause.expected === 'number' ? { actual: cause.actual, expected: cause.expected } : undefined
    onFailure(label, diagnostic, counts)
  } catch { /* diagnostics cannot prevent cleanup */ } }
  try { result = await run() } catch (cause) { failed = true; report('run', cause) }
  finally { for (const [index, action] of shutdown.entries()) { try { await action() } catch { failed = true; report(`shutdown_${index}`) } } }
  if (failed) throw new Error('acceptance_or_cleanup_failed')
  return result
}

export function assertScheduledExecution(execution) {
  assert.equal(execution.status, 'completed', 'scheduled_execution_incomplete')
  assert.equal(execution.trigger, 'schedule', 'real_schedule_trigger_required')
  assert.equal(execution.responseStatusCode, 200, 'scheduled_worker_failed')
  assert.ok(!execution.userId, 'scheduled_worker_must_have_no_user')
  // Appwrite may omit responseBody when Function logging is disabled. The
  // acceptance harness proves no-op behavior from exact persisted readbacks.
  return execution
}

export function assertReviewedDeploymentId(id) {
  assert.ok(typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/.test(id), 'reviewed_deployment_required')
  return id
}

export function sessionLoginRequest(credential) {
  if (credential.tokenSecret) return { path: '/account/sessions/token', method: 'PUT', body: { tokenId: credential.tokenId, secret: credential.tokenSecret } }
  return { path: '/account/sessions/email', method: 'POST', body: { email: credential.email, password: credential.password } }
}

function loadCredentials(path) {
  assert.ok(path, 'credentials_file_required')
  const base = realpathSync(tmpdir()), actual = realpathSync(path)
  assert.ok(actual.startsWith(base + sep), 'credentials_must_be_in_scratch')
  assert.equal(statSync(actual).mode & 0o077, 0, 'credentials_must_be_private')
  const credentials = JSON.parse(readFileSync(actual, 'utf8').replace(/^\uFEFF/, ''))
  for (const role of ['admin', 'doctor', 'doctor2', 'nurse']) {
    const c = credentials[role]
    assert.ok(c && c.userId && ((c.email && c.password) || c.sessionSecret || (c.tokenId && c.tokenSecret)), 'fixture_credential_missing')
    assert.ok(Object.keys(c).every(key => ['userId', 'email', 'password', 'sessionSecret', 'tokenId', 'tokenSecret'].includes(key)), 'unsupported_credential_fields')
  }
  assert.match(credentials.admin.userId, /^(op22_|synthetic-)[A-Za-z0-9._-]+$/, 'fresh_synthetic_admin_required')
  assert.equal(credentials.doctor.userId, 'dev-doctor-user')
  assert.equal(credentials.doctor2.userId, 'dev-doctor-user-2')
  assert.equal(credentials.nurse.userId, 'dev-nurse-user')
  return credentials
}

export async function runHostedAcceptance(credentialsPath, expectedDeployment = undefined) {
  assertReviewedDeploymentId(expectedDeployment)
  const credentials = loadCredentials(credentialsPath)
  const plan = buildFixturePlan(`op22_${randomBytes(4).toString('hex')}`, { admin: credentials.admin.userId, doctor: credentials.doctor.userId })
  const directory = mkdtempSync(join(tmpdir(), `${plan.runId}-`)), manifestPath = join(directory, 'manifest.json')
  const manifest = { runId: plan.runId, pin: PIN, mode: 'synthetic_only', ownedRows: plan.ownedRows, checks: [], ruleAttempts: [], scheduledExecutionId: null, stage: 'trusted_preflight', failures: [], finalSafetyVerified: false, status: 'running', workerReplies: [], unchecked: ['clinical_suitability', 'provider_delivery', 'slice23_reports', 'hourly_interval_dispatch'] }
  const save = () => writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 })
  const pass = label => { manifest.checks.push(label); manifest.stage = label; save(); console.log(`PASS ${label}`) }
  const cli = createHostedCli({ execute: true, ownedRows: plan.ownedRows })
  const sessions = {}, rules = [], headers = { 'X-Appwrite-Project': PIN.project, 'Content-Type': 'application/json', Origin: 'http://localhost:5174' }
  let activationAttempted = false
  let selectedDeployment = expectedDeployment
  save()
  async function api(path, auth, method = 'GET', body) {
    const result = await fetch(PIN.endpoint + path, { method, headers: { ...headers, ...(auth || {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(150000) })
    const data = await result.json().catch(() => ({}))
    return { status: result.status, data, response: result }
  }
  async function signIn(role) {
    const credential = credentials[role]
    let auth, sessionId
    if (credential.sessionSecret) auth = { 'X-Appwrite-Session': credential.sessionSecret }
    else {
      const request = sessionLoginRequest(credential)
      const login = await api(request.path, null, request.method, request.body)
      assert.equal(login.status, 201, 'fixture_login_failed')
      const cookie = login.response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
      assert.ok(cookie, 'fixture_session_cookie_missing'); auth = { Cookie: cookie }; sessionId = login.data.$id
    }
    sessions[role] = { auth, sessionId }
    const account = await api('/account', auth)
    assert.equal(account.status, 200, 'fixture_identity_readback_failed'); assert.equal(account.data.$id, credential.userId, 'fixture_identity_mismatch')
    if (!sessionId) {
      const current = await api('/account/sessions/current', auth)
      assert.equal(current.status, 200, 'fixture_session_readback_failed'); sessions[role].sessionId = current.data.$id
    }
  }
  async function execute(role, path, method = 'GET', body) {
    const result = await api(`/functions/${PIN.function}/executions`, sessions[role]?.auth, 'POST', { async: false, path, method, body: body === undefined ? '' : JSON.stringify(body) })
    if (result.status !== 201) return { status: result.status, data: {} }
    assert.equal(result.data.status, 'completed', 'execution_incomplete')
    let data
    try { data = JSON.parse(result.data.responseBody) } catch { throw new Error('execution_response_invalid') }
    return { status: result.data.responseStatusCode, data }
  }
  const expect = (result, expected) => { assert.ok([expected].flat().includes(result.status), 'unexpected_hosted_status'); return result.data }
  const tick = async () => {
    const result = expect(await execute('admin', '/synthetic/tick', 'POST', { syntheticOnly: true }), 200)
    manifest.workerReplies.push({ opened: result.opened, resolved: result.resolved, conflicts: result.conflicts,
      conditionsDetected: result.conditionsDetected, conditionKinds: result.conditionKinds }); save()
    return result
  }
  async function saveRule(attempt) {
    manifest.ruleAttempts.push({ id: attempt.id, requestId: attempt.input.requestId, kind: attempt.input.kind, enabled: attempt.input.enabled, version: attempt.input.baseVersion + 1 }); save()
    const first = expect(await execute('admin', '/alert-rules', 'POST', attempt.input), [200, 201])
    assert.equal(first.rule.id, attempt.id, 'rule_id_mismatch')
    const row = await cli.getRow('alert_rules', attempt.id)
    assert.equal(row.facility_id, PIN.facility); assert.equal(row.updated_by, credentials.admin.userId)
    assert.equal(row.enabled, attempt.input.enabled); assert.equal(row.threshold_minutes, attempt.input.thresholdMinutes)
    assert.equal(row.version, attempt.input.baseVersion + 1); assert.deepEqual(row.$permissions, [])
    const receiptId = `rcp_${hash(`${credentials.admin.userId}:save_alert_rule:${attempt.input.requestId}`)}`
    const receipt = await cli.getRow('command_receipts', receiptId)
    assert.equal(receipt.resulting_resource_ids, attempt.id); assert.equal(receipt.actor_user_id, credentials.admin.userId); assert.deepEqual(receipt.$permissions, [])
    return first
  }
  const stage = name => { manifest.stage = name; save() }
  async function verifyDeployment(id = selectedDeployment) {
    const fn = await cli.functionMetadata()
    const target = id || fn.deploymentId
    const deployment = await cli.deploymentMetadata(target)
    assert.equal(fn.deploymentId, target, 'selected_deployment_mismatch')
    assert.equal(fn.live, true, 'function_configuration_not_deployed')
    assert.equal(fn.runtime, 'node-22', 'runtime_mismatch'); assert.equal(fn.entrypoint, 'src/main.js', 'entrypoint_mismatch')
    assert.equal(deployment.$id, target); assert.equal(deployment.status, 'ready', 'deployment_not_ready')
    assert.equal(deployment.entrypoint, 'src/main.js', 'deployment_entrypoint_mismatch')
    selectedDeployment = target
    manifest.expectedDeployment = target; save()
  }
  async function redeployCurrentConfiguration() {
    const before = await cli.functionMetadata()
    assert.equal(before.enabled, false, 'function_must_be_disabled_for_redeployment')
    assert.ok(before.deploymentId, 'selected_deployment_required')
    const created = await cli.createDuplicateDeployment(before.deploymentId)
    const deadline = Date.now() + 240000
    let deployment
    do {
      deployment = await cli.deploymentMetadata(created.$id)
      if (deployment.status === 'ready') break
      if (deployment.status === 'failed') throw new Error('deployment_build_failed')
      await delay(3000)
    } while (Date.now() < deadline)
    assert.equal(deployment.status, 'ready', 'deployment_build_timeout')
    await cli.selectDeployment(created.$id)
    selectedDeployment = created.$id
    await verifyDeployment(created.$id)
  }
  const fixtureAlerts = () => cli.listRows('alerts', [equal('facility_id', PIN.facility), equal('encounter_id', plan.encounterIds)])
  async function verifyAlerts(expectedActive, expectedRows) {
    const alerts = await fixtureAlerts()
    assert.equal(alerts.length, expectedRows, 'alert_history_count_mismatch')
    assert.deepEqual(alerts.filter(a => a.status === 'active').map(a => a.kind).sort(), [...expectedActive].sort(), 'active_alert_kinds_mismatch')
    for (const alert of alerts) {
      assert.deepEqual(alert.$permissions, []); assert.ok(plan.encounterIds.includes(alert.encounter_id)); assert.equal(alert.facility_id, PIN.facility)
      assert.equal(alert.$id, `al_${hash(`${alert.dedupe_key}:${alert.generation}`)}`)
      const outbox = await cli.listRows('outbox_jobs', [equal('source_id', alert.$id), equal('kind', 'operational_alert_in_app')])
      assert.equal(outbox.length, 1, 'duplicate_outbox'); assert.equal(outbox[0].status, 'completed'); assert.deepEqual(outbox[0].$permissions, [])
      const audits = await cli.listRows('audit_events', [equal('resource_id', alert.$id), equal('action', 'operational_alert_opened')])
      assert.equal(audits.length, 1, 'duplicate_open_audit'); assert.deepEqual(audits[0].$permissions, [])
      if (alert.status === 'resolved') {
        const resolved = await cli.listRows('audit_events', [equal('resource_id', alert.$id), equal('action', 'operational_alert_resolved')])
        assert.equal(resolved.length, 1, 'duplicate_resolution_audit')
      }
    }
    manifest.alertIds = alerts.map(a => a.$id); save()
    return alerts
  }
  async function disableAttemptedRules() {
    // Gate remains enabled until these authenticated rule commands finish.
    const failures = []
    for (const rule of rules) {
      try {
        const rows = await cli.listRows('alert_rules', [equal('$id', rule.id)])
        if (!rows.length) continue
        assert.equal(rows.length, 1); assert.equal(rows[0].updated_by, credentials.admin.userId)
        const key = ruleKey(PIN.facility, rule.input.departmentId, rule.input.kind)
        const all = latestRules(await cli.listRows('alert_rules', [equal('facility_id', PIN.facility)]))
        assert.equal(all.find(r => r.scope_key === key)?.$id, rule.id, 'rule_changed_concurrently')
        const input = { ...rule.input, enabled: false, baseVersion: rule.input.baseVersion + 1, requestId: `${plan.runId}_off_${kinds.indexOf(rule.input.kind)}` }
        const id = `rl_${hash(`${key}:${input.baseVersion + 1}`)}`
        await saveRule({ input, id })
      } catch { failures.push(rule.id) }
    }
    assert.equal(failures.length, 0, 'rule_cleanup_failed')
  }
  try {
    await cli.preflight(); await verifyDeployment()
    const configuration = await cli.configurationVariables()
    assert.equal(configuration.find(v => v.key === 'DIALECTICMD_DATABASE_ID')?.value, PIN.database)
    assert.equal(configuration.find(v => v.key === 'DIALECTICMD_OPERATIONS_FACILITY_ID')?.value, PIN.facility)
    const initialGates = await cli.gates()
    assert.equal(initialGates.find(v => v.key === enabledKey).value, 'false', 'initial_gate_must_be_disabled')
    assert.equal(initialGates.find(v => v.key === encountersKey).value, '[]', 'initial_allowlist_must_be_empty')
    const fn = await cli.functionMetadata()
    assert.equal(fn.enabled, false, 'function_must_start_disabled'); assert.equal(fn.interval, 0, 'interval_must_start_disabled')
    assert.deepEqual(fn.events, []); assert.equal(fn.schedule || '', '')
    assert.deepEqual([...fn.scopes].sort(), ['rows.read', 'rows.write', 'tables.read', 'teams.read']); assert.deepEqual(fn.execute, ['users']); assert.equal(fn.logging, false)
    const schema = JSON.parse(readFileSync(new URL('../functions/operations/schema.json', import.meta.url), 'utf8'))
    for (const spec of schema.tables) {
      const table = await cli.metadata(spec.id)
      assert.equal(table.enabled, true); assert.equal(table.rowSecurity, true); assert.deepEqual(table.$permissions, [])
      for (const column of spec.columns) {
        const found = table.columns.find(c => c.key === column.key)
        assert.ok(found && found.status === 'available', 'column_unavailable')
        assert.equal(found.type, column.type, 'column_type_mismatch'); assert.equal(found.required, column.required, 'column_required_mismatch')
      }
      for (const index of spec.indexes) {
        const found = table.indexes.find(i => i.key === index.key)
        assert.ok(found && found.status === 'available' && found.type === index.type, 'required_index_unavailable')
        assert.deepEqual(found.columns ?? found.attributes, index.columns, 'index_columns_mismatch')
      }
    }
    for (const tableId of Object.keys(plan.ownedRows)) {
      const table = await cli.metadata(tableId)
      assert.equal(table.enabled, true); assert.equal(table.rowSecurity, true); assert.deepEqual(table.$permissions, [])
      assert.ok(table.columns.every(column => column.status === 'available'), 'dependency_column_unavailable')
      const sample = plan.rows.find(row => row.table === tableId)?.data || { result_version_id: plan.ids.result, encounter_id: plan.ids.resultEncounter, doctor_user_id: credentials.doctor.userId, opened_at: new Date().toISOString() }
      for (const column of table.columns.filter(column => column.required)) assert.ok(column.key in sample, 'dependency_required_column_missing')
      if (['tasks', 'followups', 'care_assignments', 'lab_results', 'orders'].includes(tableId)) {
        assert.ok(table.indexes.some(index => index.status === 'available' && JSON.stringify(index.columns ?? index.attributes) === '["facility_id","encounter_id"]'), 'dependency_scope_index_unavailable')
      }
    }
    const initialRules = latestRules(await cli.listRows('alert_rules', [equal('facility_id', PIN.facility)]))
    assert.ok(initialRules.every(rule => rule.enabled === false), 'preexisting_enabled_rule_refused')
    // No auth or fixture mutation has happened before all trusted preflight checks.
    await withSafetyShutdown(async () => {
      activationAttempted = true
      stage('authentication')
      for (const role of ['admin', 'doctor', 'doctor2', 'nurse']) await signIn(role)
      for (const [role, id] of Object.entries(departments)) {
        const department = await cli.getRow('departments', id)
        assert.equal(department.facility_id, PIN.facility); assert.equal(department.active, true); assert.equal(department.claim_role, role)
      }
      stage('fixture_creation')
      for (const row of plan.rows) await cli.createRow(row.table, row.id, row.data)
      pass('exact private synthetic fixture creation and readback')
      await cli.setGate(encountersKey, JSON.stringify(plan.encounterIds))
      await cli.setGate(enabledKey, 'true')
      stage('activation'); await redeployCurrentConfiguration(); await verifyDeployment()
      await cli.setFunctionActive(true)
      pass('pinned synthetic-only activation and least-privilege scopes')
      const adminView = expect(await execute('admin', '/alert-rules'), 200)
      assert.equal(adminView.canEdit, true)
      for (const kind of kinds) {
        const departmentId = kindDepartment[kind], scope = ruleKey(PIN.facility, departmentId, kind)
        const baseVersion = initialRules.find(r => r.scope_key === scope)?.version || 0
        const input = { kind, departmentId, baseVersion, thresholdMinutes: 1, enabled: true, validationStatus: 'synthetic_unvalidated', requestId: `${plan.runId}_on_${kinds.indexOf(kind)}` }
        const rule = { input, id: `rl_${hash(`${scope}:${baseVersion + 1}`)}` }
        rules.push(rule); await saveRule(rule)
        const replay = expect(await execute('admin', '/alert-rules', 'POST', input), 200)
        assert.equal(replay.replayed, true); assert.equal(replay.rule.id, rule.id)
        expect(await execute('admin', '/alert-rules', 'POST', { ...input, thresholdMinutes: 2 }), 409)
        expect(await execute('admin', '/alert-rules', 'POST', { ...input, requestId: `${plan.runId}_stale_${kinds.indexOf(kind)}` }), 409)
      }
      pass('six one-minute rules: private readbacks, receipt replay, request conflict and stale version')
      expect(await execute(null, '/synthetic/tick', 'POST', { syntheticOnly: true }), [401, 403])
      expect(await execute('doctor', '/synthetic/tick', 'POST', { syntheticOnly: true }), 403)
      expect(await execute('admin', '/synthetic/tick', 'POST', {}), 400)
      for (const role of ['admin', 'doctor', 'nurse']) expect(await execute(role, '/worker/tick', 'POST', {}), 403)
      expect(await execute('doctor', '/alert-rules', 'POST', rules[0].input), 403)
      expect(await execute('admin', '/operations/overview'), 404)
      pass('anonymous, recipient worker, admin worker, unprivileged rules and Slice23 denial')
      // $createdAt cannot be backdated via create-row. Wait against the exact task readback.
      stage('threshold_wait')
      const work = await cli.getRow('tasks', plan.ids.workTask)
      await delay(Math.max(0, Date.parse(work.$createdAt) + 61000 - Date.now()))
      stage('concurrent_ticks')
      const concurrent = await Promise.all([tick(), tick(), tick()])
      assert.ok(concurrent.every(result => Number.isInteger(result.opened)))
      assert.ok(concurrent.every(result => result.conditionsDetected === 6), 'synthetic_condition_count_mismatch')
      assert.ok(concurrent.every(result => JSON.stringify(result.conditionKinds) === JSON.stringify([...kinds].sort())), 'synthetic_condition_kinds_mismatch')
      const first = await verifyAlerts(kinds, 6)
      await tick(); await verifyAlerts(kinds, 6)
      pass('hosted concurrent admin ticks and retry: one alert, completed outbox and opened audit per condition')
      const doctorAlerts = expect(await execute('doctor', '/alerts'), 200).alerts
      const doctor2Alerts = expect(await execute('doctor2', '/alerts'), 200).alerts
      const nurseAlerts = expect(await execute('nurse', '/alerts'), 200).alerts
      assert.deepEqual(doctorAlerts.map(a => a.kind).sort(), ['result_review_pending', 'unopened_result', 'waiting_consultation'])
      assert.deepEqual(doctor2Alerts.map(a => a.kind), ['waiting_consultation'])
      assert.ok(nurseAlerts.some(a => a.kind === 'waiting_triage'))
      assert.ok(nurseAlerts.every(a => ['waiting_triage', 'followup_pending'].includes(a.kind)))
      for (const role of ['doctor', 'doctor2', 'nurse']) for (const table of ['alerts', 'alert_rules']) {
        const id = table === 'alerts' ? first[0].$id : rules[0].id
        const denied = await api(`/tablesdb/${PIN.database}/tables/${table}/rows/${id}`, sessions[role].auth)
        expect(denied, [401, 403, 404])
      }
      pass('recipient filtering, assigned-doctor-only result alerts and direct private row denial')
      // A scheduled execution is not an authenticated synthetic tick and is never spoofed with headers.
      const scheduledAt = nextScheduledMinute()
      const executionId = await cli.scheduleTick(scheduledAt)
      manifest.scheduledExecutionId = executionId; save()
      const deadline = Date.parse(scheduledAt) + 150000
      let scheduled
      do {
        await delay(3000); scheduled = await cli.getExecution(executionId)
        if (['completed', 'failed'].includes(scheduled.status)) break
      } while (Date.now() < deadline)
      assertScheduledExecution(scheduled)
      const scheduledAlerts = await verifyAlerts(kinds, 6)
      assert.deepEqual(scheduledAlerts.map(a => [a.$id, a.status, a.generation]).sort(), first.map(a => [a.$id, a.status, a.generation]).sort(), 'scheduled_tick_duplicated_alerts')
      pass('real future-minute scheduled execution: trigger schedule, no user and deduplicated readbacks')
      await cli.createRow('result_acknowledgements', plan.ids.ack, { result_version_id: plan.ids.result, encounter_id: plan.ids.resultEncounter, doctor_user_id: credentials.doctor.userId, opened_at: new Date().toISOString() })
      await tick(); await verifyAlerts(kinds.filter(k => k !== 'unopened_result'), 6)
      pass('opening acknowledgement resolves unopened result but retains review-pending')
      await cli.updateRow('tasks', plan.ids.reviewTask, { status: 'completed', completed_at: new Date().toISOString() })
      await tick(); await verifyAlerts(kinds.filter(k => !['unopened_result', 'result_review_pending'].includes(k)), 6)
      pass('review task completion resolves review-pending independently')
      await cli.updateRow('tasks', plan.ids.workTask, { status: 'claimed', claimed_by: credentials.admin.userId })
      await tick()
      await cli.updateRow('tasks', plan.ids.workTask, { status: 'queued', claimed_by: null })
      await tick(); const recurrence = await verifyAlerts(['waiting_triage', 'waiting_consultation', 'unclaimed_work', 'followup_pending'], 7)
      assert.deepEqual(recurrence.filter(a => a.kind === 'unclaimed_work').map(a => a.generation).sort(), [1, 2])
      pass('retained discharged work and queued-task recurrence open generation two without duplicates')
      manifest.status = 'checks_passed'; save()
    }, [
      async () => { if (rules.length) await disableAttemptedRules() },
      async () => { if (activationAttempted) await cli.setFunctionActive(false) },
      async () => { if (activationAttempted) await cli.setGate(enabledKey, 'false') },
      async () => { if (activationAttempted) await cli.setGate(encountersKey, '[]') },
      async () => { if (activationAttempted) await redeployCurrentConfiguration() },
      async () => {
        const failures = [], deleted = []
        // Exact created-set deletion only. Evidence alerts/outbox/audits stay private.
        for (const table of ['result_acknowledgements', 'followups', 'care_assignments', 'lab_results', 'tasks', 'orders', 'encounters', 'patients']) {
          for (const id of plan.ownedRows[table] || []) {
            try { if (await cli.deleteCreatedRow(table, id)) deleted.push(`${table}/${id}`) } catch { failures.push(`${table}/${id}`) }
          }
        }
        manifest.deletedFixtureRows = deleted; manifest.fixtureCleanupFailures = failures; save()
        assert.equal(failures.length, 0, 'fixture_cleanup_failed')
      },
      async () => {
        const failures = []
        for (const [role, session] of Object.entries(sessions)) {
          if (credentials[role].sessionSecret) continue // Borrowed session belongs to its caller.
          try {
            const path = `/account/sessions/${encodeURIComponent(session.sessionId)}`
            expect(await api(path, session.auth, 'DELETE'), 204)
            expect(await api(path, session.auth), [401, 403, 404])
          } catch { failures.push(role) }
        }
        assert.equal(failures.length, 0, 'session_cleanup_failed')
      },
      async () => {
        const gates = await cli.gates(), fn = await cli.functionMetadata()
        assert.equal(gates.find(v => v.key === enabledKey).value, 'false'); assert.equal(gates.find(v => v.key === encountersKey).value, '[]')
        assert.equal(fn.enabled, false); assert.equal(fn.interval, 0); assert.equal(fn.live, true)
        assert.equal(fn.deploymentId, selectedDeployment, 'safe_deployment_must_be_selected')
        const deployment = await cli.deploymentMetadata(selectedDeployment)
        assert.equal(deployment.status, 'ready', 'safe_deployment_not_ready')
        const current = latestRules(await cli.listRows('alert_rules', [equal('facility_id', PIN.facility)]))
        assert.ok(current.every(rule => rule.enabled === false), 'enabled_threshold_retained')
        manifest.finalSafetyVerified = true; save()
      },
    ], (label, diagnostic, counts) => { manifest.failures.push({ phase: label, stage: manifest.stage, diagnostic, counts }); save() })
    manifest.status = 'passed'; save()
    console.log(JSON.stringify({ status: 'passed', checks: manifest.checks.length, finalSafetyVerified: true, manifestPath }))
  } catch {
    manifest.status = 'failed'; save()
    console.error(JSON.stringify({ status: 'failed', code: 'acceptance_or_cleanup_failed', finalSafetyVerified: manifest.finalSafetyVerified, manifestPath }))
    throw new Error('acceptance_or_cleanup_failed')
  }
  return manifest
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2)
  if (!args.includes('--execute-synthetic')) {
    console.log(JSON.stringify({ mode: 'plan', mutations: false, pin: PIN, required: '--execute-synthetic --credentials=/absolute/scratch/private.json --deployment=<reviewed-ready-deployment-id>', plannedKinds: kinds, safety: 'Only exact new fixture rows; final gate false, encounters [], function disabled interval 0, synthetic rules disabled. No provider or clinical use.' }))
  } else {
    const path = args.find(arg => arg.startsWith('--credentials='))?.slice('--credentials='.length)
    const deployment = args.find(arg => arg.startsWith('--deployment='))?.slice('--deployment='.length)
    let deploymentValid = true
    try { assertReviewedDeploymentId(deployment) } catch { deploymentValid = false }
    if (!deploymentValid) {
      console.error('reviewed_deployment_required')
      process.exitCode = 1
    } else {
      runHostedAcceptance(path, deployment).catch(() => { process.exitCode = 1 })
    }
  }
}
