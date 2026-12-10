import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { afterEach, test } from 'node:test'

const originalFetch = globalThis.fetch
const originalEnv = {
  endpoint: process.env.APPWRITE_FUNCTION_API_ENDPOINT,
  project: process.env.APPWRITE_FUNCTION_PROJECT_ID,
  database: process.env.DIALECTICMD_DATABASE_ID,
}

afterEach(() => {
  globalThis.fetch = originalFetch
  restoreEnv('APPWRITE_FUNCTION_API_ENDPOINT', originalEnv.endpoint)
  restoreEnv('APPWRITE_FUNCTION_PROJECT_ID', originalEnv.project)
  restoreEnv('DIALECTICMD_DATABASE_ID', originalEnv.database)
})

test('medication order is claimed and dispensing versions are reasoned and idempotent', async () => {
  process.env.APPWRITE_FUNCTION_API_ENDPOINT = 'https://appwrite.test/v1'
  process.env.APPWRITE_FUNCTION_PROJECT_ID = 'test-project'
  process.env.DIALECTICMD_DATABASE_ID = 'test-database'

  const { default: intake } = await import('../src/main.js')
  const appwrite = createAppwriteStub()
  globalThis.fetch = appwrite.fetch

  const order = await invoke(intake, 'doctor_test', '/consultation/enc_test/orders/medication', 'POST', {
    requestId: 'med-order-1',
    requestText: 'Synthetic medication request',
    clinicalContext: 'Synthetic context only',
  })
  assert.equal(order.status, 201, JSON.stringify(order.body))
  const replayedOrder = await invoke(intake, 'doctor_test', '/consultation/enc_test/orders/medication', 'POST', {
    requestId: 'med-order-1',
    requestText: 'Synthetic medication request',
    clinicalContext: 'Synthetic context only',
  })
  assert.equal(replayedOrder.status, 200)
  assert.equal(replayedOrder.body.orderId, order.body.orderId)
  assert.equal(appwrite.tables.orders.length, 1)
  assert.equal(appwrite.tables.handoffs.length, 1)

  const pharmacyDenied = await invoke(intake, 'doctor_test', '/pharmacy/queue', 'GET')
  assert.equal(pharmacyDenied.status, 403)

  const queue = await invoke(intake, 'pharmacist_test', '/pharmacy/queue', 'GET')
  assert.equal(queue.status, 200)
  assert.equal(queue.body.queue.length, 1)
  assert.equal('requestText' in queue.body.queue[0], false)

  const taskId = order.body.taskId
  const claim = await invoke(intake, 'pharmacist_test', `/pharmacy/tasks/${taskId}/claim`, 'POST', {
    requestId: 'pharmacy-claim-1',
  })
  assert.equal(claim.status, 201, JSON.stringify(claim.body))

  const unclaimedDetailDenied = await invoke(intake, 'pharmacist_other', `/pharmacy/tasks/${taskId}`, 'GET')
  assert.equal(unclaimedDetailDenied.status, 403)
  const detail = await invoke(intake, 'pharmacist_test', `/pharmacy/tasks/${taskId}`, 'GET')
  assert.equal(detail.status, 200)
  assert.equal(detail.body.requestText, 'Synthetic medication request')

  const unavailableWithoutReason = await invoke(intake, 'pharmacist_test', `/pharmacy/tasks/${taskId}/dispense`, 'POST', {
    requestId: 'dispense-unavailable-no-reason',
    status: 'unavailable',
  })
  assert.equal(unavailableWithoutReason.status, 400)
  assert.equal(unavailableWithoutReason.body.error, 'incomplete_supply_reason_required')

  const finalBeforeAcceptance = await invoke(intake, 'pharmacist_test', `/pharmacy/tasks/${taskId}/dispense`, 'POST', {
    requestId: 'dispense-too-early',
    status: 'dispensed',
  })
  assert.equal(finalBeforeAcceptance.status, 409)

  const acceptedBody = { requestId: 'dispense-accepted', status: 'accepted', recordedItems: '' }
  const accepted = await invoke(intake, 'pharmacist_test', `/pharmacy/tasks/${taskId}/dispense`, 'POST', acceptedBody)
  assert.equal(accepted.status, 201, JSON.stringify(accepted.body))
  const acceptedReplay = await invoke(intake, 'pharmacist_test', `/pharmacy/tasks/${taskId}/dispense`, 'POST', acceptedBody)
  assert.equal(acceptedReplay.status, 200)
  assert.equal(acceptedReplay.body.dispenseId, accepted.body.dispenseId)
  assert.equal(appwrite.tables.dispenses.length, 1)

  const partialWithoutReason = await invoke(intake, 'pharmacist_test', `/pharmacy/tasks/${taskId}/dispense`, 'POST', {
    requestId: 'dispense-partial-no-reason',
    status: 'partially_dispensed',
    recordedItems: 'Synthetic partial amount',
  })
  assert.equal(partialWithoutReason.status, 400)
  assert.equal(partialWithoutReason.body.error, 'incomplete_supply_reason_required')

  const partialBody = {
    requestId: 'dispense-partial',
    status: 'partially_dispensed',
    recordedItems: 'Synthetic partial amount',
    reason: 'Synthetic supply limitation',
  }
  const partial = await invoke(intake, 'pharmacist_test', `/pharmacy/tasks/${taskId}/dispense`, 'POST', partialBody)
  assert.equal(partial.status, 201, JSON.stringify(partial.body))
  const partialReplay = await invoke(intake, 'pharmacist_test', `/pharmacy/tasks/${taskId}/dispense`, 'POST', partialBody)
  assert.equal(partialReplay.status, 200)
  assert.equal(partialReplay.body.dispenseId, partial.body.dispenseId)
  assert.equal(appwrite.tables.dispenses.length, 2)
  assert.equal(appwrite.tables.dispenses[1].data.previous_version_id, accepted.body.dispenseId)
  assert.equal(appwrite.tables.tasks.find((row) => row.$id === taskId).data.status, 'completed')
  assert.equal(appwrite.tables.orders.find((row) => row.$id === order.body.orderId).data.status, 'partially_dispensed')
  assert.ok(appwrite.tables.audit_events.some((row) => row.data.action === 'dispense_status_recorded'))
  assert.ok(appwrite.tables.user_signals.some((row) => row.data.recipient_user_id === 'doctor_test'))
  const doctorOrders = await invoke(intake, 'doctor_test', '/consultation/enc_test/orders', 'GET')
  assert.equal(doctorOrders.status, 200)
  assert.equal(doctorOrders.body.orders[0].dispenseStatus, 'partially_dispensed')
  assert.equal(doctorOrders.body.orders[0].dispenseReason, 'Synthetic supply limitation')
  assert.equal(doctorOrders.body.orders[0].recordedItems, 'Synthetic partial amount')

  const afterCompletionDenied = await invoke(intake, 'pharmacist_test', `/pharmacy/tasks/${taskId}`, 'GET')
  assert.equal(afterCompletionDenied.status, 403)

  const unavailableOrder = await invoke(intake, 'doctor_test', '/consultation/enc_test/orders/medication', 'POST', {
    requestId: 'med-order-unavailable',
    requestText: 'Second synthetic medication request',
    clinicalContext: 'Synthetic context only',
  })
  assert.equal(unavailableOrder.status, 201)
  const unavailableClaim = await invoke(intake, 'pharmacist_test',
    `/pharmacy/tasks/${unavailableOrder.body.taskId}/claim`, 'POST', { requestId: 'pharmacy-claim-unavailable' })
  assert.equal(unavailableClaim.status, 201)
  const unavailableAcceptance = await invoke(intake, 'pharmacist_test',
    `/pharmacy/tasks/${unavailableOrder.body.taskId}/dispense`, 'POST',
    { requestId: 'dispense-unavailable-accepted', status: 'accepted' })
  assert.equal(unavailableAcceptance.status, 201)
  const unavailable = await invoke(intake, 'pharmacist_test',
    `/pharmacy/tasks/${unavailableOrder.body.taskId}/dispense`, 'POST',
    { requestId: 'dispense-unavailable', status: 'unavailable', reason: 'Synthetic unavailability reason' })
  assert.equal(unavailable.status, 201, JSON.stringify(unavailable.body))
  const afterUnavailable = await invoke(intake, 'doctor_test', '/consultation/enc_test/orders', 'GET')
  const unavailableDoctorOrder = afterUnavailable.body.orders.find((item) => item.id === unavailableOrder.body.orderId)
  assert.equal(unavailableDoctorOrder.dispenseStatus, 'unavailable')
  assert.equal(unavailableDoctorOrder.dispenseReason, 'Synthetic unavailability reason')
})

