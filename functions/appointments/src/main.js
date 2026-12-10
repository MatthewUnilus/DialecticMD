import { createHash } from 'node:crypto'

const response = (res, status, body) => res.json(body, status, { 'cache-control': 'no-store' })
const DATABASE_ID = process.env.DIALECTICMD_DATABASE_ID
const SLOT_MINUTES = 30

export default async ({ req, res, error }) => {
  if (!['GET', 'POST', 'PATCH'].includes(req.method)) {
    return response(res, 405, { error: 'method_not_allowed' })
  }

  const jwt = req.headers['x-appwrite-user-jwt']
  const key = req.headers['x-appwrite-key']
  const endpoint = process.env.APPWRITE_FUNCTION_API_ENDPOINT
  const projectId = process.env.APPWRITE_FUNCTION_PROJECT_ID
  if (!jwt || !key) return response(res, 401, { error: 'authentication_required' })
  if (!endpoint || !projectId || !DATABASE_ID) {
    error('Appointments configuration is incomplete.')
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
  const listRows = (tableId, queries = []) => api('GET', queryPath(tablePath(tableId), queries))
  const getRow = async (tableId, rowId) => {
    try {
      return await api('GET', `${tablePath(tableId)}/${encodeURIComponent(rowId)}`)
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
  const createTransaction = () => api('POST', '/tablesdb/transactions', keyCredential, {})
  const commitTransaction = (id) => api('PATCH', `/tablesdb/transactions/${id}`, keyCredential, { commit: true })
  const rollbackTransaction = (id) => api('PATCH', `/tablesdb/transactions/${id}`, keyCredential, { rollback: true })
  const listTeamMemberships = (teamId, userId) => api('GET', queryPath(
    `/teams/${encodeURIComponent(teamId)}/memberships`,
    [{ method: 'equal', attribute: 'userId', values: [userId] }],
  ))

  const rawPath = req.path || '/'
  const [pathOnly, queryString = ''] = rawPath.split('?')
  const path = pathOnly.replace(/\/$/, '') || '/'
  const params = new URLSearchParams(queryString)
  const body = readBody(req)
  const now = () => new Date().toISOString()

  if (req.method === 'POST' && path === '/worker/tick') {
    if (req.headers['x-appwrite-trigger'] !== 'schedule') {
      return response(res, 403, { error: 'worker_only' })
    }
    return await runWorker()
  }

  const account = await api('GET', '/account', jwtCredential)
  if (account.status === false) return response(res, 403, { error: 'account_inactive' })
  const actorId = account.$id

  try {
    if (path === '/signal' && req.method === 'GET') {
      const signal = await ensureSignal(actorId)
      return response(res, 200, { signalId: signal.$id, revision: (signal.data ?? signal).revision })
    }

    if (path === '/mine' && req.method === 'GET') {
      return await patientSchedule(actorId)
    }

    if (path === '/requests' && req.method === 'POST') {
      return await createRequest(actorId, body)
    }

    const staff = await requireReception(actorId)
    if (!staff) return response(res, 403, { error: 'reception_access_required' })

    if (path === '/options' && req.method === 'GET') {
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
      for (const row of patientRows.rows) await audit(actorId, 'appointment_patient_option_viewed', 'patient', row.$id, 'success', 'reception_options')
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

    if (path === '/schedule' && req.method === 'GET') {
      return await receptionSchedule(staff, params)
    }

    if (path === '/follow-ups' && req.method === 'GET') {
      return await followUpWorklist(staff)
    }

    const followUpScheduleMatch = path.match(/^\/follow-ups\/([A-Za-z0-9._:-]+)\/schedule$/)
    if (followUpScheduleMatch && req.method === 'POST') {
      return await scheduleFollowUp(staff, followUpScheduleMatch[1], body)
    }

    if (path === '/appointments' && req.method === 'POST') {
      return await bookAppointment(staff, body)
    }

    const confirmMatch = path.match(/^\/appointments\/([A-Za-z0-9._-]+)\/confirm$/)
    if (confirmMatch && req.method === 'PATCH') {
      return await confirmRequest(staff, confirmMatch[1], body)
    }

    const rescheduleMatch = path.match(/^\/appointments\/([A-Za-z0-9._-]+)\/reschedule$/)
    if (rescheduleMatch && req.method === 'PATCH') {
      return await rescheduleAppointment(staff, rescheduleMatch[1], body)
    }

    const cancelMatch = path.match(/^\/appointments\/([A-Za-z0-9._-]+)\/cancel$/)
    if (cancelMatch && req.method === 'PATCH') {
      return await cancelAppointment(staff, cancelMatch[1], body)
    }

    return response(res, 404, { error: 'route_not_found' })
  } catch (cause) {
    error(`Appointments request failed (${cause?.type || cause?.status || 'unknown'}): ${cause?.message || ''}`)
    if (cause?.status === 409) return response(res, 409, { error: 'appointment_state_conflict' })
    const status = cause?.status === 401 ? 401 : cause?.status === 403 ? 403 : 503
    return response(res, status, { error: status === 503 ? 'appointments_service_unavailable' : 'appointments_access_denied' })
  }

  async function requireReception(userId) {
    const profiles = await listRows('staff_profiles', [
      { method: 'equal', attribute: 'user_id', values: [userId] },
      { method: 'limit', values: [1] },
    ])
    const profile = profiles.rows[0] ? (profiles.rows[0].data ?? profiles.rows[0]) : null
    if (!profile || !profile.active || profile.provisioning_state !== 'active') return null
    const facility = await getRow('facilities', profile.facility_id)
    if (!facility || !(facility.data ?? facility).active) return null
    const departments = await listRows('departments', [
      { method: 'equal', attribute: 'facility_id', values: [profile.facility_id] },
      { method: 'equal', attribute: 'active', values: [true] },
      { method: 'limit', values: [100] },
    ])
    const rows = departments.rows.map((row) => ({ $id: row.$id, ...(row.data ?? row) }))
    const memberships = await Promise.all(rows.map((department) => listTeamMemberships(department.team_id, userId)))
    const receptionDepartment = rows.find((department, index) =>
      department.claim_role === 'reception'
      && memberships[index].memberships.some((membership) => membership.roles.includes('reception') && membership.confirm !== false))
    if (!receptionDepartment) return null
    return { userId, facilityId: profile.facility_id, departmentId: receptionDepartment.$id }
  }

  async function linkedPatient(userId) {
    const links = await listRows('patient_account_links', [
      { method: 'equal', attribute: 'user_id', values: [userId] },
      { method: 'equal', attribute: 'status', values: ['active'] },
      { method: 'limit', values: [2] },
    ])
    if (links.rows.length !== 1) return ''
    const patientId = (links.rows[0].data ?? links.rows[0]).patient_id
    const patient = await getRow('patients', patientId)
    if (!patient) return ''
    const facility = await getRow('facilities', (patient.data ?? patient).facility_id)
    return facility && (facility.data ?? facility).active ? patientId : ''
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

  async function writeReceipt(rowId, actorId, command, requestId, resourceIds, transactionId, fingerprint) {
    return createRow('command_receipts', rowId, {
      actor_user_id: actorId,
      command_name: command,
      idempotency_key: requestId,
      request_fingerprint: fingerprint || hash(`${command}:${requestId}`),
      status: 'completed',
      resulting_resource_ids: resourceIds.join(','),
    }, transactionId)
  }

  async function validatePatient(patientId, facilityId) {
    const row = await getRow('patients', patientId)
    if (!row) return null
    const patient = row.data ?? row
    return patient.facility_id === facilityId ? patient : null
  }

  async function validateDepartment(departmentId, facilityId) {
    const row = await getRow('departments', departmentId)
    if (!row) return null
    const department = row.data ?? row
    return department.facility_id === facilityId && department.active ? department : null
  }

  async function validateDoctor(doctorId, department, facilityId) {
    if (!doctorId) return true
    if (department.claim_role !== 'doctor') return false
    const profiles = await listRows('staff_profiles', [
      { method: 'equal', attribute: 'user_id', values: [doctorId] },
      { method: 'limit', values: [1] },
    ])
    const profile = profiles.rows[0]?.data ?? profiles.rows[0]
    if (!profile?.active || profile.provisioning_state !== 'active' || profile.facility_id !== facilityId) return false
    const memberships = await listTeamMemberships(department.team_id, doctorId)
    return memberships.memberships.some((membership) => membership.roles.includes('doctor') && membership.confirm !== false)
  }

  async function replayAppointment(staff, marker, fingerprint, includeAppointment = false) {
    const data = marker.existing.data ?? marker.existing
    if (data.request_fingerprint !== fingerprint) return response(res, 409, { error: 'request_id_conflict' })
    const appointmentId = String(data.resulting_resource_ids || '').split(',')[0]
    const row = appointmentId ? await getRow('appointments', appointmentId) : null
    if (!row || (row.data ?? row).facility_id !== staff.facilityId
      || !await validatePatient((row.data ?? row).patient_id, staff.facilityId)) {
      return response(res, 404, { error: 'appointment_not_found' })
    }
    await audit(staff.userId, 'appointment_replayed', 'appointment', row.$id, 'success', 'reception_replay')
    return response(res, 200, includeAppointment
      ? { appointment: await publicAppointment(row), replayed: true }
      : { appointmentId, replayed: true })
  }

  function slotStart(iso) {
    const date = new Date(iso)
    if (Number.isNaN(date.getTime())) return null
    const minutes = date.getUTCMinutes()
    const rounded = new Date(date)
    rounded.setUTCMinutes(minutes - (minutes % SLOT_MINUTES), 0, 0)
    return rounded.toISOString()
  }

  async function appointmentForSlot(departmentId, start) {
    const key = `${departmentId}:${start}`
    const rowId = `apt_${hash(key).slice(0, 24)}`
    return { rowId, row: await getRow('appointments', rowId) }
  }

  async function notifyPatient(patientId, appointmentId, message, transactionId) {
    const links = await listRows('patient_account_links', [
      { method: 'equal', attribute: 'patient_id', values: [patientId] },
      { method: 'equal', attribute: 'status', values: ['active'] },
      { method: 'limit', values: [1] },
    ])
    const userId = links.rows[0] ? (links.rows[0].data ?? links.rows[0]).user_id : ''
    if (!userId) return null
    const notificationId = `ntf_${hash(`${appointmentId}:${message}`).slice(0, 24)}`
    if (await getRow('notifications', notificationId)) return userId
    // V1 delivers confirmations in-app only: no email or SMS provider is used.
    await createRow('notifications', notificationId, {
      recipient_user_id: userId,
      kind: 'appointment_confirmation',
      source_id: appointmentId,
      safe_message: message.slice(0, 512),
      channel: 'in_app',
      status: 'sent_in_app',
      sent_at: now(),
    }, transactionId)
    await bumpSignal(userId, transactionId)
    return userId
  }

  async function receptionSchedule(staff, searchParams) {
    const from = searchParams.get('from') || new Date(Date.now() - 86400000).toISOString()
    const to = searchParams.get('to') || new Date(Date.now() + 30 * 86400000).toISOString()
    if (Number.isNaN(new Date(from).getTime()) || Number.isNaN(new Date(to).getTime())) {
      return response(res, 400, { error: 'date_range_invalid' })
    }
    const requestId = cleanId(searchParams.get('requestId')) || randomId()
    const rows = await listRows('appointments', [
      { method: 'equal', attribute: 'facility_id', values: [staff.facilityId] },
      { method: 'greaterThanEqual', attribute: 'starts_at', values: [from] },
      { method: 'lessThan', attribute: 'starts_at', values: [to] },
      { method: 'orderAsc', attribute: 'starts_at' },
      { method: 'limit', values: [100] },
    ])
    const appointments = []
    for (const row of rows.rows) {
      if (!await validatePatient((row.data ?? row).patient_id, staff.facilityId)) continue
      await audit(staff.userId, 'appointment_viewed', 'appointment', row.$id, 'success', 'reception_schedule', requestId)
      appointments.push(await publicAppointment(row))
    }
    await audit(staff.userId, 'appointment_schedule_viewed', 'appointment_schedule', staff.facilityId, 'success', 'reception_schedule', requestId)
    return response(res, 200, { requestId, appointments })
  }

  async function followUpWorklist(staff) {
    const rows = await listRows('followups', [
      { method: 'equal', attribute: 'facility_id', values: [staff.facilityId] },
      { method: 'equal', attribute: 'status', values: ['requested'] },
      { method: 'orderAsc', attribute: 'created_at' },
      { method: 'limit', values: [100] },
    ])
    const followups = []
    for (const row of rows.rows) {
      const data = row.data ?? row
      const encounter = await getRow('encounters', data.encounter_id)
      const encounterData = encounter ? (encounter.data ?? encounter) : null
      if (!encounterData || encounterData.facility_id !== staff.facilityId) continue
      const patient = await validatePatient(encounterData.patient_id, staff.facilityId)
      if (!patient) continue
      const departmentId = data.department_id || staff.departmentId
      const department = await validateDepartment(departmentId, staff.facilityId)
      if (!department) continue
      await audit(staff.userId, 'followup_work_item_viewed', 'followup', row.$id,
        'success', 'reception_followup_worklist')
      followups.push({
        id: row.$id,
        encounterId: data.encounter_id,
        patientId: encounterData.patient_id,
        patientName: patient.display_name,
        departmentId,
        departmentName: department.name,
        doctorUserId: data.assigned_doctor_id || '',
        requestedBy: data.requested_by || '',
        timingIntent: data.timing_text || '',
        requestedAt: data.created_at || '',
      })
    }
    await audit(staff.userId, 'followup_worklist_viewed', 'followup_worklist', staff.facilityId,
      'success', 'reception_followup_worklist')
    return response(res, 200, { followups })
  }

  async function scheduleFollowUp(staff, followupId, input) {
    const requestId = cleanId(input.requestId)
    const startsAt = cleanDate(input.startsAt)
    if (!requestId || !startsAt) {
      return response(res, 400, { error: 'followup_booking_fields_invalid' })
    }
    const start = slotStart(startsAt)
    if (!start) return response(res, 400, { error: 'start_invalid' })

    const marker = await receipt(staff.userId, 'schedule_followup', requestId)
    const fingerprint = hash(JSON.stringify({ followupId, start }))
    if (marker.existing) {
      return await replayAppointment(staff, marker, fingerprint, true)
    }

    const followupRow = await getRow('followups', followupId)
    if (!followupRow) return response(res, 404, { error: 'followup_not_found' })
    const followup = followupRow.data ?? followupRow
    if (followup.facility_id !== staff.facilityId) {
      return response(res, 404, { error: 'followup_not_found' })
    }
    if (followup.status === 'scheduled' || followup.appointment_id) {
      return response(res, 409, { error: 'followup_already_scheduled' })
    }
    if (followup.status !== 'requested') {
      return response(res, 409, { error: 'followup_not_schedulable' })
    }
    const departmentId = followup.department_id || staff.departmentId
    const department = await validateDepartment(departmentId, staff.facilityId)
    if (!department) return response(res, 409, { error: 'followup_department_unavailable' })
    const encounter = await getRow('encounters', followup.encounter_id)
    const encounterData = encounter ? (encounter.data ?? encounter) : null
    if (!encounterData || encounterData.facility_id !== staff.facilityId || !encounterData.patient_id) {
      return response(res, 409, { error: 'followup_encounter_unavailable' })
    }
    const patient = await validatePatient(encounterData.patient_id, staff.facilityId)
    if (!patient) return response(res, 409, { error: 'followup_patient_unavailable' })
    const slot = await appointmentForSlot(departmentId, start)
    if (slot.row) return response(res, 409, { error: 'appointment_slot_taken' })

    const endsAt = new Date(new Date(start).getTime() + SLOT_MINUTES * 60000).toISOString()
    const transaction = await createTransaction()
    try {
      await createRow('appointments', slot.rowId, {
        facility_id: staff.facilityId,
        patient_id: encounterData.patient_id,
        department_id: departmentId,
        doctor_user_id: followup.assigned_doctor_id || '',
        starts_at: start,
        ends_at: endsAt,
        slot_key: `${departmentId}:${start}`,
        status: 'confirmed',
        confirmation_status: 'confirmed_in_app',
        created_by: staff.userId,
        version: 1,
        source_followup_id: followupId,
      }, transaction.$id)
      await updateRow('followups', followupId, {
        appointment_id: slot.rowId,
        status: 'scheduled',
        updated_at: now(),
      }, transaction.$id)
      await writeReceipt(marker.rowId, staff.userId, 'schedule_followup', requestId,
        [slot.rowId, followupId], transaction.$id, fingerprint)
      await audit(staff.userId, 'followup_scheduled', 'followup', followupId,
        'success', 'reception_booking', requestId, transaction.$id)
      await notifyPatient(encounterData.patient_id, slot.rowId,
        `Your follow-up appointment is confirmed for ${start}.`, transaction.$id)
      await commitTransaction(transaction.$id)
      return response(res, 201, {
        appointment: {
          id: slot.rowId, patientId: encounterData.patient_id, departmentId,
          doctorUserId: followup.assigned_doctor_id || '', startsAt: start, endsAt,
          status: 'confirmed', confirmationStatus: 'confirmed_in_app',
          sourceFollowUpId: followupId, version: 1,
        },
        replayed: false,
      })
    } catch (cause) {
      await rollbackTransaction(transaction.$id).catch(() => {})
      if (cause.status === 409) {
        const current = await getRow('appointments', slot.rowId)
        if (current) return response(res, 409, { error: 'appointment_slot_taken' })
        const latestFollowUp = await getRow('followups', followupId)
        const latest = latestFollowUp ? (latestFollowUp.data ?? latestFollowUp) : null
        if (latest?.status === 'scheduled' && latest.appointment_id) {
          return response(res, 409, { error: 'followup_already_scheduled' })
        }
      }
      throw cause
    }
  }

  async function createRequest(actorId, input) {
    const requestId = cleanId(input.requestId)
    const preferredWindow = cleanText(input.preferredWindow, 256)
    if (!requestId || !preferredWindow) return response(res, 400, { error: 'request_fields_invalid' })
    const patientId = await linkedPatient(actorId)
    if (!patientId) return response(res, 403, { error: 'verified_link_required' })
    const rowId = `apt_${hash(`request:${requestId}`).slice(0, 24)}`
    const existing = await getRow('appointments', rowId)
    if (existing) {
      const data = existing.data ?? existing
      if (data.created_by === actorId && data.patient_id === patientId
        && data.preferred_window === preferredWindow && (data.reason || '') === cleanText(input.reason, 256)) {
        return response(res, 200, { appointment: await publicAppointment(existing), replayed: true })
      }
      return response(res, 409, { error: 'request_id_conflict' })
    }
    const transaction = await createTransaction()
    try {
      const patientRow = await getRow('patients', patientId)
      const facilityId = patientRow ? (patientRow.data ?? patientRow).facility_id : ''
      const _created = await createRow('appointments', rowId, {
        facility_id: facilityId,
        patient_id: patientId,
        department_id: '',
        preferred_window: preferredWindow,
        status: 'requested',
        confirmation_status: 'unconfirmed',
        created_by: actorId,
        version: 1,
        reason: cleanText(input.reason, 256),
      }, transaction.$id)
      await audit(actorId, 'appointment_requested', 'appointment', rowId, 'success', 'patient_request', requestId, transaction.$id)
      await commitTransaction(transaction.$id)
      return response(res, 201, {
        appointment: {
          id: rowId, patientId, preferredWindow, status: 'requested',
          confirmationStatus: 'unconfirmed', version: 1,
        },
        replayed: false,
      })
    } catch (cause) {
      await rollbackTransaction(transaction.$id).catch(() => {})
      throw cause
    }
  }

  async function bookAppointment(staff, input) {
    const requestId = cleanId(input.requestId)
    const patientId = cleanId(input.patientId)
    const departmentId = cleanId(input.departmentId)
    const startsAt = cleanDate(input.startsAt)
    if (!requestId || !patientId || !departmentId || !startsAt) {
      return response(res, 400, { error: 'appointment_fields_invalid' })
    }
    const start = slotStart(startsAt)
    if (!start) return response(res, 400, { error: 'start_invalid' })
    const [patient, department] = await Promise.all([
      validatePatient(patientId, staff.facilityId),
      validateDepartment(departmentId, staff.facilityId),
    ])
    if (!patient || !department) return response(res, 404, { error: 'patient_or_department_not_found' })
    const doctorId = cleanId(input.doctorUserId)
    if ((input.doctorUserId && !doctorId) || !await validateDoctor(doctorId, department, staff.facilityId)) return response(res, 404, { error: 'doctor_not_found' })

    const marker = await receipt(staff.userId, 'book_appointment', requestId)
    const fingerprint = hash(JSON.stringify({ patientId, departmentId, start, doctorId }))
    if (marker.existing) {
      return await replayAppointment(staff, marker, fingerprint)
    }

    const slot = await appointmentForSlot(departmentId, start)
    if (slot.row) {
      return response(res, 409, { error: 'appointment_slot_taken' })
    }

    const endsAt = new Date(new Date(start).getTime() + SLOT_MINUTES * 60000).toISOString()
    const transaction = await createTransaction()
    try {
      const _created = await createRow('appointments', slot.rowId, {
        facility_id: staff.facilityId,
        patient_id: patientId,
        department_id: departmentId,
        doctor_user_id: doctorId,
        starts_at: start,
        ends_at: endsAt,
        slot_key: `${departmentId}:${start}`,
        status: 'confirmed',
        confirmation_status: 'confirmed_in_app',
        created_by: staff.userId,
        version: 1,
      }, transaction.$id)
      await writeReceipt(marker.rowId, staff.userId, 'book_appointment', requestId, [slot.rowId], transaction.$id, fingerprint)
      await audit(staff.userId, 'appointment_booked', 'appointment', slot.rowId, 'success', 'reception_booking', requestId, transaction.$id)
      await notifyPatient(patientId, slot.rowId, `Your appointment is confirmed for ${start}.`, transaction.$id)
      await commitTransaction(transaction.$id)
      return response(res, 201, {
        appointment: {
          id: slot.rowId, patientId, departmentId, startsAt: start, endsAt,
          status: 'confirmed', confirmationStatus: 'confirmed_in_app', version: 1,
        },
        replayed: false,
      })
    } catch (cause) {
      await rollbackTransaction(transaction.$id).catch(() => {})
      if (cause.status === 409) {
        const retry = await receipt(staff.userId, 'book_appointment', requestId)
        if (retry.existing) return await replayAppointment(staff, retry, fingerprint)
        if (await getRow('appointments', slot.rowId)) return response(res, 409, { error: 'appointment_slot_taken' })
      }
      throw cause
    }
  }

  async function confirmRequest(staff, requestId, input) {
    const commandRequestId = cleanId(input.requestId) || `confirm:${requestId}`
    const fingerprint = hash(JSON.stringify({ requestId, startsAt: cleanDate(input.startsAt), departmentId: cleanId(input.departmentId), doctorId: cleanId(input.doctorUserId) }))
    const marker = await receipt(staff.userId, 'confirm_appointment', commandRequestId)
    if (marker.existing) {
      return await replayAppointment(staff, marker, fingerprint)
    }
    const row = await getRow('appointments', requestId)
    if (!row) return response(res, 404, { error: 'appointment_not_found' })
    const current = row.data ?? row
    if (current.facility_id !== staff.facilityId || current.status !== 'requested') {
      return response(res, 409, { error: 'appointment_not_confirmable' })
    }
    const startsAt = cleanDate(input.startsAt)
    const departmentId = cleanId(input.departmentId || current.department_id)
    if (!startsAt || !departmentId) return response(res, 400, { error: 'appointment_fields_invalid' })
    const department = await validateDepartment(departmentId, staff.facilityId)
    if (!department || !await validatePatient(current.patient_id, staff.facilityId)) return response(res, 404, { error: 'patient_or_department_not_found' })
    const doctorId = cleanId(input.doctorUserId)
    if ((input.doctorUserId && !doctorId) || !await validateDoctor(doctorId, department, staff.facilityId)) return response(res, 404, { error: 'doctor_not_found' })
    const start = slotStart(startsAt)
    const slot = await appointmentForSlot(departmentId, start)
    if (slot.row && slot.row.$id !== row.$id) return response(res, 409, { error: 'appointment_slot_taken' })
    const endsAt = new Date(new Date(start).getTime() + SLOT_MINUTES * 60000).toISOString()
    const transaction = await createTransaction()
    try {
      const _confirmed = await createRow('appointments', slot.rowId, {
        facility_id: staff.facilityId,
        patient_id: current.patient_id,
        department_id: departmentId,
        doctor_user_id: doctorId,
        starts_at: start,
        ends_at: endsAt,
        slot_key: `${departmentId}:${start}`,
        status: 'confirmed',
        confirmation_status: 'confirmed_in_app',
        created_by: staff.userId,
        version: Number(current.version || 0) + 1,
        supersedes_id: row.$id,
      }, transaction.$id)
      await updateRow('appointments', row.$id, { status: 'superseded', supersedes_id: slot.rowId }, transaction.$id)
      await writeReceipt(marker.rowId, staff.userId, 'confirm_appointment', commandRequestId, [slot.rowId], transaction.$id, fingerprint)
      await audit(staff.userId, 'appointment_confirmed', 'appointment', slot.rowId, 'success', 'reception_confirmation', commandRequestId, transaction.$id)
      await notifyPatient(current.patient_id, slot.rowId, `Your appointment is confirmed for ${start}.`, transaction.$id)
      await commitTransaction(transaction.$id)
      return response(res, 201, {
        appointment: {
          id: slot.rowId, patientId: current.patient_id, departmentId,
          startsAt: start, endsAt, status: 'confirmed',
          confirmationStatus: 'confirmed_in_app', version: Number(current.version || 0) + 1,
        },
        replayed: false,
      })
    } catch (cause) {
      await rollbackTransaction(transaction.$id).catch(() => {})
      if (cause.status === 409) {
        const retry = await receipt(staff.userId, 'confirm_appointment', commandRequestId)
        if (retry.existing) return await replayAppointment(staff, retry, fingerprint)
      }
      throw cause
    }
  }

  async function rescheduleAppointment(staff, appointmentId, input) {
    const requestId = cleanId(input.requestId) || `reschedule:${appointmentId}`
    const fingerprint = hash(JSON.stringify({ appointmentId, startsAt: cleanDate(input.startsAt), reason: cleanText(input.reason, 256) }))
    const marker = await receipt(staff.userId, 'reschedule_appointment', requestId)
    if (marker.existing) {
      return await replayAppointment(staff, marker, fingerprint)
    }
    const row = await getRow('appointments', appointmentId)
    if (!row) return response(res, 404, { error: 'appointment_not_found' })
    const current = row.data ?? row
    if (current.facility_id !== staff.facilityId || current.status !== 'confirmed') {
      return response(res, 409, { error: 'appointment_not_reschedulable' })
    }
    const startsAt = cleanDate(input.startsAt)
    if (!startsAt) return response(res, 400, { error: 'start_invalid' })
    const department = await validateDepartment(current.department_id, staff.facilityId)
    if (!department || !await validatePatient(current.patient_id, staff.facilityId)
      || !await validateDoctor(current.doctor_user_id, department, staff.facilityId)) return response(res, 404, { error: 'appointment_assignment_unavailable' })
    const start = slotStart(startsAt)
    const slot = await appointmentForSlot(current.department_id, start)
    if (slot.row && slot.row.$id !== appointmentId) return response(res, 409, { error: 'appointment_slot_taken' })
    const endsAt = new Date(new Date(start).getTime() + SLOT_MINUTES * 60000).toISOString()
    const transaction = await createTransaction()
    try {
      const _changed = await createRow('appointments', slot.rowId, {
        facility_id: staff.facilityId,
        patient_id: current.patient_id,
        department_id: current.department_id,
        doctor_user_id: current.doctor_user_id || '',
        starts_at: start,
        ends_at: endsAt,
        slot_key: `${current.department_id}:${start}`,
        status: 'confirmed',
        confirmation_status: 'confirmed_in_app',
        created_by: staff.userId,
        version: Number(current.version || 0) + 1,
        supersedes_id: appointmentId,
        reason: cleanText(input.reason, 256),
      }, transaction.$id)
      await updateRow('appointments', appointmentId, { status: 'rescheduled', supersedes_id: slot.rowId }, transaction.$id)
      await writeReceipt(marker.rowId, staff.userId, 'reschedule_appointment', requestId, [slot.rowId], transaction.$id, fingerprint)
      await audit(staff.userId, 'appointment_rescheduled', 'appointment', slot.rowId, 'success', 'reception_reschedule', requestId, transaction.$id)
      await notifyPatient(current.patient_id, slot.rowId, `Your appointment moved to ${start}.`, transaction.$id)
      await commitTransaction(transaction.$id)
      return response(res, 201, {
        appointment: {
          id: slot.rowId, patientId: current.patient_id, departmentId: current.department_id,
          startsAt: start, endsAt, status: 'confirmed',
          confirmationStatus: 'confirmed_in_app', version: Number(current.version || 0) + 1,
        },
        replayed: false,
      })
    } catch (cause) {
      await rollbackTransaction(transaction.$id).catch(() => {})
      if (cause.status === 409) {
        const retry = await receipt(staff.userId, 'reschedule_appointment', requestId)
        if (retry.existing) return await replayAppointment(staff, retry, fingerprint)
      }
      throw cause
    }
  }

  async function cancelAppointment(staff, appointmentId, input) {
    const requestId = cleanId(input.requestId) || `cancel:${appointmentId}`
    const fingerprint = hash(JSON.stringify({ appointmentId, reason: cleanText(input.reason, 256) }))
    const marker = await receipt(staff.userId, 'cancel_appointment', requestId)
    if (marker.existing) return await replayAppointment(staff, marker, fingerprint)
    const row = await getRow('appointments', appointmentId)
    if (!row) return response(res, 404, { error: 'appointment_not_found' })
    const current = row.data ?? row
    if (current.facility_id !== staff.facilityId || !['confirmed', 'requested'].includes(current.status)) {
      return response(res, 409, { error: 'appointment_not_cancellable' })
    }
    if (!await validatePatient(current.patient_id, staff.facilityId)) return response(res, 404, { error: 'appointment_not_found' })
    const transaction = await createTransaction()
    try {
      await updateRow('appointments', appointmentId, {
        status: 'cancelled',
        reason: cleanText(input.reason, 256),
        version: Number(current.version || 0) + 1,
      }, transaction.$id)
      await writeReceipt(marker.rowId, staff.userId, 'cancel_appointment', requestId, [appointmentId], transaction.$id, fingerprint)
      await audit(staff.userId, 'appointment_cancelled', 'appointment', appointmentId, 'success', 'reception_cancellation', requestId, transaction.$id)
      await commitTransaction(transaction.$id)
      return response(res, 200, { appointmentId, replayed: false })
    } catch (cause) {
      await rollbackTransaction(transaction.$id).catch(() => {})
      if (cause.status === 409) {
        const retry = await receipt(staff.userId, 'cancel_appointment', requestId)
        if (retry.existing) return await replayAppointment(staff, retry, fingerprint)
      }
      throw cause
    }
  }

  async function patientSchedule(actorId) {
    const patientId = await linkedPatient(actorId)
    if (!patientId) return response(res, 403, { error: 'verified_link_required' })
    const [rows, notices] = await Promise.all([
      listRows('appointments', [
        { method: 'equal', attribute: 'patient_id', values: [patientId] },
        { method: 'orderDesc', attribute: 'starts_at' },
        { method: 'limit', values: [100] },
      ]),
      listRows('notifications', [
        { method: 'equal', attribute: 'recipient_user_id', values: [actorId] },
        { method: 'equal', attribute: 'kind', values: ['appointment_confirmation'] },
        { method: 'orderDesc', attribute: 'sent_at' },
        { method: 'limit', values: [20] },
      ]),
    ])
    const appointments = await Promise.all(rows.rows.map((row) => publicAppointment(row)))
    const allowedAppointmentIds = new Set(rows.rows.map((row) => row.$id))
    const notifications = notices.rows.filter((row) => allowedAppointmentIds.has((row.data ?? row).source_id)).map((row) => {
      const data = row.data ?? row
      return {
        id: row.$id,
        message: data.safe_message || '',
        sentAt: data.sent_at || '',
      }
    })
    const requestId = randomId()
    for (const row of rows.rows) await audit(actorId, 'appointment_viewed', 'appointment', row.$id, 'success', 'patient_portal', requestId)
    await audit(actorId, 'appointment_own_viewed', 'appointment_list', patientId, 'success', 'patient_portal', requestId)
    return response(res, 200, { patientId, appointments, notifications })
  }

  async function runWorker() {
    const jobs = await listRows('outbox_jobs', [
      { method: 'equal', attribute: 'status', values: ['pending'] },
      { method: 'limit', values: [50] },
    ])
    let processed = 0
    for (const row of jobs.rows) {
      const job = row.data ?? row
      try {
        await updateRow('outbox_jobs', row.$id, {
          status: 'blocked',
          attempts: Number(job.attempts || 0) + 1,
          last_error_code: 'no_external_provider_configured',
        })
        processed += 1
      } catch (cause) {
        error(`Outbox job ${row.$id} failed: ${cause?.message || cause}`)
      }
    }
    return response(res, 200, { processed })
  }

  async function publicAppointment(row) {
    const data = row.data ?? row
    let patientName = ''
    if (data.patient_id) {
      const patient = await getRow('patients', data.patient_id)
      if (patient) patientName = (patient.data ?? patient).display_name
    }
    return {
      id: row.$id,
      patientId: data.patient_id || '',
      patientName,
      departmentId: data.department_id || '',
      doctorUserId: data.doctor_user_id || '',
      preferredWindow: data.preferred_window || '',
      startsAt: data.starts_at || '',
      endsAt: data.ends_at || '',
      status: data.status || '',
      confirmationStatus: data.confirmation_status || '',
      sourceFollowUpId: data.source_followup_id || '',
      supersedesId: data.supersedes_id || '',
      reason: data.reason || '',
      version: Number(data.version || 0),
    }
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

function randomId() {
  return `${Date.now().toString(36)}${hash(`${Date.now()}${Math.random()}`).slice(0, 12)}`
}

function cleanId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(value) ? value : ''
}

function cleanText(value, maxLength) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, maxLength) : ''
}

function cleanDate(value) {
  if (typeof value !== 'string') return ''
  const date = new Date(value.trim())
  if (Number.isNaN(date.getTime())) return ''
  return date.toISOString()
}
