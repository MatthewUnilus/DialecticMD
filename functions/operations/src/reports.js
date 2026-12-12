const value = row => row?.data ?? row
const equal = (attribute, ...values) => ({ method: 'equal', attribute, values })
const validId = text => typeof text === 'string' && /^[a-zA-Z0-9._-]{1,36}$/.test(text)
const done = new Set(['completed', 'cancelled', 'canceled'])
const taskStatus = new Set(['awaiting', 'queued', 'claimed', 'in_progress', 'blocked', 'completed', 'cancelled', 'canceled'])
const securityActions = new Set([
  'access_request_submitted', 'access_request_rejection_started', 'access_request_rejected',
  'staff_provisioning_started', 'staff_provisioned', 'staff_provisioning_failed',
  'staff_status_change_started', 'staff_reactivated', 'staff_deactivated', 'staff_role_change_started', 'staff_role_changed',
])
const clinicalActions = new Set([
  'patient_checked_in', 'triage_task_claimed', 'triage_claim_released', 'triage_urgency_confirmed', 'triage_detail_viewed',
  'consultation_claimed', 'consultation_claim_released', 'consultation_detail_viewed', 'consultation_note_draft_saved',
  'consultation_note_signed', 'consultation_note_amended', 'consultation_completed', 'care_assignment_started', 'care_assignment_ended',
  'lab_handoff_sent', 'pharmacy_handoff_sent', 'admission_handoff_sent', 'lab_task_claimed', 'lab_task_viewed', 'lab_result_viewed',
  'lab_result_draft_saved', 'lab_result_verified', 'final_lab_result_previewed', 'final_lab_result_opened', 'result_review_task_created',
  'ward_task_claimed', 'ward_task_claim_released', 'ward_admission_viewed', 'ward_bed_assignment_changed', 'ward_observations_viewed',
  'observation_recorded', 'observation_amended', 'dispense_status_recorded', 'dispense_record_viewed', 'dispense_status_viewed',
  'discharge_signed', 'patient_publication_released', 'patient_publication_viewed',
  'consultation_summary_viewed', 'consultation_summary_request', 'consultation_summary_edit', 'consultation_summary_sign',
])

function page(rows, params) {
  const raw = params.get('page') || '1'
  if (!/^\d{1,4}$/.test(raw) || Number(raw) < 1) return null
  const index = Number(raw)
  const sorted = rows.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || a.id.localeCompare(b.id))
  if (index === 200 && sorted.length > index * 25) return null
  return { events: sorted.slice((index - 1) * 25, index * 25), page: index, hasNext: sorted.length > index * 25 }
}

function event(row) {
  const data = value(row)
  if (!['success', 'failed', 'denied'].includes(data.outcome) || !Number.isFinite(Date.parse(data.occurred_at))) return null
  // Explicit projection: no reason, resource identifier, actor identifier, or clinical text.
  return { id: String(row.$id), action: data.action, outcome: data.outcome, occurredAt: data.occurred_at }
}