test('admission atomically creates one linked inpatient encounter and ward task', async () => {
  process.env.APPWRITE_FUNCTION_API_ENDPOINT = 'https://appwrite.test/v1'
  process.env.APPWRITE_FUNCTION_PROJECT_ID = 'test-project'
  process.env.DIALECTICMD_DATABASE_ID = 'test-database'

  const { default: intake } = await import('../src/main.js')
  const appwrite = createAppwriteStub()
  globalThis.fetch = appwrite.fetch
  const originalOrder = row('ord_outpatient_lab', {
    facility_id: 'facility_test', encounter_id: 'enc_test', ordering_doctor_id: 'doctor_test',
    type: 'lab', destination_department_id: 'lab_dept', request_text: 'Original lab request',
    status: 'claimed', placed_at: '2026-12-07T10:00:00.000Z',
  })
  const originalTask = row('tsk_outpatient_lab', {
    facility_id: 'facility_test', encounter_id: 'enc_test', kind: 'lab',
    department_id: 'lab_dept', responsible_department_id: 'lab_dept',
    source_type: 'order', source_id: originalOrder.$id, status: 'claimed',
    claimed_by: 'lab_worker', version: 1,
  })
  appwrite.tables.orders.push(originalOrder)
  appwrite.tables.tasks.push(originalTask)

  const body = {
    requestId: 'admission-1',
    requestText: 'Synthetic admission request',
    clinicalContext: 'Synthetic context only',
  }
  const placed = await invoke(intake, 'doctor_test', '/consultation/enc_test/orders/admission', 'POST', body)
  assert.equal(placed.status, 201, JSON.stringify(placed.body))
  assert.equal(placed.body.status, 'bed_reserved')
  assert.equal(placed.body.bedLabel, 'DEV-101')

  const inpatient = appwrite.tables.encounters.find((item) => item.$id === placed.body.encounterId)
  assert.equal(inpatient.data.parent_encounter_id, 'enc_test')
  assert.equal(inpatient.data.patient_id, 'patient_test')
  assert.equal(inpatient.data.kind, 'inpatient')
  assert.equal(inpatient.data.status, 'bed_reserved')
  assert.equal(inpatient.data.care_stage, 'bed_reserved')
  assert.equal(appwrite.tables.encounters.find((item) => item.$id === 'enc_test').data.status, 'admission_ordered')
  assert.equal(appwrite.tables.orders.find((item) => item.$id === originalOrder.$id).data.encounter_id, 'enc_test')
  assert.equal(appwrite.tables.tasks.find((item) => item.$id === originalTask.$id).data.claimed_by, 'lab_worker')

  const task = appwrite.tables.tasks.find((item) => item.$id === placed.body.taskId)
  assert.equal(task.data.encounter_id, placed.body.encounterId)
  assert.equal(task.data.department_id, 'ward_dept')
  assert.equal(task.data.status, 'queued')
  assert.ok(appwrite.tables.handoffs.some((item) =>
    item.$id === placed.body.handoffId && item.data.encounter_id === placed.body.encounterId))
  assert.ok(appwrite.tables.care_assignments.some((item) =>
    item.data.encounter_id === placed.body.encounterId
      && item.data.user_id === 'doctor_test' && item.data.role === 'doctor'))
  assert.ok(appwrite.tables.audit_events.some((item) => item.data.action === 'admission_order_placed'))
  assert.ok(appwrite.tables.audit_events.some((item) => item.data.action === 'inpatient_encounter_created'))
  assert.equal(appwrite.tables.beds.find((item) => item.$id === 'bed_101').data.current_encounter_id, placed.body.encounterId)
  assert.equal(appwrite.tables.bed_assignments.length, 1)
  assert.equal(appwrite.tables.bed_assignments[0].data.automatic, true)

  const sourceOrders = await invoke(intake, 'doctor_test', '/consultation/enc_test/orders', 'GET')
  assert.equal(sourceOrders.status, 200)
  const admissionView = sourceOrders.body.orders.find((item) => item.type === 'admission')
  assert.equal(admissionView.inpatientEncounterId, placed.body.encounterId)
  assert.equal(admissionView.inpatientStatus, 'bed_reserved')
  const originalOrderView = sourceOrders.body.orders.find((item) => item.id === originalOrder.$id)
  assert.equal(originalOrderView.requestText, 'Original lab request')
  assert.equal(originalOrderView.status, 'claimed')
  const sourceDetail = await invoke(intake, 'doctor_test', '/consultation/enc_test?requestId=admission-source-read', 'GET')
  assert.equal(sourceDetail.status, 200)
  assert.equal(sourceDetail.body.status, 'admission_ordered')
  const sourceWriteDenied = await invoke(intake, 'doctor_test', '/consultation/enc_test/note/save', 'POST', {
    requestId: 'admission-source-write',
    baseRevision: 1,
    complaint: 'Synthetic',
    findings: 'Synthetic',
    assessment: 'Synthetic',
    plan: 'Synthetic',
  })
  assert.equal(sourceWriteDenied.status, 403)

  const replay = await invoke(intake, 'doctor_test', '/consultation/enc_test/orders/admission', 'POST', body)
  assert.equal(replay.status, 200)
  assert.equal(replay.body.encounterId, placed.body.encounterId)
  assert.equal(appwrite.tables.encounters.filter((item) => item.data.kind === 'inpatient').length, 1)
  assert.equal(appwrite.tables.tasks.filter((item) => item.data.kind === 'admission').length, 1)
  assert.equal(appwrite.tables.orders.filter((item) => item.data.type === 'admission').length, 1)

  const conflict = await invoke(intake, 'doctor_test', '/consultation/enc_test/orders/admission', 'POST', {
    ...body, requestText: 'Changed request with same key',
  })
  assert.equal(conflict.status, 409)

  const wardQueue = await invoke(intake, 'ward_test', '/ward/queue', 'GET')
  assert.equal(wardQueue.status, 200)
  assert.equal(wardQueue.body.queue.length, 1)
  assert.equal(wardQueue.body.queue[0].encounterId, placed.body.encounterId)
  assert.equal('requestText' in wardQueue.body.queue[0], false)
  const beforeClaim = await invoke(intake, 'ward_test', `/ward/tasks/${placed.body.taskId}`, 'GET')
  assert.equal(beforeClaim.status, 403)
  const wardClaim = await invoke(intake, 'ward_test', `/ward/tasks/${placed.body.taskId}/claim`, 'POST', {
    requestId: 'ward-claim-1',
  })
  assert.equal(wardClaim.status, 201)
  const wardReplay = await invoke(intake, 'ward_test', `/ward/tasks/${placed.body.taskId}/claim`, 'POST', {
    requestId: 'ward-claim-1',
  })
  assert.equal(wardReplay.status, 200)
  assert.equal(wardReplay.body.assignmentId, wardClaim.body.assignmentId)
  const otherWardDenied = await invoke(intake, 'ward_other', `/ward/tasks/${placed.body.taskId}`, 'GET')
  assert.equal(otherWardDenied.status, 403)
  const otherWardClaim = await invoke(intake, 'ward_other', `/ward/tasks/${placed.body.taskId}/claim`, 'POST', {
    requestId: 'ward-other-claim',
  })
  assert.equal(otherWardClaim.status, 409)
  const wardDetail = await invoke(intake, 'ward_test', `/ward/tasks/${placed.body.taskId}`, 'GET')
  assert.equal(wardDetail.status, 200)
  assert.equal(wardDetail.body.encounterId, placed.body.encounterId)
  assert.equal(wardDetail.body.requestText, body.requestText)
  assert.equal(wardDetail.body.bedLabel, 'DEV-101')
  const bedBoard = await invoke(intake, 'ward_test', '/ward/beds', 'GET')
  assert.equal(bedBoard.status, 200)
  assert.equal(bedBoard.body.suitabilityStatus, 'synthetic_unvalidated')
  assert.equal(bedBoard.body.beds.find((bed) => bed.id === 'bed_101').state, 'reserved')
  assert.equal(bedBoard.body.beds.find((bed) => bed.id === 'bed_102').isSuitable, true)
  const moveWithoutReason = await invoke(intake, 'ward_test', `/ward/tasks/${placed.body.taskId}/bed/move`, 'POST', {
    requestId: 'bed-move-missing-reason', bedId: 'bed_102',
  })
  assert.equal(moveWithoutReason.status, 400)
  const move = await invoke(intake, 'ward_test', `/ward/tasks/${placed.body.taskId}/bed/move`, 'POST', {
    requestId: 'bed-move-1', bedId: 'bed_102', reason: 'Synthetic room change request',
  })
  assert.equal(move.status, 201, JSON.stringify(move.body))
  const moveReplay = await invoke(intake, 'ward_test', `/ward/tasks/${placed.body.taskId}/bed/move`, 'POST', {
    requestId: 'bed-move-1', bedId: 'bed_102', reason: 'Synthetic room change request',
  })
  assert.equal(moveReplay.status, 200)
  assert.equal(appwrite.tables.beds.find((item) => item.$id === 'bed_101').data.state, 'available')
  assert.equal(appwrite.tables.beds.find((item) => item.$id === 'bed_102').data.current_encounter_id, placed.body.encounterId)
  assert.equal(appwrite.tables.bed_assignments.filter((item) => item.data.released_at).length, 1)
  assert.equal(appwrite.tables.bed_assignments.filter((item) => item.data.active_bed_id === 'bed_102').length, 1)
  assert.ok(appwrite.tables.audit_events.some((item) => item.data.action === 'ward_bed_assignment_changed'))
  const doctorInpatient = await invoke(intake, 'doctor_test', `/inpatient/${placed.body.encounterId}`, 'GET')
  assert.equal(doctorInpatient.status, 200)
  assert.equal(doctorInpatient.body.parentEncounterId, 'enc_test')
  const wardAssignment = appwrite.tables.care_assignments.find((item) => item.$id === wardClaim.body.assignmentId)
  wardAssignment.data.ended_at = '2026-12-07T12:00:00.000Z'
  const revoked = await invoke(intake, 'ward_test', `/ward/tasks/${placed.body.taskId}`, 'GET')
  assert.equal(revoked.status, 403)
  const revokedReplay = await invoke(intake, 'ward_test', `/ward/tasks/${placed.body.taskId}/claim`, 'POST', {
    requestId: 'ward-claim-1',
  })
  assert.equal(revokedReplay.status, 403)
  wardAssignment.data.ended_at = null
  const released = await invoke(intake, 'ward_test', `/ward/tasks/${placed.body.taskId}/release`, 'POST', {
    requestId: 'ward-release-1',
  })
  assert.equal(released.status, 200)
  const releasedReplay = await invoke(intake, 'ward_test', `/ward/tasks/${placed.body.taskId}/release`, 'POST', {
    requestId: 'ward-release-1',
  })
  assert.equal(releasedReplay.status, 200)
  assert.equal(releasedReplay.body.replayed, true)
  assert.equal((await invoke(intake, 'ward_test', `/ward/tasks/${placed.body.taskId}`, 'GET')).status, 403)
  const reclaimed = await invoke(intake, 'ward_other', `/ward/tasks/${placed.body.taskId}/claim`, 'POST', {
    requestId: 'ward-reclaim-other',
  })
  assert.equal(reclaimed.status, 201)
  assert.equal((await invoke(intake, 'ward_other', `/ward/tasks/${placed.body.taskId}`, 'GET')).status, 200)
  assert.ok(appwrite.tables.care_assignments.some((item) =>
    item.$id.startsWith('cah_') && item.data.user_id === 'ward_test' && item.data.ended_at))
  const doctorWardDenied = await invoke(intake, 'doctor_test', '/ward/queue', 'GET')
  assert.equal(doctorWardDenied.status, 403)
  const wardAdmissionDenied = await invoke(intake, 'ward_test', '/consultation/enc_test/orders/admission', 'POST', body)
  assert.equal(wardAdmissionDenied.status, 403)
})

