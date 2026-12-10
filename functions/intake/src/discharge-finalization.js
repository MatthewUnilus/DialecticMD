// This is a precondition check, not a finalization command. The caller must
// obtain consistent current work and enforce the same conditions atomically.
export function checkDischargeReadiness({ kind, preparation, pendingWork, treatingDoctorId, doctorDepartmentId }) {
  if (!preparation || preparation.status !== 'preparing'
    || !Number.isInteger(preparation.revision) || preparation.revision < 1) {
    return { ready: false, reason: 'preparation_required' }
  }
  if (kind !== 'inpatient' && kind !== 'outpatient' && kind !== 'walk_in') {
    return { ready: false, reason: 'invalid_encounter_kind' }
  }
  if (kind === 'inpatient') {
    const keys = ['identity_verified', 'medication_reconciliation',
      'patient_instructions_prepared', 'bed_handover_noted']
    if (!preparation.checklistCompletedBy || !preparation.checklistCompletedAt
      || keys.some((key) => preparation.checklist?.[key] !== true)) {
      return { ready: false, reason: 'ward_checklist_incomplete' }
    }
  }
  if (!Array.isArray(pendingWork) || !Array.isArray(preparation.dispositions)) {
    return { ready: false, reason: 'pending_work_unavailable' }
  }
  const dispositions = new Map()
  for (const item of preparation.dispositions) {
    if (!item?.itemId || dispositions.has(item.itemId)) {
      return { ready: false, reason: 'invalid_dispositions' }
    }
    dispositions.set(item.itemId, item)
  }
  const ids = new Set()
  for (const work of pendingWork) {
    if (!work?.id || ids.has(work.id)) return { ready: false, reason: 'pending_work_unavailable' }
    ids.add(work.id)
    const saved = dispositions.get(work.id)
    if (!saved) return { ready: false, reason: 'pending_work_disposition_required' }
    if (saved.disposition === 'retain_current_owner') {
      if ((!work.ownerUserId && !work.ownerDepartmentId)
        || saved.ownerId !== work.ownerUserId
        || saved.ownerDepartmentId !== work.ownerDepartmentId) {
        return { ready: false, reason: 'pending_work_owner_changed' }
      }
    } else if (saved.disposition === 'treating_doctor_follow_up') {
      if (!treatingDoctorId || !doctorDepartmentId || saved.ownerRole !== 'doctor'
        || saved.ownerId !== treatingDoctorId || saved.ownerDepartmentId !== doctorDepartmentId) {
        return { ready: false, reason: 'pending_work_owner_required' }
      }
    } else {
      return { ready: false, reason: 'invalid_dispositions' }
    }
  }
  return { ready: true }
}
