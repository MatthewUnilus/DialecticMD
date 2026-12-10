import test from 'node:test'
import assert from 'node:assert/strict'
import { checkDischargeReadiness } from '../src/discharge-finalization.js'

test('discharge readiness requires checklist and named current pending-work ownership', () => {
  const work = { id: 'task:one', ownerUserId: '', ownerDepartmentId: 'lab' }
  const preparation = {
    status: 'preparing', revision: 1,
    checklist: {
      identity_verified: true, medication_reconciliation: true,
      patient_instructions_prepared: true, bed_handover_noted: true,
    },
    checklistCompletedBy: 'nurse', checklistCompletedAt: '2026-12-07T00:00:00.000Z',
    dispositions: [{
      itemId: work.id, disposition: 'retain_current_owner', ownerId: '', ownerDepartmentId: 'lab',
    }],
  }
  const check = (input) => checkDischargeReadiness({
    kind: 'inpatient', preparation, pendingWork: [work],
    treatingDoctorId: 'doctor', doctorDepartmentId: 'doctor-dept', ...input,
  })
  assert.deepEqual(check(), { ready: true })
  assert.equal(check({ preparation: { ...preparation, checklistCompletedAt: '' } }).reason,
    'ward_checklist_incomplete')
  assert.deepEqual(check({ kind: 'outpatient', preparation: {
    ...preparation, checklist: {}, checklistCompletedAt: '',
  } }), { ready: true })
  assert.equal(check({ pendingWork: [work, { ...work, id: 'task:new' }] }).reason,
    'pending_work_disposition_required')
  assert.equal(check({ pendingWork: [{ ...work, ownerDepartmentId: 'other' }] }).reason,
    'pending_work_owner_changed')
  assert.equal(check({ pendingWork: [{ ...work, ownerDepartmentId: '' }] }).reason,
    'pending_work_owner_changed')
  assert.equal(check({ preparation: { ...preparation, dispositions: [
    { itemId: work.id, disposition: 'treating_doctor_follow_up', ownerRole: 'doctor', ownerId: '' },
  ] } }).reason, 'pending_work_owner_required')
  assert.deepEqual(check({ preparation: { ...preparation, dispositions: [
    { itemId: work.id, disposition: 'treating_doctor_follow_up', ownerRole: 'doctor',
      ownerId: 'doctor', ownerDepartmentId: 'doctor-dept' },
  ] } }), { ready: true })
  assert.equal(check({ pendingWork: null }).reason, 'pending_work_unavailable')
})