test('admission audit failure rolls back the related workflow', async () => {
  process.env.APPWRITE_FUNCTION_API_ENDPOINT = 'https://appwrite.test/v1'
  process.env.APPWRITE_FUNCTION_PROJECT_ID = 'test-project'
  process.env.DIALECTICMD_DATABASE_ID = 'test-database'
  const { default: intake } = await import('../src/main.js')
  const appwrite = createAppwriteStub()
  globalThis.fetch = appwrite.fetch
  appwrite.faults.failTransactionalAudit = true
  await assert.rejects(invoke(intake, 'doctor_test', '/consultation/enc_test/orders/admission', 'POST', {
    requestId: 'admission-audit-failure',
    requestText: 'Synthetic failure injection',
  }))
  assert.equal(appwrite.tables.encounters.length, 1)
  assert.equal(appwrite.tables.encounters[0].data.status, 'in_consultation')
  assert.equal(appwrite.tables.orders.length, 0)
  assert.equal(appwrite.tables.tasks.length, 0)
  assert.equal(appwrite.tables.handoffs.length, 0)
  assert.equal(appwrite.tables.command_receipts.length, 0)
  assert.equal(appwrite.tables.care_assignments.length, 1)
  assert.equal(appwrite.tables.bed_assignments.length, 0)
})

test('admission without a suitable bed keeps ward work queued and ward-only access enforced', async () => {
  process.env.APPWRITE_FUNCTION_API_ENDPOINT = 'https://appwrite.test/v1'
  process.env.APPWRITE_FUNCTION_PROJECT_ID = 'test-project'
  process.env.DIALECTICMD_DATABASE_ID = 'test-database'
  const { default: intake } = await import('../src/main.js')
  const appwrite = createAppwriteStub()
  appwrite.tables.beds = []
  globalThis.fetch = appwrite.fetch

  const placed = await invoke(intake, 'doctor_test', '/consultation/enc_test/orders/admission', 'POST', {
    requestId: 'admission-no-bed', requestText: 'Synthetic no-bed admission',
  })
  assert.equal(placed.status, 201, JSON.stringify(placed.body))
  assert.equal(placed.body.status, 'awaiting_bed')
  const encounter = appwrite.tables.encounters.find((item) => item.$id === placed.body.encounterId)
  assert.equal(encounter.data.care_stage, 'awaiting_bed')
  assert.equal(appwrite.tables.tasks.find((item) => item.$id === placed.body.taskId).data.status, 'queued')
  assert.equal(appwrite.tables.bed_assignments.length, 0)

  const replay = await invoke(intake, 'doctor_test', '/consultation/enc_test/orders/admission', 'POST', {
    requestId: 'admission-no-bed', requestText: 'Synthetic no-bed admission',
  })
  assert.equal(replay.status, 200)
  assert.equal(replay.body.encounterId, placed.body.encounterId)
  const queue = await invoke(intake, 'ward_test', '/ward/queue', 'GET')
  assert.equal(queue.status, 200)
  assert.equal(queue.body.queue[0].careStage, 'awaiting_bed')
  assert.equal(queue.body.queue[0].bedLabel, '')
  assert.equal((await invoke(intake, 'doctor_test', '/ward/beds', 'GET')).status, 403)
})

test('concurrent admissions cannot reserve the same bed and the losing admission stays queued', async () => {
  process.env.APPWRITE_FUNCTION_API_ENDPOINT = 'https://appwrite.test/v1'
  process.env.APPWRITE_FUNCTION_PROJECT_ID = 'test-project'
  process.env.DIALECTICMD_DATABASE_ID = 'test-database'
  const { default: intake } = await import('../src/main.js')
  const appwrite = createAppwriteStub()
  appwrite.tables.beds = [appwrite.tables.beds[0]]
  appwrite.tables.encounters.push(row('enc_test_2', {
    facility_id: 'facility_test', status: 'in_consultation', treating_doctor_user_id: 'doctor_test',
    patient_id: 'patient_test', queue_urgency: 'Routine', kind: 'outpatient', version: 1,
  }))
  appwrite.tables.care_assignments.push(row('doctor_assignment_2', {
    facility_id: 'facility_test', encounter_id: 'enc_test_2', user_id: 'doctor_test',
    role: 'doctor', department_id: 'doctor_dept', scope: 'encounter',
  }))
  globalThis.fetch = appwrite.fetch
  const [first, second] = await Promise.all([
    invoke(intake, 'doctor_test', '/consultation/enc_test/orders/admission', 'POST', {
      requestId: 'admission-race-1', requestText: 'Synthetic concurrent admission one',
    }),
    invoke(intake, 'doctor_test', '/consultation/enc_test_2/orders/admission', 'POST', {
      requestId: 'admission-race-2', requestText: 'Synthetic concurrent admission two',
    }),
  ])
  assert.equal(first.status, 201, JSON.stringify(first.body))
  assert.equal(second.status, 201, JSON.stringify(second.body))
  assert.equal(appwrite.tables.bed_assignments.filter((item) => item.data.active_bed_id).length, 1)
  assert.equal(appwrite.tables.beds.filter((item) => item.data.current_encounter_id).length, 1)
  assert.deepEqual([first.body.status, second.body.status].sort(), ['awaiting_bed', 'bed_reserved'])
  assert.equal(appwrite.tables.tasks.filter((item) => item.data.kind === 'admission').length, 2)
})