export function createReports({ staff, actorId, params, res, listRows, getRow, audit, reauthorize = async () => staff, now }) {
  const response = (status, body) => res.json(body, status, { 'cache-control': 'no-store' })
  const facility = staff.facilityId
  const within = row => value(row)?.facility_id === facility
  const departmentIds = new Set(staff.departments.filter(within).map(row => row.$id))
  const heads = new Set(staff.headDepartmentIds.filter(id => departmentIds.has(id)))
  const allowed = staff.isAdmin ? departmentIds : heads

  async function report() {
    if (!allowed.size) return response(403, { error: 'operations_access_required' })
    const summaries = []
    for (const row of staff.departments) {
      const id = row.$id
      if (!allowed.has(id)) continue
      const tasks = (await listRows('tasks', [equal('facility_id', facility), equal('responsible_department_id', id)]))
        .filter(item => within(item) && value(item).responsible_department_id === id && taskStatus.has(value(item).status))
      const counts = { waiting: 0, claimed: 0, blocked: 0, completed: 0 }
      for (const item of tasks) {
        const status = value(item).status
        if (status === 'awaiting' || status === 'queued') counts.waiting++
        else if (status === 'claimed' || status === 'in_progress') counts.claimed++
        else if (status === 'blocked') counts.blocked++
        else if (status === 'completed') counts.completed++
      }
      summaries.push({ id, department: value(row).name, ...counts })
    }
    await audit(actorId, 'aggregate_operations_viewed', 'facility', facility, 'scoped_aggregate')
    const current = await reauthorize()
    if (!current || current.facilityId !== facility || (staff.isAdmin && !current.isAdmin)
      || (!staff.isAdmin && heads.size && ![...heads].every(id => current.headDepartmentIds.includes(id)))) {
      return response(403, { error: 'operations_access_required' })
    }
    return response(200, { departments: summaries, generatedAt: now(), scope: staff.isAdmin ? 'facility' : 'department' })
  }

  async function eventsFor(resources, allowActions) {
    const byId = new Map()
    const rawPage = params.get('page') || '1'
    if (!/^\d{1,4}$/.test(rawPage) || Number(rawPage) < 1 || Number(rawPage) > 200) return null
    const pageNumber = Number(rawPage), scanLimit = pageNumber * 25 + 1
    for (const [type, ids] of resources) {
      for (const id of ids) {
        const rows = await listRows('audit_events', [equal('resource_type', type), equal('resource_id', id),
          equal('action', ...allowActions), equal('outcome', 'success', 'failed', 'denied'),
          { method: 'orderDesc', attribute: 'occurred_at' }, { method: 'orderAsc', attribute: '$id' },
          { method: 'limit', values: [scanLimit] }])
        for (const row of rows) {
          const data = value(row)
          if (data.resource_type !== type || data.resource_id !== id || !allowActions.has(data.action)) continue
          const safe = event(row)
          if (safe) byId.set(safe.id, safe)
        }
      }
    }
    return [...byId.values()]
  }

  async function security() {
    if (!staff.isAdmin) return response(403, { error: 'central_admin_required' })
    const [profiles, requests] = await Promise.all([
      listRows('staff_profiles', [equal('facility_id', facility)]),
      // Legacy access_requests has no facility_id; derive it from the verified
      // facility department instead of querying a nonexistent column.
      departmentIds.size ? listRows('access_requests', [equal('department_id', ...departmentIds)]) : [],
    ])
    const resources = [
      ['staff_profile', profiles.filter(within).map(row => value(row).user_id).filter(validId)],
      ['access_request', requests.filter(row => departmentIds.has(value(row).department_id)).map(row => row.$id).filter(validId)],
    ]
    const events = await eventsFor(resources, securityActions)
    if (!events) return response(400, { error: 'page_invalid' })
    const result = page(events, params)
    if (!result) return response(409, { error: 'audit_history_limit_reached' })
    await audit(actorId, 'security_metadata_viewed', 'facility', facility, 'redacted_security')
    const current = await reauthorize()
    if (!current?.isAdmin || current.facilityId !== facility) return response(403, { error: 'central_admin_required' })
    return response(200, { ...result, generatedAt: now() })
  }

  async function activity(encounterId) {
    if (!validId(encounterId)) return response(404, { error: 'encounter_not_found' })
    if (!Object.values(staff.roleDepartmentIds).some(ids => ids.length)) return response(403, { error: 'active_assignment_required' })
    const encounter = await getRow('encounters', encounterId)
    if (!within(encounter)) return response(404, { error: 'encounter_not_found' })
    const assignments = (await listRows('care_assignments', [equal('encounter_id', encounterId), equal('user_id', actorId)]))
      .filter(row => {
        const a = value(row)
        return within(row) && a.encounter_id === encounterId && a.user_id === actorId && !a.ended_at
          && staff.roleDepartmentIds[a.role]?.includes(a.department_id)
      })
    if (!assignments.length) return response(403, { error: 'active_assignment_required' })
    const tasks = (await listRows('tasks', [equal('encounter_id', encounterId)]))
      .filter(row => within(row) && value(row).encounter_id === encounterId)
    const doctor = assignments.some(row => value(row).role === 'doctor' && value(row).scope === 'encounter'
      && value(encounter).treating_doctor_user_id === actorId)
    const ownTasks = tasks.filter(row => assignments.some(assignment => {
      const a = value(assignment), t = value(row)
      return a.scope === 'task' && a.source_task_id === row.$id && t.claimed_by === actorId
        && t.department_id === a.department_id && !done.has(t.status) && ['claimed','in_progress'].includes(t.status)
    }))
    if (!doctor && !ownTasks.length) return response(403, { error: 'active_assignment_required' })
    const resources = [['task', (doctor ? tasks : ownTasks).map(row => row.$id)]]
    if (doctor) {
      resources.push(['encounter', [encounterId]])
      const types = [['consultation_notes', 'consultation_note'], ['handoffs', 'handoff'], ['orders', 'order'],
        ['consultation_summaries', 'consultation_summary'],
        ['lab_results', 'lab_result'], ['dispenses', 'dispense'], ['observations', 'observation'],
        ['bed_assignments', 'bed_assignment'], ['discharges', 'discharge'], ['patient_publications', 'patient_publication'],
        ['care_assignments', 'care_assignment']]
      for (const [table, type] of types) {
        const linked = await listRows(table, [equal('encounter_id', encounterId)])
        resources.push([type, linked.filter(row => within(row) && value(row).encounter_id === encounterId).map(row => row.$id)])
      }
    } else {
      // Department-task scope does not grant other departments' chart activity.
      resources.push(['care_assignment', assignments.map(row => row.$id)])
    }
    const events = await eventsFor(resources, clinicalActions)
    if (!events) return response(400, { error: 'page_invalid' })
    const result = page(events, params)
    if (!result) return response(409, { error: 'audit_history_limit_reached' })
    await audit(actorId, 'encounter_activity_viewed', 'encounter', encounterId, 'active_care_assignment')
    const currentStaff = await reauthorize()
    if (!currentStaff || currentStaff.facilityId !== facility) return response(403, { error: 'active_assignment_required' })
    // Revalidate the care relationship immediately before disclosure.
    const current = (await Promise.all(assignments.map(row => getRow('care_assignments', row.$id))))
      .filter(row => within(row) && value(row).user_id === actorId && value(row).encounter_id === encounterId
        && !value(row).ended_at && staff.roleDepartmentIds[value(row).role]?.includes(value(row).department_id))
    const currentEncounter = await getRow('encounters', encounterId)
    const stillDoctor = doctor && within(currentEncounter)
      && value(currentEncounter).treating_doctor_user_id === actorId
      && currentStaff?.roleDepartmentIds?.doctor?.length
      && current.some(row => value(row).role === 'doctor' && value(row).scope === 'encounter'
        && currentStaff.roleDepartmentIds.doctor.includes(value(row).department_id))
    const currentTasks = doctor ? [] : await Promise.all(ownTasks.map(row => getRow('tasks', row.$id)))
    const stillTasks = !doctor && currentTasks.length > 0 && currentTasks.every(row => {
      if (!within(row)) return false
      const task = value(row)
      return task.encounter_id === encounterId && task.claimed_by === actorId
        && ['claimed', 'in_progress'].includes(task.status)
        && current.some(a => value(a).scope === 'task' && value(a).source_task_id === row.$id
        && value(a).department_id === task.department_id
        && currentStaff?.roleDepartmentIds?.[value(a).role]?.includes(value(a).department_id))
    })
    if (!stillDoctor && !stillTasks) {
      return response(403, { error: 'active_assignment_required' })
    }
    return response(200, { ...result, generatedAt: now() })
  }

  return async path => {
    if (path === '/security-audit' || path.startsWith('/activity/')) {
      const raw = params.get('page') || '1'
      if (!/^\d{1,4}$/.test(raw) || Number(raw) < 1 || Number(raw) > 200) return response(400, { error: 'page_invalid' })
    }
    if (path === '/reports') return report()
    if (path === '/security-audit') return security()
    const match = /^\/activity\/([a-zA-Z0-9._-]+)$/.exec(path)
    if (match) return activity(match[1])
    return undefined
  }
}
