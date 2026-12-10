import { createHash } from 'node:crypto'

export const kinds = ['waiting_triage', 'waiting_consultation', 'unclaimed_work', 'unopened_result', 'result_review_pending', 'followup_pending']
export const hash = (value) => createHash('sha256').update(String(value)).digest('hex').slice(0, 24)
export const data = (row) => row ? { ...(row.data ?? row), $id: row.$id, $createdAt: row.$createdAt } : null
export const equal = (attribute, value) => ({ method: 'equal', attribute, values: [value] })
const openTask = new Set(['awaiting', 'queued', 'claimed', 'in_progress', 'blocked'])
const unclaimed = new Set(['awaiting', 'queued'])
const validId = (value) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/.test(value)
export const ruleKey = (facility, department, kind) => `rk_${hash(`${facility}:${department || '*'}:${kind}`)}`
export function latestRules(rows) {
  const latest = new Map()
  for (const row of rows.map(data)) {
    if (!kinds.includes(row.kind) || row.scope_key !== ruleKey(row.facility_id, row.department_id, row.kind)
      || !Number.isInteger(row.version) || row.version < 1 || row.validation_status !== 'synthetic_unvalidated'
      || !Number.isInteger(row.threshold_minutes) || row.threshold_minutes < 1 || row.threshold_minutes > 10080
      || typeof row.enabled !== 'boolean') throw new Error('invalid_alert_rule')
    const prior = latest.get(row.scope_key)
    if (!prior || row.version > prior.version) latest.set(row.scope_key, row)
    else if (prior.version === row.version) throw new Error('duplicate_alert_rule_version')
  }
  return [...latest.values()]
}
export function validateRule(input, staff) {
  const departmentId = input.departmentId || ''
  if (!kinds.includes(input.kind) || (departmentId && (!validId(departmentId) || !staff.departments.some(d => d.$id === departmentId)))
    || !Number.isInteger(input.thresholdMinutes) || input.thresholdMinutes < 1 || input.thresholdMinutes > 10080
    || !Number.isInteger(input.baseVersion) || input.baseVersion < 0 || typeof input.enabled !== 'boolean'
    || !validId(input.requestId) || input.validationStatus !== 'synthetic_unvalidated') return null
  return { departmentId, kind: input.kind, thresholdMinutes: input.thresholdMinutes, enabled: input.enabled, baseVersion: input.baseVersion, requestId: input.requestId }
}

// Only operational metadata. Result opening is a distinct condition from review-task completion.
export async function snapshot({ facilityId, listRows, getRow, now }) {
  const f = [equal('facility_id', facilityId)]
  const select = (...values) => ({ method: 'select', values: ['$id', '$createdAt', ...values] })
  const [departments, ruleRows, encounters, tasks, followups, assignments, results, orders] = await Promise.all([
    listRows('departments', [...f, equal('active', true)]), listRows('alert_rules', f),
    listRows('encounters', [...f, select('facility_id', 'status', 'arrival_at', 'treating_doctor_user_id')]),
    listRows('tasks', [...f, select('facility_id', 'encounter_id', 'kind', 'status', 'department_id', 'responsible_department_id', 'claimed_by', 'source_type', 'source_id')]),
    listRows('followups', [...f, select('facility_id', 'encounter_id', 'status', 'appointment_id', 'created_at')]),
    listRows('care_assignments', [...f, select('facility_id', 'encounter_id', 'user_id', 'role', 'department_id', 'scope', 'ended_at')]),
    listRows('lab_results', [...f, select('facility_id', 'encounter_id', 'status', 'verified_at', 'order_id', 'task_id')]),
    listRows('orders', [...f, select('facility_id', 'encounter_id', 'type')]),
  ])
  const own = rows => rows.map(data).filter(row => row.facility_id === facilityId)
  const ds = own(departments).filter(d => d.active), es = new Map(own(encounters).map(e => [e.$id, e]))
  const ts = own(tasks), taskMap = new Map(ts.map(t => [t.$id, t])), rs = new Map(own(results).map(r => [r.$id, r]))
  const activeAssignments = own(assignments).filter(a => !a.ended_at)
  const rules = latestRules(ruleRows.filter(row => data(row).facility_id === facilityId))
  const orderMap = new Map(own(orders).map(order => [order.$id, order]))
  const byRole = role => ds.filter(d => d.claim_role === role)
  const soleRole = role => byRole(role).length === 1 ? byRole(role)[0] : null
  const department = id => ds.find(d => d.$id === id)
  const conditions = new Map()
  const at = Date.parse(now())
  function add(kind, sourceId, dept, since, encounterId, taskId = '', resultVersionId = '', userId = '') {
    if (!dept || !validId(sourceId) || !validId(encounterId) || !Number.isFinite(Date.parse(since))) return
    const rule = rules.find(r => r.kind === kind && r.department_id === dept.$id)
      ?? rules.find(r => r.kind === kind && !r.department_id)
    if (!rule?.enabled || at - Date.parse(since) < rule.threshold_minutes * 60000) return
    const dedupe = `ad_${hash(`${facilityId}:${kind}:${sourceId}`)}`
    conditions.set(dedupe, { facility_id: facilityId, rule_id: rule.$id, kind, encounter_id: encounterId,
      task_id: taskId || null, result_version_id: resultVersionId || null,
      department_id: dept.$id, recipient_role: dept.claim_role, recipient_user_id: userId || null,
      recipient_scope: userId ? 'assigned_user' : 'department_role', source_id: sourceId,
      condition_since: new Date(Date.parse(since)).toISOString(), dedupe_key: dedupe })
  }
  for (const e of es.values()) {
    if (e.status === 'awaiting_triage') {
      const t = ts.find(t => t.encounter_id === e.$id && t.kind === 'triage' && unclaimed.has(t.status) && !t.claimed_by)
      if (t) add('waiting_triage', e.$id, department(t.responsible_department_id || t.department_id), e.arrival_at, e.$id, t.$id)
    } else if (e.status === 'awaiting_consultation') add('waiting_consultation', e.$id, soleRole('doctor'), e.arrival_at, e.$id)
  }
  for (const t of ts) {
    const e = es.get(t.encounter_id), dept = department(t.responsible_department_id || t.department_id)
    if (!e || !dept || !openTask.has(t.status)) continue
    if (['lab', 'pharmacy', 'admission', 'follow_up'].includes(t.kind) && unclaimed.has(t.status) && !t.claimed_by) {
      add('unclaimed_work', t.$id, dept, t.$createdAt, e.$id, t.$id)
    }
    if (t.kind !== 'result_review' || t.source_type !== 'lab_result' || dept.claim_role !== 'doctor') continue
    const result = rs.get(t.source_id), originalTask = result && taskMap.get(result.task_id)
    const order = result && orderMap.get(result.order_id)
    if (!result || result.status !== 'final' || result.encounter_id !== e.$id || !originalTask
      || !order || order.type !== 'lab' || order.encounter_id !== e.$id
      || originalTask.encounter_id !== e.$id || originalTask.kind !== 'lab' || originalTask.source_type !== 'order'
      || originalTask.source_id !== result.order_id) continue
    const assigned = activeAssignments.filter(a => a.encounter_id === e.$id && a.role === 'doctor'
      && a.scope === 'encounter' && a.department_id === dept.$id && a.user_id === e.treating_doctor_user_id)
    if (assigned.length !== 1) continue
    const recipient = assigned[0].user_id
    const ack = data(await getRow('result_acknowledgements', `ack_${hash(`${result.$id}:${recipient}`)}`))
    const opened = ack && ack.encounter_id === e.$id && ack.result_version_id === result.$id && ack.doctor_user_id === recipient && !!ack.opened_at
    if (!opened) add('unopened_result', result.$id, dept, result.verified_at, e.$id, t.$id, result.$id, recipient)
    add('result_review_pending', t.$id, dept, result.verified_at, e.$id, t.$id, result.$id, recipient)
  }
  for (const f of own(followups)) {
    if (f.status === 'requested' && !f.appointment_id && es.has(f.encounter_id))
      add('followup_pending', f.$id, soleRole('reception'), f.created_at || f.$createdAt, f.encounter_id)
  }
  return { conditions, rules }
}