test('doctor plans bound nurse measurements and both plans and measurements preserve revisions', async () => {
  process.env.APPWRITE_FUNCTION_API_ENDPOINT = 'https://appwrite.test/v1'
  process.env.APPWRITE_FUNCTION_PROJECT_ID = 'test-project'
  process.env.DIALECTICMD_DATABASE_ID = 'test-database'
  const { default: intake } = await import('../src/main.js')
  const appwrite = createAppwriteStub()
  globalThis.fetch = appwrite.fetch

  const admission = await invoke(intake, 'doctor_test', '/consultation/enc_test/orders/admission', 'POST', {
    requestId: 'obs-admission', requestText: 'Synthetic inpatient admission',
  })
  assert.equal(admission.status, 201, JSON.stringify(admission.body))
  const { taskId, encounterId } = admission.body
  const claim = await invoke(intake, 'ward_test', `/ward/tasks/${taskId}/claim`, 'POST', {
    requestId: 'obs-ward-claim',
  })
  assert.equal(claim.status, 201, JSON.stringify(claim.body))

  const noPlan = await invoke(intake, 'ward_test', `/ward/tasks/${taskId}/observations`, 'GET')
  assert.equal(noPlan.body.plan, null)
  const withoutPlan = await invoke(intake, 'ward_test', `/ward/tasks/${taskId}/observations`, 'POST', {
    requestId: 'obs-no-plan', planId: 'missing', type: 'Temperature', value: '37.5',
  })
  assert.equal(withoutPlan.status, 409)
  assert.equal(withoutPlan.body.error, 'observation_plan_required')

  const planBody = {
    requestId: 'obs-plan-1', basePlanId: '',
    items: [{ type: 'Temperature', unit: '°C', frequency: 'every 4 hours' }],
    instructions: 'Synthetic instructions',
  }
  const planResult = await invoke(intake, 'doctor_test',
    `/inpatient/${encounterId}/observation-plan`, 'POST', planBody)
  assert.equal(planResult.status, 201, JSON.stringify(planResult.body))
  const plan = planResult.body.plan
  const replayedPlan = await invoke(intake, 'doctor_test',
    `/inpatient/${encounterId}/observation-plan`, 'POST', planBody)
  assert.equal(replayedPlan.status, 200)
  assert.equal(replayedPlan.body.replayed, true)
  assert.equal(appwrite.tables.observation_plans.length, 1)
  appwrite.faults.failTransactionalAudit = true
  await assert.rejects(invoke(intake, 'doctor_test',
    `/inpatient/${encounterId}/observation-plan`, 'POST', {
      ...planBody, requestId: 'obs-plan-audit-failure', basePlanId: plan.id,
      instructions: 'This synthetic change must roll back',
    }))
  assert.equal(appwrite.tables.observation_plans.length, 1)
  assert.equal(appwrite.tables.observation_plans[0].data.status, 'active')
  appwrite.faults.failTransactionalAudit = false
  assert.equal((await invoke(intake, 'ward_test',
    `/inpatient/${encounterId}/observation-plan`, 'POST', planBody)).status, 403)
  assert.equal((await invoke(intake, 'ward_other',
    `/ward/tasks/${taskId}/observations`, 'GET')).status, 403)

  const invalid = await invoke(intake, 'ward_test', `/ward/tasks/${taskId}/observations`, 'POST', {
    requestId: 'obs-invalid', planId: plan.id, type: 'Temperature', value: '37.5°C',
  })
  assert.equal(invalid.status, 400)
  const unplanned = await invoke(intake, 'ward_test', `/ward/tasks/${taskId}/observations`, 'POST', {
    requestId: 'obs-unplanned', planId: plan.id, type: 'Heart rate', value: '80',
  })
  assert.equal(unplanned.status, 400)

  const observationBody = {
    requestId: 'obs-measure-1', planId: plan.id,
    type: 'Temperature', value: '37.5', note: 'Synthetic reading',
  }
  const recorded = await invoke(intake, 'ward_test',
    `/ward/tasks/${taskId}/observations`, 'POST', observationBody)
  assert.equal(recorded.status, 201, JSON.stringify(recorded.body))
  assert.equal(recorded.body.observation.unit, '°C')
  assert.equal(recorded.body.observation.recordedBy, 'ward_test')
  const replayed = await invoke(intake, 'ward_test',
    `/ward/tasks/${taskId}/observations`, 'POST', observationBody)
  assert.equal(replayed.status, 200)
  assert.equal(replayed.body.replayed, true)
  assert.equal(appwrite.tables.observations.length, 1)

  const amendmentResults = await Promise.all([
    invoke(intake, 'ward_test', `/ward/tasks/${taskId}/observations`, 'POST', {
      ...observationBody, requestId: 'obs-measure-amended-a', value: '37.6',
      previousVersionId: recorded.body.observation.id,
    }),
    invoke(intake, 'ward_test', `/ward/tasks/${taskId}/observations`, 'POST', {
      ...observationBody, requestId: 'obs-measure-amended-b', value: '37.7',
      previousVersionId: recorded.body.observation.id,
    }),
  ])
  assert.deepEqual(amendmentResults.map((result) => result.status).sort(), [201, 409])
  const amended = amendmentResults.find((result) => result.status === 201)
  assert.equal(amended.body.observation.revision, 2)
  assert.equal(amended.body.observation.previousVersionId, recorded.body.observation.id)
  assert.equal(appwrite.tables.observations.length, 2)
  assert.equal(appwrite.tables.observations[0].data.numeric_value, 37.5)

  const stalePlanSave = await invoke(intake, 'doctor_test',
    `/inpatient/${encounterId}/observation-plan`, 'POST', {
      ...planBody, requestId: 'obs-plan-stale', basePlanId: '',
    })
  assert.equal(stalePlanSave.status, 409)
  const updatedPlan = await invoke(intake, 'doctor_test',
    `/inpatient/${encounterId}/observation-plan`, 'POST', {
      ...planBody, requestId: 'obs-plan-2', basePlanId: plan.id,
      instructions: 'Revised synthetic instructions',
    })
  assert.equal(updatedPlan.status, 201, JSON.stringify(updatedPlan.body))
  assert.equal(updatedPlan.body.plan.revision, 2)
  assert.equal(appwrite.tables.observation_plans.find((row) => row.$id === plan.id).data.status, 'superseded')
  const staleMeasurement = await invoke(intake, 'ward_test', `/ward/tasks/${taskId}/observations`, 'POST', {
    ...observationBody, requestId: 'obs-measure-stale',
  })
  assert.equal(staleMeasurement.status, 409)
  assert.equal(staleMeasurement.body.error, 'observation_plan_stale')
  const history = await invoke(intake, 'ward_test', `/ward/tasks/${taskId}/observations`, 'GET')
  assert.equal(history.body.observations.length, 2)
  assert.ok(appwrite.tables.audit_events.some((row) => row.data.action === 'observation_plan_saved'))
  assert.ok(appwrite.tables.audit_events.some((row) => row.data.action === 'observation_recorded'))
  assert.ok(appwrite.tables.audit_events.some((row) => row.data.action === 'observation_amended'))
})

