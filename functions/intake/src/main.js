import { createHash } from 'node:crypto'
import { checkDischargeReadiness } from './discharge-finalization.js'

const response = (res, status, body) => res.json(body, status, { 'cache-control': 'no-store' })
const DATABASE_ID = process.env.DIALECTICMD_DATABASE_ID
const STAFF_ROLES = ['reception', 'triage_nurse', 'doctor', 'lab_staff', 'pharmacist', 'ward_nurse']
const NOTE_STATUSES = ['signed', 'amended']

export default async ({ req, res, error }) => {
  if (!['GET', 'POST'].includes(req.method)) {
    return response(res, 405, { error: 'method_not_allowed' })
  }

  const jwt = req.headers['x-appwrite-user-jwt']
  const key = req.headers['x-appwrite-key']
  const endpoint = process.env.APPWRITE_FUNCTION_API_ENDPOINT
  const projectId = process.env.APPWRITE_FUNCTION_PROJECT_ID
  if (!jwt || !key) return response(res, 401, { error: 'authentication_required' })
  if (!endpoint || !projectId || !DATABASE_ID) {
    error('Intake configuration is incomplete.')
    return response(res, 503, { error: 'service_unavailable' })
  }

  const apiEndpoint = endpoint.replace(/\/$/, '')
  const jwtCredential = { header: 'X-Appwrite-JWT', value: jwt }
  const keyCredential = { header: 'X-Appwrite-Key', value: key }
  const api = async (method, path, credential = keyCredential, body) => {
    const headers = {
      'X-Appwrite-Project': projectId,
      Accept: 'application/json',
      [credential.header]: credential.value,
    }
    const init = { method, headers }
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json'
      init.body = JSON.stringify(body)
    }
    const result = await fetch(`${apiEndpoint}${path}`, init)
    const payload = await result.json().catch(() => ({}))
    if (!result.ok) {
      const failure = new Error(`Appwrite request failed (${result.status})`)
      failure.status = result.status
      failure.type = typeof payload.type === 'string' ? payload.type : `http_${result.status}`
      throw failure
    }
    return payload
  }
  const queryPath = (path, queries = []) => {
    const params = new URLSearchParams()
    for (const query of queries) params.append('queries[]', JSON.stringify(query))
    params.set('total', 'false')
    return `${path}?${params}`
  }
  const tablePath = (tableId) => `/tablesdb/${DATABASE_ID}/tables/${tableId}/rows`
  const listRows = (tableId, queries = [], transactionId) => api('GET',
    `${queryPath(tablePath(tableId), queries)}${transactionId ? `&transactionId=${encodeURIComponent(transactionId)}` : ''}`)
  const MAX_PAGE = 100
  const MAX_PENDING_WORK = 2000
  async function listAllRows(tableId, queries = [], transactionId) {
    const rows = []
    const seen = new Set()
    let cursor = ''
    let guard = 0
    do {
      guard += 1
      if (guard > 40) {
        const failure = new Error('Discharge review pagination limit exceeded')
        failure.type = 'discharge_work_list_limit'
        throw failure
      }
      const page = await listRows(tableId, [
        ...queries.filter((query) => query.method !== 'limit'),
        { method: 'limit', values: [MAX_PAGE] },
        ...(cursor ? [{ method: 'cursorAfter', values: [cursor] }] : []),
      ], transactionId)
      if (!Array.isArray(page?.rows)) {
        const failure = new Error('Discharge review pagination response is invalid')
        failure.type = 'discharge_work_list_limit'
        throw failure
      }
      const fresh = page.rows.filter((row) => !seen.has(row.$id))
      if (fresh.length !== page.rows.length && page.rows.length === MAX_PAGE) {
        const failure = new Error('Discharge review cursor did not advance')
        failure.type = 'discharge_work_list_limit'
        throw failure
      }
      for (const row of fresh) {
        seen.add(row.$id)
        rows.push(row)
      }
      cursor = page.rows.length < MAX_PAGE ? ''
        : page.rows[page.rows.length - 1].$id
      if (rows.length > MAX_PENDING_WORK) {
        const failure = new Error('Discharge review exceeds the supported work-list limit')
        failure.type = 'discharge_work_list_limit'
        throw failure
      }
    } while (cursor)
    return rows
  }
  const getRow = async (tableId, rowId, transactionId) => {
    try {
      return await api('GET', `${tablePath(tableId)}/${encodeURIComponent(rowId)}${transactionId ? `?transactionId=${encodeURIComponent(transactionId)}` : ''}`)
    } catch (cause) {
      if (cause.status === 404) return null
      throw cause
    }
  }
  const createRow = (tableId, rowId, data, transactionId, permissions = []) => api(
    'POST',
    tablePath(tableId),
    keyCredential,
    { rowId, data, permissions, ...(transactionId ? { transactionId } : {}) },
  )
  const updateRow = (tableId, rowId, data, transactionId) => api(
    'PATCH',
    `${tablePath(tableId)}/${encodeURIComponent(rowId)}`,
    keyCredential,
    { data, ...(transactionId ? { transactionId } : {}) },
  )
  const deleteRow = (tableId, rowId) => api('DELETE',
    `${tablePath(tableId)}/${encodeURIComponent(rowId)}`, keyCredential)
  const createTransaction = () => api('POST', '/tablesdb/transactions', keyCredential, {})
  const commitTransaction = (id) => api('PATCH', `/tablesdb/transactions/${id}`, keyCredential, { commit: true })
  const rollbackTransaction = (id) => api('PATCH', `/tablesdb/transactions/${id}`, keyCredential, { rollback: true })
  const listTeamMemberships = (teamId, userId) => api('GET', queryPath(
    `/teams/${encodeURIComponent(teamId)}/memberships`,
    userId ? [{ method: 'equal', attribute: 'userId', values: [userId] }] : [],
  ))

  const rawPath = req.path || '/'
  const [pathOnly, queryString = ''] = rawPath.split('?')
  const path = pathOnly.replace(/\/$/, '') || '/'
  const params = new URLSearchParams(queryString)
  const body = readBody(req)
  const now = () => new Date().toISOString()

  try {
    const account = await api('GET', '/account', jwtCredential)
    if (account.status === false) return response(res, 403, { error: 'account_inactive' })
    const actorId = account.$id

    if (path === '/signal' && req.method === 'GET') {
      const staff = await requireStaff(actorId, STAFF_ROLES)
      if (!staff) return response(res, 403, { error: 'staff_access_required' })
      const signal = await ensureSignal(actorId)
      return response(res, 200, { signalId: signal.$id, revision: (signal.data ?? signal).revision })
    }

    const staff = await requireStaff(actorId, STAFF_ROLES)
    if (!staff) return response(res, 403, { error: 'staff_access_required' })

    if (path === '/options' && req.method === 'GET') {
      if (!staff.isReception) return response(res, 403, { error: 'reception_access_required' })
      const [patientRows, departmentRows] = await Promise.all([
        listRows('patients', [
          { method: 'equal', attribute: 'facility_id', values: [staff.facilityId] },
          { method: 'orderAsc', attribute: 'display_name' },
          { method: 'limit', values: [100] },
        ]),
        listRows('departments', [
          { method: 'equal', attribute: 'facility_id', values: [staff.facilityId] },
          { method: 'equal', attribute: 'active', values: [true] },
          { method: 'limit', values: [100] },
        ]),
      ])
      await audit(actorId, 'intake_options_viewed', 'intake_options', staff.facilityId, 'success', 'reception_intake_options')
      return response(res, 200, {
        patients: patientRows.rows.map((row) => {
          const data = row.data ?? row
          return { id: row.$id, displayName: data.display_name }
        }),
        departments: departmentRows.rows.map((row) => {
          const data = row.data ?? row
          return { id: row.$id, name: data.name }
        }),
      })
    }

    if (path === '/queue' && req.method === 'GET') {
      if (!staff.isReception && !staff.isTriage) return response(res, 403, { error: 'triage_access_required' })
      return await queue(staff, params, actorId)
    }

    if (path === '/consultation-queue' && req.method === 'GET') {
      if (!staff.isTriage) return response(res, 403, { error: 'triage_access_required' })
      return await consultationQueue(staff, actorId)
    }

    if (path === '/doctor/queue' && req.method === 'GET') {
      if (!staff.isDoctor) return response(res, 403, { error: 'doctor_access_required' })
      return await doctorQueue(staff, actorId)
    }

    if (path === '/consultation/claims' && req.method === 'GET') {
      if (!staff.isDoctor) return response(res, 403, { error: 'doctor_access_required' })
      return await doctorClaims(staff, actorId)
    }

    const labOrderMatch = path.match(/^\/consultation\/([A-Za-z0-9._:-]+)\/orders\/lab$/)
    if (labOrderMatch && req.method === 'POST') {
      if (!staff.isDoctor) return response(res, 403, { error: 'doctor_access_required' })
      return await placeLabOrder(staff, actorId, labOrderMatch[1], body)
    }

    const medicationOrderMatch = path.match(/^\/consultation\/([A-Za-z0-9._:-]+)\/orders\/medication$/)
    if (medicationOrderMatch && req.method === 'POST') {
      if (!staff.isDoctor) return response(res, 403, { error: 'doctor_access_required' })
      return await placeMedicationOrder(staff, actorId, medicationOrderMatch[1], body)
    }

    const admissionOrderMatch = path.match(/^\/consultation\/([A-Za-z0-9._:-]+)\/orders\/admission$/)
    if (admissionOrderMatch && req.method === 'POST') {
      if (!staff.isDoctor) return response(res, 403, { error: 'doctor_access_required' })
      return await placeAdmissionOrder(staff, actorId, admissionOrderMatch[1], body)
    }

    const doctorOrdersMatch = path.match(/^\/consultation\/([A-Za-z0-9._:-]+)\/orders$/)
    if (doctorOrdersMatch && req.method === 'GET') {
      if (!staff.isDoctor) return response(res, 403, { error: 'doctor_access_required' })
      return await doctorOrders(staff, actorId, doctorOrdersMatch[1])
    }

    const doctorResultsMatch = path.match(/^\/consultation\/([A-Za-z0-9._:-]+)\/lab-results$/)
    if (doctorResultsMatch && req.method === 'GET') {
      if (!staff.isDoctor) return response(res, 403, { error: 'doctor_access_required' })
      return await doctorLabResults(staff, actorId, doctorResultsMatch[1])
    }

    const resultOpenMatch = path.match(/^\/consultation\/([A-Za-z0-9._:-]+)\/lab-results\/([A-Za-z0-9._:-]+)\/open$/)
    if (resultOpenMatch && req.method === 'POST') {
      if (!staff.isDoctor) return response(res, 403, { error: 'doctor_access_required' })
      return await openFinalLabResult(staff, actorId, resultOpenMatch[1], resultOpenMatch[2], body)
    }

    if (path === '/lab/queue' && req.method === 'GET') {
      if (!staff.isLab) return response(res, 403, { error: 'lab_access_required' })
      return await labQueue(staff, actorId)
    }

    if (path === '/pharmacy/queue' && req.method === 'GET') {
      if (!staff.isPharmacist) return response(res, 403, { error: 'pharmacy_access_required' })
      return await pharmacyQueue(staff, actorId)
    }

    if (path === '/ward/queue' && req.method === 'GET') {
      if (!staff.isWard) return response(res, 403, { error: 'ward_access_required' })
      return await wardQueue(staff, actorId)
    }

    const wardClaimMatch = path.match(/^\/ward\/tasks\/([A-Za-z0-9._:-]+)\/claim$/)
    if (wardClaimMatch && req.method === 'POST') {
      if (!staff.isWard) return response(res, 403, { error: 'ward_access_required' })
      return await claimWardTask(staff, actorId, wardClaimMatch[1], body)
    }
    const wardReleaseMatch = path.match(/^\/ward\/tasks\/([A-Za-z0-9._:-]+)\/release$/)
    if (wardReleaseMatch && req.method === 'POST') {
      if (!staff.isWard) return response(res, 403, { error: 'ward_access_required' })
      return await releaseWardTask(staff, actorId, wardReleaseMatch[1], body)
    }
    const wardDetailMatch = path.match(/^\/ward\/tasks\/([A-Za-z0-9._:-]+)$/)
    if (wardDetailMatch && req.method === 'GET') {
      if (!staff.isWard) return response(res, 403, { error: 'ward_access_required' })
      return await wardTaskDetail(staff, actorId, wardDetailMatch[1])
    }
    if (path === '/ward/beds' && req.method === 'GET') {
      if (!staff.isWard) return response(res, 403, { error: 'ward_access_required' })
      return await wardBeds(staff, actorId)
    }
    const bedMoveMatch = path.match(/^\/ward\/tasks\/([A-Za-z0-9._:-]+)\/bed\/move$/)
    if (bedMoveMatch && req.method === 'POST') {
      if (!staff.isWard) return response(res, 403, { error: 'ward_access_required' })
      return await moveWardBed(staff, actorId, bedMoveMatch[1], body)
    }
    const inpatientMatch = path.match(/^\/inpatient\/([A-Za-z0-9._:-]+)$/)
    if (inpatientMatch && req.method === 'GET') {
      if (!staff.isDoctor) return response(res, 403, { error: 'doctor_access_required' })
      return await inpatientDoctorDetail(staff, actorId, inpatientMatch[1])
    }
    const observationPlanMatch = path.match(/^\/inpatient\/([A-Za-z0-9._:-]+)\/observation-plan$/)
    if (observationPlanMatch) {
      if (!staff.isDoctor) return response(res, 403, { error: 'doctor_access_required' })
      if (req.method === 'GET') return await getObservationPlan(staff, actorId, observationPlanMatch[1])
      if (req.method === 'POST') return await saveObservationPlan(staff, actorId, observationPlanMatch[1], body)
    }
    const wardObservationsMatch = path.match(/^\/ward\/tasks\/([A-Za-z0-9._:-]+)\/observations$/)
    if (wardObservationsMatch) {
      if (!staff.isWard) return response(res, 403, { error: 'ward_access_required' })
      if (req.method === 'GET') return await getWardObservations(staff, actorId, wardObservationsMatch[1])
      if (req.method === 'POST') return await recordWardObservation(staff, actorId, wardObservationsMatch[1], body)
    }
    const wardDischargeMatch = path.match(/^\/ward\/tasks\/([A-Za-z0-9._:-]+)\/discharge-preparation$/)
    if (wardDischargeMatch) {
      if (!staff.isWard) return response(res, 403, { error: 'ward_access_required' })
      if (req.method === 'GET') return await getWardDischargePreparation(staff, actorId, wardDischargeMatch[1])
      if (req.method === 'POST') return await saveWardDischargeChecklist(staff, actorId, wardDischargeMatch[1], body)
    }
    const doctorDischargeMatch = path.match(/^\/discharge-preparation\/([A-Za-z0-9._:-]+)$/)
    if (doctorDischargeMatch) {
      if (!staff.isDoctor) return response(res, 403, { error: 'doctor_access_required' })
      if (req.method === 'GET') return await getDoctorDischargePreparation(staff, actorId, doctorDischargeMatch[1])
      if (req.method === 'POST') return await saveDoctorDischargePreparation(staff, actorId, doctorDischargeMatch[1], body)
    }
    const dischargeFinalizeMatch = path.match(/^\/discharge-preparation\/([A-Za-z0-9._:-]+)\/finalize$/)
    if (dischargeFinalizeMatch && req.method === 'POST') {
      if (!staff.isDoctor) return response(res, 403, { error: 'doctor_access_required' })
      return await finalizeDischarge(staff, actorId, dischargeFinalizeMatch[1], body)
    }

    const pharmacyClaimMatch = path.match(/^\/pharmacy\/tasks\/([A-Za-z0-9._:-]+)\/claim$/)
    if (pharmacyClaimMatch && req.method === 'POST') {
      if (!staff.isPharmacist) return response(res, 403, { error: 'pharmacy_access_required' })
      return await claimPharmacyTask(staff, actorId, pharmacyClaimMatch[1], body)
    }

    const pharmacyDispenseMatch = path.match(/^\/pharmacy\/tasks\/([A-Za-z0-9._:-]+)\/dispense$/)
    if (pharmacyDispenseMatch && req.method === 'POST') {
      if (!staff.isPharmacist) return response(res, 403, { error: 'pharmacy_access_required' })
      return await recordDispense(staff, actorId, pharmacyDispenseMatch[1], body)
    }

    const pharmacyDetailMatch = path.match(/^\/pharmacy\/tasks\/([A-Za-z0-9._:-]+)$/)
    if (pharmacyDetailMatch && req.method === 'GET') {
      if (!staff.isPharmacist) return response(res, 403, { error: 'pharmacy_access_required' })
      return await pharmacyTaskDetail(staff, actorId, pharmacyDetailMatch[1])
    }

    const labClaimMatch = path.match(/^\/lab\/tasks\/([A-Za-z0-9._:-]+)\/claim$/)
    if (labClaimMatch && req.method === 'POST') {
      if (!staff.isLab) return response(res, 403, { error: 'lab_access_required' })
      return await claimLabTask(staff, actorId, labClaimMatch[1], body)
    }

    const labBlockMatch = path.match(/^\/lab\/tasks\/([A-Za-z0-9._:-]+)\/block$/)
    if (labBlockMatch && req.method === 'POST') {
      if (!staff.isLab) return response(res, 403, { error: 'lab_access_required' })
      return await blockLabTask(staff, actorId, labBlockMatch[1], body)
    }

    const resultMatch = path.match(/^\/lab\/tasks\/([A-Za-z0-9._:-]+)\/results(?:\/(draft|verify))?$/)
    if (resultMatch) {
      if (!staff.isLab) return response(res, 403, { error: 'lab_access_required' })
      if (resultMatch[2] && req.method === 'POST') {
        return await labResultCommand(staff, actorId, resultMatch[1], resultMatch[2], body)
      }
      if (!resultMatch[2] && req.method === 'GET') {
        return await labResultsForTask(staff, actorId, resultMatch[1])
      }
    }

    const labDetailMatch = path.match(/^\/lab\/tasks\/([A-Za-z0-9._:-]+)$/)
    if (labDetailMatch && req.method === 'GET') {
      if (!staff.isLab) return response(res, 403, { error: 'lab_access_required' })
      return await labTaskDetail(staff, actorId, labDetailMatch[1])
    }

    const consultationClaimMatch = path.match(/^\/consultation-tasks\/([A-Za-z0-9._:-]+)\/claim$/)
    if (consultationClaimMatch && req.method === 'POST') {
      if (!staff.isDoctor) return response(res, 403, { error: 'doctor_access_required' })
      return await claimConsultation(staff, actorId, consultationClaimMatch[1], body)
    }

    const consultationReleaseMatch = path.match(/^\/consultation-tasks\/([A-Za-z0-9._:-]+)\/release$/)
    if (consultationReleaseMatch && req.method === 'POST') {
      if (!staff.isDoctor) return response(res, 403, { error: 'doctor_access_required' })
      return await releaseConsultation(staff, actorId, consultationReleaseMatch[1], body)
    }

    const noteActionMatch = path.match(/^\/consultation\/([A-Za-z0-9._:-]+)\/note\/(save|sign|amend)$/)
    if (noteActionMatch && req.method === 'POST') {
      if (!staff.isDoctor) return response(res, 403, { error: 'doctor_access_required' })
      return await noteCommand(staff, actorId, noteActionMatch[1], noteActionMatch[2], body)
    }

    const consultationDetailMatch = path.match(/^\/consultation\/([A-Za-z0-9._:-]+)$/)
    if (consultationDetailMatch && req.method === 'GET') {
      if (!staff.isDoctor) return response(res, 403, { error: 'doctor_access_required' })
      return await consultationDetail(staff, actorId, consultationDetailMatch[1], params)
    }

    if (path === '/triage/claims' && req.method === 'GET') {
      if (!staff.isTriage) return response(res, 403, { error: 'triage_access_required' })
      return await triageClaims(staff, actorId)
    }

    if (path === '/check-ins' && req.method === 'POST') {
      if (!staff.isReception) return response(res, 403, { error: 'reception_access_required' })
      return await checkIn(staff, actorId, body)
    }

    const claimMatch = path.match(/^\/triage-tasks\/([A-Za-z0-9._:-]+)\/claim$/)
    if (claimMatch && req.method === 'POST') {
      if (!staff.isTriage) return response(res, 403, { error: 'triage_access_required' })
      return await claimTask(staff, actorId, claimMatch[1], body)
    }

    const releaseMatch = path.match(/^\/triage-tasks\/([A-Za-z0-9._:-]+)\/release$/)
    if (releaseMatch && req.method === 'POST') {
      if (!staff.isTriage) return response(res, 403, { error: 'triage_access_required' })
      return await releaseTask(staff, actorId, releaseMatch[1], body)
    }

    const assessmentMatch = path.match(/^\/triage\/([A-Za-z0-9._:-]+)\/assessment$/)
    if (assessmentMatch && req.method === 'POST') {
      if (!staff.isTriage) return response(res, 403, { error: 'triage_access_required' })
      return await confirmAssessment(staff, actorId, assessmentMatch[1], body)
    }

    const detailMatch = path.match(/^\/triage\/([A-Za-z0-9._:-]+)$/)
    if (detailMatch && req.method === 'GET') {
      if (!staff.isTriage) return response(res, 403, { error: 'triage_access_required' })
      return await triageDetail(staff, actorId, detailMatch[1], params)
    }

    return response(res, 404, { error: 'route_not_found' })
  } catch (cause) {
    error(`Intake request failed (${cause?.type || cause?.status || 'unknown'}): ${cause?.message || ''}`)
    const status = cause?.status === 401 ? 401 : cause?.status === 403 ? 403 : 503
    return response(res, status, { error: status === 503 ? 'intake_service_unavailable' : 'intake_access_denied' })
  }

  async function requireStaff(userId, acceptedRoles) {
    const profiles = await listRows('staff_profiles', [
      { method: 'equal', attribute: 'user_id', values: [userId] },
      { method: 'limit', values: [1] },
    ])
    const profileRow = profiles.rows[0]
    const profile = profileRow ? (profileRow.data ?? profileRow) : null
    if (!profile || !profile.active || profile.provisioning_state !== 'active') return null

    const facilityRow = await getRow('facilities', profile.facility_id)
    const facility = facilityRow ? (facilityRow.data ?? facilityRow) : null
    if (!facility || !facility.active) return null

    const departmentRows = await listRows('departments', [
      { method: 'equal', attribute: 'facility_id', values: [profile.facility_id] },
      { method: 'equal', attribute: 'active', values: [true] },
      { method: 'limit', values: [100] },
    ])
    const departments = departmentRows.rows.map((row) => ({ $id: row.$id, ...(row.data ?? row) }))
    const roles = await Promise.all(departments.map(async (department) => {
      if (!acceptedRoles.includes(department.claim_role) || !department.team_id) return null
      const memberships = await listTeamMemberships(department.team_id, userId)
      const confirmed = (memberships.memberships || []).filter((membership) =>
        membership.userId === userId && membership.confirm !== false)
      return confirmed.some((membership) => (membership.roles || []).includes(department.claim_role))
        ? { department, roles: confirmed.flatMap((membership) => membership.roles || []) }
        : null
    }))
    const matches = roles.filter(Boolean)
    if (matches.length === 0) return null
    const reception = matches.find((match) => match.department.claim_role === 'reception')
    const triage = matches.find((match) => match.department.claim_role === 'triage_nurse')
    const doctor = matches.find((match) => match.department.claim_role === 'doctor')
    const lab = matches.find((match) => match.department.claim_role === 'lab_staff')
    const pharmacy = matches.find((match) => match.department.claim_role === 'pharmacist')
    const ward = matches.find((match) => match.department.claim_role === 'ward_nurse')
    return {
      userId,
      facilityId: profile.facility_id,
      urgencyScheme: facility.urgency_scheme,
      bedSuitabilityConfig: facility.bed_suitability_config,
      isReception: Boolean(reception),
      isTriage: Boolean(triage),
      isDoctor: Boolean(doctor),
      isLab: Boolean(lab),
      isLabVerifier: Boolean(lab?.roles.includes('lab_verifier')),
      isPharmacist: Boolean(pharmacy),
      isWard: Boolean(ward),
      receptionDepartmentId: reception?.department.$id || '',
      triageDepartmentId: triage?.department.$id || '',
      triageTeamId: triage?.department.team_id || '',
      doctorDepartmentId: doctor?.department.$id || '',
      doctorTeamId: doctor?.department.team_id || '',
      labDepartmentId: lab?.department.$id || '',
      labTeamId: lab?.department.team_id || '',
      pharmacyDepartmentId: pharmacy?.department.$id || '',
      pharmacyTeamId: pharmacy?.department.team_id || '',
      wardDepartmentId: ward?.department.$id || '',
      wardTeamId: ward?.department.team_id || '',
    }
  }

  function urgencyConfig(staff) {
    if (typeof staff.urgencyScheme !== 'string' || !staff.urgencyScheme) return null
    try {
      const parsed = JSON.parse(staff.urgencyScheme)
      if (!Array.isArray(parsed.levels) || parsed.levels.length === 0) return null
      if (parsed.levels.some((level) => !level.key || !Number.isFinite(Number(level.rank)))) return null
      return parsed
    } catch {
      return null
    }
  }

  async function validatePatient(patientId, facilityId) {
    const row = await getRow('patients', patientId)
    if (!row) return null
    const patient = row.data ?? row
    return patient.facility_id === facilityId ? { id: row.$id, ...patient } : null
  }

  async function validateDepartment(departmentId, facilityId) {
    const row = await getRow('departments', departmentId)
    if (!row) return null
    const department = row.data ?? row
    return department.facility_id === facilityId && department.active
      ? { id: row.$id, ...department }
      : null
  }

  async function validateAppointment(appointmentId, patientId, facilityId) {
    const row = await getRow('appointments', appointmentId)
    if (!row) return { error: 'appointment_not_found' }
    const appointment = row.data ?? row
    if (appointment.facility_id !== facilityId || appointment.patient_id !== patientId) {
      return { error: 'appointment_patient_mismatch' }
    }
    if (!['confirmed', 'checked_in'].includes(appointment.status)) return { error: 'appointment_not_checkable' }
    const department = await validateDepartment(appointment.department_id, facilityId)
    if (!department) return { error: 'appointment_department_invalid' }
    return { row, appointment, department, alreadyCheckedIn: appointment.status === 'checked_in' }
  }

  async function checkIn(staff, actorId, input) {
    const requestId = cleanId(input.requestId)
    const patientId = cleanId(input.patientId)
    const arrivalType = input.arrivalType === 'appointment' ? 'appointment' : input.arrivalType === 'walk_in' ? 'walk_in' : ''
    const appointmentId = cleanId(input.appointmentId)
    const departmentId = cleanId(input.departmentId)
    if (!requestId || !patientId || !arrivalType) return response(res, 400, { error: 'check_in_fields_invalid' })
    if (arrivalType === 'appointment' && !appointmentId) return response(res, 400, { error: 'appointment_required' })
    if (arrivalType === 'walk_in' && !departmentId) return response(res, 400, { error: 'department_required' })

    const patient = await validatePatient(patientId, staff.facilityId)
    if (!patient) return response(res, 404, { error: 'patient_not_found' })

    let department
    let appointment
    let appointmentRow
    if (arrivalType === 'appointment') {
      const checked = await validateAppointment(appointmentId, patientId, staff.facilityId)
      if (checked.error) return response(res, checked.error === 'appointment_patient_mismatch' ? 403 : 409, { error: checked.error })
      department = checked.department
      appointment = checked.appointment
      appointmentRow = checked.row
    } else {
      department = await validateDepartment(departmentId, staff.facilityId)
      if (!department) return response(res, 404, { error: 'department_not_found' })
    }

    // The booked service department is not necessarily the team performing triage.
    const intakeDepartment = department.claim_role === 'triage_nurse' ? department : null
    const triageRows = intakeDepartment ? [] : await listAllRows('departments', [
      { method: 'equal', attribute: 'facility_id', values: [staff.facilityId] },
      { method: 'equal', attribute: 'active', values: [true] },
      { method: 'equal', attribute: 'claim_role', values: ['triage_nurse'] },
    ])
    const triageDepartment = intakeDepartment || (triageRows.length === 1
      ? { id: triageRows[0].$id, ...(triageRows[0].data ?? triageRows[0]) } : null)
    if (!triageDepartment) return response(res, 409, { error: 'triage_department_unavailable' })

    const fingerprint = hash(JSON.stringify({
      patientId,
      arrivalType,
      appointmentId,
      departmentId: department.id,
    }))
    const marker = await receipt(actorId, 'check_in', requestId)
    const replayCheckIn = async (receiptRow) => {
      const existingData = receiptRow.data ?? receiptRow
      if (existingData.request_fingerprint !== fingerprint) return response(res, 409, { error: 'request_id_conflict' })
      const [encounterId, taskId] = String(existingData.resulting_resource_ids || '').split(',')
      const [encounterRow, taskRow] = await Promise.all([getRow('encounters', encounterId), getRow('tasks', taskId)])
      const encounter = encounterRow?.data ?? encounterRow
      const task = taskRow?.data ?? taskRow
      if (!encounter || encounter.facility_id !== staff.facilityId || encounter.patient_id !== patientId
        || (arrivalType === 'appointment' && encounter.appointment_id !== appointmentId)
        || !task || task.facility_id !== staff.facilityId || task.encounter_id !== encounterId || task.kind !== 'triage') {
        return response(res, 409, { error: 'check_in_receipt_invalid' })
      }
      return response(res, 200, {
        encounterId, taskId,
        replayed: true,
      })
    }
    if (marker.existing) return replayCheckIn(marker.existing)
    if (appointment?.status === 'checked_in') {
      const existing = await encounterForAppointment(staff.facilityId, appointmentId)
      if (existing && (existing.data ?? existing).patient_id === patientId) {
        const task = await triageTaskForEncounter(existing.$id)
        if (task && (task.data ?? task).facility_id === staff.facilityId) {
          return response(res, 200, { encounterId: existing.$id, taskId: task.$id, replayed: true })
        }
      }
      return response(res, 409, { error: 'appointment_already_checked_in' })
    }

    const encounterId = `enc_${hash(`${arrivalType}:${arrivalType === 'appointment' ? appointmentId : `${actorId}:${requestId}`}`).slice(0, 24)}`
    const taskId = taskIdFor(encounterId)
    const existingEncounter = await getRow('encounters', encounterId)
    if (existingEncounter) return response(res, 409, { error: 'already_checked_in' })

    const transaction = await createTransaction()
    try {
      const arrivalAt = now()
      await createRow('encounters', encounterId, {
        facility_id: staff.facilityId,
        patient_id: patientId,
        ...(appointmentId ? { appointment_id: appointmentId } : {}),
        kind: arrivalType === 'appointment' ? 'outpatient' : 'walk_in',
        created_by: actorId,
        arrival_at: arrivalAt,
        status: 'awaiting_triage',
        care_stage: 'awaiting_triage',
        queue_timing_at: appointment?.starts_at || arrivalAt,
        version: 1,
      }, transaction.$id)
      await bumpPatientSignal(patientId, transaction.$id)
      await createRow('tasks', taskId, {
        facility_id: staff.facilityId,
        encounter_id: encounterId,
        kind: 'triage',
        department_id: triageDepartment.id,
        source_type: 'encounter',
        source_id: encounterId,
        status: 'awaiting',
        responsible_department_id: triageDepartment.id,
        version: 1,
      }, transaction.$id)
      if (appointmentRow) {
        await updateRow('appointments', appointmentRow.$id, {
          status: 'checked_in',
          version: Number((appointmentRow.data ?? appointmentRow).version || 0) + 1,
        }, transaction.$id)
      }
      await writeReceipt(marker.rowId, actorId, 'check_in', requestId, [encounterId, taskId], fingerprint, transaction.$id)
      await audit(actorId, 'patient_checked_in', 'encounter', encounterId, 'success', `reception_${arrivalType}`, requestId, transaction.$id)
      await notifyQueue(triageDepartment.team_id, actorId, transaction.$id)
      await commitTransaction(transaction.$id)
      return response(res, 201, {
        encounter: {
          id: encounterId,
          patientId,
          patientName: patient.display_name,
          arrivalType,
          arrivalAt,
          status: 'awaiting_triage',
        },
        taskId,
        replayed: false,
      })
    } catch (cause) {
      await rollbackTransaction(transaction.$id).catch(() => {})
      const committedReceipt = await receipt(actorId, 'check_in', requestId)
      if (committedReceipt.existing) return replayCheckIn(committedReceipt.existing)
      if (cause.status === 409) return response(res, 409, { error: 'check_in_conflict' })
      throw cause
    }
  }

  async function queue(staff, searchParams, actorId) {
    const requestId = cleanId(searchParams.get('requestId')) || randomId()
    const queries = [
      { method: 'equal', attribute: 'facility_id', values: [staff.facilityId] },
      { method: 'equal', attribute: 'status', values: ['awaiting'] },
      { method: 'limit', values: [100] },
    ]
    if (staff.isTriage) queries.splice(1, 0, { method: 'equal', attribute: 'department_id', values: [staff.triageDepartmentId] })
    const taskRows = await listRows('tasks', queries)
    const queueRows = []
    for (const taskRow of taskRows.rows) {
      const task = taskRow.data ?? taskRow
      const encounterRow = await getRow('encounters', task.encounter_id)
      if (!encounterRow) continue
      const encounter = encounterRow.data ?? encounterRow
      if (encounter.status !== 'awaiting_triage') continue
      const patient = await getRow('patients', encounter.patient_id)
      if (!patient) continue
      const patientData = patient.data ?? patient
      const appointment = encounter.appointment_id ? await getRow('appointments', encounter.appointment_id) : null
      const appointmentData = appointment ? (appointment.data ?? appointment) : null
      queueRows.push({
        id: encounterRow.$id,
        taskId: taskRow.$id,
        patientId: encounter.patient_id,
        patientName: patientData.display_name,
        arrivalType: encounter.kind === 'walk_in' ? 'walk_in' : 'appointment',
        arrivalAt: encounter.arrival_at,
        appointmentAt: appointmentData?.starts_at || '',
        departmentId: task.department_id,
        status: task.status,
      })
    }
    queueRows.sort((left, right) => {
      const leftTime = new Date(left.appointmentAt || left.arrivalAt).getTime()
      const rightTime = new Date(right.appointmentAt || right.arrivalAt).getTime()
      return leftTime - rightTime || String(left.id).localeCompare(String(right.id))
    })
    const config = urgencyConfig(staff)
    await audit(actorId, 'triage_queue_viewed', 'task_queue', staff.facilityId, 'success', staff.isTriage ? 'triage_queue' : 'reception_queue', requestId)
    return response(res, 200, {
      requestId,
      serverNow: now(),
      queue: queueRows,
      urgencyLevels: config?.levels || [],
      urgencyConfigurationLabel: config?.label || 'Urgency configuration is unavailable.',
      urgencyConfigurationStatus: config?.status || 'unavailable',
    })
  }

  async function triageTaskForEncounter(encounterId) {
    const rows = await listRows('tasks', [
      { method: 'equal', attribute: 'encounter_id', values: [encounterId] },
      { method: 'equal', attribute: 'kind', values: ['triage'] },
      { method: 'limit', values: [1] },
    ])
    return rows.rows[0] || null
  }

  async function activeAssignment(encounterId, userId, taskId) {
    const queries = [
      { method: 'equal', attribute: 'facility_id', values: [userId ? (await staffFacility(userId)) : ''] },
      { method: 'equal', attribute: 'encounter_id', values: [encounterId] },
      { method: 'equal', attribute: 'user_id', values: [userId] },
      { method: 'equal', attribute: 'role', values: ['triage_nurse'] },
      { method: 'isNull', attribute: 'ended_at' },
      { method: 'limit', values: [10] },
    ]
    if (taskId) queries.splice(3, 0, { method: 'equal', attribute: 'source_task_id', values: [taskId] })
    const rows = await listRows('care_assignments', queries)
    return rows.rows[0] || null
  }

  async function staffFacility(userId) {
    const rows = await listRows('staff_profiles', [
      { method: 'equal', attribute: 'user_id', values: [userId] },
      { method: 'limit', values: [1] },
    ])
    const row = rows.rows[0]
    return row ? (row.data ?? row).facility_id : ''
  }

  async function claimTask(staff, actorId, taskId, input) {
    const requestId = cleanId(input.requestId)
    if (!requestId) return response(res, 400, { error: 'request_id_required' })
    const taskRow = await getRow('tasks', taskId)
    if (!taskRow) return response(res, 404, { error: 'task_not_found' })
    const task = taskRow.data ?? taskRow
    if (task.facility_id !== staff.facilityId || task.kind !== 'triage' || task.department_id !== staff.triageDepartmentId) {
      return response(res, 404, { error: 'task_not_found' })
    }
    const fingerprint = hash(JSON.stringify({ taskId, command: 'claim_triage' }))
    const marker = await receipt(actorId, 'claim_triage', requestId)
    if (marker.existing && (marker.existing.data ?? marker.existing).request_fingerprint !== fingerprint) {
      return response(res, 409, { error: 'request_id_conflict' })
    }
    if (task.status !== 'awaiting') {
      if (['claimed', 'in_progress'].includes(task.status) && task.claimed_by === actorId) {
        if (!await activeAssignment(task.encounter_id, actorId, taskId)) return response(res, 403, { error: 'active_assignment_required' })
        return response(res, 200, { taskId, encounterId: task.encounter_id, replayed: true })
      }
      if (task.claimed_by && task.claimed_by !== actorId) {
        return response(res, 409, { error: 'claimed_by_another_nurse' })
      }
      return response(res, 409, { error: 'task_not_available' })
    }

    if (marker.existing) {
      return response(res, 409, { error: 'claim_no_longer_active' })
    }

    const assignmentId = `ca_${hash(`triage:${taskId}:${Number(task.version || 0)}`).slice(0, 24)}`
    const existingAssignment = await getRow('care_assignments', assignmentId)
    const assignment = existingAssignment ? (existingAssignment.data ?? existingAssignment) : null
    if (assignment) {
      return response(res, 409, { error: 'task_not_available' })
    }

    const transaction = await createTransaction()
    try {
      const currentTaskRow = await getRow('tasks', taskId, transaction.$id)
      const currentTask = currentTaskRow?.data ?? currentTaskRow
      if (!currentTask || currentTask.status !== 'awaiting' || currentTask.version !== task.version) throw new Error('claim_changed')
      await createRow('care_assignments', assignmentId, {
          facility_id: staff.facilityId,
          encounter_id: task.encounter_id,
          user_id: actorId,
          role: 'triage_nurse',
          department_id: staff.triageDepartmentId,
          source_task_id: taskId,
          scope: 'task',
          started_at: now(),
      }, transaction.$id)
      await updateRow('tasks', taskRow.$id, {
        status: 'claimed',
        claimed_by: actorId,
        claimed_at: now(),
        version: Number(task.version || 0) + 1,
      }, transaction.$id)
      await writeReceipt(marker.rowId, actorId, 'claim_triage', requestId, [assignmentId], fingerprint, transaction.$id)
      await audit(actorId, 'triage_task_claimed', 'task', taskId, 'success', 'triage_claim', requestId, transaction.$id)
      await notifyTriage(staff, actorId, transaction.$id)
      await commitTransaction(transaction.$id)
      return response(res, 201, { taskId, encounterId: task.encounter_id, assignmentId, replayed: false })
    } catch {
      await rollbackTransaction(transaction.$id).catch(() => {})
      const assignmentRow = await getRow('care_assignments', assignmentId)
      const assignment = assignmentRow ? (assignmentRow.data ?? assignmentRow) : null
      const latestRow = await getRow('tasks', taskId)
      const latest = latestRow ? (latestRow.data ?? latestRow) : null
      if (assignment && assignment.user_id === actorId && !assignment.ended_at
        && latest && (latest.claimed_by === actorId || latest.status === 'completed')) {
        return response(res, 200, { taskId, encounterId: task.encounter_id, assignmentId, replayed: true })
      }
      if (latest?.claimed_by && latest.claimed_by !== actorId) {
        return response(res, 409, { error: 'claimed_by_another_nurse' })
      }
      return response(res, 409, { error: 'task_not_available' })
    }
  }

  async function releaseTask(staff, actorId, taskId, input) {
    const requestId = cleanId(input.requestId)
    if (!requestId) return response(res, 400, { error: 'request_id_required' })
    const taskRow = await getRow('tasks', taskId)
    if (!taskRow) return response(res, 404, { error: 'task_not_found' })
    const task = taskRow.data ?? taskRow
    if (task.facility_id !== staff.facilityId || task.kind !== 'triage' || task.department_id !== staff.triageDepartmentId) {
      return response(res, 404, { error: 'task_not_found' })
    }
    if (task.claimed_by !== actorId || !['claimed', 'in_progress'].includes(task.status)) {
      return response(res, 403, { error: 'active_assignment_required' })
    }
    const assignmentRow = await activeAssignment(task.encounter_id, actorId, taskId)
    if (!assignmentRow) return response(res, 403, { error: 'active_assignment_required' })

    const fingerprint = hash(JSON.stringify({ taskId, command: 'release_triage' }))
    const marker = await receipt(actorId, 'release_triage', requestId)
    if (marker.existing) {
      const existing = marker.existing.data ?? marker.existing
      if (existing.request_fingerprint !== fingerprint) return response(res, 409, { error: 'request_id_conflict' })
      return response(res, 200, { taskId, released: true, replayed: true })
    }

    const transaction = await createTransaction()
    try {
      await updateRow('tasks', taskRow.$id, {
        status: 'awaiting',
        claimed_by: null,
        claimed_at: null,
        version: Number(task.version || 0) + 1,
      }, transaction.$id)
      await updateRow('care_assignments', assignmentRow.$id, { ended_at: now() }, transaction.$id)
      await writeReceipt(marker.rowId, actorId, 'release_triage', requestId, [taskId], fingerprint, transaction.$id)
      await audit(actorId, 'triage_claim_released', 'task', taskId, 'success', 'triage_release', requestId, transaction.$id)
      await notifyTriage(staff, actorId, transaction.$id)
      await commitTransaction(transaction.$id)
      return response(res, 200, { taskId, released: true, replayed: false })
    } catch (cause) {
      await rollbackTransaction(transaction.$id).catch(() => {})
      throw cause
    }
  }

  async function confirmAssessment(staff, actorId, encounterId, input) {
    if (!staff.isTriage) return response(res, 403, { error: 'triage_access_required' })
    const config = urgencyConfig(staff)
    if (!config) return response(res, 503, { error: 'urgency_configuration_unavailable' })

    const requestId = cleanId(input.requestId)
    const complaint = typeof input.complaint === 'string' ? input.complaint.trim() : ''
    const measurements = typeof input.measurements === 'string' ? input.measurements.trim() : ''
    const urgency = cleanId(input.urgency)
    const changeReason = typeof input.changeReason === 'string' ? input.changeReason.trim() : ''
    const aiRunIdInput = cleanId(input.aiRunId)
    if (!requestId || !complaint || !measurements || !urgency) {
      return response(res, 400, { error: 'assessment_fields_invalid' })
    }
    if (complaint.length > 2000 || measurements.length > 500 || changeReason.length > 500) {
      return response(res, 400, { error: 'assessment_fields_too_long' })
    }
    const level = config.levels.find((item) => item.key === urgency)
    if (!level) return response(res, 400, { error: 'urgency_not_configured' })

    const fingerprint = hash(JSON.stringify({ encounterId, complaint, measurements, urgency, changeReason, aiRunIdInput }))
    const marker = await receipt(actorId, 'confirm_triage_urgency', requestId)
    if (marker.existing) {
      const existing = marker.existing.data ?? marker.existing
      if (existing.request_fingerprint !== fingerprint) return response(res, 409, { error: 'request_id_conflict' })
      return response(res, 200, {
        assessmentId: String(existing.resulting_resource_ids || '').split(',')[0],
        encounterId,
        urgency,
        replayed: true,
      })
    }

    const encounterRow = await getRow('encounters', encounterId)
    if (!encounterRow) return response(res, 404, { error: 'encounter_not_found' })
    const encounter = encounterRow.data ?? encounterRow
    if (encounter.facility_id !== staff.facilityId || encounter.status !== 'awaiting_triage') {
      return response(res, 409, { error: 'encounter_not_available' })
    }

    const taskRow = await triageTaskForEncounter(encounterId)
    if (!taskRow) return response(res, 409, { error: 'triage_task_not_found' })
    const task = taskRow.data ?? taskRow
    if (task.claimed_by !== actorId || !['claimed', 'in_progress'].includes(task.status)
      || task.department_id !== staff.triageDepartmentId) {
      return response(res, 403, { error: 'active_assignment_required' })
    }
    const assignmentRow = await activeAssignment(encounterId, actorId, taskRow.$id)
    if (!assignmentRow) return response(res, 403, { error: 'active_assignment_required' })

    let aiProvenance = null
    if (aiRunIdInput) {
      const aiRow = await getRow('ai_runs', aiRunIdInput)
      if (!aiRow) return response(res, 400, { error: 'ai_run_not_found' })
      const run = aiRow.data ?? aiRow
      if (run.facility_id !== staff.facilityId || run.encounter_id !== encounterId
        || run.kind !== 'triage_suggestion' || run.status !== 'completed') {
        return response(res, 400, { error: 'ai_run_not_available' })
      }
      const suggestion = parseStoredJson(run.output_reference)
      if (!suggestion || typeof suggestion.suggestedUrgency !== 'string'
        || !config.levels.some((item) => item.key === suggestion.suggestedUrgency)) {
        return response(res, 400, { error: 'ai_run_output_invalid' })
      }
      const versions = parseStoredJson(run.input_record_versions)
      const sourceFingerprint = hash(JSON.stringify({ encounterId, complaint, measurements, promptVersion: run.prompt_version }))
      if (run.requester_user_id !== actorId || run.prompt_version !== 'triage-suggestion-v1'
        || versions?.encounterVersion !== Number(encounter.version || 0)
        || versions?.taskVersion !== Number(task.version || 0)
        || run.request_fingerprint !== sourceFingerprint) {
        return response(res, 409, { error: 'ai_run_stale' })
      }
      aiProvenance = { runId: aiRunIdInput, suggestedUrgency: suggestion.suggestedUrgency }
    }

    const priorRows = await listRows('triage_assessments', [
      { method: 'equal', attribute: 'facility_id', values: [staff.facilityId] },
      { method: 'equal', attribute: 'encounter_id', values: [encounterId] },
      { method: 'orderDesc', attribute: 'version' },
      { method: 'limit', values: [1] },
    ])
    const priorRow = priorRows.rows[0]
    const prior = priorRow ? (priorRow.data ?? priorRow) : null
    if (prior && prior.confirmed_urgency !== urgency && !changeReason) {
      return response(res, 400, { error: 'change_reason_required' })
    }
    const version = Number(prior?.version || 0) + 1
    const assessmentId = `tas_${hash(`${encounterId}:${version}`).slice(0, 24)}`

    const transaction = await createTransaction()
    try {
      await createRow('triage_assessments', assessmentId, {
        facility_id: staff.facilityId,
        encounter_id: encounterId,
        complaint,
        measurements,
        confirmed_urgency: urgency,
        confirmed_by: actorId,
        confirmed_at: now(),
        ...(aiProvenance ? { ai_run_id: aiProvenance.runId, suggested_urgency: aiProvenance.suggestedUrgency } : {}),
        ...(changeReason ? { change_reason: changeReason } : {}),
        ...(priorRow ? { previous_version_id: priorRow.$id } : {}),
        version,
      }, transaction.$id)
      await updateRow('encounters', encounterRow.$id, {
        status: 'awaiting_consultation',
        care_stage: 'awaiting_consultation',
        queue_urgency: urgency,
        version: Number(encounter.version || 0) + 1,
      }, transaction.$id)
      await bumpPatientSignal(encounter.patient_id, transaction.$id)
      await updateRow('tasks', taskRow.$id, {
        status: 'completed',
        completed_at: now(),
        version: Number(task.version || 0) + 1,
      }, transaction.$id)
      await updateRow('care_assignments', assignmentRow.$id, { ended_at: now() }, transaction.$id)
      await writeReceipt(marker.rowId, actorId, 'confirm_triage_urgency', requestId, [assessmentId], fingerprint, transaction.$id)
      await audit(actorId, 'triage_urgency_confirmed', 'encounter', encounterId, 'success', `urgency_${urgency}`, requestId, transaction.$id)
      await notifyTriage(staff, actorId, transaction.$id)
      await commitTransaction(transaction.$id)
      return response(res, 201, { assessmentId, encounterId, urgency, urgencyRank: Number(level.rank), replayed: false })
    } catch (cause) {
      await rollbackTransaction(transaction.$id).catch(() => {})
      throw cause
    }
  }

  async function triageDetail(staff, actorId, encounterId, searchParams) {
    const requestId = cleanId(searchParams.get('requestId')) || randomId()
    const encounterRow = await getRow('encounters', encounterId)
    if (!encounterRow) return response(res, 404, { error: 'encounter_not_found' })
    const encounter = encounterRow.data ?? encounterRow
    if (encounter.facility_id !== staff.facilityId) return response(res, 404, { error: 'encounter_not_found' })

    const taskRow = await triageTaskForEncounter(encounterId)
    if (!taskRow) return response(res, 403, { error: 'assignment_required' })
    const task = taskRow.data ?? taskRow
    if (task.claimed_by !== actorId || !['claimed', 'in_progress'].includes(task.status)) {
      return response(res, 403, { error: 'assignment_required' })
    }
    const assignmentRow = await activeAssignment(encounterId, actorId, taskRow.$id)
    if (!assignmentRow) return response(res, 403, { error: 'assignment_required' })

    const patientRow = await getRow('patients', encounter.patient_id)
    if (!patientRow) return response(res, 404, { error: 'patient_not_found' })
    const patient = patientRow.data ?? patientRow
    const assessmentRows = await listRows('triage_assessments', [
      { method: 'equal', attribute: 'facility_id', values: [staff.facilityId] },
      { method: 'equal', attribute: 'encounter_id', values: [encounterId] },
      { method: 'orderDesc', attribute: 'version' },
      { method: 'limit', values: [10] },
    ])
    const assessments = assessmentRows.rows.map((row) => {
      const data = row.data ?? row
      return {
        version: data.version,
        complaint: data.complaint,
        measurements: data.measurements,
        urgency: data.confirmed_urgency,
        changedAt: data.confirmed_at,
        changeReason: data.change_reason || '',
        aiRunId: data.ai_run_id || '',
        suggestedUrgency: data.suggested_urgency || '',
      }
    })
    const submissionRows = await listRows('patient_submissions', [
      { method: 'equal', attribute: 'linked_patient_id', values: [encounter.patient_id] },
      { method: 'equal', attribute: 'status', values: ['submitted'] },
      { method: 'orderDesc', attribute: 'submitted_at' },
      { method: 'limit', values: [1] },
    ])
    const submission = submissionRows.rows[0]
    const config = urgencyConfig(staff)
    await audit(actorId, 'triage_detail_viewed', 'encounter', encounterId, 'success', 'triage_assessment', requestId)
    return response(res, 200, {
      requestId,
      encounterId,
      patientName: patient.display_name,
      arrivalType: encounter.kind === 'walk_in' ? 'walk_in' : 'appointment',
      arrivalAt: encounter.arrival_at,
      careStage: encounter.care_stage,
      complaint: assessments[0]?.complaint || '',
      measurements: assessments[0]?.measurements || '',
      submittedComplaint: submission ? (submission.data ?? submission).complaint_text : '',
      urgency: assessments[0]?.urgency || '',
      assessments,
      urgencyLevels: config?.levels || [],
      urgencyConfigurationLabel: config?.label || 'Urgency configuration is unavailable.',
    })
  }

  async function triageClaims(staff, actorId) {
    const taskRows = await listRows('tasks', [
      { method: 'equal', attribute: 'facility_id', values: [staff.facilityId] },
      { method: 'equal', attribute: 'kind', values: ['triage'] },
      { method: 'equal', attribute: 'claimed_by', values: [actorId] },
      { method: 'limit', values: [100] },
    ])
    const claims = []
    for (const taskRow of taskRows.rows) {
      const task = taskRow.data ?? taskRow
      if (!['claimed', 'in_progress'].includes(task.status)) continue
      const assignmentRow = await activeAssignment(task.encounter_id, actorId, taskRow.$id)
      if (!assignmentRow) continue
      const encounterRow = await getRow('encounters', task.encounter_id)
      if (!encounterRow) continue
      const encounter = encounterRow.data ?? encounterRow
      const patientRow = await getRow('patients', encounter.patient_id)
      if (!patientRow) continue
      claims.push({
        encounterId: encounterRow.$id,
        taskId: taskRow.$id,
        patientName: (patientRow.data ?? patientRow).display_name,
        arrivalType: encounter.kind === 'walk_in' ? 'walk_in' : 'appointment',
        claimedAt: task.claimed_at || '',
      })
    }
    await audit(actorId, 'triage_claims_viewed', 'task_claims', staff.facilityId, 'success', 'my_triage_claims')
    return response(res, 200, { claims })
  }

  async function consultationQueue(staff, actorId) {
    const config = urgencyConfig(staff)
    if (!config) return response(res, 503, { error: 'urgency_configuration_unavailable' })
    const encounterRows = await listAllRows('encounters', [
      { method: 'equal', attribute: 'facility_id', values: [staff.facilityId] },
      { method: 'equal', attribute: 'status', values: ['awaiting_consultation'] },
    ])
    const rows = []
    for (const encounterRow of encounterRows) {
      const encounter = encounterRow.data ?? encounterRow
      const patientRow = await getRow('patients', encounter.patient_id)
      if (!patientRow) continue
      const level = config.levels.find((item) => item.key === encounter.queue_urgency)
      rows.push({
        id: encounterRow.$id,
        patientName: (patientRow.data ?? patientRow).display_name,
        urgency: level?.label || 'unranked',
        urgencyRank: level ? Number(level.rank) : -1,
        timingAt: encounter.queue_timing_at,
        arrivalAt: encounter.arrival_at,
      })
    }
    rows.sort((left, right) => right.urgencyRank - left.urgencyRank
      || new Date(left.timingAt).getTime() - new Date(right.timingAt).getTime()
      || new Date(left.arrivalAt).getTime() - new Date(right.arrivalAt).getTime()
      || String(left.id).localeCompare(String(right.id)))
    await audit(actorId, 'consultation_queue_viewed', 'consultation_queue', staff.facilityId, 'success', 'urgency_then_timing')
    return response(res, 200, {
      queue: rows.map((row) => ({
        id: row.id,
        patientName: row.patientName,
        urgency: row.urgency,
        timingAt: row.timingAt,
      })),
      orderRule: config.tieRule || 'urgency then timing',
    })
  }

  async function encounterForAppointment(facilityId, appointmentId) {
    const rows = await listRows('encounters', [
      { method: 'equal', attribute: 'facility_id', values: [facilityId] },
      { method: 'equal', attribute: 'appointment_id', values: [appointmentId] },
      { method: 'limit', values: [1] },
    ])
    return rows.rows[0] || null
  }

  async function notifyQueue(teamId, actorId, transactionId) {
    const memberships = await listTeamMemberships(teamId)
    const recipients = new Set([actorId, ...memberships.memberships.filter((membership) => membership.confirm !== false).map((membership) => membership.userId)])
    for (const userId of recipients) await bumpSignal(userId, transactionId)
  }

  async function notifyTriage(staff, actorId, transactionId) {
    await notifyQueue(staff.triageTeamId, actorId, transactionId)
  }

  function consultationTaskId(encounterId) {
    return `tsk_${hash(`${encounterId}:consultation`).slice(0, 24)}`
  }

  function consultationAssignmentId(encounterId, version) {
    return `ca_doc_${hash(`${encounterId}:doctor:${version}`).slice(0, 24)}`
  }

  function noteIdFor(encounterId, revision) {
    return `cn_${hash(`${encounterId}:${revision}`).slice(0, 24)}`
  }

  function encounterLabel(encounterId) {
    return `ENC-${String(encounterId).slice(-6).toUpperCase()}`
  }

  async function consultationTaskForEncounter(encounterId) {
    const rows = await listRows('tasks', [
      { method: 'equal', attribute: 'encounter_id', values: [encounterId] },
      { method: 'equal', attribute: 'kind', values: ['consultation'] },
      { method: 'limit', values: [1] },
    ])
    return rows.rows[0] || null
  }

  async function activeDoctorAssignment(encounterId, userId) {
    const rows = await listRows('care_assignments', [
      { method: 'equal', attribute: 'encounter_id', values: [encounterId] },
      { method: 'equal', attribute: 'user_id', values: [userId] },
      { method: 'equal', attribute: 'role', values: ['doctor'] },
      { method: 'isNull', attribute: 'ended_at' },
      { method: 'limit', values: [10] },
    ])
    return rows.rows[0] || null
  }

  async function consultationAccess(staff, actorId, encounterId) {
    const encounterRow = await getRow('encounters', encounterId)
    if (!encounterRow) return { error: response(res, 404, { error: 'encounter_not_found' }) }
    const encounter = encounterRow.data ?? encounterRow
    if (encounter.facility_id !== staff.facilityId) {
      return { error: response(res, 404, { error: 'encounter_not_found' }) }
    }
    const assignmentRow = await activeDoctorAssignment(encounterId, actorId)
    if (!assignmentRow || encounter.status !== 'in_consultation'
      || encounter.treating_doctor_user_id !== actorId) {
      return { error: response(res, 403, { error: 'active_assignment_required' }) }
    }
    return { encounterRow, encounter, assignmentRow }
  }

  async function consultationReadAccess(staff, actorId, encounterId) {
    const encounterRow = await getRow('encounters', encounterId)
    if (!encounterRow) return { error: response(res, 404, { error: 'encounter_not_found' }) }
    const encounter = encounterRow.data ?? encounterRow
    if (encounter.facility_id !== staff.facilityId) {
      return { error: response(res, 404, { error: 'encounter_not_found' }) }
    }
    const assignmentRow = await activeDoctorAssignment(encounterId, actorId)
    if (!assignmentRow || encounter.treating_doctor_user_id !== actorId
      || !['in_consultation', 'admission_ordered'].includes(encounter.status)) {
      return { error: response(res, 403, { error: 'active_assignment_required' }) }
    }
    return { encounterRow, encounter, assignmentRow }
  }

  async function latestNote(facilityId, encounterId) {
    const rows = await listRows('consultation_notes', [
      { method: 'equal', attribute: 'facility_id', values: [facilityId] },
      { method: 'equal', attribute: 'encounter_id', values: [encounterId] },
      { method: 'orderDesc', attribute: 'revision' },
      { method: 'limit', values: [1] },
    ])
    return rows.rows[0] || null
  }

  function noteView(row) {
    const note = row.data ?? row
    return {
      id: row.$id,
      revision: Number(note.revision),
      status: note.status,
      complaint: note.complaint || '',
      findings: note.findings || '',
      assessment: note.assessment || '',
      plan: note.plan || '',
      authorUserId: note.author_user_id,
      recordedAt: note.recorded_at || '',
      baseRecordedAt: note.recorded_at || '',
      signedBy: note.signed_by || '',
      signedAt: note.signed_at || '',
      amendmentReason: note.amendment_reason || '',
      previousVersionId: note.previous_version_id || '',
    }
  }

  function noteText(input) {
    return {
      complaint: typeof input.complaint === 'string' ? input.complaint.trim() : '',
      findings: typeof input.findings === 'string' ? input.findings.trim() : '',
      assessment: typeof input.assessment === 'string' ? input.assessment.trim() : '',
      plan: typeof input.plan === 'string' ? input.plan.trim() : '',
    }
  }

  function textTooLong(text) {
    return Object.values(text).some((value) => value.length > 4000)
  }

  async function doctorQueue(staff, actorId) {
    const config = urgencyConfig(staff)
    if (!config) return response(res, 503, { error: 'urgency_configuration_unavailable' })
    const waiting = await listAllRows('encounters', [
      { method: 'equal', attribute: 'facility_id', values: [staff.facilityId] },
      { method: 'equal', attribute: 'status', values: ['awaiting_consultation'] },
    ])
    const mine = await listAllRows('encounters', [
      { method: 'equal', attribute: 'facility_id', values: [staff.facilityId] },
      { method: 'equal', attribute: 'status', values: ['in_consultation'] },
      { method: 'equal', attribute: 'treating_doctor_user_id', values: [actorId] },
    ])
    const rows = []
    for (const encounterRow of [...waiting, ...mine]) {
      const encounter = encounterRow.data ?? encounterRow
      const patientRow = await getRow('patients', encounter.patient_id)
      if (!patientRow) continue
      const level = config.levels.find((item) => item.key === encounter.queue_urgency)
      rows.push({
        id: encounterRow.$id,
        label: encounterLabel(encounterRow.$id),
        patientName: (patientRow.data ?? patientRow).display_name,
        urgency: level?.label || 'Unranked',
        urgencyRank: level ? Number(level.rank) : -1,
        timingAt: encounter.queue_timing_at || '',
        arrivalAt: encounter.arrival_at || '',
        status: encounter.treating_doctor_user_id === actorId ? 'assigned_to_you' : 'unclaimed',
        taskId: consultationTaskId(encounterRow.$id),
      })
    }
    rows.sort((left, right) => right.urgencyRank - left.urgencyRank
      || new Date(left.timingAt).getTime() - new Date(right.timingAt).getTime()
      || new Date(left.arrivalAt).getTime() - new Date(right.arrivalAt).getTime()
      || String(left.id).localeCompare(String(right.id)))
    await audit(actorId, 'doctor_queue_viewed', 'consultation_queue', staff.facilityId, 'success', 'urgency_then_timing')
    return response(res, 200, {
      queue: rows,
      orderRule: config.tieRule || 'urgency then timing',
    })
  }

  async function doctorClaims(staff, actorId) {
    const taskRows = await listRows('tasks', [
      { method: 'equal', attribute: 'facility_id', values: [staff.facilityId] },
      { method: 'equal', attribute: 'kind', values: ['consultation'] },
      { method: 'equal', attribute: 'claimed_by', values: [actorId] },
      { method: 'limit', values: [100] },
    ])
    const claims = []
    for (const taskRow of taskRows.rows) {
      const task = taskRow.data ?? taskRow
      if (!['claimed', 'in_progress'].includes(task.status)) continue
      const assignmentRow = await activeDoctorAssignment(task.encounter_id, actorId)
      if (!assignmentRow) continue
      const encounterRow = await getRow('encounters', task.encounter_id)
      if (!encounterRow) continue
      const encounter = encounterRow.data ?? encounterRow
      if (encounter.treating_doctor_user_id !== actorId
        || !['in_consultation', 'admission_ordered'].includes(encounter.status)) continue
      const patientRow = await getRow('patients', encounter.patient_id)
      if (!patientRow) continue
      const noteRow = await latestNote(staff.facilityId, task.encounter_id)
      claims.push({
        encounterId: task.encounter_id,
        taskId: taskRow.$id,
        label: encounterLabel(task.encounter_id),
        patientName: (patientRow.data ?? patientRow).display_name,
        urgency: encounter.queue_urgency || '',
        claimedAt: task.claimed_at || '',
        noteStatus: noteRow ? (noteRow.data ?? noteRow).status : 'no_note',
        encounterStatus: encounter.status,
      })
    }
    await audit(actorId, 'doctor_claims_viewed', 'task_claims', staff.facilityId, 'success', 'my_consultation_claims')
    return response(res, 200, { claims })
  }

  async function claimConsultation(staff, actorId, encounterId, input) {
    const requestId = cleanId(input.requestId)
    if (!requestId) return response(res, 400, { error: 'request_id_required' })
    const encounterRow = await getRow('encounters', encounterId)
    if (!encounterRow) return response(res, 404, { error: 'encounter_not_found' })
    const encounter = encounterRow.data ?? encounterRow
    if (encounter.facility_id !== staff.facilityId) return response(res, 404, { error: 'encounter_not_found' })
    if (encounter.status === 'in_consultation') {
      if (encounter.treating_doctor_user_id === actorId) {
        const existing = await activeDoctorAssignment(encounterId, actorId)
        if (existing) return response(res, 200, {
          encounterId, taskId: consultationTaskId(encounterId),
          assignmentId: existing.$id, replayed: true,
        })
      }
      return response(res, 409, { error: 'claimed_by_another_doctor' })
    }
    if (encounter.status !== 'awaiting_consultation') {
      return response(res, 409, { error: 'encounter_not_available' })
    }

    const fingerprint = hash(JSON.stringify({ encounterId, command: 'claim_consultation' }))
    const marker = await receipt(actorId, 'claim_consultation', requestId)
    if (marker.existing) {
      const existing = marker.existing.data ?? marker.existing
      if (existing.request_fingerprint !== fingerprint) return response(res, 409, { error: 'request_id_conflict' })
      return response(res, 409, { error: 'claim_no_longer_active' })
    }

    const assignmentId = consultationAssignmentId(encounterId, Number(encounter.version || 0))
    const taskId = consultationTaskId(encounterId)
    const existingAssignmentRow = await getRow('care_assignments', assignmentId)
    const existingAssignment = existingAssignmentRow ? (existingAssignmentRow.data ?? existingAssignmentRow) : null
    if (existingAssignment) {
      return response(res, 409, { error: 'claimed_by_another_doctor' })
    }

    const transaction = await createTransaction()
    try {
      const currentEncounterRow = await getRow('encounters', encounterId, transaction.$id)
      const currentEncounter = currentEncounterRow?.data ?? currentEncounterRow
      if (!currentEncounter || currentEncounter.status !== 'awaiting_consultation' || currentEncounter.version !== encounter.version) throw new Error('claim_changed')
      await createRow('care_assignments', assignmentId, {
          facility_id: staff.facilityId,
          encounter_id: encounterId,
          user_id: actorId,
          role: 'doctor',
          department_id: staff.doctorDepartmentId,
          source_task_id: taskId,
          scope: 'encounter',
          started_at: now(),
      }, transaction.$id)
      const taskRow = await getRow('tasks', taskId)
      if (taskRow) {
        await updateRow('tasks', taskId, {
          status: 'claimed', claimed_by: actorId, claimed_at: now(),
          version: Number((taskRow.data ?? taskRow).version || 0) + 1,
        }, transaction.$id)
      } else {
        await createRow('tasks', taskId, {
          facility_id: staff.facilityId,
          encounter_id: encounterId,
          kind: 'consultation',
          department_id: staff.doctorDepartmentId,
          source_type: 'encounter',
          source_id: encounterId,
          status: 'claimed',
          responsible_department_id: staff.doctorDepartmentId,
          claimed_by: actorId,
          claimed_at: now(),
          version: 1,
        }, transaction.$id)
      }
      await updateRow('encounters', encounterRow.$id, {
        status: 'in_consultation',
        care_stage: 'in_consultation',
        treating_doctor_user_id: actorId,
        version: Number(encounter.version || 0) + 1,
      }, transaction.$id)
      await bumpPatientSignal(encounter.patient_id, transaction.$id)
      await writeReceipt(marker.rowId, actorId, 'claim_consultation', requestId, [assignmentId, taskId], fingerprint, transaction.$id)
      await audit(actorId, 'consultation_claimed', 'encounter', encounterId, 'success', 'doctor_claim', requestId, transaction.$id)
      await audit(actorId, 'care_assignment_started', 'care_assignment', assignmentId, 'success', 'doctor_treating_assignment', requestId, transaction.$id)
      await notifyDoctor(staff, actorId, transaction.$id)
      await commitTransaction(transaction.$id)
      return response(res, 201, { encounterId, taskId, assignmentId, replayed: false })
    } catch {
      await rollbackTransaction(transaction.$id).catch(() => {})
      const assignmentRow = await getRow('care_assignments', assignmentId)
      const assignment = assignmentRow ? (assignmentRow.data ?? assignmentRow) : null
      const latestRow = await getRow('encounters', encounterId)
      const latest = latestRow ? (latestRow.data ?? latestRow) : null
      if (assignment && assignment.user_id === actorId && !assignment.ended_at
        && latest && latest.treating_doctor_user_id === actorId) {
        return response(res, 200, { encounterId, taskId, assignmentId, replayed: true })
      }
      if (latest?.treating_doctor_user_id && latest.treating_doctor_user_id !== actorId) {
        return response(res, 409, { error: 'claimed_by_another_doctor' })
      }
      return response(res, 409, { error: 'encounter_not_available' })
    }
  }

  async function releaseConsultation(staff, actorId, encounterId, input) {
    const requestId = cleanId(input.requestId)
    if (!requestId) return response(res, 400, { error: 'request_id_required' })
    const access = await consultationAccess(staff, actorId, encounterId)
    if (access.error) return access.error
    const taskRow = await consultationTaskForEncounter(encounterId)
    const task = taskRow ? (taskRow.data ?? taskRow) : null
    if (!task || task.claimed_by !== actorId || !['claimed', 'in_progress'].includes(task.status)) {
      return response(res, 403, { error: 'active_assignment_required' })
    }
    const fingerprint = hash(JSON.stringify({ encounterId, command: 'release_consultation' }))
    const marker = await receipt(actorId, 'release_consultation', requestId)
    if (marker.existing) {
      const existing = marker.existing.data ?? marker.existing
      if (existing.request_fingerprint !== fingerprint) return response(res, 409, { error: 'request_id_conflict' })
      return response(res, 200, { encounterId, released: true, replayed: true })
    }
    const transaction = await createTransaction()
    try {
      await updateRow('tasks', taskRow.$id, {
        status: 'awaiting', claimed_by: null, claimed_at: null,
        version: Number(task.version || 0) + 1,
      }, transaction.$id)
      await updateRow('care_assignments', access.assignmentRow.$id, { ended_at: now() }, transaction.$id)
      await updateRow('encounters', access.encounterRow.$id, {
        status: 'awaiting_consultation',
        care_stage: 'awaiting_consultation',
        treating_doctor_user_id: null,
        version: Number(access.encounter.version || 0) + 1,
      }, transaction.$id)
      await bumpPatientSignal(access.encounter.patient_id, transaction.$id)
      await writeReceipt(marker.rowId, actorId, 'release_consultation', requestId, [encounterId], fingerprint, transaction.$id)
      await audit(actorId, 'consultation_claim_released', 'encounter', encounterId, 'success', 'doctor_release', requestId, transaction.$id)
      await audit(actorId, 'care_assignment_ended', 'care_assignment', access.assignmentRow.$id, 'success', 'doctor_treating_assignment_ended', requestId, transaction.$id)
      await notifyDoctor(staff, actorId, transaction.$id)
      await commitTransaction(transaction.$id)
      return response(res, 200, { encounterId, released: true, replayed: false })
    } catch (cause) {
      await rollbackTransaction(transaction.$id).catch(() => {})
      throw cause
    }
  }

  async function consultationDetail(staff, actorId, encounterId, searchParams) {
    const requestId = cleanId(searchParams.get('requestId')) || randomId()
    const access = await consultationReadAccess(staff, actorId, encounterId)
    if (access.error) return access.error
    const encounter = access.encounter
    const patientRow = await getRow('patients', encounter.patient_id)
    if (!patientRow) return response(res, 404, { error: 'patient_not_found' })
    const patient = patientRow.data ?? patientRow
    const config = urgencyConfig(staff)
    const level = config?.levels.find((item) => item.key === encounter.queue_urgency)
    const assessmentRows = await listRows('triage_assessments', [
      { method: 'equal', attribute: 'facility_id', values: [staff.facilityId] },
      { method: 'equal', attribute: 'encounter_id', values: [encounterId] },
      { method: 'orderDesc', attribute: 'version' },
      { method: 'limit', values: [1] },
    ])
    const assessment = assessmentRows.rows[0] ? (assessmentRows.rows[0].data ?? assessmentRows.rows[0]) : null
    const submissionRows = await listRows('patient_submissions', [
      { method: 'equal', attribute: 'linked_patient_id', values: [encounter.patient_id] },
      { method: 'equal', attribute: 'status', values: ['submitted'] },
      { method: 'orderDesc', attribute: 'submitted_at' },
      { method: 'limit', values: [1] },
    ])
    const noteRows = await listRows('consultation_notes', [
      { method: 'equal', attribute: 'facility_id', values: [staff.facilityId] },
      { method: 'equal', attribute: 'encounter_id', values: [encounterId] },
      { method: 'orderDesc', attribute: 'revision' },
      { method: 'limit', values: [10] },
    ])
    // The active treating assignment grants continuity of care, including drafts
    // left by a previous doctor. Authorship remains on each immutable revision.
    const visibleNotes = noteRows.rows
    const currentRow = visibleNotes[0] || null
    const historyRows = await listRows('consultation_notes', [
      { method: 'equal', attribute: 'patient_id', values: [encounter.patient_id] },
      { method: 'equal', attribute: 'status', values: NOTE_STATUSES },
      { method: 'orderDesc', attribute: 'recorded_at' },
      { method: 'limit', values: [10] },
    ])
    const relevantHistory = historyRows.rows
      .filter((row) => {
        const note = row.data ?? row
        return note.encounter_id !== encounterId
      })
      .slice(0, 5)
      .map((row) => {
        const note = row.data ?? row
        return {
          encounterId: note.encounter_id,
          label: encounterLabel(note.encounter_id),
          revision: Number(note.revision),
          complaint: note.complaint || '',
          assessment: note.assessment || '',
          plan: note.plan || '',
          signedAt: note.signed_at || '',
        }
      })
    await audit(actorId, 'consultation_detail_viewed', 'encounter', encounterId, 'success', 'doctor_chart_view', requestId)
    return response(res, 200, {
      requestId,
      encounterId,
      label: encounterLabel(encounterId),
      patientName: patient.display_name,
      patientId: encounter.patient_id,
      arrivalType: encounter.kind === 'walk_in' ? 'walk_in' : 'appointment',
      arrivalAt: encounter.arrival_at,
      careStage: encounter.care_stage,
      status: encounter.status,
      urgency: level?.label || 'Unranked',
      triage: assessment ? {
        complaint: assessment.complaint || '',
        measurements: assessment.measurements || '',
        urgency: assessment.confirmed_urgency || '',
        confirmedAt: assessment.confirmed_at || '',
      } : null,
      submittedComplaint: submissionRows.rows[0]
        ? ((submissionRows.rows[0].data ?? submissionRows.rows[0]).complaint_text || '') : '',
      note: currentRow ? noteView(currentRow) : null,
      noteHistory: visibleNotes.map(noteView),
      relevantHistory,
    })
  }

  async function noteCommand(staff, actorId, encounterId, action, input) {
    const access = await consultationAccess(staff, actorId, encounterId)
    if (access.error) return access.error
    const lockId = `sumlock_${hash(encounterId).slice(0, 24)}`
    try {
      await createRow('command_receipts', lockId, {
        actor_user_id: actorId, command_name: 'consultation_source_lock',
        idempotency_key: lockId, request_fingerprint: hash(encounterId),
        status: 'completed', resulting_resource_ids: '',
      })
    } catch (cause) {
      if (cause.status === 409) return response(res, 409, { error: 'consultation_source_busy' })
      throw cause
    }
    // Recheck care and latest note after acquiring the same lock as the AI
    // summary writer. Unexpected errors retain the lock for reconciliation.
    const result = await writeNoteCommand(staff, actorId, encounterId, action, input)
    await deleteRow('command_receipts', lockId).catch(() => {
      error('Consultation source lock release failed; reconciliation required.')
    })
    return result
  }

  async function writeNoteCommand(staff, actorId, encounterId, action, input) {
    const access = await consultationAccess(staff, actorId, encounterId)
    if (access.error) return access.error
    const requestId = cleanId(input.requestId)
    if (!requestId) return response(res, 400, { error: 'request_id_required' })
    const text = noteText(input)
    if (textTooLong(text)) return response(res, 400, { error: 'note_text_too_long' })
    const amendmentReason = typeof input.amendmentReason === 'string' ? input.amendmentReason.trim() : ''
    if (action === 'amend' && (!amendmentReason || amendmentReason.length > 500)) {
      return response(res, 400, { error: 'amendment_reason_required' })
    }
    const baseRevision = Number(input.baseRevision)
    const baseRecordedAt = typeof input.baseRecordedAt === 'string' ? input.baseRecordedAt : ''
    if (!Number.isInteger(baseRevision) || baseRevision < 1) {
      return response(res, 400, { error: 'base_revision_required' })
    }

    const commandName = `consultation_note_${action}`
    const fingerprint = hash(JSON.stringify({
      encounterId, action, baseRevision, baseRecordedAt, text, amendmentReason,
    }))
    const marker = await receipt(actorId, commandName, requestId)
    if (marker.existing) {
      const existing = marker.existing.data ?? marker.existing
      if (existing.request_fingerprint !== fingerprint) return response(res, 409, { error: 'request_id_conflict' })
      return response(res, 200, {
        noteId: String(existing.resulting_resource_ids || '').split(',')[0],
        encounterId, replayed: true,
      })
    }

    const latestRow = await latestNote(staff.facilityId, encounterId)
    const latest = latestRow ? (latestRow.data ?? latestRow) : null
    const currentRevision = Number(latest?.revision || 0)
    const conflict = (row = latestRow) => response(res, 409, {
      error: 'edit_conflict',
      currentNote: row ? noteView(row) : null,
    })

    if (action === 'save') {
      if (latest && latest.status !== 'draft') return response(res, 409, { error: 'signed_note_immutable' })
      if (latest && (baseRevision !== currentRevision || baseRecordedAt !== latest.recorded_at)) return conflict()
      const revision = currentRevision + 1
      const noteRowId = noteIdFor(encounterId, revision)
      const transaction = await createTransaction()
      try {
        await createRow('consultation_notes', noteRowId, {
          facility_id: staff.facilityId,
          encounter_id: encounterId,
          patient_id: access.encounter.patient_id,
          author_user_id: actorId,
          status: 'draft',
          revision,
          ...text,
          ...(latestRow ? { previous_version_id: latestRow.$id } : {}),
          recorded_at: now(),
        }, transaction.$id)
        // Serialize source changes with consultation-summary transactions.
        const currentEncounter = await getRow('encounters', encounterId, transaction.$id)
        const encounterData = currentEncounter?.data ?? currentEncounter
        if (!encounterData || encounterData.version !== access.encounter.version ||
            encounterData.treating_doctor_user_id !== actorId || encounterData.status !== 'in_consultation') {
          await rollbackTransaction(transaction.$id)
          return conflict()
        }
        await updateRow('encounters', encounterId, { version: Number(encounterData.version || 0) + 1 }, transaction.$id)
        await writeReceipt(marker.rowId, actorId, commandName, requestId, [noteRowId], fingerprint, transaction.$id)
        await audit(actorId, 'consultation_note_draft_saved', 'consultation_note', noteRowId, 'success', 'doctor_draft', requestId, transaction.$id)
        await bumpSignal(actorId, transaction.$id)
        await notifyDoctor(staff, actorId, transaction.$id)
        await commitTransaction(transaction.$id)
        return response(res, 201, { noteId: noteRowId, encounterId, revision, replayed: false })
      } catch (cause) {
        await rollbackTransaction(transaction.$id).catch(() => {})
        const after = await latestNote(staff.facilityId, encounterId)
        if (after && Number((after.data ?? after).revision) !== currentRevision) return conflict(after)
        throw cause
      }
    }

    if (!latest) return response(res, 409, { error: 'no_note_to_sign_or_amend' })

    if (action === 'sign') {
      if (latest.status !== 'draft') return response(res, 409, { error: 'signed_note_immutable' })
      if (baseRevision !== currentRevision || baseRecordedAt !== latest.recorded_at) return conflict()
      const signedText = {
        complaint: latest.complaint || '',
        findings: latest.findings || '',
        assessment: latest.assessment || '',
        plan: latest.plan || '',
      }
      if (!signedText.complaint || !signedText.findings || !signedText.assessment || !signedText.plan) {
        return response(res, 409, { error: 'note_sections_required' })
      }
      const transaction = await createTransaction()
      try {
        await updateRow('consultation_notes', latestRow.$id, {
          status: 'signed',
          signed_by: actorId,
          signed_at: now(),
          recorded_at: now(),
        }, transaction.$id)
        await updateRow('encounters', access.encounterRow.$id, {
          care_stage: 'consultation_signed',
          version: Number(access.encounter.version || 0) + 1,
        }, transaction.$id)
        await bumpPatientSignal(access.encounter.patient_id, transaction.$id)
        await writeReceipt(marker.rowId, actorId, commandName, requestId, [latestRow.$id], fingerprint, transaction.$id)
        await audit(actorId, 'consultation_note_signed', 'consultation_note', latestRow.$id, 'success', 'doctor_signature', requestId, transaction.$id)
        await bumpSignal(actorId, transaction.$id)
        await notifyDoctor(staff, actorId, transaction.$id)
        await commitTransaction(transaction.$id)
        return response(res, 200, {
          noteId: latestRow.$id,
          encounterId,
          revision: currentRevision,
          status: 'signed',
          replayed: false,
        })
      } catch (cause) {
        await rollbackTransaction(transaction.$id).catch(() => {})
        throw cause
      }
    }

    if (action === 'amend') {
      if (!NOTE_STATUSES.includes(latest.status)) return response(res, 409, { error: 'no_signed_note_to_amend' })
      if (baseRevision !== currentRevision) return conflict()
      const revision = currentRevision + 1
      const noteRowId = noteIdFor(encounterId, revision)
      const transaction = await createTransaction()
      try {
        await createRow('consultation_notes', noteRowId, {
          facility_id: staff.facilityId,
          encounter_id: encounterId,
          patient_id: access.encounter.patient_id,
          author_user_id: actorId,
          status: 'amended',
          revision,
          ...text,
          amendment_reason: amendmentReason,
          previous_version_id: latestRow.$id,
          signed_by: actorId,
          signed_at: now(),
          recorded_at: now(),
        }, transaction.$id)
        const currentEncounter = await getRow('encounters', encounterId, transaction.$id)
        const encounterData = currentEncounter?.data ?? currentEncounter
        if (!encounterData || encounterData.version !== access.encounter.version ||
            encounterData.treating_doctor_user_id !== actorId || encounterData.status !== 'in_consultation') {
          await rollbackTransaction(transaction.$id)
          return conflict()
        }
        await updateRow('encounters', encounterId, { version: Number(encounterData.version || 0) + 1 }, transaction.$id)
        await writeReceipt(marker.rowId, actorId, commandName, requestId, [noteRowId], fingerprint, transaction.$id)
        await audit(actorId, 'consultation_note_amended', 'consultation_note', noteRowId, 'success', 'doctor_amendment', requestId, transaction.$id)
        await bumpSignal(actorId, transaction.$id)
        await notifyDoctor(staff, actorId, transaction.$id)
        await commitTransaction(transaction.$id)
        return response(res, 201, {
          noteId: noteRowId, encounterId, revision, status: 'amended',
          previousVersionId: latestRow.$id, replayed: false,
        })
      } catch (cause) {
        await rollbackTransaction(transaction.$id).catch(() => {})
        const after = await latestNote(staff.facilityId, encounterId)
        if (after && Number((after.data ?? after).revision) !== currentRevision) return conflict(after)
        throw cause
      }
    }

    return response(res, 404, { error: 'route_not_found' })
  }

  async function labOrderForTask(staff, taskId) {
    const taskRow = await getRow('tasks', taskId)
    const task = taskRow ? (taskRow.data ?? taskRow) : null
    if (!task || task.facility_id !== staff.facilityId || task.kind !== 'lab'
      || task.department_id !== staff.labDepartmentId || task.responsible_department_id !== staff.labDepartmentId
      || task.source_type !== 'order') return null
    const orderRow = await getRow('orders', task.source_id)
    const order = orderRow ? (orderRow.data ?? orderRow) : null
    if (!order || order.facility_id !== staff.facilityId || order.type !== 'lab'
      || order.destination_department_id !== staff.labDepartmentId || order.encounter_id !== task.encounter_id) return null
    const encounterRow = await getRow('encounters', task.encounter_id)
    const encounter = encounterRow ? (encounterRow.data ?? encounterRow) : null
    if (!encounter || encounter.facility_id !== staff.facilityId) return null
    return { taskRow, task, orderRow, order, encounter }
  }

  async function pharmacyOrderForTask(staff, taskId) {
    const taskRow = await getRow('tasks', taskId)
    const task = taskRow ? (taskRow.data ?? taskRow) : null
    if (!task || task.facility_id !== staff.facilityId || task.kind !== 'pharmacy'
      || task.department_id !== staff.pharmacyDepartmentId
      || task.responsible_department_id !== staff.pharmacyDepartmentId
      || task.source_type !== 'order') return null
    const orderRow = await getRow('orders', task.source_id)
    const order = orderRow ? (orderRow.data ?? orderRow) : null
    if (!order || order.facility_id !== staff.facilityId || order.type !== 'medication'
      || order.destination_department_id !== staff.pharmacyDepartmentId
      || order.encounter_id !== task.encounter_id) return null
    const encounterRow = await getRow('encounters', task.encounter_id)
    const encounter = encounterRow ? (encounterRow.data ?? encounterRow) : null
    if (!encounter || encounter.facility_id !== staff.facilityId) return null
    return { taskRow, task, orderRow, order, encounter }
  }

  async function placeMedicationOrder(staff, actorId, encounterId, input) {
    const access = await consultationAccess(staff, actorId, encounterId)
    if (access.error) return access.error
    const requestId = cleanId(input.requestId)
    const requestText = typeof input.requestText === 'string' ? input.requestText.trim() : ''
    const clinicalContext = typeof input.clinicalContext === 'string' ? input.clinicalContext.trim() : ''
    if (!requestId) return response(res, 400, { error: 'request_id_required' })
    if (!requestText || requestText.length > 4000 || clinicalContext.length > 4000) {
      return response(res, 400, { error: 'invalid_medication_request' })
    }
    const pharmacies = await listRows('departments', [
      { method: 'equal', attribute: 'facility_id', values: [staff.facilityId] },
      { method: 'equal', attribute: 'claim_role', values: ['pharmacist'] },
      { method: 'equal', attribute: 'active', values: [true] },
      { method: 'limit', values: [2] },
    ])
    if (pharmacies.rows.length !== 1) return response(res, 503, { error: 'pharmacy_destination_not_configured' })
    const pharmacy = { $id: pharmacies.rows[0].$id, ...(pharmacies.rows[0].data ?? pharmacies.rows[0]) }
    const fingerprint = hash(JSON.stringify({ encounterId, requestText, clinicalContext, destination: pharmacy.$id }))
    const marker = await receipt(actorId, 'place_medication_order', requestId)
    if (marker.existing) {
      const existing = marker.existing.data ?? marker.existing
      if (existing.request_fingerprint !== fingerprint) return response(res, 409, { error: 'request_id_conflict' })
      return response(res, 200, { orderId: String(existing.resulting_resource_ids).split(',')[0], replayed: true })
    }
    const orderId = `ord_${hash(`${actorId}:medication:${requestId}`).slice(0, 24)}`
    const taskId = `tsk_${hash(`${orderId}:pharmacy`).slice(0, 24)}`
    const handoffId = `ho_${hash(`${orderId}:pharmacy`).slice(0, 24)}`
    const transaction = await createTransaction()
    try {
      await createRow('orders', orderId, {
        facility_id: staff.facilityId, encounter_id: encounterId, ordering_doctor_id: actorId,
        type: 'medication', destination_department_id: pharmacy.$id,
        request_text: requestText, clinical_context: clinicalContext,
        status: 'queued', placed_at: now(),
      }, transaction.$id)
      await createRow('tasks', taskId, {
        facility_id: staff.facilityId, encounter_id: encounterId, kind: 'pharmacy',
        department_id: pharmacy.$id, responsible_department_id: pharmacy.$id,
        source_type: 'order', source_id: orderId, status: 'queued', version: 1,
      }, transaction.$id)
      await createRow('handoffs', handoffId, {
        facility_id: staff.facilityId, encounter_id: encounterId, order_id: orderId,
        task_id: taskId, from_department_id: staff.doctorDepartmentId,
        to_department_id: pharmacy.$id, sent_by: actorId, sent_at: now(), reason: 'medication_order_placed',
      }, transaction.$id)
      await writeReceipt(marker.rowId, actorId, 'place_medication_order', requestId,
        [orderId, taskId, handoffId], fingerprint, transaction.$id)
      await audit(actorId, 'medication_order_placed', 'order', orderId, 'success', 'pharmacy_order', requestId, transaction.$id)
      await audit(actorId, 'pharmacy_handoff_sent', 'handoff', handoffId, 'success', 'medication_order_placed', requestId, transaction.$id)
      await notifyQueue(pharmacy.team_id, actorId, transaction.$id)
      await commitTransaction(transaction.$id)
      return response(res, 201, { orderId, taskId, handoffId, replayed: false })
    } catch (cause) {
      await rollbackTransaction(transaction.$id).catch(() => {})
      const saved = await receipt(actorId, 'place_medication_order', requestId)
      if (saved.existing) {
        const existing = saved.existing.data ?? saved.existing
        if (existing.request_fingerprint === fingerprint) {
          return response(res, 200, { orderId: String(existing.resulting_resource_ids).split(',')[0], replayed: true })
        }
        return response(res, 409, { error: 'request_id_conflict' })
      }
      throw cause
    }
  }

  async function placeAdmissionOrder(staff, actorId, encounterId, input, reservationRetry = 0) {
    const requestId = cleanId(input.requestId)
    const requestText = typeof input.requestText === 'string' ? input.requestText.trim() : ''
    const clinicalContext = typeof input.clinicalContext === 'string' ? input.clinicalContext.trim() : ''
    if (!requestId) return response(res, 400, { error: 'request_id_required' })
    if (!requestText || requestText.length > 4000 || clinicalContext.length > 4000) {
      return response(res, 400, { error: 'invalid_admission_request' })
    }

    const sourceRow = await getRow('encounters', encounterId)
    if (!sourceRow) return response(res, 404, { error: 'encounter_not_found' })
    const source = sourceRow.data ?? sourceRow
    if (source.facility_id !== staff.facilityId) return response(res, 404, { error: 'encounter_not_found' })
    const doctorAssignmentRow = await activeDoctorAssignment(encounterId, actorId)
    const doctorAssignment = doctorAssignmentRow ? (doctorAssignmentRow.data ?? doctorAssignmentRow) : null
    if (!doctorAssignment || source.treating_doctor_user_id !== actorId
      || !['in_consultation', 'admission_ordered'].includes(source.status)) {
      return response(res, 403, { error: 'active_assignment_required' })
    }
    const wards = await listRows('departments', [
      { method: 'equal', attribute: 'facility_id', values: [staff.facilityId] },
      { method: 'equal', attribute: 'claim_role', values: ['ward_nurse'] },
      { method: 'equal', attribute: 'active', values: [true] },
      { method: 'limit', values: [2] },
    ])
    if (wards.rows.length !== 1) return response(res, 503, { error: 'ward_destination_not_configured' })
    const ward = { $id: wards.rows[0].$id, ...(wards.rows[0].data ?? wards.rows[0]) }
    const bedConfig = bedSuitabilityConfig(staff.bedSuitabilityConfig)
    if (!bedConfig) return response(res, 503, { error: 'bed_suitability_configuration_invalid' })
    const fingerprint = hash(JSON.stringify({ encounterId, requestText, clinicalContext, destination: ward.$id }))
    const marker = await receipt(actorId, 'place_admission_order', requestId)
    if (marker.existing) {
      const existing = marker.existing.data ?? marker.existing
      if (existing.request_fingerprint !== fingerprint) return response(res, 409, { error: 'request_id_conflict' })
      const [orderId, inpatientEncounterId, taskId, handoffId] = String(existing.resulting_resource_ids).split(',')
      return response(res, 200, { orderId, encounterId: inpatientEncounterId, taskId, handoffId, replayed: true })
    }
    if (source.status !== 'in_consultation' || source.kind === 'inpatient') {
      return response(res, 409, { error: 'admission_not_available' })
    }

    const orderId = `ord_${hash(`${encounterId}:admission`).slice(0, 24)}`
    const inpatientEncounterId = `enc_${hash(`${encounterId}:inpatient-admission`).slice(0, 24)}`
    const taskId = `tsk_${hash(`${inpatientEncounterId}:admission`).slice(0, 24)}`
    const handoffId = `ho_${hash(`${inpatientEncounterId}:admission`).slice(0, 24)}`
    const assignmentId = `ca_${hash(`${inpatientEncounterId}:doctor:${actorId}`).slice(0, 24)}`
    const suitableBed = await selectSuitableBed(staff, ward.$id, bedConfig)
    const bedAssignmentId = suitableBed
      ? `ba_${hash(`${inpatientEncounterId}:${suitableBed.$id}`).slice(0, 24)}` : ''
    const bedAssignedAt = now()
    const transaction = await createTransaction()
    try {
      await createRow('orders', orderId, {
        facility_id: staff.facilityId, encounter_id: encounterId, ordering_doctor_id: actorId,
        type: 'admission', destination_department_id: ward.$id,
        request_text: requestText, clinical_context: clinicalContext,
        status: 'queued', placed_at: now(),
      }, transaction.$id)
      await createRow('encounters', inpatientEncounterId, {
        facility_id: staff.facilityId, patient_id: source.patient_id,
        parent_encounter_id: encounterId, kind: 'inpatient', created_by: actorId,
        arrival_at: now(), status: suitableBed ? 'bed_reserved' : 'awaiting_bed',
        care_stage: suitableBed ? 'bed_reserved' : 'awaiting_bed',
        queue_urgency: source.queue_urgency || null, queue_timing_at: now(),
        treating_doctor_user_id: actorId, version: 1,
      }, transaction.$id)
      if (suitableBed) {
        await updateRow('beds', suitableBed.$id, {
          state: 'reserved', current_encounter_id: inpatientEncounterId,
          version: Number(suitableBed.version || 0) + 1,
        }, transaction.$id)
        await createRow('bed_assignments', bedAssignmentId, {
          facility_id: staff.facilityId, encounter_id: inpatientEncounterId,
          bed_id: suitableBed.$id, active_bed_id: suitableBed.$id,
          assigned_at: bedAssignedAt, released_at: null, assigned_by: actorId,
          automatic: true, change_reason: null,
        }, transaction.$id)
      }
      await createRow('tasks', taskId, {
        facility_id: staff.facilityId, encounter_id: inpatientEncounterId, kind: 'admission',
        department_id: ward.$id, responsible_department_id: ward.$id,
        source_type: 'order', source_id: orderId, status: 'queued', version: 1,
      }, transaction.$id)
      await createRow('handoffs', handoffId, {
        facility_id: staff.facilityId, encounter_id: inpatientEncounterId, order_id: orderId,
        task_id: taskId, from_department_id: staff.doctorDepartmentId,
        to_department_id: ward.$id, sent_by: actorId, sent_at: now(), reason: 'admission_order_placed',
      }, transaction.$id)
      await createRow('care_assignments', assignmentId, {
        facility_id: staff.facilityId, encounter_id: inpatientEncounterId,
        user_id: actorId, role: 'doctor', department_id: staff.doctorDepartmentId,
        scope: 'encounter', started_at: now(),
      }, transaction.$id)
      await updateRow('encounters', encounterId, {
        status: 'admission_ordered', care_stage: 'admission_ordered',
        version: Number(source.version || 0) + 1,
      }, transaction.$id)
      await bumpPatientSignal(source.patient_id, transaction.$id)
      await writeReceipt(marker.rowId, actorId, 'place_admission_order', requestId,
        [orderId, inpatientEncounterId, taskId, handoffId], fingerprint, transaction.$id)
      await audit(actorId, 'admission_order_placed', 'order', orderId,
        'success', 'linked_inpatient_encounter', requestId, transaction.$id)
      await audit(actorId, 'admission_handoff_sent', 'handoff', handoffId,
        'success', 'ward_responsibility_at_placement', requestId, transaction.$id)
      await audit(actorId, 'inpatient_encounter_created', 'encounter', inpatientEncounterId,
        'success', 'admission_order', requestId, transaction.$id)
      if (suitableBed) {
        await audit(actorId, 'bed_automatically_reserved', 'bed_assignment', bedAssignmentId,
          'success', 'synthetic_suitability_rule', requestId, transaction.$id)
      }
      await notifyQueue(ward.team_id, actorId, transaction.$id)
      await bumpSignal(actorId, transaction.$id)
      await commitTransaction(transaction.$id)
      return response(res, 201, {
        orderId, encounterId: inpatientEncounterId, taskId, handoffId,
        status: suitableBed ? 'bed_reserved' : 'awaiting_bed',
        bedId: suitableBed?.$id || '', bedLabel: suitableBed?.label || '', replayed: false,
      })
    } catch (cause) {
      await rollbackTransaction(transaction.$id).catch(() => {})
      const saved = await receipt(actorId, 'place_admission_order', requestId)
      if (saved.existing) {
        const existing = saved.existing.data ?? saved.existing
        if (existing.request_fingerprint !== fingerprint) return response(res, 409, { error: 'request_id_conflict' })
        const [savedOrderId, savedEncounterId, savedTaskId, savedHandoffId] =
          String(existing.resulting_resource_ids).split(',')
        return response(res, 200, {
          orderId: savedOrderId, encounterId: savedEncounterId, taskId: savedTaskId,
          handoffId: savedHandoffId, replayed: true,
        })
      }
      if (cause.status === 409 && reservationRetry < 3) {
        return await placeAdmissionOrder(staff, actorId, encounterId, input, reservationRetry + 1)
      }
      if (cause.status === 409) return response(res, 409, { error: 'admission_already_placed' })
      throw cause
    }
  }

  async function wardQueue(staff, actorId) {
    const rows = await listRows('tasks', [
      { method: 'equal', attribute: 'facility_id', values: [staff.facilityId] },
      { method: 'equal', attribute: 'department_id', values: [staff.wardDepartmentId] },
      { method: 'equal', attribute: 'kind', values: ['admission'] },
      { method: 'limit', values: [100] },
    ])
    const queue = []
    for (const row of rows.rows) {
      const task = row.data ?? row
      if (!['queued', 'claimed', 'in_progress'].includes(task.status)) continue
      if (task.status !== 'queued' && task.claimed_by !== actorId) continue
      const encounterRow = await getRow('encounters', task.encounter_id)
      if (!encounterRow) continue
      const encounter = encounterRow.data ?? encounterRow
      if (encounter.facility_id !== staff.facilityId || encounter.kind !== 'inpatient') continue
      const patientRow = await getRow('patients', encounter.patient_id)
      if (!patientRow || (patientRow.data ?? patientRow).facility_id !== staff.facilityId) continue
      const assignment = await activeBedAssignment(staff.facilityId, task.encounter_id)
      const bedRow = assignment ? await getRow('beds', assignment.bed_id) : null
      const bed = bedRow ? (bedRow.data ?? bedRow) : null
      queue.push({
        taskId: row.$id, encounterId: task.encounter_id,
        parentEncounterId: encounter.parent_encounter_id || '',
        patientName: (patientRow.data ?? patientRow).display_name,
        status: task.status, careStage: encounter.care_stage,
        arrivalAt: encounter.arrival_at,
        bedId: bedRow?.$id || '', bedLabel: bed?.label || '',
        bedState: bed?.state || 'awaiting_bed',
      })
    }
    queue.sort((a, b) => a.arrivalAt.localeCompare(b.arrivalAt) || a.taskId.localeCompare(b.taskId))
    const requestId = randomId()
    for (const item of queue) {
      await audit(actorId, 'ward_admission_queue_item_viewed', 'task', item.taskId,
        'success', 'ward_department_queue', requestId)
    }
    await audit(actorId, 'ward_admission_queue_viewed', 'department', staff.wardDepartmentId,
      'success', 'ward_department_queue', requestId)
    return response(res, 200, { requestId, queue })
  }

  async function wardLinkedTask(staff, taskId) {
    const taskRow = await getRow('tasks', taskId)
    if (!taskRow) return null
    const task = taskRow.data ?? taskRow
    if (task.facility_id !== staff.facilityId || task.kind !== 'admission'
      || task.department_id !== staff.wardDepartmentId || task.responsible_department_id !== staff.wardDepartmentId
      || task.source_type !== 'order') return null
    const encounterRow = await getRow('encounters', task.encounter_id)
    const orderRow = await getRow('orders', task.source_id)
    if (!encounterRow || !orderRow) return null
    const encounter = encounterRow.data ?? encounterRow
    const order = orderRow.data ?? orderRow
    const parentRow = await getRow('encounters', encounter.parent_encounter_id || '')
    if (!parentRow) return null
    const parent = parentRow.data ?? parentRow
    if (encounter.facility_id !== staff.facilityId || encounter.kind !== 'inpatient'
      || parent.facility_id !== staff.facilityId || parent.patient_id !== encounter.patient_id
      || order.facility_id !== staff.facilityId || order.type !== 'admission'
      || order.encounter_id !== parentRow.$id || order.destination_department_id !== staff.wardDepartmentId) return null
    return { task, taskRow, encounter, encounterRow, parent, parentRow, order, orderRow }
  }

  async function claimWardTask(staff, actorId, taskId, input) {
    const requestId = cleanId(input.requestId)
    if (!requestId) return response(res, 400, { error: 'request_id_required' })
    const linked = await wardLinkedTask(staff, taskId)
    if (!linked) return response(res, 404, { error: 'ward_task_not_found' })
    const fingerprint = hash(JSON.stringify({ taskId, command: 'claim_ward_task' }))
    const marker = await receipt(actorId, 'claim_ward_task', requestId)
    if (marker.existing) {
      const existing = marker.existing.data ?? marker.existing
      if (existing.request_fingerprint !== fingerprint) return response(res, 409, { error: 'request_id_conflict' })
      const assignmentRow = await getRow('care_assignments', `ca_ward_${hash(taskId).slice(0, 24)}`)
      const assignment = assignmentRow ? (assignmentRow.data ?? assignmentRow) : null
      if (!assignment || assignment.ended_at || assignment.user_id !== actorId
        || linked.task.claimed_by !== actorId || !['claimed', 'in_progress'].includes(linked.task.status)) {
        return response(res, 403, { error: 'active_ward_claim_required' })
      }
      return response(res, 200, { taskId, assignmentId: assignmentRow.$id, replayed: true })
    }
    if (linked.task.status !== 'queued') return response(res, 409, { error: 'ward_task_already_claimed' })
    const assignmentId = `ca_ward_${hash(taskId).slice(0, 24)}`
    const priorRow = await getRow('care_assignments', assignmentId)
    const prior = priorRow ? (priorRow.data ?? priorRow) : null
    if (prior && (!prior.ended_at || prior.facility_id !== staff.facilityId
      || prior.encounter_id !== linked.task.encounter_id || prior.source_task_id !== taskId
      || prior.role !== 'ward_nurse' || prior.department_id !== staff.wardDepartmentId)) {
      return response(res, 409, { error: 'ward_task_already_claimed' })
    }
    const transaction = await createTransaction()
    try {
      if (prior) {
        const historyId = `cah_${hash(`${assignmentId}:${prior.user_id}:${prior.started_at}`).slice(0, 24)}`
        await createRow('care_assignments', historyId, {
          facility_id: prior.facility_id, encounter_id: prior.encounter_id,
          user_id: prior.user_id, role: prior.role, department_id: prior.department_id,
          source_task_id: prior.source_task_id, scope: prior.scope,
          started_at: prior.started_at, ended_at: prior.ended_at,
        }, transaction.$id)
        await updateRow('care_assignments', assignmentId, {
          user_id: actorId, started_at: now(), ended_at: null,
        }, transaction.$id)
      } else {
        await createRow('care_assignments', assignmentId, {
          facility_id: staff.facilityId, encounter_id: linked.task.encounter_id,
          user_id: actorId, role: 'ward_nurse', department_id: staff.wardDepartmentId,
          source_task_id: taskId, scope: 'task', started_at: now(),
        }, transaction.$id)
      }
      await updateRow('tasks', taskId, {
        status: 'claimed', claimed_by: actorId, claimed_at: now(),
        version: Number(linked.task.version || 0) + 1,
      }, transaction.$id)
      await writeReceipt(marker.rowId, actorId, 'claim_ward_task', requestId,
        [taskId, assignmentId], fingerprint, transaction.$id)
      await audit(actorId, 'ward_task_claimed', 'task', taskId, 'success', 'ward_admission_claim', requestId, transaction.$id)
      await notifyQueue(staff.wardTeamId, actorId, transaction.$id)
      await commitTransaction(transaction.$id)
      return response(res, 201, { taskId, assignmentId, replayed: false })
    } catch (cause) {
      await rollbackTransaction(transaction.$id).catch(() => {})
      const saved = await receipt(actorId, 'claim_ward_task', requestId)
      if (saved.existing && (saved.existing.data ?? saved.existing).request_fingerprint === fingerprint) {
        return response(res, 200, { taskId, assignmentId, replayed: true })
      }
      if (cause.status === 409) return response(res, 409, { error: 'ward_task_already_claimed' })
      throw cause
    }
  }

  async function releaseWardTask(staff, actorId, taskId, input) {
    const requestId = cleanId(input.requestId)
    if (!requestId) return response(res, 400, { error: 'request_id_required' })
    const linked = await wardLinkedTask(staff, taskId)
    if (!linked) return response(res, 404, { error: 'ward_task_not_found' })
    const fingerprint = hash(JSON.stringify({ taskId, command: 'release_ward_task' }))
    const marker = await receipt(actorId, 'release_ward_task', requestId)
    if (marker.existing) {
      const existing = marker.existing.data ?? marker.existing
      if (existing.request_fingerprint !== fingerprint) return response(res, 409, { error: 'request_id_conflict' })
      return response(res, 200, { taskId, released: true, replayed: true })
    }
    const assignmentId = `ca_ward_${hash(taskId).slice(0, 24)}`
    const assignmentRow = await getRow('care_assignments', assignmentId)
    const assignment = assignmentRow ? (assignmentRow.data ?? assignmentRow) : null
    if (!assignment || assignment.ended_at || assignment.user_id !== actorId
      || assignment.facility_id !== staff.facilityId || assignment.role !== 'ward_nurse'
      || assignment.department_id !== staff.wardDepartmentId || assignment.source_task_id !== taskId
      || assignment.encounter_id !== linked.task.encounter_id || linked.task.claimed_by !== actorId
      || !['claimed', 'in_progress'].includes(linked.task.status)) {
      return response(res, 403, { error: 'active_ward_claim_required' })
    }
    const transaction = await createTransaction()
    try {
      await updateRow('tasks', taskId, {
        status: 'queued', claimed_by: null, claimed_at: null,
        version: Number(linked.task.version || 0) + 1,
      }, transaction.$id)
      await updateRow('care_assignments', assignmentId, { ended_at: now() }, transaction.$id)
      await writeReceipt(marker.rowId, actorId, 'release_ward_task', requestId,
        [taskId], fingerprint, transaction.$id)
      await audit(actorId, 'ward_task_claim_released', 'task', taskId,
        'success', 'ward_admission_release', requestId, transaction.$id)
      await notifyQueue(staff.wardTeamId, actorId, transaction.$id)
      await commitTransaction(transaction.$id)
      return response(res, 200, { taskId, released: true, replayed: false })
    } catch (cause) {
      await rollbackTransaction(transaction.$id).catch(() => {})
      const saved = await receipt(actorId, 'release_ward_task', requestId)
      if (saved.existing && (saved.existing.data ?? saved.existing).request_fingerprint === fingerprint) {
        return response(res, 200, { taskId, released: true, replayed: true })
      }
      if (cause.status === 409) return response(res, 409, { error: 'ward_task_changed' })
      throw cause
    }
  }

  function parseJsonField(value, fallback) {
    if (typeof value !== 'string' || !value) return fallback
    try { return JSON.parse(value) } catch { return fallback }
  }

  function dischargeView(row) {
    if (!row) {
      return {
        id: '', revision: 0, status: 'preparing', checklist: {},
        summary: '', followup: { needed: false, timing: '' }, dispositions: [],
      }
    }
    const data = row.data ?? row
    const followup = parseJsonField(data.followup_plan, {})
    return {
      id: row.$id,
      revision: Number(data.revision) || 0,
      status: data.status || 'preparing',
      checklist: parseJsonField(data.checklist_json, {}),
      checklistCompletedBy: data.checklist_completed_by || '',
      checklistCompletedAt: data.checklist_completed_at || '',
      summary: data.summary || '',
      followup: {
        needed: Boolean(followup.needed),
        timing: typeof followup.timing === 'string' ? followup.timing : '',
      },
      dispositions: parseJsonField(data.pending_work_disposition, []),
      updatedAt: data.updated_at || '',
      updatedBy: data.updated_by || '',
    }
  }

  async function dischargeDoctorAccess(staff, actorId, encounterId) {
    const encounterRow = await getRow('encounters', encounterId)
    if (!encounterRow) return { error: response(res, 404, { error: 'encounter_not_found' }) }
    const encounter = encounterRow.data ?? encounterRow
    if (encounter.facility_id !== staff.facilityId || encounter.closed_at
      || ['discharged', 'closed'].includes(encounter.status)) {
      return { error: response(res, 404, { error: 'encounter_not_found' }) }
    }
    const assignmentRow = await activeDoctorAssignment(encounterId, actorId)
    const assignment = assignmentRow ? (assignmentRow.data ?? assignmentRow) : null
    if (!assignment || assignment.facility_id !== staff.facilityId || assignment.role !== 'doctor'
      || assignment.department_id !== staff.doctorDepartmentId
      || encounter.treating_doctor_user_id !== actorId) {
      return { error: response(res, 403, { error: 'active_assignment_required' }) }
    }
    if (encounter.kind === 'inpatient') {
      const parentRow = await getRow('encounters', encounter.parent_encounter_id || '')
      const parent = parentRow ? (parentRow.data ?? parentRow) : null
      const patient = await validatePatient(encounter.patient_id, staff.facilityId)
      if (!parent || parent.facility_id !== staff.facilityId || parent.patient_id !== encounter.patient_id || !patient) {
        return { error: response(res, 404, { error: 'encounter_not_found' }) }
      }
      return { encounter, encounterRow, parent, parentRow, patient, kind: 'inpatient' }
    }
    // A walk-in is an outpatient visit; the kind only records how it arrived.
    if (!['outpatient', 'walk_in'].includes(encounter.kind)
      || !['in_consultation', 'admission_ordered'].includes(encounter.status)) {
      return { error: response(res, 409, { error: 'discharge_preparation_not_available' }) }
    }
    const patient = await validatePatient(encounter.patient_id, staff.facilityId)
    if (!patient) return { error: response(res, 404, { error: 'encounter_not_found' }) }
    return { encounter, encounterRow, parent: null, parentRow: null, patient, kind: 'outpatient' }
  }

  async function dischargeRecord(facilityId, encounterId, transactionId) {
    const rows = await listRows('discharges', [
      { method: 'equal', attribute: 'facility_id', values: [facilityId] },
      { method: 'equal', attribute: 'encounter_id', values: [encounterId] },
      { method: 'orderDesc', attribute: 'revision' },
      { method: 'limit', values: [1] },
    ], transactionId)
    return rows.rows.find((row) => {
      const item = row.data ?? row
      return item.facility_id === facilityId && item.encounter_id === encounterId
    }) || null
  }

  function closingOutpatientConsultation(task, staff, actorId, access) {
    return access.kind === 'outpatient'
      && task.facility_id === staff.facilityId
      && task.encounter_id === access.encounterRow.$id
      && task.source_type === 'encounter'
      && task.source_id === access.encounterRow.$id
      && task.kind === 'consultation'
      && task.department_id === staff.doctorDepartmentId
      && task.claimed_by === actorId
      && ['claimed', 'in_progress'].includes(task.status)
  }

  async function pendingDischargeWork(staff, actorId, access, transactionId) {
    const encounterIds = [...new Set([
      access.kind === 'inpatient' ? access.parentRow.$id : access.encounterRow.$id,
      ...(access.kind === 'inpatient' ? [access.encounterRow.$id] : []),
    ])]
    const [orderGroups, taskGroups] = await Promise.all([
      Promise.all(encounterIds.map((id) => listAllRows('orders', [
        { method: 'equal', attribute: 'encounter_id', values: [id] },
      ], transactionId))),
      Promise.all(encounterIds.map((id) => listAllRows('tasks', [
        { method: 'equal', attribute: 'encounter_id', values: [id] },
      ], transactionId))),
    ])
    // Never present a truncated list as a complete discharge review.
    if ([...orderGroups, ...taskGroups].some((group) => group.length > MAX_PENDING_WORK)) {
      const failure = new Error('Discharge review exceeds the supported work-list limit')
      failure.type = 'discharge_work_list_limit'
      throw failure
    }
    const orders = orderGroups.flat()
      .filter((row) => (row.data ?? row).facility_id === staff.facilityId)
    const tasks = taskGroups.flat()
      .filter((row) => (row.data ?? row).facility_id === staff.facilityId)
    const orderById = new Map(orders.map((row) => [row.$id, row]))
    const items = []
    const taskStatusDone = new Set(['completed', 'cancelled', 'canceled'])
    for (const taskRow of tasks) {
      const task = taskRow.data ?? taskRow
      const sourceOrder = orderById.get(task.source_id)
      if (task.kind === 'admission' || taskStatusDone.has(task.status)
        || closingOutpatientConsultation(task, staff, actorId, access)) continue
      const order = sourceOrder ? (sourceOrder.data ?? sourceOrder) : null
      const category = order?.type || task.kind || 'task'
      items.push({
        id: `task:${taskRow.$id}`, category: `${category}_task`,
        label: `${category === 'medication' ? 'Medication' : category === 'lab' ? 'Lab' : category} work · ${task.status || 'open'}`,
        status: task.status || 'open',
        ownerDepartmentId: task.responsible_department_id || task.department_id || '',
        ownerUserId: task.claimed_by || '',
        sourceId: task.source_id || '',
      })
    }
    for (const orderRow of orders) {
      const order = orderRow.data ?? orderRow
      if (['cancelled', 'canceled'].includes(order.status)) continue
      const linkedTask = tasks.find((row) => {
        const task = row.data ?? row
        return task.source_type === 'order' && task.source_id === orderRow.$id
      })
      const activeTask = linkedTask && !taskStatusDone.has((linkedTask.data ?? linkedTask).status)
      if (order.type === 'lab') {
        const resultRows = await listAllRows('lab_results', [
          { method: 'equal', attribute: 'order_id', values: [orderRow.$id] },
        ], transactionId)
        if (resultRows.length > MAX_PENDING_WORK) {
          const failure = new Error('Discharge review exceeds the supported result history limit')
          failure.type = 'discharge_work_list_limit'
          throw failure
        }
        const finalRows = resultRows.filter((row) => {
          const result = row.data ?? row
          return result.facility_id === staff.facilityId && result.encounter_id === order.encounter_id
            && result.order_id === orderRow.$id && result.status === 'final'
        })
        const finalRow = finalRows.sort((a, b) =>
          Number((b.data ?? b).revision) - Number((a.data ?? a).revision))[0]
        if (finalRow) {
          const result = finalRow.data ?? finalRow
          const ackId = `ack_${hash(`${finalRow.$id}:${actorId}`).slice(0, 24)}`
          const ackRow = await getRow('result_acknowledgements', ackId)
          const ack = ackRow ? (ackRow.data ?? ackRow) : null
          items.push({
            id: `result:${finalRow.$id}`, category: 'lab_result',
            label: `${order.request_text || 'Lab result'} · version ${Number(result.revision) || 1} · ${ack?.doctor_user_id === actorId ? 'opened' : 'not opened'}; clinical review still required`,
            status: ack?.doctor_user_id === actorId ? 'opened' : 'not_opened',
            ownerDepartmentId: '', ownerUserId: actorId, sourceId: orderRow.$id,
          })
        } else if (!activeTask) {
          items.push({
            id: `order:${orderRow.$id}`, category: 'lab_order',
            label: `${order.request_text || 'Lab request'} · final result not available`,
            status: 'result_pending',
            ownerDepartmentId: order.destination_department_id || '',
            ownerUserId: '', sourceId: orderRow.$id,
          })
        }
      }
      if (order.type === 'medication') {
        const orderTask = tasks.find((row) => {
          const task = row.data ?? row
          return task.source_id === orderRow.$id && task.kind === 'pharmacy'
        })
        if (!orderTask) {
          if (order.status !== 'dispensed') items.push({
            id: `order:${orderRow.$id}`, category: 'medication_order',
            label: `${order.request_text || 'Medication request'} · dispensing not confirmed`,
            status: order.status || 'pending',
            ownerDepartmentId: order.destination_department_id || '',
            ownerUserId: '', sourceId: orderRow.$id,
          })
          continue
        }
        const dispenseRows = await listAllRows('dispenses', [
          { method: 'equal', attribute: 'task_id', values: [orderTask.$id] },
        ], transactionId)
        if (dispenseRows.length > MAX_PENDING_WORK) {
          const failure = new Error('Discharge review exceeds the supported dispense history limit')
          failure.type = 'discharge_work_list_limit'
          throw failure
        }
        const matchingDispenses = dispenseRows.filter((row) => {
          const dispense = row.data ?? row
          return dispense.facility_id === staff.facilityId && dispense.encounter_id === order.encounter_id
            && dispense.order_id === orderRow.$id
        })
        const latestRow = matchingDispenses.sort((a, b) =>
          Number((b.data ?? b).revision) - Number((a.data ?? a).revision))[0]
        const latest = latestRow ? (latestRow.data ?? latestRow) : null
        if (latest && ['partially_dispensed', 'unavailable', 'accepted'].includes(latest.status)) {
          const task = orderTask.data ?? orderTask
          items.push({
            id: `dispense:${latestRow.$id}`, category: 'medication_dispense',
            label: `${order.request_text || 'Medication request'} · ${latest.status}${latest.reason ? ` — ${latest.reason}` : ''}`,
            status: latest.status,
            ownerDepartmentId: task.responsible_department_id || task.department_id || '',
            ownerUserId: task.claimed_by || '',
            sourceId: orderRow.$id,
          })
        } else if (!latest && !activeTask && order.status !== 'dispensed') {
          items.push({
            id: `order:${orderRow.$id}`, category: 'medication_order',
            label: `${order.request_text || 'Medication request'} · dispensing not confirmed`,
            status: order.status || 'pending',
            ownerDepartmentId: order.destination_department_id || (orderTask.data ?? orderTask).responsible_department_id || '',
            ownerUserId: '', sourceId: orderRow.$id,
          })
        }
      }
    }
    items.sort((a, b) => a.category.localeCompare(b.category) || a.id.localeCompare(b.id))
    const saved = await dischargeRecord(staff.facilityId, access.encounterRow.$id, transactionId)
    const prior = dischargeView(saved).dispositions
    const dispositionById = new Map(prior.map((item) => [item.itemId, item]))
    return items.map((item) => ({ ...item, disposition: dispositionById.get(item.id)?.disposition || '',
      dispositionOwnerRole: dispositionById.get(item.id)?.ownerRole || '',
      dispositionOwnerId: dispositionById.get(item.id)?.ownerId || '' }))
  }

  async function acquireFinalizeLock(encounterId, actorId, requestId) {
    const lockId = `flk_${hash(encounterId).slice(0, 24)}`
    try {
      await createRow('finalization_locks', lockId, {
        encounter_id: encounterId, actor_user_id: actorId,
        request_id: requestId, acquired_at: now(),
      }, undefined, [])
      return { lockId, acquired: true }
    } catch (cause) {
      if (cause.status !== 409) throw cause
      const row = await getRow('finalization_locks', lockId)
      const data = row ? (row.data ?? row) : null
      // A lease timeout cannot safely transfer ownership without compare-and-swap:
      // two requests could both observe an expired row and take it over.
      return { lockId, acquired: false, ...(data ? { ownerRequestId: data.request_id } : {}) }
    }
  }

  async function releaseFinalizeLock(lockId, requestId) {
    const row = await getRow('finalization_locks', lockId).catch(() => null)
    if (row && (row.data ?? row).request_id === requestId) {
      await deleteRow('finalization_locks', lockId).catch(() => {})
    }
  }

  async function getDoctorDischargePreparation(staff, actorId, encounterId) {
    const access = await dischargeDoctorAccess(staff, actorId, encounterId)
    if (access.error) return access.error
    const [row, pendingWork] = await Promise.all([
      dischargeRecord(staff.facilityId, encounterId),
      pendingDischargeWork(staff, actorId, access),
    ])
    const preparation = dischargeView(row)
    await audit(actorId, 'discharge_preparation_viewed', 'encounter', encounterId,
      'success', 'assigned_treating_doctor')
    return response(res, 200, {
      encounterId, patientName: access.patient.display_name, kind: access.kind,
      parentEncounterId: access.parentRow?.$id || '',
      wardChecklistApplicable: access.kind === 'inpatient',
      preparation, pendingWork,
    })
  }

  async function saveDoctorDischargePreparation(staff, actorId, encounterId, input) {
    const access = await dischargeDoctorAccess(staff, actorId, encounterId)
    if (access.error) return access.error
    const requestId = cleanId(input.requestId)
    const summary = typeof input.summary === 'string' ? input.summary.trim() : ''
    const followupNeeded = input.followupNeeded
    const followupTiming = typeof input.followupTiming === 'string' ? input.followupTiming.trim() : ''
    const baseRevision = Number(input.baseRevision)
    const dispositionsInput = Array.isArray(input.dispositions) ? input.dispositions : []
    if (!requestId) return response(res, 400, { error: 'request_id_required' })
    if (summary.length > 4000 || typeof followupNeeded !== 'boolean'
      || (followupNeeded && (!followupTiming || followupTiming.length > 256))
      || (!followupNeeded && followupTiming.length > 256)
      || !Number.isInteger(baseRevision) || baseRevision < 0 || dispositionsInput.length > 100) {
      return response(res, 400, { error: 'invalid_discharge_preparation' })
    }
    const selections = []
    const seen = new Set()
    for (const item of dispositionsInput) {
      const itemId = typeof item?.itemId === 'string' ? item.itemId : ''
      const disposition = typeof item?.disposition === 'string' ? item.disposition : ''
      if (!itemId || itemId.length > 80 || seen.has(itemId)
        || !['retain_current_owner', 'treating_doctor_follow_up'].includes(disposition)) {
        return response(res, 400, { error: 'invalid_pending_work_disposition' })
      }
      selections.push({ itemId, disposition })
      seen.add(itemId)
    }
    const marker = await receipt(actorId, 'save_discharge_preparation', requestId)
    const fingerprint = hash(JSON.stringify({
      encounterId, summary, followupNeeded, followupTiming, baseRevision,
      dispositions: selections.sort((a, b) => a.itemId.localeCompare(b.itemId)),
    }))
    if (marker.existing) {
      const existing = marker.existing.data ?? marker.existing
      if (existing.request_fingerprint !== fingerprint) return response(res, 409, { error: 'request_id_conflict' })
      return response(res, 200, { dischargeId: String(existing.resulting_resource_ids).split(',')[0],
        revision: baseRevision + 1, replayed: true })
    }
    const pendingWork = await pendingDischargeWork(staff, actorId, access)
    const currentItems = new Map(pendingWork.map((item) => [item.id, item]))
    if (selections.some((item) => !currentItems.has(item.itemId))) {
      return response(res, 409, { error: 'pending_work_changed' })
    }
    if (selections.some((item) => {
      const pendingItem = currentItems.get(item.itemId)
      return item.disposition === 'retain_current_owner'
        && !pendingItem.ownerUserId && !pendingItem.ownerDepartmentId
    })) {
      return response(res, 400, { error: 'pending_work_owner_required' })
    }
    const dispositions = selections.map(({ itemId, disposition }) => {
      const pendingItem = currentItems.get(itemId)
      return {
        itemId, disposition,
        ownerRole: disposition === 'treating_doctor_follow_up' ? 'doctor' : '',
        ownerId: disposition === 'treating_doctor_follow_up' ? actorId : pendingItem.ownerUserId,
        ownerDepartmentId: disposition === 'retain_current_owner' ? pendingItem.ownerDepartmentId : staff.doctorDepartmentId,
      }
    })
    const savedRow = await dischargeRecord(staff.facilityId, encounterId)
    const saved = savedRow ? (savedRow.data ?? savedRow) : null
    if (saved?.status === 'signed') return response(res, 409, { error: 'discharge_already_signed' })
    const revision = Number(saved?.revision) || 0
    if (revision !== baseRevision) return response(res, 409, { error: 'discharge_preparation_stale', revision })
    const compactSnapshot = JSON.stringify({
      capturedAt: now(),
      items: pendingWork.map(({ id, category, status }) => ({ id, category, status })),
    })
    const compactDispositions = JSON.stringify(dispositions)
    if (compactSnapshot.length > 4096 || compactDispositions.length > 4096) {
      return response(res, 400, { error: 'pending_work_snapshot_too_large' })
    }
    const dischargeId = `dch_${hash(`${encounterId}:${revision + 1}`).slice(0, 24)}`
    const followupId = `fup_${hash(encounterId).slice(0, 24)}`
    const existingFollowup = await getRow('followups', followupId)
    const transaction = await createTransaction()
    try {
      const nextRevision = revision + 1
      const nextDischarge = {
        facility_id: staff.facilityId, encounter_id: encounterId,
        revision: nextRevision, status: 'preparing',
        checklist_json: saved?.checklist_json || '{}',
        checklist_completed_by: saved?.checklist_completed_by || '',
        checklist_completed_at: saved?.checklist_completed_at || null,
        summary,
        followup_plan: JSON.stringify({ needed: followupNeeded, timing: followupNeeded ? followupTiming : '' }),
        pending_work_snapshot: compactSnapshot,
        pending_work_disposition: compactDispositions,
        updated_by: actorId, updated_at: now(),
      }
      await createRow('discharges', dischargeId, nextDischarge, transaction.$id)
      const followupData = {
        facility_id: staff.facilityId, encounter_id: encounterId,
        requested_by: actorId, timing_text: followupNeeded ? followupTiming : '',
        target_date_range: '', department_id: staff.doctorDepartmentId,
        assigned_doctor_id: actorId, status: followupNeeded ? 'requested' : 'not_needed',
        appointment_id: '', revision: Number(((existingFollowup?.data ?? existingFollowup)?.revision) || 0) + 1,
        created_at: (existingFollowup?.data ?? existingFollowup)?.created_at || now(),
        updated_at: now(),
      }
      if (existingFollowup) await updateRow('followups', followupId, followupData, transaction.$id)
      else await createRow('followups', followupId, followupData, transaction.$id)
      await writeReceipt(marker.rowId, actorId, 'save_discharge_preparation', requestId,
        [dischargeId, followupId], fingerprint, transaction.$id)
      await audit(actorId, 'discharge_preparation_saved', 'discharge', dischargeId,
        'success', 'assigned_treating_doctor', requestId, transaction.$id)
      await bumpSignal(actorId, transaction.$id)
      await commitTransaction(transaction.$id)
      return response(res, 201, { dischargeId, followupId, revision: nextRevision, replayed: false })
    } catch (cause) {
      await rollbackTransaction(transaction.$id).catch(() => {})
      const savedReceipt = await receipt(actorId, 'save_discharge_preparation', requestId)
      if (savedReceipt.existing) {
        const existing = savedReceipt.existing.data ?? savedReceipt.existing
        if (existing.request_fingerprint === fingerprint) {
          return response(res, 200, { dischargeId, followupId, revision: revision + 1, replayed: true })
        }
        return response(res, 409, { error: 'request_id_conflict' })
      }
      if (cause.status === 409) return response(res, 409, { error: 'discharge_preparation_conflict' })
      throw cause
    }
  }

  function patientReleaseText(value, maxLength) {
    const text = typeof value === 'string'
      ? [...value].filter((character) => {
        const code = character.charCodeAt(0)
        return code >= 32 && code !== 127
      }).join('').trim()
      : ''
    return text.slice(0, maxLength)
  }

  function publicationOverview(row) {
    const data = row.data ?? row
    return {
      id: row.$id,
      encounterId: data.encounter_id || '',
      kind: data.kind || 'discharge',
      title: data.title || 'Discharge instructions',
      releasedContent: typeof data.released_content === 'string' ? data.released_content : '',
      publishedAt: data.published_at || '',
    }
  }

  async function finalizeDischarge(staff, actorId, encounterId, input) {
    const requestId = cleanId(input.requestId)
    const baseRevision = Number(input.baseRevision)
    if (!requestId || !Number.isInteger(baseRevision) || baseRevision < 0) {
      return response(res, 400, { error: 'invalid_finalization_request' })
    }
    const patientInstructions = patientReleaseText(input.patientInstructions, 4000)
    if (!patientInstructions) return response(res, 400, { error: 'patient_instructions_required' })
    const marker = await receipt(actorId, 'finalize_discharge', requestId)
    const fingerprint = hash(JSON.stringify({ encounterId, baseRevision, patientInstructions }))
    const replayResponse = async (existing) => {
      const encounterRow = await getRow('encounters', encounterId)
      const encounter = encounterRow?.data ?? encounterRow
      if (!staff.isDoctor || !encounter || encounter.facility_id !== staff.facilityId
        || encounter.discharge_signed_by !== actorId || encounter.status !== 'discharged') {
        return response(res, 403, { error: 'active_assignment_required' })
      }
      const publicationId = String(existing?.resulting_resource_ids || '').split(',')[1] || ''
      // A successful discharge can end all care assignments. Preserve the command
      // acknowledgement without granting a new chart read to the former clinician.
      const assignmentRow = await activeDoctorAssignment(encounterId, actorId)
      const assignment = assignmentRow?.data ?? assignmentRow
      if (!assignment || assignment.facility_id !== staff.facilityId || assignment.department_id !== staff.doctorDepartmentId) {
        return response(res, 200, { id: publicationId, encounterId, replayed: true })
      }
      const publicationRow = publicationId
        ? await getRow('patient_publications', publicationId).catch((cause) => {
          if (cause.status === 404) return null
          throw cause
        })
        : null
      const publication = publicationRow?.data ?? publicationRow
      if (!publication || publication.facility_id !== staff.facilityId || publication.encounter_id !== encounterId
        || publication.patient_id !== encounter.patient_id) return response(res, 403, { error: 'active_assignment_required' })
      await audit(actorId, 'patient_publication_viewed', 'patient_publication', publicationId, 'success', 'discharge_replay', requestId)
      return response(res, 200, {
        ...(publicationRow ? publicationOverview(publicationRow) : { encounterId }),
        replayed: true,
      })
    }
    if (marker.existing) {
      const existing = marker.existing.data ?? marker.existing
      if (existing.actor_user_id !== actorId) return response(res, 403, { error: 'active_assignment_required' })
      if (existing.request_fingerprint !== fingerprint) return response(res, 409, { error: 'request_id_conflict' })
      return await replayResponse(existing)
    }
    let access
    try {
      access = await dischargeDoctorAccess(staff, actorId, encounterId)
    } catch (cause) {
      if (cause.status === 404) return response(res, 404, { error: 'encounter_not_found' })
      throw cause
    }
    if (access.error) return access.error
    const [savedRow, pendingWork] = await Promise.all([
      dischargeRecord(staff.facilityId, encounterId),
      pendingDischargeWork(staff, actorId, access).catch((cause) => {
        if (cause.status === 404 || cause.status === 403) return null
        throw cause
      }),
    ])
    const preparation = dischargeView(savedRow)
    if (preparation.revision !== baseRevision) {
      return response(res, 409, { error: 'discharge_preparation_stale', revision: preparation.revision })
    }
    if (savedRow) {
      const saved = savedRow.data ?? savedRow
      if (saved.signed_by && saved.signed_by !== actorId) {
        return response(res, 409, { error: 'discharge_already_signed' })
      }
    }
    if (!pendingWork) return response(res, 409, { error: 'active_assignment_required' })
    const readiness = checkDischargeReadiness({
      kind: access.kind, preparation, pendingWork,
      treatingDoctorId: actorId, doctorDepartmentId: staff.doctorDepartmentId,
    })
    if (!readiness.ready) return response(res, 409, { error: readiness.reason })
    const lock = await acquireFinalizeLock(encounterId, actorId, requestId)
    if (!lock.acquired) return response(res, 409, { error: 'discharge_finalization_in_progress' })
    try {
    const transaction = await createTransaction()
    try {
      // Revalidate against transaction state; the earlier reads are only a fast fail.
      const savedRowTx = await dischargeRecord(staff.facilityId, encounterId, transaction.$id)
      const preparationTx = dischargeView(savedRowTx)
      const pendingWorkTx = await pendingDischargeWork(staff, actorId, access, transaction.$id)
      if (preparationTx.revision !== baseRevision) {
        const failure = new Error('stale')
        failure.status = 409
        failure.type = 'discharge_preparation_stale'
        throw failure
      }
      const readinessTx = checkDischargeReadiness({
        kind: access.kind, preparation: preparationTx, pendingWork: pendingWorkTx,
        treatingDoctorId: actorId, doctorDepartmentId: staff.doctorDepartmentId,
      })
      if (!readinessTx.ready) {
        const failure = new Error(readinessTx.reason)
        failure.status = 409
        failure.type = readinessTx.reason
        throw failure
      }
      const bedAssignmentTx = access.kind === 'inpatient'
        ? await activeBedAssignment(staff.facilityId, encounterId, transaction.$id) : null
      let bedTx = null
      if (bedAssignmentTx) {
        const assignmentTx = bedAssignmentTx.data ?? bedAssignmentTx
        const bedId = assignmentTx.bed_id || ''
        const bedRow = bedId ? await getRow('beds', bedId, transaction.$id) : null
        bedTx = bedRow ? (bedRow.data ?? bedRow) : null
        if (!bedTx || bedTx.facility_id !== staff.facilityId
          || assignmentTx.active_bed_id !== bedId
          || (bedTx.current_encounter_id && bedTx.current_encounter_id !== encounterId)) {
          const failure = new Error('bed_assignment_conflict')
          failure.status = 409
          failure.type = 'bed_assignment_conflict'
          throw failure
        }
      }
      const signedAt = now()
      const nextRevision = preparationTx.revision + 1
      const dischargeId = `dch_${hash(`${encounterId}:${nextRevision}`).slice(0, 24)}`
      await createRow('discharges', dischargeId, {
        facility_id: staff.facilityId, encounter_id: encounterId,
        revision: nextRevision, status: 'signed',
        checklist_json: savedRowTx ? ((savedRowTx.data ?? savedRowTx).checklist_json || '{}') : '{}',
        checklist_completed_by: preparationTx.checklistCompletedBy || '',
        checklist_completed_at: preparationTx.checklistCompletedAt || null,
        summary: preparationTx.summary,
        followup_plan: JSON.stringify(preparationTx.followup),
        pending_work_snapshot: JSON.stringify(pendingWorkTx.map(({ id, category, status }) => ({ id, category, status }))).slice(0, 4096),
        pending_work_disposition: JSON.stringify(preparationTx.dispositions).slice(0, 4096),
        signed_by: actorId, signed_at: signedAt, signed_summary: preparationTx.summary,
        updated_by: actorId, updated_at: signedAt,
      }, transaction.$id)
      const priorRows = await listRows('patient_publications', [
        { method: 'equal', attribute: 'encounter_id', values: [encounterId] },
        { method: 'orderDesc', attribute: 'revision' },
        { method: 'limit', values: [1] },
      ], transaction.$id)
      const latestPublication = priorRows.rows[0] || null
      const latestPublicationData = latestPublication?.data ?? latestPublication
      if (latestPublicationData && (latestPublicationData.facility_id !== staff.facilityId || latestPublicationData.patient_id !== access.encounter.patient_id)) throw new Error('publication lineage mismatch')
      const priorDischarges = await listRows('patient_publications', [
        { method: 'equal', attribute: 'encounter_id', values: [encounterId] },
        { method: 'equal', attribute: 'kind', values: ['discharge'] },
        { method: 'orderDesc', attribute: 'revision' },
        { method: 'limit', values: [1] },
      ], transaction.$id)
      const priorPublication = priorDischarges.rows[0] || null
      const publicationId = `pub_${hash(`${encounterId}:${nextRevision}`).slice(0, 24)}`
      const published = {
        facility_id: staff.facilityId,
        patient_id: access.encounter.patient_id,
        encounter_id: encounterId,
        kind: 'discharge',
        status: 'released',
        title: 'Discharge instructions',
        released_content: patientInstructions,
        signed_summary: preparationTx.summary,
        source_type: 'discharge',
        source_id: dischargeId,
        source_version: nextRevision,
        followup_needed: preparationTx.followup.needed,
        followup_timing: preparationTx.followup.timing,
        published_by: actorId,
        published_at: signedAt,
        supersedes_id: priorPublication ? priorPublication.$id : null,
        revision: Number(latestPublicationData?.revision || 0) + 1,
      }
      await createRow('patient_publications', publicationId, published, transaction.$id, [])
      if (bedAssignmentTx) {
        await updateRow('bed_assignments', bedAssignmentTx.$id, {
          active_bed_id: null, released_at: signedAt, change_reason: 'discharge',
        }, transaction.$id)
        await updateRow('beds', (bedAssignmentTx.data ?? bedAssignmentTx).bed_id, {
          state: 'available', current_encounter_id: null,
        }, transaction.$id)
      }
      // Signing the outpatient discharge completes the consultation itself.
      // Independent lab/pharmacy work remains in the reviewed disposition list.
      if (access.kind === 'outpatient') {
        const consultationTasks = await listAllRows('tasks', [
          { method: 'equal', attribute: 'encounter_id', values: [encounterId] },
          { method: 'equal', attribute: 'kind', values: ['consultation'] },
        ], transaction.$id)
        for (const row of consultationTasks) {
          const task = row.data ?? row
          if (!closingOutpatientConsultation(task, staff, actorId, access)) continue
          await updateRow('tasks', row.$id, {
            status: 'completed', completed_at: signedAt,
            version: Number(task.version || 0) + 1,
          }, transaction.$id)
          await audit(actorId, 'consultation_completed', 'task', row.$id,
            'success', 'outpatient_discharge', requestId, transaction.$id)
        }
      }
      const assignmentEncounterIds = access.kind === 'inpatient'
        ? [access.parentRow.$id, encounterId] : [encounterId]
      const assignmentGroups = await Promise.all(assignmentEncounterIds.map((id) => listAllRows('care_assignments', [
        { method: 'equal', attribute: 'encounter_id', values: [id] },
      ], transaction.$id)))
      const assignmentRows = assignmentGroups.flat()
      for (const assignment of assignmentRows) {
        const data = assignment.data ?? assignment
        if (data.ended_at) continue
        const retain = data.role === 'doctor' && data.user_id === actorId && pendingWorkTx.length > 0
        if (!retain) await updateRow('care_assignments', assignment.$id, { ended_at: signedAt }, transaction.$id)
      }
      await writeReceipt(marker.rowId, actorId, 'finalize_discharge', requestId,
        [dischargeId, publicationId, encounterId], fingerprint, transaction.$id)
      await updateRow('encounters', encounterId, {
        status: 'discharged', care_stage: 'discharged', closed_at: signedAt,
        discharge_signed_by: actorId, discharge_signed_at: signedAt,
      }, transaction.$id)
      await bumpPatientSignal(access.encounter.patient_id, transaction.$id)
      await audit(actorId, 'discharge_signed', 'discharge', dischargeId,
        'success', 'assigned_treating_doctor', requestId, transaction.$id)
      await audit(actorId, 'patient_publication_released', 'patient_publication', publicationId,
        'success', 'doctor_approved_content', requestId, transaction.$id)
      await bumpSignal(actorId, transaction.$id)
      await commitTransaction(transaction.$id)
      return response(res, 201, {
        ...publicationOverview({ $id: publicationId, data: published }),
        dischargeId, revision: nextRevision,
        bedReleased: Boolean(bedAssignmentTx), replayed: false,
      })
    } catch (cause) {
      await rollbackTransaction(transaction.$id).catch(() => {})
      const savedReceipt = await receipt(actorId, 'finalize_discharge', requestId)
      if (savedReceipt.existing) {
        const existing = savedReceipt.existing.data ?? savedReceipt.existing
        if (existing.request_fingerprint === fingerprint) return await replayResponse(existing)
        return response(res, 409, { error: 'request_id_conflict' })
      }
      if (cause.type === 'bed_assignment_conflict') {
        return response(res, 409, { error: 'bed_assignment_conflict' })
      }
      const readinessTypes = new Set([
        'discharge_preparation_stale', 'discharge_work_list_limit', 'preparation_required',
        'invalid_encounter_kind', 'ward_checklist_incomplete', 'pending_work_unavailable',
        'invalid_dispositions', 'pending_work_disposition_required',
        'pending_work_owner_changed', 'pending_work_owner_required',
      ])
      if (readinessTypes.has(cause.type)) return response(res, 409, { error: cause.type })
      if (cause.status === 409) return response(res, 409, { error: 'discharge_finalization_conflict' })
      if (cause.status === 404) return response(res, 404, { error: 'encounter_not_found' })
      throw cause
    }
    } finally {
      await releaseFinalizeLock(lock.lockId, requestId)
    }
  }

  async function wardDischargeAccess(staff, actorId, taskId) {
    const linked = await wardLinkedTask(staff, taskId)
    if (!linked) return { error: response(res, 404, { error: 'ward_task_not_found' }) }
    const assignmentRow = await getRow('care_assignments', `ca_ward_${hash(taskId).slice(0, 24)}`)
    const assignment = assignmentRow ? (assignmentRow.data ?? assignmentRow) : null
    if (!assignment || assignment.ended_at || assignment.facility_id !== staff.facilityId
      || assignment.user_id !== actorId || assignment.role !== 'ward_nurse'
      || assignment.department_id !== staff.wardDepartmentId || assignment.source_task_id !== taskId
      || assignment.encounter_id !== linked.task.encounter_id || linked.task.claimed_by !== actorId
      || !['claimed', 'in_progress'].includes(linked.task.status)) {
      return { error: response(res, 403, { error: 'active_ward_claim_required' }) }
    }
    return { linked }
  }

  async function getWardDischargePreparation(staff, actorId, taskId) {
    const access = await wardDischargeAccess(staff, actorId, taskId)
    if (access.error) return access.error
    const encounterId = access.linked.encounterRow.$id
    const row = await dischargeRecord(staff.facilityId, encounterId)
    const preparation = dischargeView(row)
    await audit(actorId, 'discharge_checklist_viewed', 'encounter', encounterId,
      'success', 'active_ward_task_claim')
    return response(res, 200, {
      taskId, encounterId, applicable: true,
      preparation: {
        id: preparation.id, revision: preparation.revision, status: preparation.status,
        checklist: preparation.checklist, checklistCompletedBy: preparation.checklistCompletedBy,
        checklistCompletedAt: preparation.checklistCompletedAt,
      },
      checklistItems: [
        { key: 'identity_verified', label: 'Identity verified' },
        { key: 'medication_reconciliation', label: 'Medication reconciliation' },
        { key: 'patient_instructions_prepared', label: 'Patient instructions prepared' },
        { key: 'bed_handover_noted', label: 'Bed handover noted' },
      ],
    })
  }

  async function saveWardDischargeChecklist(staff, actorId, taskId, input) {
    const access = await wardDischargeAccess(staff, actorId, taskId)
    if (access.error) return access.error
    const requestId = cleanId(input.requestId)
    const baseRevision = Number(input.baseRevision)
    const checklist = input.checklist
    const keys = ['identity_verified', 'medication_reconciliation', 'patient_instructions_prepared', 'bed_handover_noted']
    if (!requestId) return response(res, 400, { error: 'request_id_required' })
    if (!Number.isInteger(baseRevision) || baseRevision < 0 || !checklist || typeof checklist !== 'object'
      || keys.some((key) => typeof checklist[key] !== 'boolean')
      || Object.keys(checklist).some((key) => !keys.includes(key))) {
      return response(res, 400, { error: 'invalid_discharge_checklist' })
    }
    const encounterId = access.linked.encounterRow.$id
    const fingerprint = hash(JSON.stringify({ taskId, checklist, baseRevision }))
    const marker = await receipt(actorId, 'save_discharge_checklist', requestId)
    if (marker.existing) {
      const existing = marker.existing.data ?? marker.existing
      if (existing.request_fingerprint !== fingerprint) return response(res, 409, { error: 'request_id_conflict' })
      return response(res, 200, { dischargeId: String(existing.resulting_resource_ids).split(',')[0],
        revision: baseRevision + 1, replayed: true })
    }
    const savedRow = await dischargeRecord(staff.facilityId, encounterId)
    const saved = savedRow ? (savedRow.data ?? savedRow) : null
    if (saved?.status === 'signed') return response(res, 409, { error: 'discharge_already_signed' })
    const revision = Number(saved?.revision) || 0
    if (revision !== baseRevision) return response(res, 409, { error: 'discharge_preparation_stale', revision })
    const dischargeId = `dch_${hash(`${encounterId}:${revision + 1}`).slice(0, 24)}`
    const complete = keys.every((key) => checklist[key])
    const transaction = await createTransaction()
    try {
      const nextRevision = revision + 1
      const next = {
        facility_id: staff.facilityId, encounter_id: encounterId,
        revision: nextRevision, status: 'preparing',
        checklist_json: JSON.stringify(checklist),
        checklist_completed_by: complete ? actorId : '',
        checklist_completed_at: complete ? now() : null,
        summary: saved?.summary || '', followup_plan: saved?.followup_plan || '{}',
        pending_work_snapshot: saved?.pending_work_snapshot || '[]',
        pending_work_disposition: saved?.pending_work_disposition || '[]',
        updated_by: actorId, updated_at: now(),
      }
      await createRow('discharges', dischargeId, next, transaction.$id)
      await writeReceipt(marker.rowId, actorId, 'save_discharge_checklist', requestId,
        [dischargeId], fingerprint, transaction.$id)
      await audit(actorId, 'discharge_checklist_saved', 'discharge', dischargeId,
        'success', complete ? 'ward_checklist_complete' : 'ward_checklist_incomplete', requestId, transaction.$id)
      await bumpSignal(access.linked.encounter.treating_doctor_user_id, transaction.$id)
      await notifyQueue(staff.wardTeamId, actorId, transaction.$id)
      await commitTransaction(transaction.$id)
      return response(res, 201, { dischargeId, revision: nextRevision, complete, replayed: false })
    } catch (cause) {
      await rollbackTransaction(transaction.$id).catch(() => {})
      const savedReceipt = await receipt(actorId, 'save_discharge_checklist', requestId)
      if (savedReceipt.existing) {
        const existing = savedReceipt.existing.data ?? savedReceipt.existing
        if (existing.request_fingerprint === fingerprint) {
          return response(res, 200, { dischargeId, revision: revision + 1, complete, replayed: true })
        }
        return response(res, 409, { error: 'request_id_conflict' })
      }
      if (cause.status === 409) return response(res, 409, { error: 'discharge_preparation_conflict' })
      throw cause
    }
  }

  async function wardTaskDetail(staff, actorId, taskId) {
    const linked = await wardLinkedTask(staff, taskId)
    if (!linked) return response(res, 404, { error: 'ward_task_not_found' })
    const assignmentRow = await getRow('care_assignments', `ca_ward_${hash(taskId).slice(0, 24)}`)
    const assignment = assignmentRow ? (assignmentRow.data ?? assignmentRow) : null
    if (!assignment || assignment.ended_at || assignment.facility_id !== staff.facilityId
      || assignment.user_id !== actorId || assignment.role !== 'ward_nurse'
      || assignment.department_id !== staff.wardDepartmentId || assignment.source_task_id !== taskId
      || assignment.encounter_id !== linked.task.encounter_id || linked.task.claimed_by !== actorId
      || !['claimed', 'in_progress'].includes(linked.task.status)) {
      return response(res, 403, { error: 'active_ward_claim_required' })
    }
    const patient = await validatePatient(linked.encounter.patient_id, staff.facilityId)
    if (!patient) return response(res, 404, { error: 'patient_not_found' })
    const bedAssignment = await activeBedAssignment(staff.facilityId, linked.task.encounter_id)
    const bedRow = bedAssignment ? await getRow('beds', bedAssignment.bed_id) : null
    const bed = bedRow ? (bedRow.data ?? bedRow) : null
    await audit(actorId, 'ward_admission_viewed', 'task', taskId, 'success', 'assigned_ward_admission')
    return response(res, 200, {
      taskId, encounterId: linked.encounterRow.$id, parentEncounterId: linked.parentRow.$id,
      patientName: patient.display_name, careStage: linked.encounter.care_stage,
      requestText: linked.order.request_text, clinicalContext: linked.order.clinical_context || '',
      bedId: bedRow?.$id || '', bedLabel: bed?.label || '',
      bedState: bed?.state || 'awaiting_bed',
      status: linked.task.status,
    })
  }

  function bedSuitabilityConfig(raw) {
    if (typeof raw !== 'string' || !raw) return null
    try {
      const config = JSON.parse(raw)
      if (!['synthetic_unvalidated', 'locally_validated'].includes(config.status)
        || !Array.isArray(config.requiredTags)
        || config.requiredTags.some((tag) => typeof tag !== 'string')
        || config.selection !== 'label_asc'
        || config.allowCrossWard !== false) return null
      return config
    } catch {
      return null
    }
  }

  async function selectSuitableBed(staff, wardDepartmentId, config) {
    const result = await listRows('beds', [
      { method: 'equal', attribute: 'facility_id', values: [staff.facilityId] },
      { method: 'equal', attribute: 'ward_department_id', values: [wardDepartmentId] },
      { method: 'equal', attribute: 'state', values: ['available'] },
      { method: 'limit', values: [200] },
    ])
    return result.rows
      .map((row) => ({ $id: row.$id, ...(row.data ?? row) }))
      .filter((bed) => Array.isArray(bed.suitability_tags)
        && config.requiredTags.every((tag) => bed.suitability_tags.includes(tag)))
      .sort((a, b) => a.label.localeCompare(b.label) || a.$id.localeCompare(b.$id))[0] || null
  }

  async function activeBedAssignment(facilityId, encounterId, transactionId) {
    const result = await listRows('bed_assignments', [
      { method: 'equal', attribute: 'facility_id', values: [facilityId] },
      { method: 'equal', attribute: 'encounter_id', values: [encounterId] },
      { method: 'isNull', attribute: 'released_at' },
      { method: 'limit', values: [1] },
    ], transactionId)
    const row = result.rows[0]
    return row ? { $id: row.$id, ...(row.data ?? row) } : null
  }

  async function wardBeds(staff, actorId) {
    const config = bedSuitabilityConfig(staff.bedSuitabilityConfig)
    if (!config) return response(res, 503, { error: 'bed_suitability_configuration_invalid' })
    const result = await listRows('beds', [
      { method: 'equal', attribute: 'facility_id', values: [staff.facilityId] },
      { method: 'equal', attribute: 'ward_department_id', values: [staff.wardDepartmentId] },
      { method: 'limit', values: [200] },
    ])
    const beds = result.rows.map((row) => {
      const bed = row.data ?? row
      const suitabilityTags = bed.suitability_tags || []
      return {
        id: row.$id, label: bed.label, state: bed.state, suitabilityTags,
        isSuitable: config.requiredTags.every((tag) => suitabilityTags.includes(tag)),
      }
    }).sort((a, b) => a.label.localeCompare(b.label))
    await audit(actorId, 'ward_bed_board_viewed', 'department', staff.wardDepartmentId,
      'success', 'ward_bed_board')
    return response(res, 200, { beds, suitabilityStatus: config.status })
  }

  async function moveWardBed(staff, actorId, taskId, input) {
    const requestId = cleanId(input.requestId)
    const targetBedId = cleanId(input.bedId)
    const reason = typeof input.reason === 'string' ? input.reason.trim() : ''
    if (!requestId || !targetBedId) return response(res, 400, { error: 'bed_move_fields_required' })
    if (!reason || reason.length > 500) return response(res, 400, { error: 'bed_move_reason_required' })
    const linked = await wardLinkedTask(staff, taskId)
    if (!linked) return response(res, 404, { error: 'ward_task_not_found' })
    const claimRow = await getRow('care_assignments', `ca_ward_${hash(taskId).slice(0, 24)}`)
    const claim = claimRow ? (claimRow.data ?? claimRow) : null
    if (!claim || claim.ended_at || claim.user_id !== actorId || linked.task.claimed_by !== actorId) {
      return response(res, 403, { error: 'active_ward_claim_required' })
    }
    const targetRow = await getRow('beds', targetBedId)
    if (!targetRow) return response(res, 404, { error: 'bed_not_found' })
    const target = { $id: targetRow.$id, ...(targetRow.data ?? targetRow) }
    if (target.facility_id !== staff.facilityId || target.ward_department_id !== staff.wardDepartmentId) {
      return response(res, 404, { error: 'bed_not_found' })
    }
    const fingerprint = hash(JSON.stringify({ taskId, targetBedId, reason }))
    const marker = await receipt(actorId, 'move_ward_bed', requestId)
    if (marker.existing) {
      const saved = marker.existing.data ?? marker.existing
      if (saved.request_fingerprint !== fingerprint) return response(res, 409, { error: 'request_id_conflict' })
      return response(res, 200, {
        assignmentId: String(saved.resulting_resource_ids).split(',')[0],
        bedId: targetBedId, replayed: true,
      })
    }
    const current = await activeBedAssignment(staff.facilityId, linked.task.encounter_id)
    if (current?.bed_id === targetBedId) return response(res, 409, { error: 'bed_already_assigned' })
    if (target.state !== 'available' || target.current_encounter_id) {
      return response(res, 409, { error: 'bed_not_available' })
    }
    const config = bedSuitabilityConfig(staff.bedSuitabilityConfig)
    if (!config || !Array.isArray(target.suitability_tags)
      || !config.requiredTags.every((tag) => target.suitability_tags.includes(tag))) {
      return response(res, 409, { error: 'bed_not_suitable' })
    }
    const nextAssignmentId = `ba_${hash(`${linked.task.encounter_id}:${targetBedId}:${requestId}`).slice(0, 24)}`
    const transaction = await createTransaction()
    try {
      if (current) {
        await updateRow('bed_assignments', current.$id, {
          released_at: now(), active_bed_id: null, change_reason: reason,
        }, transaction.$id)
        const oldBedRow = await getRow('beds', current.bed_id)
        if (!oldBedRow) throw Object.assign(new Error('assigned_bed_missing'), { status: 409 })
        await updateRow('beds', current.bed_id, {
          state: 'available', current_encounter_id: null,
          version: Number((oldBedRow.data ?? oldBedRow).version || 0) + 1,
        }, transaction.$id)
      }
      await updateRow('beds', targetBedId, {
        state: 'reserved', current_encounter_id: linked.task.encounter_id,
        version: Number(target.version || 0) + 1,
      }, transaction.$id)
      await createRow('bed_assignments', nextAssignmentId, {
        facility_id: staff.facilityId, encounter_id: linked.task.encounter_id,
        bed_id: targetBedId, active_bed_id: targetBedId,
        assigned_at: now(), released_at: null, assigned_by: actorId,
        automatic: false, change_reason: reason,
      }, transaction.$id)
      await updateRow('encounters', linked.task.encounter_id, {
        status: 'bed_reserved', care_stage: 'bed_reserved',
        version: Number(linked.encounter.version || 0) + 1,
      }, transaction.$id)
      await bumpPatientSignal(linked.encounter.patient_id, transaction.$id)
      await writeReceipt(marker.rowId, actorId, 'move_ward_bed', requestId,
        [nextAssignmentId, targetBedId], fingerprint, transaction.$id)
      await audit(actorId, 'ward_bed_assignment_changed', 'bed_assignment', nextAssignmentId,
        'success', reason, requestId, transaction.$id)
      await notifyQueue(staff.wardTeamId, actorId, transaction.$id)
      await commitTransaction(transaction.$id)
      return response(res, 201, { assignmentId: nextAssignmentId, bedId: targetBedId, replayed: false })
    } catch (cause) {
      await rollbackTransaction(transaction.$id).catch(() => {})
      const saved = await receipt(actorId, 'move_ward_bed', requestId)
      if (saved.existing && (saved.existing.data ?? saved.existing).request_fingerprint === fingerprint) {
        return response(res, 200, { assignmentId: nextAssignmentId, bedId: targetBedId, replayed: true })
      }
      if (cause.status === 409) return response(res, 409, { error: 'bed_assignment_conflict' })
      throw cause
    }
  }

  async function inpatientDoctorDetail(staff, actorId, encounterId) {
    const encounterRow = await getRow('encounters', encounterId)
    if (!encounterRow) return response(res, 404, { error: 'encounter_not_found' })
    const encounter = encounterRow.data ?? encounterRow
    if (encounter.facility_id !== staff.facilityId || encounter.kind !== 'inpatient') {
      return response(res, 404, { error: 'encounter_not_found' })
    }
    const assignmentRow = await activeDoctorAssignment(encounterId, actorId)
    const assignment = assignmentRow ? (assignmentRow.data ?? assignmentRow) : null
    if (!assignment || assignment.facility_id !== staff.facilityId || assignment.role !== 'doctor'
      || assignment.scope !== 'encounter' || assignment.department_id !== staff.doctorDepartmentId
      || encounter.treating_doctor_user_id !== actorId) {
      return response(res, 403, { error: 'active_assignment_required' })
    }
    const parentRow = await getRow('encounters', encounter.parent_encounter_id || '')
    const parent = parentRow ? (parentRow.data ?? parentRow) : null
    const patient = await validatePatient(encounter.patient_id, staff.facilityId)
    if (!parent || parent.facility_id !== staff.facilityId || parent.patient_id !== encounter.patient_id || !patient) {
      return response(res, 404, { error: 'encounter_not_found' })
    }
    await audit(actorId, 'inpatient_encounter_viewed', 'encounter', encounterId, 'success', 'assigned_treating_doctor')
    return response(res, 200, {
      encounterId, parentEncounterId: parentRow.$id, patientName: patient.display_name,
      status: encounter.status, careStage: encounter.care_stage, arrivalAt: encounter.arrival_at,
    })
  }

  async function assignedInpatientDoctor(staff, actorId, encounterId) {
    const encounterRow = await getRow('encounters', encounterId)
    if (!encounterRow) return { error: response(res, 404, { error: 'encounter_not_found' }) }
    const encounter = encounterRow.data ?? encounterRow
    if (encounter.facility_id !== staff.facilityId || encounter.kind !== 'inpatient') {
      return { error: response(res, 404, { error: 'encounter_not_found' }) }
    }
    const assignmentRow = await activeDoctorAssignment(encounterId, actorId)
    const assignment = assignmentRow ? (assignmentRow.data ?? assignmentRow) : null
    if (!assignment || assignment.facility_id !== staff.facilityId || assignment.role !== 'doctor'
      || assignment.scope !== 'encounter' || assignment.department_id !== staff.doctorDepartmentId
      || encounter.treating_doctor_user_id !== actorId) {
      return { error: response(res, 403, { error: 'active_assignment_required' }) }
    }
    const parentRow = await getRow('encounters', encounter.parent_encounter_id || '')
    const patient = await validatePatient(encounter.patient_id, staff.facilityId)
    const parent = parentRow ? (parentRow.data ?? parentRow) : null
    if (!parent || parent.facility_id !== staff.facilityId || parent.patient_id !== encounter.patient_id || !patient) {
      return { error: response(res, 404, { error: 'encounter_not_found' }) }
    }
    if (encounter.closed_at || ['discharged', 'closed'].includes(encounter.status)) {
      return { error: response(res, 409, { error: 'inpatient_encounter_closed' }) }
    }
    return { encounter, encounterRow }
  }

  async function currentObservationPlan(encounterId) {
    const rows = await listRows('observation_plans', [
      { method: 'equal', attribute: 'encounter_id', values: [encounterId] },
      { method: 'equal', attribute: 'status', values: ['active'] },
      { method: 'limit', values: [2] },
    ])
    const row = rows.rows[0]
    return row ? { row, plan: row.data ?? row } : null
  }

  function observationPlanView(row) {
    const plan = row.data ?? row
    let items = []
    try { items = JSON.parse(plan.items_json || '[]') } catch {}
    return {
      id: row.$id, encounterId: plan.encounter_id, revision: Number(plan.revision),
      orderedBy: plan.ordered_by, activeFrom: plan.active_from, instructions: plan.instructions || '',
      items, status: plan.status,
    }
  }

  async function getObservationPlan(staff, actorId, encounterId) {
    const access = await assignedInpatientDoctor(staff, actorId, encounterId)
    if (access.error) return access.error
    const current = await currentObservationPlan(encounterId)
    await audit(actorId, 'observation_plan_viewed', 'encounter', encounterId,
      'success', 'assigned_treating_doctor')
    return response(res, 200, { plan: current ? observationPlanView(current.row) : null })
  }

  async function saveObservationPlan(staff, actorId, encounterId, input) {
    const access = await assignedInpatientDoctor(staff, actorId, encounterId)
    if (access.error) return access.error
    const requestId = cleanId(input.requestId)
    const requestItems = Array.isArray(input.items) ? input.items : []
    const instructions = typeof input.instructions === 'string' ? input.instructions.trim() : ''
    if (!requestId || requestItems.length < 1 || requestItems.length > 20 || instructions.length > 2000) {
      return response(res, 400, { error: 'observation_plan_fields_invalid' })
    }
    const items = []
    const seenTypes = new Set()
    for (const item of requestItems) {
      const type = typeof item?.type === 'string' ? item.type.trim() : ''
      const unit = typeof item?.unit === 'string' ? item.unit.trim() : ''
      const frequency = typeof item?.frequency === 'string' ? item.frequency.trim() : ''
      if (!type || type.length > 64 || !unit || unit.length > 32
        || !frequency || frequency.length > 100 || hasControlCharacters(type + unit + frequency)) {
        return response(res, 400, { error: 'observation_plan_item_invalid' })
      }
      const normalizedType = type.toLocaleLowerCase()
      if (seenTypes.has(normalizedType)) return response(res, 400, { error: 'observation_plan_type_duplicate' })
      seenTypes.add(normalizedType)
      items.push({ type, unit, frequency })
    }

    const basePlanId = typeof input.basePlanId === 'string' ? input.basePlanId : ''
    const fingerprint = hash(JSON.stringify({ encounterId, basePlanId, items, instructions }))
    const marker = await receipt(actorId, 'save_observation_plan', requestId)
    if (marker.existing) {
      const saved = marker.existing.data ?? marker.existing
      if (saved.request_fingerprint !== fingerprint) return response(res, 409, { error: 'request_id_conflict' })
      const planId = saved.resulting_resource_ids.split(',')[0]
      const planRow = await getRow('observation_plans', planId)
      const rechecked = await assignedInpatientDoctor(staff, actorId, encounterId)
      if (rechecked.error) return rechecked.error
      if (!planRow) return response(res, 409, { error: 'observation_plan_unavailable' })
      return response(res, 200, { plan: observationPlanView(planRow), replayed: true })
    }
    const current = await currentObservationPlan(encounterId)
    if ((current?.row.$id || '') !== basePlanId) {
      return response(res, 409, { error: 'observation_plan_stale', plan: current ? observationPlanView(current.row) : null })
    }
    const wardDepartments = await listRows('departments', [
      { method: 'equal', attribute: 'facility_id', values: [staff.facilityId] },
      { method: 'equal', attribute: 'claim_role', values: ['ward_nurse'] },
      { method: 'equal', attribute: 'active', values: [true] },
      { method: 'limit', values: [2] },
    ])
    if (wardDepartments.rows.length !== 1) {
      return response(res, 409, { error: 'ward_department_configuration_invalid' })
    }
    const wardDepartment = wardDepartments.rows[0].data ?? wardDepartments.rows[0]

    const revision = current ? Number(current.plan.revision) + 1 : 1
    const planId = `op_${hash(`${encounterId}:${revision}`).slice(0, 24)}`
    const transaction = await createTransaction()
    try {
      if (current) {
        await updateRow('observation_plans', current.row.$id, {
          status: 'superseded', active_encounter_id: null, active_to: now(), superseded_by: planId,
        }, transaction.$id)
      }
      const activeFrom = now()
      await createRow('observation_plans', planId, {
        facility_id: staff.facilityId, encounter_id: encounterId, ordered_by: actorId,
        revision, items_json: JSON.stringify(items), instructions, active_from: activeFrom,
        active_to: null, status: 'active', active_encounter_id: encounterId,
        previous_version_id: current?.row.$id || null,
      }, transaction.$id)
      await writeReceipt(marker.rowId, actorId, 'save_observation_plan', requestId,
        [planId], fingerprint, transaction.$id)
      await audit(actorId, 'observation_plan_saved', 'observation_plan', planId,
        'success', current ? 'plan_amended' : 'plan_created', requestId, transaction.$id)
      await notifyQueue(wardDepartment.team_id, actorId, transaction.$id)
      await commitTransaction(transaction.$id)
      const planRow = await getRow('observation_plans', planId)
      return response(res, 201, { plan: observationPlanView(planRow), replayed: false })
    } catch (cause) {
      await rollbackTransaction(transaction.$id).catch(() => {})
      const saved = await receipt(actorId, 'save_observation_plan', requestId)
      if (saved.existing && (saved.existing.data ?? saved.existing).request_fingerprint === fingerprint) {
        const row = await getRow('observation_plans', planId)
        if (row) return response(res, 200, { plan: observationPlanView(row), replayed: true })
      }
      if (cause.status === 409) return response(res, 409, { error: 'observation_plan_conflict' })
      throw cause
    }
  }

  async function wardObservationAccess(staff, actorId, taskId) {
    const linked = await wardLinkedTask(staff, taskId)
    if (!linked) return { error: response(res, 404, { error: 'ward_task_not_found' }) }
    const assignmentRow = await getRow('care_assignments', `ca_ward_${hash(taskId).slice(0, 24)}`)
    const assignment = assignmentRow ? (assignmentRow.data ?? assignmentRow) : null
    if (!assignment || assignment.ended_at || assignment.user_id !== actorId
      || assignment.facility_id !== staff.facilityId || assignment.encounter_id !== linked.task.encounter_id
      || assignment.source_task_id !== taskId || assignment.role !== 'ward_nurse'
      || assignment.scope !== 'task' || assignment.department_id !== staff.wardDepartmentId
      || linked.task.claimed_by !== actorId || !['claimed', 'in_progress'].includes(linked.task.status)) {
      return { error: response(res, 403, { error: 'active_ward_claim_required' }) }
    }
    return { linked }
  }

  async function observationRows(encounterId) {
    const result = await listRows('observations', [
      { method: 'equal', attribute: 'encounter_id', values: [encounterId] },
      { method: 'orderDesc', attribute: 'measured_at' },
      { method: 'limit', values: [100] },
    ])
    return result.rows
  }

  async function observationViews(rows, facilityId) {
    const authors = new Set(rows.map((row) => (row.data ?? row).recorded_by).filter(Boolean))
    const profiles = await listRows('staff_profiles', [
      { method: 'equal', attribute: 'facility_id', values: [facilityId] },
      { method: 'limit', values: [100] },
    ])
    const names = new Map(profiles.rows.map((row) => {
      const profile = row.data ?? row
      return [profile.user_id, profile.display_name || profile.user_id]
    }))
    return rows.map((row) => {
      const view = observationView(row)
      return { ...view, authorName: authors.has(view.recordedBy) ? names.get(view.recordedBy) || view.recordedBy : '' }
    })
  }

  function observationView(row) {
    const item = row.data ?? row
    return {
      id: row.$id, planId: item.plan_id, planRevision: Number(item.plan_revision),
      type: item.measurement_type, value: Number(item.numeric_value), unit: item.unit,
      measuredAt: item.measured_at, recordedAt: item.recorded_at, recordedBy: item.recorded_by,
      note: item.note || '', revision: Number(item.revision), previousVersionId: item.previous_version_id || '',
    }
  }

  async function getWardObservations(staff, actorId, taskId) {
    const access = await wardObservationAccess(staff, actorId, taskId)
    if (access.error) return access.error
    const current = await currentObservationPlan(access.linked.task.encounter_id)
    const rows = await observationRows(access.linked.task.encounter_id)
    let plan = current ? observationPlanView(current.row) : null
    if (plan) {
      const profileRows = await listRows('staff_profiles', [
        { method: 'equal', attribute: 'user_id', values: [plan.orderedBy] },
        { method: 'equal', attribute: 'facility_id', values: [staff.facilityId] },
        { method: 'limit', values: [1] },
      ])
      const profile = profileRows.rows[0] ? (profileRows.rows[0].data ?? profileRows.rows[0]) : null
      plan = { ...plan, orderedByName: profile?.display_name || plan.orderedBy }
    }
    await audit(actorId, 'ward_observations_viewed', 'encounter', access.linked.task.encounter_id,
      'success', 'active_ward_task_claim')
    return response(res, 200, { plan, observations: await observationViews(rows, staff.facilityId) })
  }

  async function recordWardObservation(staff, actorId, taskId, input) {
    const access = await wardObservationAccess(staff, actorId, taskId)
    if (access.error) return access.error
    const encounterId = access.linked.task.encounter_id
    const requestId = cleanId(input.requestId)
    const planId = cleanId(input.planId)
    const type = typeof input.type === 'string' ? input.type.trim() : ''
    const rawValue = typeof input.value === 'string' || typeof input.value === 'number' ? String(input.value).trim() : ''
    const note = typeof input.note === 'string' ? input.note.trim() : ''
    const previousVersionId = typeof input.previousVersionId === 'string' ? input.previousVersionId : ''
    if (!requestId || !planId || !type || note.length > 1000) {
      return response(res, 400, { error: 'observation_fields_invalid' })
    }
    if (!/^-?\d{1,9}(?:\.\d{1,6})?$/.test(rawValue) || !Number.isFinite(Number(rawValue))) {
      return response(res, 400, { error: 'observation_value_invalid' })
    }
    const current = await currentObservationPlan(encounterId)
    if (!current) return response(res, 409, { error: 'observation_plan_required' })
    if (current.row.$id !== planId) {
      return response(res, 409, { error: 'observation_plan_stale', plan: observationPlanView(current.row) })
    }
    let items
    try { items = JSON.parse(current.plan.items_json || '[]') } catch { items = [] }
    const plannedItem = items.find((item) => item.type === type)
    if (!plannedItem) return response(res, 400, { error: 'measurement_not_in_active_plan' })

    let previous = null
    if (previousVersionId) {
      const previousRow = await getRow('observations', previousVersionId)
      previous = previousRow ? (previousRow.data ?? previousRow) : null
      if (!previous || previous.encounter_id !== encounterId || previous.plan_id !== planId
        || previous.measurement_type !== type) {
        return response(res, 409, { error: 'observation_amendment_target_invalid' })
      }
    }
    const fingerprint = hash(JSON.stringify({
      taskId, encounterId, planId, type, rawValue, note, previousVersionId,
    }))
    const marker = await receipt(actorId, 'record_observation', requestId)
    if (marker.existing) {
      const saved = marker.existing.data ?? marker.existing
      if (saved.request_fingerprint !== fingerprint) return response(res, 409, { error: 'request_id_conflict' })
      const observationId = saved.resulting_resource_ids.split(',')[0]
      const row = await getRow('observations', observationId)
      const rechecked = await wardObservationAccess(staff, actorId, taskId)
      if (rechecked.error) return rechecked.error
      return response(res, 200, { observation: observationView(row), replayed: true })
    }
    const rechecked = await wardObservationAccess(staff, actorId, taskId)
    if (rechecked.error) return rechecked.error
    const stillCurrent = await currentObservationPlan(encounterId)
    if (!stillCurrent || stillCurrent.row.$id !== planId) {
      return response(res, 409, { error: 'observation_plan_stale', plan: stillCurrent ? observationPlanView(stillCurrent.row) : null })
    }
    const revision = previous ? Number(previous.revision) + 1 : 1
    const observationId = `ob_${hash(`${actorId}:${requestId}`).slice(0, 24)}`
    const measuredAt = now()
    const transaction = await createTransaction()
    try {
      await createRow('observations', observationId, {
        facility_id: staff.facilityId, encounter_id: encounterId, plan_id: planId,
        plan_revision: Number(current.plan.revision), measurement_type: plannedItem.type,
        numeric_value: Number(rawValue), unit: plannedItem.unit, measured_at: measuredAt,
        recorded_by: actorId, recorded_at: measuredAt, note, revision,
        previous_version_id: previousVersionId || null,
      }, transaction.$id)
      await writeReceipt(marker.rowId, actorId, 'record_observation', requestId,
        [observationId], fingerprint, transaction.$id)
      await audit(actorId, previous ? 'observation_amended' : 'observation_recorded',
        'observation', observationId, 'success', previous ? 'amendment' : 'measurement_entry',
        requestId, transaction.$id)
      await notifyQueue(staff.wardTeamId, actorId, transaction.$id)
      await commitTransaction(transaction.$id)
      const row = await getRow('observations', observationId)
      return response(res, 201, { observation: observationView(row), replayed: false })
    } catch (cause) {
      await rollbackTransaction(transaction.$id).catch(() => {})
      const saved = await receipt(actorId, 'record_observation', requestId)
      if (saved.existing && (saved.existing.data ?? saved.existing).request_fingerprint === fingerprint) {
        const row = await getRow('observations', observationId)
        if (row) return response(res, 200, { observation: observationView(row), replayed: true })
      }
      if (cause.status === 409) return response(res, 409, { error: 'observation_conflict' })
      throw cause
    }
  }

  async function pharmacyQueue(staff, actorId) {
    const rows = await listRows('tasks', [
      { method: 'equal', attribute: 'facility_id', values: [staff.facilityId] },
      { method: 'equal', attribute: 'department_id', values: [staff.pharmacyDepartmentId] },
      { method: 'equal', attribute: 'kind', values: ['pharmacy'] },
      { method: 'limit', values: [100] },
    ])
    const queue = []
    for (const row of rows.rows) {
      const task = row.data ?? row
      if (!['queued', 'claimed', 'in_progress'].includes(task.status)) continue
      if (task.status !== 'queued' && task.claimed_by !== actorId) continue
      const linked = await pharmacyOrderForTask(staff, row.$id)
      if (!linked) continue
      const patientRow = await getRow('patients', linked.encounter.patient_id)
      if (!patientRow || (patientRow.data ?? patientRow).facility_id !== staff.facilityId) continue
      queue.push({
        taskId: row.$id, encounterId: task.encounter_id,
        patientName: (patientRow.data ?? patientRow).display_name,
        urgency: linked.encounter.queue_urgency || '',
        placedAt: linked.order.placed_at, status: task.status,
      })
    }
    queue.sort((a, b) => a.placedAt.localeCompare(b.placedAt) || a.taskId.localeCompare(b.taskId))
    const requestId = randomId()
    for (const item of queue) {
      await audit(actorId, 'pharmacy_queue_item_viewed', 'task', item.taskId, 'success', 'department_queue', requestId)
    }
    await audit(actorId, 'pharmacy_queue_viewed', 'pharmacy_queue', staff.pharmacyDepartmentId,
      'success', 'department_queue', requestId)
    return response(res, 200, { requestId, queue })
  }

  async function pharmacyTaskDetail(staff, actorId, taskId) {
    const linked = await pharmacyOrderForTask(staff, taskId)
    if (!linked) return response(res, 404, { error: 'pharmacy_task_not_found' })
    const assignmentRow = await getRow('care_assignments', `ca_pharmacy_${hash(taskId).slice(0, 24)}`)
    const assignment = assignmentRow ? (assignmentRow.data ?? assignmentRow) : null
    if (!assignment || assignment.ended_at || assignment.user_id !== actorId
      || assignment.role !== 'pharmacist' || assignment.source_task_id !== taskId
      || assignment.encounter_id !== linked.task.encounter_id
      || assignment.department_id !== staff.pharmacyDepartmentId
      || linked.task.claimed_by !== actorId
      || !['claimed', 'in_progress'].includes(linked.task.status)) {
      return response(res, 403, { error: 'active_pharmacy_claim_required' })
    }
    const rows = await listRows('dispenses', [
      { method: 'equal', attribute: 'task_id', values: [taskId] },
      { method: 'orderDesc', attribute: 'revision' },
      { method: 'limit', values: [100] },
    ])
    const versions = rows.rows
      .filter((row) => {
        const item = row.data ?? row
        return item.facility_id === staff.facilityId && item.encounter_id === linked.task.encounter_id
          && item.order_id === linked.orderRow.$id
      })
      .map((row) => {
        const item = row.data ?? row
        return {
          id: row.$id, revision: Number(item.revision), status: item.status,
          recordedItems: item.recorded_items || '', reason: item.reason || '',
          recordedAt: item.recorded_at, recordedBy: item.recorded_by,
        }
      })
    for (const version of versions) {
      await audit(actorId, 'dispense_record_viewed', 'dispense', version.id, 'success', 'claimed_pharmacy_task')
    }
    await audit(actorId, 'pharmacy_task_viewed', 'task', taskId, 'success', 'claimed_pharmacy_work')
    const patientRow = await getRow('patients', linked.encounter.patient_id)
    const patient = patientRow ? (patientRow.data ?? patientRow) : null
    return response(res, 200, {
      taskId, orderId: linked.orderRow.$id, encounterId: linked.task.encounter_id,
      patientName: patient?.display_name || '',
      requestText: linked.order.request_text, clinicalContext: linked.order.clinical_context || '',
      status: linked.task.status, versions,
    })
  }

  async function claimPharmacyTask(staff, actorId, taskId, input) {
    const requestId = cleanId(input.requestId)
    if (!requestId) return response(res, 400, { error: 'request_id_required' })
    const linked = await pharmacyOrderForTask(staff, taskId)
    if (!linked) return response(res, 404, { error: 'pharmacy_task_not_found' })
    const fingerprint = hash(JSON.stringify({ taskId, command: 'claim_pharmacy_task' }))
    const marker = await receipt(actorId, 'claim_pharmacy_task', requestId)
    if (marker.existing) {
      const existing = marker.existing.data ?? marker.existing
      if (existing.request_fingerprint !== fingerprint) return response(res, 409, { error: 'request_id_conflict' })
      return response(res, 200, { taskId, replayed: true })
    }
    if (linked.task.status !== 'queued') return response(res, 409, { error: 'pharmacy_task_already_claimed' })
    const assignmentId = `ca_pharmacy_${hash(taskId).slice(0, 24)}`
    const transaction = await createTransaction()
    try {
      await createRow('care_assignments', assignmentId, {
        facility_id: staff.facilityId, encounter_id: linked.task.encounter_id,
        user_id: actorId, role: 'pharmacist', department_id: staff.pharmacyDepartmentId,
        source_task_id: taskId, scope: 'task', started_at: now(),
      }, transaction.$id)
      await updateRow('tasks', taskId, {
        status: 'claimed', claimed_by: actorId, claimed_at: now(),
        version: Number(linked.task.version || 0) + 1,
      }, transaction.$id)
      await updateRow('orders', linked.orderRow.$id, { status: 'claimed' }, transaction.$id)
      await writeReceipt(marker.rowId, actorId, 'claim_pharmacy_task', requestId,
        [taskId, assignmentId], fingerprint, transaction.$id)
      await audit(actorId, 'pharmacy_task_claimed', 'task', taskId, 'success', 'pharmacy_claim', requestId, transaction.$id)
      await notifyQueue(staff.pharmacyTeamId, actorId, transaction.$id)
      await commitTransaction(transaction.$id)
      return response(res, 201, { taskId, assignmentId, replayed: false })
    } catch (cause) {
      await rollbackTransaction(transaction.$id).catch(() => {})
      const latestRow = await getRow('tasks', taskId)
      const latest = latestRow ? (latestRow.data ?? latestRow) : null
      if (latest?.claimed_by && latest.claimed_by !== actorId) {
        return response(res, 409, { error: 'pharmacy_task_already_claimed' })
      }
      const saved = await receipt(actorId, 'claim_pharmacy_task', requestId)
      if (saved.existing && (saved.existing.data ?? saved.existing).request_fingerprint === fingerprint) {
        return response(res, 200, { taskId, replayed: true })
      }
      throw cause
    }
  }

  async function recordDispense(staff, actorId, taskId, input) {
    const linked = await pharmacyOrderForTask(staff, taskId)
    if (!linked) return response(res, 404, { error: 'pharmacy_task_not_found' })
    const assignmentRow = await getRow('care_assignments', `ca_pharmacy_${hash(taskId).slice(0, 24)}`)
    const assignment = assignmentRow ? (assignmentRow.data ?? assignmentRow) : null
    if (!assignment || assignment.user_id !== actorId
      || assignment.role !== 'pharmacist' || assignment.source_task_id !== taskId
      || assignment.encounter_id !== linked.task.encounter_id
      || assignment.department_id !== staff.pharmacyDepartmentId
      || linked.task.claimed_by !== actorId) {
      return response(res, 403, { error: 'active_pharmacy_claim_required' })
    }
    const requestId = cleanId(input.requestId)
    const status = typeof input.status === 'string' ? input.status : ''
    const reason = typeof input.reason === 'string' ? input.reason.trim() : ''
    const recordedItems = typeof input.recordedItems === 'string' ? input.recordedItems.trim() : ''
    if (!requestId) return response(res, 400, { error: 'request_id_required' })
    if (!['accepted', 'dispensed', 'partially_dispensed', 'unavailable'].includes(status)
      || reason.length > 500 || recordedItems.length > 4000) {
      return response(res, 400, { error: 'invalid_dispense_record' })
    }
    if (['partially_dispensed', 'unavailable'].includes(status) && !reason) {
      return response(res, 400, { error: 'incomplete_supply_reason_required' })
    }
    const fingerprint = hash(JSON.stringify({ taskId, status, reason, recordedItems }))
    const marker = await receipt(actorId, 'record_dispense', requestId)
    if (marker.existing) {
      const existing = marker.existing.data ?? marker.existing
      if (existing.request_fingerprint !== fingerprint) return response(res, 409, { error: 'request_id_conflict' })
      return response(res, 200, { dispenseId: String(existing.resulting_resource_ids).split(',')[0], replayed: true })
    }
    if (assignment.ended_at) return response(res, 403, { error: 'active_pharmacy_claim_required' })
    if (!['claimed', 'in_progress'].includes(linked.task.status)) {
      return response(res, 409, { error: 'pharmacy_task_not_active' })
    }
    const rows = await listRows('dispenses', [
      { method: 'equal', attribute: 'task_id', values: [taskId] },
      { method: 'orderDesc', attribute: 'revision' },
      { method: 'limit', values: [100] },
    ])
    const versions = rows.rows.filter((row) => {
      const item = row.data ?? row
      return item.facility_id === staff.facilityId && item.encounter_id === linked.task.encounter_id
        && item.order_id === linked.orderRow.$id
    })
    const latestRow = versions[0]
    const latest = latestRow ? (latestRow.data ?? latestRow) : null
    if (!latest && status !== 'accepted') return response(res, 409, { error: 'pharmacy_acceptance_required' })
    if (latest && latest.status !== 'accepted') return response(res, 409, { error: 'dispensing_already_finalized' })
    if (latest && status === 'accepted') return response(res, 409, { error: 'pharmacy_request_already_accepted' })
    const revision = Number(latest?.revision || 0) + 1
    const dispenseId = `dp_${hash(`${taskId}:${revision}`).slice(0, 24)}`
    const final = status !== 'accepted'
    const transaction = await createTransaction()
    try {
      await createRow('dispenses', dispenseId, {
        facility_id: staff.facilityId, encounter_id: linked.task.encounter_id,
        order_id: linked.orderRow.$id, task_id: taskId, status,
        recorded_items: recordedItems, reason, recorded_by: actorId,
        recorded_at: now(), revision, previous_version_id: latestRow?.$id || '',
      }, transaction.$id)
      const taskUpdate = {
        status: final ? 'completed' : 'in_progress',
        version: Number(linked.task.version || 0) + 1,
      }
      if (final) taskUpdate.completed_at = now()
      await updateRow('tasks', taskId, taskUpdate, transaction.$id)
      if (final) {
        await updateRow('care_assignments', assignmentRow.$id, { ended_at: now() }, transaction.$id)
      }
      await updateRow('orders', linked.orderRow.$id, { status }, transaction.$id)
      await writeReceipt(marker.rowId, actorId, 'record_dispense', requestId,
        [dispenseId], fingerprint, transaction.$id)
      await audit(actorId, 'dispense_status_recorded', 'dispense', dispenseId, 'success',
        status === 'accepted' ? 'pharmacy_acceptance' : 'pharmacy_dispensing', requestId, transaction.$id)
      await bumpSignal(linked.order.ordering_doctor_id, transaction.$id)
      await notifyQueue(staff.pharmacyTeamId, actorId, transaction.$id)
      await commitTransaction(transaction.$id)
      return response(res, 201, { dispenseId, revision, status, replayed: false })
    } catch (cause) {
      await rollbackTransaction(transaction.$id).catch(() => {})
      const saved = await receipt(actorId, 'record_dispense', requestId)
      if (saved.existing) {
        const existing = saved.existing.data ?? saved.existing
        if (existing.request_fingerprint === fingerprint) {
          return response(res, 200, { dispenseId: String(existing.resulting_resource_ids).split(',')[0], replayed: true })
        }
        return response(res, 409, { error: 'request_id_conflict' })
      }
      throw cause
    }
  }

  async function doctorOrders(staff, actorId, encounterId) {
    const access = await consultationReadAccess(staff, actorId, encounterId)
    if (access.error) return access.error
    const rows = await listRows('orders', [
      { method: 'equal', attribute: 'encounter_id', values: [encounterId] },
      { method: 'orderDesc', attribute: 'placed_at' },
      { method: 'limit', values: [50] },
    ])
    const orders = await Promise.all(rows.rows.filter((row) => (row.data ?? row).facility_id === staff.facilityId)
      .map(async (row) => {
        const order = row.data ?? row
        if (!['lab', 'medication', 'admission'].includes(order.type)) return null
        const kind = order.type === 'lab' ? 'lab' : order.type === 'medication' ? 'pharmacy' : 'admission'
        const tasks = await listRows('tasks', [
          { method: 'equal', attribute: 'source_id', values: [row.$id] },
          { method: 'equal', attribute: 'kind', values: [kind] },
          { method: 'limit', values: [1] },
        ])
        const task = tasks.rows[0] ? (tasks.rows[0].data ?? tasks.rows[0]) : null
        if (order.type === 'admission') {
          const inpatientRow = task?.kind === 'admission' ? await getRow('encounters', task.encounter_id) : null
          const inpatient = inpatientRow ? (inpatientRow.data ?? inpatientRow) : null
          return {
            id: row.$id, type: order.type, requestText: order.request_text, status: order.status,
            placedAt: order.placed_at,
            inpatientEncounterId: inpatient?.parent_encounter_id === encounterId ? inpatientRow.$id : '',
            inpatientStatus: inpatient?.parent_encounter_id === encounterId ? inpatient.status : '',
          }
        }
        let latestDispense = null
        if (order.type === 'medication' && task?.encounter_id === encounterId) {
          const versions = await listRows('dispenses', [
            { method: 'equal', attribute: 'task_id', values: [tasks.rows[0].$id] },
            { method: 'orderDesc', attribute: 'revision' },
            { method: 'limit', values: [1] },
          ])
          const versionRow = versions.rows[0]
          const version = versionRow ? (versionRow.data ?? versionRow) : null
          if (version && version.facility_id === staff.facilityId
            && version.encounter_id === encounterId && version.order_id === row.$id) {
            latestDispense = {
              status: version.status,
              reason: version.reason || '',
              recordedItems: version.recorded_items || '',
              recordedAt: version.recorded_at,
              id: versionRow.$id,
            }
            await audit(actorId, 'dispense_status_viewed', 'dispense', versionRow.$id,
              'success', 'assigned_treating_doctor')
          }
        }
        return {
          id: row.$id, type: order.type, requestText: order.request_text, status: order.status,
          placedAt: order.placed_at,
          dispenseStatus: latestDispense?.status || '',
          dispenseReason: latestDispense?.reason || '',
          recordedItems: latestDispense?.recordedItems || '',
          dispenseRecordedAt: latestDispense?.recordedAt || '',
          blockedReason: task?.encounter_id === encounterId && task.status === 'blocked'
            ? task.blocked_reason || '' : '',
        }
      })).then((items) => items.filter(Boolean))
    for (const order of orders) {
      await audit(actorId, `${order.type}_order_viewed`, 'order', order.id, 'success', 'treating_doctor_order')
    }
    return response(res, 200, { orders })
  }

  async function placeLabOrder(staff, actorId, encounterId, input) {
    const access = await consultationAccess(staff, actorId, encounterId)
    if (access.error) return access.error
    const requestId = cleanId(input.requestId)
    const requestText = typeof input.requestText === 'string' ? input.requestText.trim() : ''
    const clinicalContext = typeof input.clinicalContext === 'string' ? input.clinicalContext.trim() : ''
    if (!requestId) return response(res, 400, { error: 'request_id_required' })
    if (!requestText || requestText.length > 4000 || clinicalContext.length > 4000) {
      return response(res, 400, { error: 'invalid_lab_request' })
    }
    const labs = await listRows('departments', [
      { method: 'equal', attribute: 'facility_id', values: [staff.facilityId] },
      { method: 'equal', attribute: 'claim_role', values: ['lab_staff'] },
      { method: 'equal', attribute: 'active', values: [true] },
      { method: 'limit', values: [2] },
    ])
    if (labs.rows.length !== 1) return response(res, 503, { error: 'lab_destination_not_configured' })
    const lab = { $id: labs.rows[0].$id, ...(labs.rows[0].data ?? labs.rows[0]) }
    const fingerprint = hash(JSON.stringify({ encounterId, requestText, clinicalContext, destination: lab.$id }))
    const marker = await receipt(actorId, 'place_lab_order', requestId)
    if (marker.existing) {
      const existing = marker.existing.data ?? marker.existing
      if (existing.request_fingerprint !== fingerprint) return response(res, 409, { error: 'request_id_conflict' })
      return response(res, 200, { orderId: String(existing.resulting_resource_ids).split(',')[0], replayed: true })
    }
    const orderId = `ord_${hash(`${actorId}:lab:${requestId}`).slice(0, 24)}`
    const taskId = `tsk_${hash(`${orderId}:lab`).slice(0, 24)}`
    const handoffId = `ho_${hash(`${orderId}:lab`).slice(0, 24)}`
    const transaction = await createTransaction()
    try {
      await createRow('orders', orderId, {
        facility_id: staff.facilityId, encounter_id: encounterId, ordering_doctor_id: actorId,
        type: 'lab', destination_department_id: lab.$id,
        request_text: requestText, clinical_context: clinicalContext,
        status: 'queued', placed_at: now(),
      }, transaction.$id)
      await createRow('tasks', taskId, {
        facility_id: staff.facilityId, encounter_id: encounterId, kind: 'lab',
        department_id: lab.$id, responsible_department_id: lab.$id,
        source_type: 'order', source_id: orderId, status: 'queued', version: 1,
      }, transaction.$id)
      await createRow('handoffs', handoffId, {
        facility_id: staff.facilityId, encounter_id: encounterId, order_id: orderId,
        task_id: taskId, from_department_id: staff.doctorDepartmentId,
        to_department_id: lab.$id, sent_by: actorId, sent_at: now(), reason: 'lab_order_placed',
      }, transaction.$id)
      await writeReceipt(marker.rowId, actorId, 'place_lab_order', requestId, [orderId, taskId, handoffId], fingerprint, transaction.$id)
      await audit(actorId, 'lab_order_placed', 'order', orderId, 'success', 'lab_order', requestId, transaction.$id)
      await audit(actorId, 'lab_handoff_sent', 'handoff', handoffId, 'success', 'lab_order_placed', requestId, transaction.$id)
      await notifyQueue(lab.team_id, actorId, transaction.$id)
      await commitTransaction(transaction.$id)
      return response(res, 201, { orderId, taskId, handoffId, replayed: false })
    } catch (cause) {
      await rollbackTransaction(transaction.$id).catch(() => {})
      const saved = await receipt(actorId, 'place_lab_order', requestId)
      if (saved.existing) {
        const existing = saved.existing.data ?? saved.existing
        if (existing.request_fingerprint === fingerprint) {
          return response(res, 200, { orderId: String(existing.resulting_resource_ids).split(',')[0], replayed: true })
        }
        return response(res, 409, { error: 'request_id_conflict' })
      }
      throw cause
    }
  }

  async function labQueue(staff, actorId) {
    const rows = await listRows('tasks', [
      { method: 'equal', attribute: 'facility_id', values: [staff.facilityId] },
      { method: 'equal', attribute: 'department_id', values: [staff.labDepartmentId] },
      { method: 'equal', attribute: 'kind', values: ['lab'] },
      { method: 'limit', values: [100] },
    ])
    const queue = []
    for (const row of rows.rows) {
      const task = row.data ?? row
      if (!['queued', 'claimed', 'blocked'].includes(task.status)) continue
      if (task.status !== 'queued' && task.claimed_by !== actorId) continue
      const linked = await labOrderForTask(staff, row.$id)
      if (!linked) continue
      const patientRow = await getRow('patients', linked.encounter.patient_id)
      if (!patientRow || (patientRow.data ?? patientRow).facility_id !== staff.facilityId) continue
      queue.push({
        taskId: row.$id, encounterId: task.encounter_id,
        patientName: (patientRow.data ?? patientRow).display_name,
        urgency: linked.encounter.queue_urgency || '',
        placedAt: linked.order.placed_at, status: task.status,
      })
    }
    queue.sort((a, b) => a.placedAt.localeCompare(b.placedAt) || a.taskId.localeCompare(b.taskId))
    const requestId = randomId()
    for (const item of queue) {
      await audit(actorId, 'lab_queue_item_viewed', 'task', item.taskId, 'success', 'department_queue', requestId)
    }
    await audit(actorId, 'lab_queue_viewed', 'lab_queue', staff.labDepartmentId, 'success', 'department_queue', requestId)
    return response(res, 200, { requestId, queue })
  }

  async function labTaskDetail(staff, actorId, taskId) {
    const linked = await labOrderForTask(staff, taskId)
    if (!linked) return response(res, 404, { error: 'lab_task_not_found' })
    if (!['claimed', 'blocked'].includes(linked.task.status) || linked.task.claimed_by !== actorId) {
      return response(res, 403, { error: 'active_lab_claim_required' })
    }
    const assignmentRow = await getRow('care_assignments', `ca_lab_${hash(taskId).slice(0, 24)}`)
    const assignment = assignmentRow ? (assignmentRow.data ?? assignmentRow) : null
    if (!assignment || assignment.ended_at || assignment.user_id !== actorId
      || assignment.role !== 'lab_staff' || assignment.source_task_id !== taskId
      || assignment.encounter_id !== linked.task.encounter_id
      || assignment.department_id !== staff.labDepartmentId) {
      return response(res, 403, { error: 'active_lab_claim_required' })
    }
    await audit(actorId, 'lab_task_viewed', 'task', taskId, 'success', 'claimed_lab_work')
    return response(res, 200, {
      taskId, orderId: linked.orderRow.$id,
      encounterId: linked.task.encounter_id,
      requestText: linked.order.request_text,
      clinicalContext: linked.order.clinical_context || '',
      status: linked.task.status,
      blockedReason: linked.task.blocked_reason || '',
    })
  }

  async function claimLabTask(staff, actorId, taskId, input) {
    const requestId = cleanId(input.requestId)
    if (!requestId) return response(res, 400, { error: 'request_id_required' })
    const linked = await labOrderForTask(staff, taskId)
    if (!linked) return response(res, 404, { error: 'lab_task_not_found' })
    const fingerprint = hash(JSON.stringify({ taskId, command: 'claim_lab_task' }))
    const marker = await receipt(actorId, 'claim_lab_task', requestId)
    if (marker.existing) {
      const existing = marker.existing.data ?? marker.existing
      if (existing.request_fingerprint !== fingerprint) return response(res, 409, { error: 'request_id_conflict' })
      return response(res, 200, { taskId, replayed: true })
    }
    if (linked.task.status !== 'queued') {
      return response(res, 409, { error: 'lab_task_already_claimed' })
    }
    const assignmentId = `ca_lab_${hash(taskId).slice(0, 24)}`
    const transaction = await createTransaction()
    try {
      await createRow('care_assignments', assignmentId, {
        facility_id: staff.facilityId, encounter_id: linked.task.encounter_id,
        user_id: actorId, role: 'lab_staff', department_id: staff.labDepartmentId,
        source_task_id: taskId, scope: 'task', started_at: now(),
      }, transaction.$id)
      await updateRow('tasks', taskId, {
        status: 'claimed', claimed_by: actorId, claimed_at: now(),
        version: Number(linked.task.version || 0) + 1,
      }, transaction.$id)
      await updateRow('orders', linked.orderRow.$id, { status: 'claimed' }, transaction.$id)
      await writeReceipt(marker.rowId, actorId, 'claim_lab_task', requestId, [taskId, assignmentId], fingerprint, transaction.$id)
      await audit(actorId, 'lab_task_claimed', 'task', taskId, 'success', 'lab_claim', requestId, transaction.$id)
      await notifyQueue(staff.labTeamId, actorId, transaction.$id)
      await commitTransaction(transaction.$id)
      return response(res, 201, { taskId, assignmentId, replayed: false })
    } catch (cause) {
      await rollbackTransaction(transaction.$id).catch(() => {})
      const latestRow = await getRow('tasks', taskId)
      const latest = latestRow ? (latestRow.data ?? latestRow) : null
      if (latest?.claimed_by && latest.claimed_by !== actorId) return response(res, 409, { error: 'lab_task_already_claimed' })
      const saved = await receipt(actorId, 'claim_lab_task', requestId)
      if (saved.existing && (saved.existing.data ?? saved.existing).request_fingerprint === fingerprint) {
        return response(res, 200, { taskId, replayed: true })
      }
      throw cause
    }
  }

  async function blockLabTask(staff, actorId, taskId, input) {
    const requestId = cleanId(input.requestId)
    const reason = typeof input.reason === 'string' ? input.reason.trim() : ''
    if (!requestId) return response(res, 400, { error: 'request_id_required' })
    if (!reason || reason.length > 500) return response(res, 400, { error: 'clarification_reason_required' })
    const linked = await labOrderForTask(staff, taskId)
    if (!linked) return response(res, 404, { error: 'lab_task_not_found' })
    const assignmentRow = await getRow('care_assignments', `ca_lab_${hash(taskId).slice(0, 24)}`)
    const assignment = assignmentRow ? (assignmentRow.data ?? assignmentRow) : null
    if (!assignment || assignment.ended_at || assignment.user_id !== actorId || assignment.role !== 'lab_staff'
      || assignment.source_task_id !== taskId || assignment.department_id !== staff.labDepartmentId
      || linked.task.claimed_by !== actorId || !['claimed', 'blocked'].includes(linked.task.status)) {
      return response(res, 403, { error: 'active_lab_claim_required' })
    }
    const fingerprint = hash(JSON.stringify({ taskId, reason }))
    const marker = await receipt(actorId, 'block_lab_task', requestId)
    if (marker.existing) {
      const existing = marker.existing.data ?? marker.existing
      if (existing.request_fingerprint !== fingerprint) return response(res, 409, { error: 'request_id_conflict' })
      return response(res, 200, { taskId, status: 'blocked', replayed: true })
    }
    if (linked.task.status === 'blocked') return response(res, 409, { error: 'lab_task_already_blocked' })
    const transaction = await createTransaction()
    try {
      await updateRow('tasks', taskId, {
        status: 'blocked', blocked_reason: reason,
        version: Number(linked.task.version || 0) + 1,
      }, transaction.$id)
      await updateRow('orders', linked.orderRow.$id, { status: 'blocked' }, transaction.$id)
      await writeReceipt(marker.rowId, actorId, 'block_lab_task', requestId, [taskId], fingerprint, transaction.$id)
      await audit(actorId, 'lab_task_blocked', 'task', taskId, 'success', 'clarification_requested', requestId, transaction.$id)
      await bumpSignal(linked.order.ordering_doctor_id, transaction.$id)
      await notifyQueue(staff.labTeamId, actorId, transaction.$id)
      await commitTransaction(transaction.$id)
      return response(res, 200, { taskId, status: 'blocked', replayed: false })
    } catch (cause) {
      await rollbackTransaction(transaction.$id).catch(() => {})
      throw cause
    }
  }

  async function labClaimAccess(staff, actorId, taskId) {
    const linked = await labOrderForTask(staff, taskId)
    if (!linked) return { error: response(res, 404, { error: 'lab_task_not_found' }) }
    const assignmentRow = await getRow('care_assignments', `ca_lab_${hash(taskId).slice(0, 24)}`)
    const assignment = assignmentRow ? (assignmentRow.data ?? assignmentRow) : null
    if (!assignment || assignment.ended_at || assignment.user_id !== actorId
      || assignment.role !== 'lab_staff' || assignment.source_task_id !== taskId
      || assignment.encounter_id !== linked.task.encounter_id
      || assignment.department_id !== staff.labDepartmentId
      || linked.task.claimed_by !== actorId || linked.task.status !== 'claimed') {
      return { error: response(res, 403, { error: 'active_lab_claim_required' }) }
    }
    return linked
  }

  async function resultVersions(staff, linked) {
    const rows = await listRows('lab_results', [
      { method: 'equal', attribute: 'order_id', values: [linked.orderRow.$id] },
      { method: 'orderDesc', attribute: 'revision' },
      { method: 'limit', values: [100] },
    ])
    return rows.rows.filter((row) => {
      const item = row.data ?? row
      return item.facility_id === staff.facilityId && item.encounter_id === linked.task.encounter_id
        && item.task_id === linked.taskRow.$id
    })
  }

  function resultView(row) {
    const item = row.data ?? row
    return {
      id: row.$id, revision: Number(item.revision), status: item.status,
      specimenReference: item.specimen_reference || '', resultText: item.result_text,
      measurements: item.measurements || '', enteredBy: item.entered_by,
      enteredAt: item.entered_at, verifiedBy: item.verified_by || '',
      verifiedAt: item.verified_at || '', previousVersionId: item.previous_version_id || '',
      correctionReason: item.correction_reason || '',
    }
  }

  async function labResultsForTask(staff, actorId, taskId) {
    const access = await labClaimAccess(staff, actorId, taskId)
    if (access.error) return access.error
    const versions = await resultVersions(staff, access)
    for (const row of versions) {
      await audit(actorId, 'lab_result_viewed', 'lab_result', row.$id, 'success', 'assigned_lab_task')
    }
    return response(res, 200, { versions: versions.map(resultView), canVerify: staff.isLabVerifier })
  }

  async function doctorLabResults(staff, actorId, encounterId) {
    const access = await consultationReadAccess(staff, actorId, encounterId)
    if (access.error) return access.error
    const rows = await listRows('lab_results', [
      { method: 'equal', attribute: 'encounter_id', values: [encounterId] },
      { method: 'equal', attribute: 'status', values: ['final'] },
      { method: 'limit', values: [100] },
    ])
    const versions = []
    for (const row of rows.rows) {
      const item = row.data ?? row
      if (item.facility_id !== staff.facilityId) continue
      const orderRow = await getRow('orders', item.order_id)
      const order = orderRow ? (orderRow.data ?? orderRow) : null
      if (!order || order.facility_id !== staff.facilityId || order.encounter_id !== encounterId
        || order.type !== 'lab') continue
      const taskRow = await getRow('tasks', item.task_id)
      const task = taskRow ? (taskRow.data ?? taskRow) : null
      if (!task || task.source_id !== item.order_id || task.encounter_id !== encounterId
        || task.kind !== 'lab') continue
      const reviewRows = await listRows('tasks', [
        { method: 'equal', attribute: 'source_type', values: ['lab_result'] },
        { method: 'equal', attribute: 'source_id', values: [row.$id] },
        { method: 'equal', attribute: 'kind', values: ['result_review'] },
        { method: 'limit', values: [1] },
      ])
      const review = reviewRows.rows[0] ? (reviewRows.rows[0].data ?? reviewRows.rows[0]) : null
      const acknowledgementId = `ack_${hash(`${row.$id}:${actorId}`).slice(0, 24)}`
      const acknowledgementRow = await getRow('result_acknowledgements', acknowledgementId)
      const acknowledgement = acknowledgementRow ? (acknowledgementRow.data ?? acknowledgementRow) : null
      versions.push({
        id: row.$id, orderId: item.order_id, revision: Number(item.revision),
        status: 'final', verifiedAt: item.verified_at,
        openedAt: acknowledgement?.doctor_user_id === actorId ? acknowledgement.opened_at : '',
        test: order.request_text,
        reviewTaskId: review?.encounter_id === encounterId ? reviewRows.rows[0].$id : '',
        reviewStatus: review?.encounter_id === encounterId ? review.status : '',
      })
    }
    versions.sort((a, b) => a.orderId.localeCompare(b.orderId) || a.revision - b.revision)
    for (const version of versions) {
      await audit(actorId, 'final_lab_result_previewed', 'lab_result', version.id, 'success', 'assigned_treating_doctor')
    }
    return response(res, 200, { versions })
  }

  async function openFinalLabResult(staff, actorId, encounterId, resultId, input) {
    const access = await consultationAccess(staff, actorId, encounterId)
    if (access.error) return access.error
    const requestId = cleanId(input.requestId)
    if (!requestId) return response(res, 400, { error: 'request_id_required' })
    const resultRow = await getRow('lab_results', resultId)
    const result = resultRow ? (resultRow.data ?? resultRow) : null
    if (!result || result.facility_id !== staff.facilityId || result.encounter_id !== encounterId
      || result.status !== 'final') return response(res, 404, { error: 'final_lab_result_not_found' })
    const orderRow = await getRow('orders', result.order_id)
    const order = orderRow ? (orderRow.data ?? orderRow) : null
    const taskRow = await getRow('tasks', result.task_id)
    const task = taskRow ? (taskRow.data ?? taskRow) : null
    if (!order || order.facility_id !== staff.facilityId || order.encounter_id !== encounterId
      || order.type !== 'lab' || !task || task.encounter_id !== encounterId
      || task.source_type !== 'order' || task.source_id !== orderRow.$id
      || task.kind !== 'lab' || result.task_id !== taskRow.$id) {
      return response(res, 404, { error: 'final_lab_result_not_found' })
    }
    const fingerprint = hash(JSON.stringify({ encounterId, resultId, command: 'open_final_lab_result' }))
    const marker = await receipt(actorId, 'open_final_lab_result', requestId)
    const acknowledgementId = `ack_${hash(`${resultId}:${actorId}`).slice(0, 24)}`
    if (marker.existing) {
      const existing = marker.existing.data ?? marker.existing
      if (existing.request_fingerprint !== fingerprint) return response(res, 409, { error: 'request_id_conflict' })
      const acknowledgementRow = await getRow('result_acknowledgements', acknowledgementId)
      const acknowledgement = acknowledgementRow ? (acknowledgementRow.data ?? acknowledgementRow) : null
      if (!acknowledgement || acknowledgement.result_version_id !== resultId
        || acknowledgement.doctor_user_id !== actorId) return response(res, 503, { error: 'acknowledgement_unavailable' })
      return response(res, 200, {
        ...resultView(resultRow), orderId: orderRow.$id, test: order.request_text,
        openedAt: acknowledgement.opened_at, replayed: true,
      })
    }
    const existingAckRow = await getRow('result_acknowledgements', acknowledgementId)
    const existingAck = existingAckRow ? (existingAckRow.data ?? existingAckRow) : null
    if (existingAck && (existingAck.result_version_id !== resultId || existingAck.doctor_user_id !== actorId)) {
      return response(res, 409, { error: 'acknowledgement_conflict' })
    }
    const transaction = await createTransaction()
    try {
      const openedAt = existingAck?.opened_at || now()
      if (!existingAck) {
        await createRow('result_acknowledgements', acknowledgementId, {
          result_version_id: resultId, encounter_id: encounterId,
          doctor_user_id: actorId, opened_at: openedAt,
        }, transaction.$id)
      }
      await writeReceipt(marker.rowId, actorId, 'open_final_lab_result', requestId,
        [resultId, acknowledgementId], fingerprint, transaction.$id)
      await audit(actorId, 'final_lab_result_opened', 'lab_result', resultId, 'success',
        'explicit_treating_doctor_open', requestId, transaction.$id)
      await commitTransaction(transaction.$id)
      return response(res, existingAck ? 200 : 201, {
        ...resultView(resultRow), orderId: orderRow.$id, test: order.request_text,
        openedAt, replayed: false,
      })
    } catch (cause) {
      await rollbackTransaction(transaction.$id).catch(() => {})
      const saved = await receipt(actorId, 'open_final_lab_result', requestId)
      if (saved.existing) {
        const existing = saved.existing.data ?? saved.existing
        if (existing.request_fingerprint !== fingerprint) return response(res, 409, { error: 'request_id_conflict' })
        const acknowledgementRow = await getRow('result_acknowledgements', acknowledgementId)
        const acknowledgement = acknowledgementRow ? (acknowledgementRow.data ?? acknowledgementRow) : null
        if (acknowledgement) {
          return response(res, 200, {
            ...resultView(resultRow), orderId: orderRow.$id, test: order.request_text,
            openedAt: acknowledgement.opened_at, replayed: true,
          })
        }
      }
      if (cause.status === 409) {
        const acknowledgementRow = await getRow('result_acknowledgements', acknowledgementId)
        const acknowledgement = acknowledgementRow ? (acknowledgementRow.data ?? acknowledgementRow) : null
        if (acknowledgement?.result_version_id === resultId && acknowledgement.doctor_user_id === actorId) {
          const retryTransaction = await createTransaction()
          try {
            await writeReceipt(marker.rowId, actorId, 'open_final_lab_result', requestId,
              [resultId, acknowledgementId], fingerprint, retryTransaction.$id)
            await audit(actorId, 'final_lab_result_opened', 'lab_result', resultId, 'success',
              'explicit_treating_doctor_open', requestId, retryTransaction.$id)
            await commitTransaction(retryTransaction.$id)
            return response(res, 200, {
              ...resultView(resultRow), orderId: orderRow.$id, test: order.request_text,
              openedAt: acknowledgement.opened_at, replayed: false,
            })
          } catch (retryCause) {
            await rollbackTransaction(retryTransaction.$id).catch(() => {})
            throw retryCause
          }
        }
      }
      if (cause.status === 409) return response(res, 409, { error: 'acknowledgement_conflict' })
      throw cause
    }
  }

  async function labResultCommand(staff, actorId, taskId, action, input) {
    const access = await labClaimAccess(staff, actorId, taskId)
    if (access.error) return access.error
    if (action === 'verify' && !staff.isLabVerifier) {
      return response(res, 403, { error: 'lab_verifier_capability_required' })
    }
    const requestId = cleanId(input.requestId)
    const baseRevision = Number(input.baseRevision)
    if (!requestId || !Number.isInteger(baseRevision) || baseRevision < 0) {
      return response(res, 400, { error: 'request_id_and_revision_required' })
    }
    const text = typeof input.resultText === 'string' ? input.resultText.trim() : ''
    const measurements = typeof input.measurements === 'string' ? input.measurements.trim() : ''
    const specimenReference = typeof input.specimenReference === 'string' ? input.specimenReference.trim() : ''
    const correctionReason = typeof input.correctionReason === 'string' ? input.correctionReason.trim() : ''
    if (action === 'draft' && (!text || text.length > 4000 || measurements.length > 4000
      || specimenReference.length > 200 || correctionReason.length > 500)) {
      return response(res, 400, { error: 'invalid_lab_result' })
    }
    const commandName = action === 'draft' ? 'save_lab_result_draft' : 'verify_lab_result'
    const fingerprint = hash(JSON.stringify({
      taskId, action, baseRevision,
      ...(action === 'draft' ? { text, measurements, specimenReference, correctionReason } : {}),
    }))
    const marker = await receipt(actorId, commandName, requestId)
    if (marker.existing) {
      const existing = marker.existing.data ?? marker.existing
      if (existing.request_fingerprint !== fingerprint) return response(res, 409, { error: 'request_id_conflict' })
      return response(res, 200, {
        resultId: String(existing.resulting_resource_ids).split(',')[0], replayed: true,
      })
    }
    const versions = await resultVersions(staff, access)
    const latestRow = versions[0]
    const latest = latestRow ? (latestRow.data ?? latestRow) : null
    const revision = Number(latest?.revision || 0)
    if (revision !== baseRevision) return response(res, 409, { error: 'lab_result_revision_conflict', revision })
    const priorFinal = versions.find((row) => (row.data ?? row).status === 'final')
    if (action === 'draft' && priorFinal && !correctionReason) {
      return response(res, 400, { error: 'correction_reason_required' })
    }
    if (action === 'verify' && (!latest || latest.status !== 'draft')) {
      return response(res, 409, { error: 'lab_draft_required' })
    }
    if (action === 'verify' && priorFinal && !latest.correction_reason) {
      return response(res, 400, { error: 'correction_reason_required' })
    }
    const doctorRow = action === 'verify'
      ? await activeDoctorAssignment(access.task.encounter_id, access.order.ordering_doctor_id) : null
    const doctorAssignment = doctorRow ? (doctorRow.data ?? doctorRow) : null
    const doctorDepartment = doctorAssignment
      ? await validateDepartment(doctorAssignment.department_id, staff.facilityId) : null
    if (action === 'verify' && (!doctorAssignment || doctorAssignment.ended_at
      || doctorAssignment.role !== 'doctor'
      || doctorAssignment.user_id !== access.order.ordering_doctor_id
      || access.encounter.treating_doctor_user_id !== access.order.ordering_doctor_id
      || doctorDepartment?.claim_role !== 'doctor')) {
      return response(res, 409, { error: 'treating_doctor_review_assignment_required' })
    }
    const resultId = `lr_${hash(`${access.orderRow.$id}:${revision + 1}`).slice(0, 24)}`
    const reviewTaskId = `tsk_${hash(`${resultId}:review`).slice(0, 24)}`
    const transaction = await createTransaction()
    try {
      await createRow('lab_results', resultId, {
        facility_id: staff.facilityId, encounter_id: access.task.encounter_id,
        order_id: access.orderRow.$id, task_id: taskId,
        specimen_reference: action === 'draft' ? specimenReference : latest.specimen_reference || '',
        result_text: action === 'draft' ? text : latest.result_text,
        measurements: action === 'draft' ? measurements : latest.measurements || '',
        status: action === 'draft' ? 'draft' : 'final',
        revision: revision + 1,
        entered_by: action === 'draft' ? actorId : latest.entered_by,
        entered_at: action === 'draft' ? now() : latest.entered_at,
        ...(action === 'verify' ? { verified_by: actorId, verified_at: now() } : {}),
        ...(latestRow ? { previous_version_id: latestRow.$id } : {}),
        ...(action === 'draft' && correctionReason
          ? { correction_reason: correctionReason }
          : action === 'verify' && latest.correction_reason
            ? { correction_reason: latest.correction_reason } : {}),
      }, transaction.$id)
      if (action === 'verify') {
        await createRow('tasks', reviewTaskId, {
          facility_id: staff.facilityId, encounter_id: access.task.encounter_id,
          kind: 'result_review', department_id: doctorAssignment.department_id,
          responsible_department_id: doctorAssignment.department_id,
          source_type: 'lab_result', source_id: resultId,
          status: 'queued', version: 1,
        }, transaction.$id)
        await updateRow('orders', access.orderRow.$id, { status: 'result_final' }, transaction.$id)
      }
      await writeReceipt(marker.rowId, actorId, commandName, requestId,
        [resultId, ...(action === 'verify' ? [reviewTaskId] : [])], fingerprint, transaction.$id)
      await audit(actorId, action === 'draft' ? 'lab_result_draft_saved' : 'lab_result_verified',
        'lab_result', resultId, 'success', action === 'draft' ? 'assigned_lab_task' : 'lab_verifier',
        requestId, transaction.$id)
      if (action === 'verify') {
        await audit(actorId, 'result_review_task_created', 'task', reviewTaskId, 'success',
          'final_lab_result', requestId, transaction.$id)
        await bumpSignal(access.order.ordering_doctor_id, transaction.$id)
      }
      await bumpSignal(actorId, transaction.$id)
      await commitTransaction(transaction.$id)
      return response(res, 201, { resultId, revision: revision + 1,
        ...(action === 'verify' ? { reviewTaskId } : {}), replayed: false })
    } catch (cause) {
      await rollbackTransaction(transaction.$id).catch(() => {})
      const saved = await receipt(actorId, commandName, requestId)
      if (saved.existing) {
        const existing = saved.existing.data ?? saved.existing
        return existing.request_fingerprint === fingerprint
          ? response(res, 200, {
            resultId: String(existing.resulting_resource_ids).split(',')[0], replayed: true,
          })
          : response(res, 409, { error: 'request_id_conflict' })
      }
      if (cause.status === 409) return response(res, 409, { error: 'lab_result_revision_conflict' })
      throw cause
    }
  }

  async function notifyDoctor(staff, actorId, transactionId) {
    await notifyQueue(staff.doctorTeamId, actorId, transactionId)
  }

  async function ensureSignal(userId) {
    const rowId = `sig_${hash(userId).slice(0, 24)}`
    let row = await getRow('user_signals', rowId)
    if (!row) {
      try {
        row = await createRow('user_signals', rowId, {
          recipient_user_id: userId,
          revision: 1,
          changed_at: now(),
        }, undefined, [`read("user:${userId}")`])
      } catch (cause) {
        if (cause.status !== 409) throw cause
        row = await getRow('user_signals', rowId)
      }
    }
    return row
  }

  async function bumpSignal(userId, transactionId) {
    const row = await ensureSignal(userId)
    const data = row.data ?? row
    await updateRow('user_signals', row.$id, {
      revision: (Number(data.revision) || 0) + 1,
      changed_at: now(),
    }, transactionId)
  }

  async function bumpPatientSignal(patientId, transactionId) {
    if (!patientId) return
    const links = await listRows('patient_account_links', [
      { method: 'equal', attribute: 'patient_id', values: [patientId] },
      { method: 'equal', attribute: 'status', values: ['active'] },
      { method: 'limit', values: [1] },
    ], transactionId)
    const link = links.rows[0] ? (links.rows[0].data ?? links.rows[0]) : null
    if (link?.user_id) await bumpSignal(link.user_id, transactionId)
  }

  async function audit(actorId, action, resourceType, resourceId, outcome, reasonCode, requestId = '', transactionId) {
    const id = hash(`${actorId}:${action}:${resourceType}:${resourceId}:${Date.now()}:${Math.random()}`).slice(0, 32)
    return createRow('audit_events', id, {
      actor_user_id: actorId,
      action,
      resource_type: resourceType,
      resource_id: String(resourceId).slice(0, 36),
      occurred_at: now(),
      outcome,
      reason_code: String(reasonCode).slice(0, 64),
      ...(requestId ? { request_id: String(requestId).slice(0, 36) } : {}),
    }, transactionId)
  }

  async function receipt(actorId, command, requestId) {
    const rowId = `rcp_${hash(`${actorId}:${command}:${requestId}`).slice(0, 24)}`
    return { rowId, existing: await getRow('command_receipts', rowId) }
  }

  async function writeReceipt(rowId, actorId, command, requestId, resourceIds, fingerprint, transactionId) {
    return createRow('command_receipts', rowId, {
      actor_user_id: actorId,
      command_name: command,
      idempotency_key: requestId,
      request_fingerprint: fingerprint,
      status: 'completed',
      resulting_resource_ids: resourceIds.join(','),
    }, transactionId)
  }
}

function readBody(req) {
  if (!req.body) return {}
  if (req.bodyJson && typeof req.bodyJson === 'object') return req.bodyJson
  if (typeof req.body === 'object') return req.body
  try { return JSON.parse(req.body) } catch { return {} }
}

function hash(value) {
  return createHash('sha256').update(String(value)).digest('hex')
}

function parseStoredJson(value) {
  if (typeof value !== 'string' || !value) return null
  try { return JSON.parse(value) } catch { return null }
}

function hasControlCharacters(value) {
  return [...value].some((character) => {
    const code = character.charCodeAt(0)
    return code < 32 || code === 127
  })
}

function cleanId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(value) ? value : ''
}

function randomId() {
  return `${Date.now().toString(36)}${hash(`${Date.now()}${Math.random()}`).slice(0, 12)}`
}

function taskIdFor(encounterId) {
  return `tsk_${hash(`${encounterId}:triage`).slice(0, 24)}`
}