export function canReceive(staff, condition, actorId) {
  return condition.facility_id === staff.facilityId
    && (staff.roleDepartmentIds[condition.recipient_role] || []).includes(condition.department_id)
    && (!condition.recipient_user_id || condition.recipient_user_id === actorId)
}

// Each active generation has a unique key. New generation uses prior generation count;
// concurrent workers collide on deterministic row ID. Resolution audit uses deterministic ID.
export async function reconcile({ facilityId, listRows, createRow, updateRow, atomic, audit, now, conditions }) {
  const existing = (await listRows('alerts', [equal('facility_id', facilityId)])).map(data)
  const history = new Map()
  for (const alert of existing) {
    const group = history.get(alert.dedupe_key) || []
    group.push(alert); history.set(alert.dedupe_key, group)
  }
  let opened = 0, resolved = 0, conflicts = 0
  const sameRecipient = (a,b) => a.department_id === b.department_id && a.recipient_role === b.recipient_role
    && (a.recipient_user_id || '') === (b.recipient_user_id || '') && a.rule_id === b.rule_id
  for (const alert of existing.filter(a => a.status === 'active')) {
    const current = conditions.get(alert.dedupe_key)
    if (current && sameRecipient(alert,current)) continue
    try {
      await atomic(async tx => {
        await updateRow('alerts', alert.$id, { status: 'resolved', active_dedupe_key: null, resolved_at: now() }, tx)
        await audit('system_operations', 'operational_alert_resolved', 'alert', alert.$id, 'condition_ended_or_changed', tx, `ar_${hash(alert.$id)}`)
      }); alert.status = 'resolved'; resolved++
    } catch (error) { if (error.status !== 409) throw error; conflicts++ }
  }
  for (const [key, condition] of conditions) {
    const group = history.get(key) || []
    if (group.some(a => a.status === 'active')) continue
    const generation = Math.max(0, ...group.map(a => Number(a.generation) || 0)) + 1
    const id = `al_${hash(`${key}:${generation}`)}`
    try {
      await atomic(async tx => {
        await createRow('alerts', id, { ...condition, generation, status: 'active', active_dedupe_key: key, opened_at: now(), resolved_at: null }, tx)
        // Completed means the private, authorized in-app inbox row was committed,
        // not that any person opened it or that external delivery occurred.
        // Store no user identifiers or clinical narrative in the delivery marker.
        await createRow('outbox_jobs', `ob_${hash(`alert:${id}`)}`, {
          kind: 'operational_alert_in_app', source_type: 'alert', source_id: id,
          source_version: generation, recipient_scope: condition.recipient_scope,
          status: 'completed', attempts: 1, next_attempt_at: null,
          dedupe_key: `operational_alert_in_app:${id}`, last_error_code: '',
        }, tx)
        await audit('system_operations', 'operational_alert_opened', 'alert', id, condition.kind, tx, `ao_${hash(id)}`)
      }); opened++
    } catch (error) { if (error.status !== 409) throw error; conflicts++ }
  }
  return { opened, resolved, conflicts }
}