test('discharge preparation separates nurse checklist from doctor draft and keeps pending work visible', async () => {
  process.env.APPWRITE_FUNCTION_API_ENDPOINT = 'https://appwrite.test/v1'
  process.env.APPWRITE_FUNCTION_PROJECT_ID = 'test-project'
  process.env.DIALECTICMD_DATABASE_ID = 'test-database'
  const { default: intake } = await import('../src/main.js')
  const appwrite = createAppwriteStub()
  globalThis.fetch = appwrite.fetch

  const admission = await invoke(intake, 'doctor_test', '/consultation/enc_test/orders/admission', 'POST', {
    requestId: 'discharge-admission', requestText: 'Synthetic inpatient admission',
  })
  assert.equal(admission.status, 201, JSON.stringify(admission.body))
  const { taskId, encounterId } = admission.body
  assert.equal((await invoke(intake, 'ward_test', `/ward/tasks/${taskId}/claim`, 'POST', {
    requestId: 'discharge-ward-claim',
  })).status, 201)

  appwrite.tables.orders.push(
    row('lab_order_pending', {
      facility_id: 'facility_test', encounter_id: 'enc_test', type: 'lab',
      request_text: 'Synthetic blood panel', status: 'completed', placed_at: '2026-12-07T00:00:00.000Z',
    }),
    row('med_order_partial', {
      facility_id: 'facility_test', encounter_id: 'enc_test', type: 'medication',
      request_text: 'Synthetic medication request', status: 'partially_dispensed',
      placed_at: '2026-12-07T00:01:00.000Z',
    }),
  )
  appwrite.tables.tasks.push(
    row('lab_task_pending', {
      facility_id: 'facility_test', encounter_id: 'enc_test', kind: 'lab', source_type: 'order',
      source_id: 'lab_order_pending', status: 'completed', responsible_department_id: 'lab_dept',
    }),
    row('med_task_partial', {
      facility_id: 'facility_test', encounter_id: 'enc_test', kind: 'pharmacy', source_type: 'order',
      source_id: 'med_order_partial', status: 'completed', responsible_department_id: 'pharmacy_dept',
    }),
    row('lab_task_open', {
      facility_id: 'facility_test', encounter_id: 'enc_test', kind: 'lab', source_type: 'order',
      source_id: 'lab_order_open', status: 'queued', responsible_department_id: 'lab_dept',
    }),
    row('unlinked_task_open', {
      facility_id: 'facility_test', encounter_id: 'enc_test', kind: 'follow_up',
      status: 'queued', responsible_department_id: 'doctor_dept',
    }),
    row('ownerless_task_open', {
      facility_id: 'facility_test', encounter_id: 'enc_test', kind: 'follow_up',
      status: 'queued',
    }),
  )
  appwrite.tables.orders.push(row('lab_order_open', {
    facility_id: 'facility_test', encounter_id: 'enc_test', type: 'lab',
    request_text: 'Synthetic pending panel', status: 'queued', placed_at: '2026-12-07T00:02:00.000Z',
  }))
  appwrite.tables.orders.push(
    row('lab_order_missing_result', {
      facility_id: 'facility_test', encounter_id: 'enc_test', type: 'lab',
      request_text: 'Synthetic result missing', status: 'completed',
      destination_department_id: 'lab_dept', placed_at: '2026-12-07T00:03:00.000Z',
    }),
    row('med_order_missing_task', {
      facility_id: 'facility_test', encounter_id: 'enc_test', type: 'medication',
      request_text: 'Synthetic medication missing task', status: 'queued',
      destination_department_id: 'pharmacy_dept', placed_at: '2026-12-07T00:04:00.000Z',
    }),
  )
  appwrite.tables.lab_results.push(row('final_result_3', {
    facility_id: 'facility_test', encounter_id: 'enc_test', order_id: 'lab_order_pending',
    status: 'final', revision: 3, result_text: 'Synthetic result',
  }))
  appwrite.tables.dispenses.push(row('partial_dispense_1', {
    facility_id: 'facility_test', encounter_id: 'enc_test', order_id: 'med_order_partial',
    task_id: 'med_task_partial', status: 'partially_dispensed', revision: 2,
    reason: 'Synthetic supply limitation',
  }))

  const wardRead = await invoke(intake, 'ward_test',
    `/ward/tasks/${taskId}/discharge-preparation`, 'GET')
  assert.equal(wardRead.status, 200, JSON.stringify(wardRead.body))
  assert.equal(wardRead.body.preparation.revision, 0)
  assert.equal(wardRead.body.preparation.summary, undefined)
  const checklist = {
    identity_verified: true, medication_reconciliation: true,
    patient_instructions_prepared: true, bed_handover_noted: true,
  }
  const checklistBody = {
    requestId: 'discharge-checklist-1', baseRevision: 0, checklist,
  }
  const checklistResults = await Promise.all([
    invoke(intake, 'ward_test', `/ward/tasks/${taskId}/discharge-preparation`, 'POST', checklistBody),
    invoke(intake, 'ward_test', `/ward/tasks/${taskId}/discharge-preparation`, 'POST', {
      ...checklistBody, requestId: 'discharge-checklist-race',
    }),
  ])
  assert.deepEqual(checklistResults.map((result) => result.status).sort(), [201, 409])
  const checklistSaved = checklistResults.find((result) => result.status === 201)
  assert.equal(checklistSaved.status, 201, JSON.stringify(checklistSaved.body))
  assert.equal(checklistSaved.body.complete, true)
  assert.equal(appwrite.tables.discharges[0].data.checklist_completed_by, 'ward_test')
  assert.equal(appwrite.tables.discharges[0].data.summary, '')
  assert.equal(appwrite.tables.discharges[0].data.status, 'preparing')
  assert.equal((await invoke(intake, 'ward_test',
    `/ward/tasks/${taskId}/discharge-preparation`, 'POST', checklistBody)).body.replayed, true)
  assert.equal((await invoke(intake, 'ward_other',
    `/ward/tasks/${taskId}/discharge-preparation`, 'GET')).status, 403)

  const doctorRead = await invoke(intake, 'doctor_test',
    `/discharge-preparation/${encounterId}`, 'GET')
  assert.equal(doctorRead.status, 200, JSON.stringify(doctorRead.body))
  assert.equal(doctorRead.body.wardChecklistApplicable, true)
  assert.equal(doctorRead.body.preparation.checklist.identity_verified, true)
  const pending = doctorRead.body.pendingWork
  const finalResult = pending.find((item) => item.id === 'result:final_result_3')
  const partialMedication = pending.find((item) => item.id === 'dispense:partial_dispense_1')
  const openTask = pending.find((item) => item.id === 'task:lab_task_open')
  assert.match(finalResult.label, /version 3.*not opened/)
  assert.match(partialMedication.label, /partially_dispensed.*Synthetic supply limitation/)
  assert.equal(openTask.status, 'queued')
  assert.ok(pending.some((item) => item.id === 'task:unlinked_task_open'))
  assert.ok(pending.some((item) => item.id === 'order:lab_order_missing_result'))
  assert.ok(pending.some((item) => item.id === 'order:med_order_missing_task'))
  assert.equal((await invoke(intake, 'doctor_other',
    `/discharge-preparation/${encounterId}`, 'GET')).status, 403)

  const saveBody = {
    requestId: 'doctor-discharge-preparation-1',
    baseRevision: doctorRead.body.preparation.revision,
    summary: 'Synthetic discharge-summary draft',
    followupNeeded: true,
    followupTiming: 'Within 7 days',
    dispositions: pending.map((item) => ({
      itemId: item.id,
      disposition: [finalResult.id, 'task:ownerless_task_open'].includes(item.id)
        ? 'treating_doctor_follow_up' : 'retain_current_owner',
    })),
  }
  const noOwner = await invoke(intake, 'doctor_test',
    `/discharge-preparation/${encounterId}`, 'POST', {
      ...saveBody, requestId: 'doctor-discharge-ownerless',
      dispositions: [{ itemId: 'task:ownerless_task_open', disposition: 'retain_current_owner' }],
    })
  assert.equal(noOwner.status, 400)
  assert.equal(noOwner.body.error, 'pending_work_owner_required')
  const prepared = await invoke(intake, 'doctor_test',
    `/discharge-preparation/${encounterId}`, 'POST', saveBody)
  assert.equal(prepared.status, 201, JSON.stringify(prepared.body))
  const latestDischarge = appwrite.tables.discharges.find((item) => item.data.revision === 2)
  assert.equal(latestDischarge.data.status, 'preparing')
  assert.equal(latestDischarge.data.signed_by, undefined)
  assert.equal(appwrite.tables.followups[0].data.status, 'requested')
  assert.equal(appwrite.tables.followups[0].data.timing_text, 'Within 7 days')
  const storedSnapshot = JSON.parse(latestDischarge.data.pending_work_snapshot)
  assert.ok(storedSnapshot.items.some((item) => item.id === finalResult.id))
  assert.ok(storedSnapshot.items.some((item) => item.id === partialMedication.id))
  assert.equal((await invoke(intake, 'doctor_test',
    `/discharge-preparation/${encounterId}`, 'POST', saveBody)).body.replayed, true)
  const afterSave = await invoke(intake, 'doctor_test',
    `/discharge-preparation/${encounterId}`, 'GET')
  assert.equal(afterSave.body.pendingWork.length, pending.length)
  assert.equal(afterSave.body.preparation.summary, 'Synthetic discharge-summary draft')
  appwrite.faults.failTransactionalAudit = true
  await assert.rejects(invoke(intake, 'doctor_test',
    `/discharge-preparation/${encounterId}`, 'POST', {
      ...saveBody,
      requestId: 'doctor-discharge-audit-failure',
      baseRevision: afterSave.body.preparation.revision,
      summary: 'This draft must roll back',
    }))
  appwrite.faults.failTransactionalAudit = false
  assert.equal(appwrite.tables.discharges.some((item) => item.data.revision === 3), false)
  assert.equal(appwrite.tables.followups[0].data.revision, 1)
  assert.equal(appwrite.tables.command_receipts.some((item) =>
    item.data.request_id === 'doctor-discharge-audit-failure'), false)
  const staleSave = await invoke(intake, 'doctor_test',
    `/discharge-preparation/${encounterId}`, 'POST', { ...saveBody, requestId: 'doctor-discharge-stale' })
  assert.equal(staleSave.status, 409)

  const outpatient = await invoke(intake, 'doctor_test',
    '/discharge-preparation/enc_test', 'GET')
  assert.equal(outpatient.status, 200, JSON.stringify(outpatient.body))
  assert.equal(outpatient.body.kind, 'outpatient')
  assert.equal(outpatient.body.wardChecklistApplicable, false)
  assert.ok(outpatient.body.pendingWork.some((item) => item.id === 'result:final_result_3'))
  assert.equal(appwrite.tables.encounters.find((item) => item.$id === encounterId).data.closed_at, undefined)
  assert.ok(appwrite.tables.audit_events.some((item) => item.data.action === 'discharge_checklist_saved'))
  assert.ok(appwrite.tables.audit_events.some((item) => item.data.action === 'discharge_preparation_saved'))
  for (let index = 0; index < 150; index += 1) {
    appwrite.tables.lab_results.push(row(`overflow_result_${index}`, {
      facility_id: 'facility_test', encounter_id: 'enc_test', order_id: 'lab_order_pending',
      status: 'draft', revision: index + 4,
    }))
  }
  const paginated = await invoke(intake, 'doctor_test',
    `/discharge-preparation/${encounterId}`, 'GET')
  assert.equal(paginated.status, 200, JSON.stringify(paginated.body))
  const paginatedFinal = paginated.body.pendingWork.find((item) => item.id === finalResult.id)
  assert.match(paginatedFinal.label, /version 3/)
  for (let index = 0; index < 150; index += 1) {
    appwrite.tables.tasks.push(row(`overflow_task_${index}`, {
      facility_id: 'facility_test', encounter_id: 'enc_test', kind: 'follow_up',
      status: 'queued', responsible_department_id: 'doctor_dept',
    }))
  }
  const manyTasks = await invoke(intake, 'doctor_test',
    `/discharge-preparation/${encounterId}`, 'GET')
  assert.equal(manyTasks.status, 200, JSON.stringify(manyTasks.body))
  assert.ok(manyTasks.body.pendingWork.some((item) => item.id === 'task:overflow_task_149'))
})

test('finalizing discharge signs once, releases the reserved bed, and publishes approved instructions', async () => {
  process.env.APPWRITE_FUNCTION_API_ENDPOINT = 'https://appwrite.test/v1'
  process.env.APPWRITE_FUNCTION_PROJECT_ID = 'test-project'
  process.env.DIALECTICMD_DATABASE_ID = 'test-database'
  const { default: intake } = await import('../src/main.js')
  const appwrite = createAppwriteStub()
  globalThis.fetch = appwrite.fetch

  const admission = await invoke(intake, 'doctor_test', '/consultation/enc_test/orders/admission', 'POST', {
    requestId: 'finalize-admission', requestText: 'Synthetic inpatient admission',
  })
  assert.equal(admission.status, 201, JSON.stringify(admission.body))
  const { taskId, encounterId } = admission.body
  assert.equal((await invoke(intake, 'ward_test', `/ward/tasks/${taskId}/claim`, 'POST', {
    requestId: 'finalize-claim',
  })).status, 201)
  const preparation = await invoke(intake, 'doctor_test', `/discharge-preparation/${encounterId}`, 'GET')
  assert.equal(preparation.status, 200, JSON.stringify(preparation.body))
  const checklist = {
    identity_verified: true, medication_reconciliation: true,
    patient_instructions_prepared: true, bed_handover_noted: true,
  }
  const checklistSaved = await invoke(intake, 'ward_test', `/ward/tasks/${taskId}/discharge-preparation`, 'POST', {
    requestId: 'finalize-checklist', baseRevision: preparation.body.preparation.revision, checklist,
  })
  assert.equal(checklistSaved.status, 201, JSON.stringify(checklistSaved.body))
  const current = await invoke(intake, 'doctor_test', `/discharge-preparation/${encounterId}`, 'GET')
  const saveBody = {
    requestId: 'finalize-save', baseRevision: current.body.preparation.revision,
    summary: 'Synthetic approved summary', followupNeeded: true, followupTiming: 'Within 7 days',
    dispositions: current.body.pendingWork.map((item) => ({
      itemId: item.id, disposition: 'retain_current_owner',
    })),
  }
  assert.equal((await invoke(intake, 'doctor_test', `/discharge-preparation/${encounterId}`, 'POST', saveBody)).status, 201)
  const ready = await invoke(intake, 'doctor_test', `/discharge-preparation/${encounterId}`, 'GET')
  const finalizeBody = {
    requestId: 'finalize-discharge-1',
    baseRevision: ready.body.preparation.revision,
    patientInstructions: 'Take the approved synthetic medicines and return if symptoms worsen.',
  }
  assert.equal((await invoke(intake, 'doctor_other',
    `/discharge-preparation/${encounterId}/finalize`, 'POST', finalizeBody)).status, 403)
  assert.equal((await invoke(intake, 'doctor_test',
    `/discharge-preparation/${encounterId}/finalize`, 'POST', {
      ...finalizeBody, patientInstructions: '   ',
    })).status, 400)
  const reservedBed = appwrite.tables.beds.find((item) => item.data.current_encounter_id === encounterId)
  assert.ok(reservedBed)
  const originalBedEncounter = reservedBed.data.current_encounter_id
  reservedBed.data.current_encounter_id = 'enc_someone_else'
  const wrongBed = await invoke(intake, 'doctor_test',
    `/discharge-preparation/${encounterId}/finalize`, 'POST', {
      ...finalizeBody, requestId: 'finalize-wrong-bed',
    })
  assert.equal(wrongBed.status, 409)
  assert.equal(wrongBed.body.error, 'bed_assignment_conflict')
  reservedBed.data.current_encounter_id = originalBedEncounter
  assert.equal(appwrite.tables.discharges.some((item) => item.data.status === 'signed'), false)
  const lockId = `flk_${createHash('sha256').update(encounterId).digest('hex').slice(0, 24)}`
  appwrite.tables.finalization_locks.push(row(lockId, {
    encounter_id: encounterId, actor_user_id: 'doctor_test',
    request_id: 'abandoned-finalization', acquired_at: '2000-01-01T00:00:00.000Z',
  }))
  const staleLock = await invoke(intake, 'doctor_test',
    `/discharge-preparation/${encounterId}/finalize`, 'POST', finalizeBody)
  assert.equal(staleLock.status, 409)
  assert.equal(staleLock.body.error, 'discharge_finalization_in_progress')
  assert.equal(appwrite.tables.discharges.some((item) => item.data.status === 'signed'), false)
  appwrite.tables.finalization_locks.splice(
    appwrite.tables.finalization_locks.findIndex((item) => item.$id === lockId), 1)
  const finalized = await invoke(intake, 'doctor_test',
    `/discharge-preparation/${encounterId}/finalize`, 'POST', finalizeBody)
  assert.equal(finalized.status, 201, JSON.stringify(finalized.body))
  assert.equal(finalized.body.bedReleased, true)
  assert.equal(finalized.body.releasedContent, finalizeBody.patientInstructions)
  const encounter = appwrite.tables.encounters.find((item) => item.$id === encounterId)
  assert.equal(encounter.data.status, 'discharged')
  assert.equal(encounter.data.care_stage, 'discharged')
  assert.equal(encounter.data.closed_at !== undefined, true)
  assert.equal(appwrite.tables.beds.some((item) => item.data.current_encounter_id === encounterId), false)
  assert.equal(appwrite.tables.patient_publications.length, 1)
  assert.equal(appwrite.tables.patient_publications[0].data.signed_summary, 'Synthetic approved summary')
  assert.equal(appwrite.tables.care_assignments.every((item) => item.data.ended_at !== undefined), true)
  const replay = await invoke(intake, 'doctor_test',
    `/discharge-preparation/${encounterId}/finalize`, 'POST', finalizeBody)
  assert.equal(replay.status, 200)
  assert.equal(replay.body.replayed, true)
  assert.equal(replay.body.releasedContent, undefined)
  assert.equal(appwrite.tables.patient_publications.length, 1)
  assert.equal(appwrite.tables.beds.every((item) => item.data.current_encounter_id === null), true)
  const stale = await invoke(intake, 'doctor_test',
    `/discharge-preparation/${encounterId}/finalize`, 'POST', {
      ...finalizeBody, requestId: 'finalize-stale', baseRevision: 0,
    })
  assert.equal(stale.status, 404)
  const afterSignDraft = await invoke(intake, 'doctor_test',
    `/discharge-preparation/${encounterId}`, 'POST', {
      ...saveBody, requestId: 'finalize-after-sign-draft',
      baseRevision: ready.body.preparation.revision + 1,
    })
  assert.equal(afterSignDraft.status, 404)
  assert.equal(appwrite.tables.discharges.some((item) => item.data.status === 'preparing'
    && item.data.revision > 2), false)
  const encounterRow = appwrite.tables.encounters.find((item) => item.$id === encounterId)
  const closedState = { ...encounterRow.data }
  encounterRow.data.closed_at = null
  encounterRow.data.status = 'bed_reserved'
  const doctorAssignments = appwrite.tables.care_assignments.filter((item) =>
    item.data.role === 'doctor' && item.data.user_id === 'doctor_test')
  const doctorAssignmentEnds = doctorAssignments.map((item) => item.data.ended_at)
  for (const item of doctorAssignments) item.data.ended_at = null
  const signedDraft = await invoke(intake, 'doctor_test',
    `/discharge-preparation/${encounterId}`, 'POST', {
      ...saveBody, requestId: 'finalize-signed-draft', baseRevision: 3,
    })
  assert.equal(signedDraft.status, 409, JSON.stringify(signedDraft.body))
  assert.equal(signedDraft.body.error, 'discharge_already_signed')
  encounterRow.data = closedState
  doctorAssignments.forEach((item, index) => { item.data.ended_at = doctorAssignmentEnds[index] })
  const releasedAssignment = appwrite.tables.bed_assignments.find((item) => item.data.released_at)
  assert.ok(releasedAssignment)
  assert.ok(appwrite.tables.audit_events.some((item) => item.data.action === 'discharge_signed'))
  assert.ok(appwrite.tables.audit_events.some((item) =>
    item.data.action === 'patient_publication_released'))
})

test('outpatient discharge closes without an admission or bed', async () => {
  process.env.APPWRITE_FUNCTION_API_ENDPOINT = 'https://appwrite.test/v1'
  process.env.APPWRITE_FUNCTION_PROJECT_ID = 'test-project'
  process.env.DIALECTICMD_DATABASE_ID = 'test-database'
  const { default: intake } = await import('../src/main.js')
  const appwrite = createAppwriteStub()
  globalThis.fetch = appwrite.fetch

  const preparation = await invoke(intake, 'doctor_test', '/discharge-preparation/enc_test', 'GET')
  assert.equal(preparation.status, 200, JSON.stringify(preparation.body))
  const saveBody = {
    requestId: 'outpatient-save', baseRevision: preparation.body.preparation.revision,
    summary: 'Synthetic outpatient summary', followupNeeded: false, followupTiming: '',
    dispositions: preparation.body.pendingWork.map((item) => ({
      itemId: item.id, disposition: 'retain_current_owner',
    })),
  }
  assert.equal((await invoke(intake, 'doctor_test',
    `/discharge-preparation/enc_test`, 'POST', saveBody)).status, 201)
  const concurrent = await Promise.all(['outpatient-finalize-a', 'outpatient-finalize-b'].map((requestId) =>
    invoke(intake, 'doctor_test', '/discharge-preparation/enc_test/finalize', 'POST', {
      requestId, baseRevision: saveBody.baseRevision + 1,
      patientInstructions: 'Synthetic outpatient instructions.',
    })))
  assert.deepEqual(concurrent.map((result) => result.status).sort(), [201, 409])
  const finalized = concurrent.find((result) => result.status === 201)
  assert.equal(finalized.body.bedReleased, false)
  assert.equal(appwrite.tables.beds.some((item) => item.data.current_encounter_id === 'enc_test'), false)
  assert.equal(appwrite.tables.patient_publications.length, 1,
    JSON.stringify({ results: concurrent.map((r) => [r.status, r.body]),
      publications: appwrite.tables.patient_publications.map((p) => [p.$id, p.data.revision, p.data.source_id]) }))
})

test('walk-in discharge closes like an outpatient encounter', async () => {
  process.env.APPWRITE_FUNCTION_API_ENDPOINT = 'https://appwrite.test/v1'
  process.env.APPWRITE_FUNCTION_PROJECT_ID = 'test-project'
  process.env.DIALECTICMD_DATABASE_ID = 'test-database'
  const { default: intake } = await import('../src/main.js')
  const appwrite = createAppwriteStub()
  globalThis.fetch = appwrite.fetch
  const encounter = appwrite.tables.encounters.find((item) => item.$id === 'enc_test')
  encounter.data.kind = 'walk_in'
  appwrite.tables.patient_publications.push(row('prior-summary', {
    facility_id: 'facility_test', patient_id: encounter.data.patient_id, encounter_id: 'enc_test',
    kind: 'consultation_summary', status: 'released', revision: 1, released_content: 'Synthetic prior summary',
  }))
  appwrite.tables.tasks.push(row('consultation_claim', {
    facility_id: 'facility_test', encounter_id: 'enc_test',
    source_type: 'encounter', source_id: 'enc_test', kind: 'consultation',
    department_id: 'doctor_dept', responsible_department_id: 'doctor_dept',
    status: 'claimed', claimed_by: 'doctor_test', version: 1,
  }))

  const preparation = await invoke(intake, 'doctor_test', '/discharge-preparation/enc_test', 'GET')
  assert.equal(preparation.status, 200, JSON.stringify(preparation.body))
  assert.equal(preparation.body.wardChecklistApplicable, false)
  assert.equal(preparation.body.pendingWork.some((item) => item.id === 'task:consultation_claim'), false)
  const saveBody = {
    requestId: 'walkin-save', baseRevision: preparation.body.preparation.revision,
    summary: 'Synthetic walk-in summary', followupNeeded: false, followupTiming: '',
    dispositions: preparation.body.pendingWork.map((item) => ({
      itemId: item.id,
      disposition: item.ownerUserId || item.ownerDepartmentId
        ? 'retain_current_owner' : 'treating_doctor_follow_up',
    })),
  }
  assert.equal((await invoke(intake, 'doctor_test',
    '/discharge-preparation/enc_test', 'POST', saveBody)).status, 201)
  const finalized = await invoke(intake, 'doctor_test',
    '/discharge-preparation/enc_test/finalize', 'POST', {
      requestId: 'walkin-finalize', baseRevision: saveBody.baseRevision + 1,
      patientInstructions: 'Synthetic walk-in instructions.',
    })
  assert.equal(finalized.status, 201, JSON.stringify(finalized.body))
  assert.equal(finalized.body.bedReleased, false)
  const dischargePublication = appwrite.tables.patient_publications.find(item => item.data.kind === 'discharge')
  assert.equal(dischargePublication.data.revision, 2)
  assert.equal(dischargePublication.data.supersedes_id, null)
  assert.equal(appwrite.tables.patient_publications.length, 2)
  assert.equal(encounter.data.status, 'discharged')
  assert.equal(encounter.data.care_stage, 'discharged')
  assert.equal(appwrite.tables.tasks.find((item) => item.$id === 'consultation_claim').data.status, 'completed')
  assert.ok(appwrite.tables.care_assignments[0].data.ended_at)
  const replay = await invoke(intake, 'doctor_test', '/discharge-preparation/enc_test/finalize', 'POST', {
    requestId: 'walkin-finalize', baseRevision: saveBody.baseRevision + 1,
    patientInstructions: 'Synthetic walk-in instructions.',
  })
  assert.equal(replay.status, 200)
  assert.equal(replay.body.releasedContent, undefined)
})

function createAppwriteStub() {
  const tables = {
    staff_profiles: [
      row('doctor_profile', { user_id: 'doctor_test', facility_id: 'facility_test', active: true, provisioning_state: 'active' }),
      row('pharmacist_profile', { user_id: 'pharmacist_test', facility_id: 'facility_test', active: true, provisioning_state: 'active' }),
      row('other_profile', { user_id: 'pharmacist_other', facility_id: 'facility_test', active: true, provisioning_state: 'active' }),
      row('ward_profile', { user_id: 'ward_test', facility_id: 'facility_test', active: true, provisioning_state: 'active' }),
      row('ward_other_profile', { user_id: 'ward_other', facility_id: 'facility_test', active: true, provisioning_state: 'active' }),
      row('doctor_other_profile', { user_id: 'doctor_other', facility_id: 'facility_test', active: true, provisioning_state: 'active' }),
    ],
    facilities: [row('facility_test', {
      active: true,
      bed_suitability_config: JSON.stringify({
        status: 'synthetic_unvalidated', requiredTags: [], selection: 'label_asc', allowCrossWard: false,
      }),
    })],
    departments: [
      row('doctor_dept', { facility_id: 'facility_test', active: true, claim_role: 'doctor', team_id: 'doctor_team' }),
      row('pharmacy_dept', { facility_id: 'facility_test', active: true, claim_role: 'pharmacist', team_id: 'pharmacy_team' }),
      row('ward_dept', { facility_id: 'facility_test', active: true, claim_role: 'ward_nurse', team_id: 'ward_team' }),
    ],
    encounters: [row('enc_test', {
      facility_id: 'facility_test', status: 'in_consultation', treating_doctor_user_id: 'doctor_test',
      patient_id: 'patient_test', queue_urgency: 'Routine', kind: 'outpatient', version: 1,
    })],
    patients: [row('patient_test', { facility_id: 'facility_test', display_name: 'Synthetic Patient' })],
    care_assignments: [row('doctor_assignment', {
      facility_id: 'facility_test', encounter_id: 'enc_test', user_id: 'doctor_test',
      role: 'doctor', department_id: 'doctor_dept', scope: 'encounter',
    })],
    orders: [],
    tasks: [],
    handoffs: [],
    dispenses: [],
    beds: [
      row('bed_101', {
        facility_id: 'facility_test', ward_department_id: 'ward_dept', label: 'DEV-101',
        suitability_tags: [], state: 'available', current_encounter_id: null, version: 1,
      }),
      row('bed_102', {
        facility_id: 'facility_test', ward_department_id: 'ward_dept', label: 'DEV-102',
        suitability_tags: [], state: 'available', current_encounter_id: null, version: 1,
      }),
    ],
    bed_assignments: [],
    observation_plans: [],
    observations: [],
    lab_results: [],
    result_acknowledgements: [],
    discharges: [],
    followups: [],
    patient_publications: [],
    finalization_locks: [],
    command_receipts: [],
    audit_events: [],
    user_signals: [],
  }
  const teamRoles = {
    doctor_test: { doctor_team: ['doctor'] },
    pharmacist_test: { pharmacy_team: ['pharmacist'] },
    pharmacist_other: { pharmacy_team: ['pharmacist'] },
    ward_test: { ward_team: ['ward_nurse'] },
    ward_other: { ward_team: ['ward_nurse'] },
    doctor_other: { doctor_team: ['doctor'] },
  }
  const transactions = new Map()
  const faults = { failTransactionalAudit: false }
  let nextTransaction = 0

  async function fetch(input, init = {}) {
    const url = new URL(input)
    const path = url.pathname
    const method = init.method || 'GET'
    const body = init.body ? JSON.parse(init.body) : {}
    if (path === '/v1/account' && method === 'GET') {
      const jwt = new Headers(init.headers).get('X-Appwrite-JWT')
      return ok({ $id: jwt === 'doctor_other-jwt' ? 'doctor_other'
        : jwt === 'pharmacist_test-jwt' ? 'pharmacist_test'
        : jwt === 'pharmacist_other-jwt' ? 'pharmacist_other'
          : jwt === 'ward_test-jwt' ? 'ward_test'
            : jwt === 'ward_other-jwt' ? 'ward_other' : 'doctor_test' })
    }
    const teamMatch = path.match(/^\/v1\/teams\/([^/]+)\/memberships$/)
    if (teamMatch && method === 'GET') {
      const teamId = teamMatch[1]
      const userQuery = url.searchParams.getAll('queries[]').map((query) => JSON.parse(query))
        .find((query) => query.attribute === 'userId')
      const members = Object.entries(teamRoles)
        .filter(([userId, roles]) => (!userQuery || userQuery.values.includes(userId)) && roles[teamId])
        .map(([userId, roles]) => ({ userId, roles: roles[teamId] }))
      return ok({ memberships: members })
    }
    if (path === '/v1/tablesdb/transactions' && method === 'POST') {
      const id = `tx_${++nextTransaction}`
      transactions.set(id, [])
      return ok({ $id: id })
    }
    const txPath = path.match(/^\/v1\/tablesdb\/transactions\/([^/]+)$/)
    if (txPath && method === 'PATCH') {
      const writes = transactions.get(txPath[1]) || []
      if (body.commit) {
        const activeBeds = new Set(tables.bed_assignments
          .map((item) => item.data.active_bed_id)
          .filter(Boolean))
        const amendedObservations = new Set(tables.observations
          .map((item) => item.data.previous_version_id)
          .filter(Boolean))
        const dischargeVersions = new Set(tables.discharges
          .map((item) => `${item.data.encounter_id}:${item.data.revision}`))
        for (const write of writes) {
          if (write.table === 'bed_assignments' && write.operation === 'update'
            && write.data && 'release_reason' in write.data) {
            return fail(400, 'row_invalid_structure')
          }
          if (write.table === 'observations' && write.operation === 'create'
            && write.row.data.previous_version_id) {
            if (amendedObservations.has(write.row.data.previous_version_id)) return fail(409, 'unique_conflict')
            amendedObservations.add(write.row.data.previous_version_id)
          }
          if (write.table === 'discharges' && write.operation === 'create') {
            const key = `${write.row.data.encounter_id}:${write.row.data.revision}`
            if (dischargeVersions.has(key)) return fail(409, 'unique_conflict')
            dischargeVersions.add(key)
          }
          if (write.table !== 'bed_assignments') continue
          if (write.operation === 'update') {
            const current = tables.bed_assignments.find((item) => item.$id === write.rowId)
            if (current && write.data.active_bed_id === null) activeBeds.delete(current.data.active_bed_id)
            if (write.data.active_bed_id && write.data.active_bed_id !== current?.data.active_bed_id) {
              if (activeBeds.has(write.data.active_bed_id)) return fail(409, 'unique_conflict')
              activeBeds.add(write.data.active_bed_id)
            }
          } else if (write.row.data.active_bed_id) {
            if (activeBeds.has(write.row.data.active_bed_id)) return fail(409, 'unique_conflict')
            activeBeds.add(write.row.data.active_bed_id)
          }
        }
        for (const write of writes) {
          if (write.operation === 'update') {
            const found = tables[write.table].find((item) => item.$id === write.rowId)
            if (found) found.data = { ...found.data, ...write.data }
          } else {
            tables[write.table].push(write.row)
          }
        }
      }
      transactions.delete(txPath[1])
      return ok({ $id: txPath[1] })
    }
    const tableMatch = path.match(/^\/v1\/tablesdb\/test-database\/tables\/([^/]+)\/rows(?:\/([^/]+))?$/)
    if (!tableMatch) return fail(404, 'not_found')
    const [, table, rowId] = tableMatch
    tables[table] ||= []
    const stagedWrites = Array.from(transactions.values()).flat().filter((write) => write.table === table)
    const staged = [...tables[table], ...stagedWrites.filter((write) => write.operation !== 'update').map((write) => write.row)]
    if (method === 'GET' && rowId) {
      const found = staged.find((item) => item.$id === rowId)
      return found ? ok(found) : fail(404, 'row_not_found')
    }
    if (method === 'GET') {
      const queries = url.searchParams.getAll('queries[]').map((query) => JSON.parse(query))
      const rows = [...staged.filter((item) => matches(item, queries))]
      for (const write of stagedWrites.filter((item) => item.operation === 'update')) {
        const index = rows.findIndex((item) => item.$id === write.rowId)
        if (index >= 0) rows[index] = { ...rows[index], data: { ...(rows[index].data ?? rows[index]), ...write.data } }
      }
      const ordered = queries.find((query) => query.method === 'orderDesc')
      if (ordered) rows.sort((a, b) => {
        const first = (a.data ?? a)[ordered.attribute]
        const second = (b.data ?? b)[ordered.attribute]
        return second > first ? 1 : second < first ? -1 : 0
      })
      else rows.sort((a, b) => String(a.$id).localeCompare(String(b.$id)))
      const limit = queries.find((query) => query.method === 'limit')
      if (limit) rows.splice(Number(limit.values[0]))
      return ok({ rows, total: rows.length })
    }
    const transactionId = body.transactionId || url.searchParams.get('transactionId')
    if (method === 'POST') {
      if (table === 'audit_events' && transactionId && faults.failTransactionalAudit) {
        return fail(503, 'injected_audit_failure')
      }
      if (staged.some((item) => item.$id === body.rowId)
        || stagedWrites.some((write) => write.operation === 'create' && write.row.$id === body.rowId)) {
        return fail(409, 'unique_conflict')
      }
      const newRow = { $id: body.rowId, data: body.data }
      if (transactionId) transactions.get(transactionId).push({ operation: 'create', table, row: newRow })
      else tables[table].push(newRow)
      return ok(newRow)
    }
    if (method === 'PATCH' && rowId) {
      if (transactionId) transactions.get(transactionId).push({ operation: 'update', table, rowId, data: body.data })
      else {
        const found = tables[table].find((item) => item.$id === rowId)
        if (found) found.data = { ...found.data, ...body.data }
      }
      return ok({ $id: rowId })
    }
    if (method === 'DELETE' && rowId) {
      const index = tables[table].findIndex((item) => item.$id === rowId)
      if (index < 0) return fail(404, 'row_not_found')
      tables[table].splice(index, 1)
      return ok({})
    }
    return fail(405, 'method_not_allowed')
  }

  return { fetch, tables, faults }
}

async function invoke(intake, actorId, path, method, body) {
  let result
  await intake({
    req: {
      method, path, headers: {
        'x-appwrite-user-jwt': `${actorId}-jwt`,
        'x-appwrite-key': 'synthetic-function-key',
      },
      body: JSON.stringify(body || {}),
      bodyJson: body || {},
    },
    res: {
      json(payload, status) {
        result = { body: payload, status }
        return result
      },
    },
    error(message) {
      throw new Error(message)
    },
  })
  return result
}

function matches(item, queries) {
  const data = item.data ?? item
  return queries.every((query) => {
    if (query.method === 'equal') return query.values.includes(data[query.attribute])
    if (query.method === 'isNull') return data[query.attribute] == null
    if (query.method === 'cursorAfter') return item.$id > query.values[0]
    return true
  })
}

function row(id, data) {
  return { $id: id, data }
}

function ok(payload) {
  return new Response(JSON.stringify(payload), { status: 200 })
}

function fail(status, type) {
  return new Response(JSON.stringify({ type }), { status })
}

function restoreEnv(key, value) {
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
}
