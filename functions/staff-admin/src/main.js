import { createHash, randomBytes } from 'node:crypto'

const response = (res, status, body) => res.json(body, status, { 'cache-control': 'no-store' })
const CENTRAL_ADMIN_TEAM = 'central-admin'
const DATABASE_ID = process.env.DIALECTICMD_DATABASE_ID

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
    error('Staff administration configuration is incomplete.')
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
  const listRows = async (tableId, queries = []) => api('GET', queryPath(tablePath(tableId), queries))
  const getRow = async (tableId, rowId) => api('GET', `${tablePath(tableId)}/${encodeURIComponent(rowId)}`)
  const createRow = async (tableId, rowId, data) => api('POST', tablePath(tableId), keyCredential, {
    rowId,
    data,
    permissions: [],
  })
  const updateRow = async (tableId, rowId, data) => api('PATCH', `${tablePath(tableId)}/${encodeURIComponent(rowId)}`, keyCredential, { data })
  const listMemberships = async (teamId, userId) => api('GET', queryPath(
    `/teams/${encodeURIComponent(teamId)}/memberships`,
    userId ? [{ method: 'equal', attribute: 'userId', values: [userId] }] : [],
  ))
  const listDepartments = async () => {
    const result = await listRows('departments', [
      { method: 'equal', attribute: 'active', values: [true] },
      { method: 'limit', values: [100] },
    ])
    return result.rows.map((row) => ({ $id: row.$id, ...(row.data ?? row) }))
  }
  const departmentsForUser = async (departments, userId) => {
    const memberships = await Promise.all(departments.map((department) => listMemberships(department.team_id, userId)))
    return departments.filter((department, index) =>
      memberships[index].memberships.some((membership) => membership.roles.includes('department_head') && membership.confirm !== false),
    )
  }
  const currentAccount = await api('GET', '/account', jwtCredential)
  if (currentAccount.status === false) return response(res, 403, { error: 'staff_admin_access_required' })
  const centralMemberships = await listMemberships(CENTRAL_ADMIN_TEAM, currentAccount.$id)
  const isAdmin = centralMemberships.memberships.some((membership) => membership.roles.includes('central_admin') && membership.confirm !== false)
  const [profileRows, departments] = await Promise.all([
    listRows('staff_profiles', [
      { method: 'equal', attribute: 'user_id', values: [currentAccount.$id] },
      { method: 'limit', values: [1] },
    ]),
    listDepartments(),
  ])
  const currentProfile = profileRows.rows[0]?.data ?? profileRows.rows[0]
  const profileFacility = currentProfile?.active && currentProfile.provisioning_state === 'active'
    ? await getRow('facilities', currentProfile.facility_id).catch((cause) => {
      if (cause.status === 404) return null
      throw cause
    }) : null
  const hasActiveProfile = Boolean((profileFacility?.data ?? profileFacility)?.active)
  const facilityDepartments = hasActiveProfile
    ? departments.filter((department) => department.facility_id === currentProfile.facility_id)
    : departments
  const headDepartments = hasActiveProfile ? await departmentsForUser(facilityDepartments, currentAccount.$id) : []
  if (!isAdmin && headDepartments.length === 0) return response(res, 403, { error: 'staff_admin_access_required' })

  const method = req.method
  const path = (req.path || '/').replace(/\/$/, '') || '/'
  const body = readBody(req)

  try {
    if (method === 'GET' && path === '/workspace') {
      const allowedDepartmentIds = isAdmin
        ? null
        : new Set(headDepartments.map((department) => department.$id))
      const requestQueries = isAdmin
        ? [{ method: 'limit', values: [100] }]
        : [
          { method: 'equal', attribute: 'department_id', values: [...allowedDepartmentIds] },
          { method: 'limit', values: [100] },
        ]
      const [requestRows, staffRows] = await Promise.all([
        listRows('access_requests', requestQueries),
        isAdmin ? listRows('staff_profiles', [{ method: 'limit', values: [100] }]) : Promise.resolve({ rows: [] }),
      ])
      const visibleDepartments = isAdmin ? departments : headDepartments
      const requests = requestRows.rows.map((row) => ({ id: row.$id, ...(row.data ?? row) }))
      const staff = await Promise.all(staffRows.rows.map(async (row) => {
        const profile = row.data ?? row
        const memberships = await Promise.all(departments.map((department) => listMemberships(department.team_id, profile.user_id)))
        const assignments = departments.flatMap((department, index) =>
          memberships[index].memberships.flatMap((membership) => membership.roles
            .filter((role) => role === department.claim_role || role === 'department_head')
            .map((role) => ({ departmentId: department.$id, department: department.name, role }))),
        )
        const user = await api('GET', `/users/${encodeURIComponent(profile.user_id)}`).catch(() => null)
        return {
          userId: profile.user_id,
          displayName: profile.display_name,
          email: user?.email ?? '',
          active: Boolean(profile.active && profile.provisioning_state === 'active'),
          assignments,
        }
      }))
      return response(res, 200, {
        isAdmin,
        departments: visibleDepartments.map((department) => ({
          id: department.$id,
          name: department.name,
          role: department.claim_role,
        })),
        requests,
        staff,
      })
    }

    if (method === 'POST' && path === '/requests') {
      if (!hasActiveProfile || headDepartments.length === 0) return response(res, 403, { error: 'department_head_access_required' })
      const department = headDepartments.find((item) => item.$id === body.departmentId)
      if (!department || body.role !== department.claim_role) return response(res, 403, { error: 'requested_role_not_allowed' })
      const subjectName = cleanText(body.subjectName, 128)
      const subjectEmail = cleanEmail(body.subjectEmail)
      const reason = cleanText(body.reason, 256)
      const requestId = cleanId(body.requestId)
      if (!subjectName || !subjectEmail || !reason || !requestId) return response(res, 400, { error: 'request_fields_invalid' })

      const duplicates = await listRows('access_requests', [
        { method: 'equal', attribute: 'subject_email', values: [subjectEmail] },
        { method: 'equal', attribute: 'department_id', values: [department.$id] },
        { method: 'equal', attribute: 'status', values: ['pending'] },
        { method: 'limit', values: [1] },
      ])
      if (duplicates.rows.length > 0) return response(res, 409, { error: 'matching_request_already_pending' })

      const data = {
        requester_user_id: currentAccount.$id,
        subject_email: subjectEmail,
        subject_name: subjectName,
        department_id: department.$id,
        requested_role: department.claim_role,
        reason,
        head_confirmed_by: currentAccount.$id,
        status: 'pending',
        provisioning_state: 'not_started',
      }
      try {
        await createRow('access_requests', requestId, data)
      } catch (cause) {
        if (cause.status !== 409) throw cause
        const existing = await getRow('access_requests', requestId)
        const existingData = existing.data ?? existing
        if (existingData.requester_user_id !== currentAccount.$id || existingData.subject_email !== subjectEmail) {
          return response(res, 409, { error: 'request_id_conflict' })
        }
        return response(res, 200, { request: { id: existing.$id, ...existingData }, replayed: true })
      }
      await audit(currentAccount.$id, 'access_request_submitted', 'access_request', requestId, 'success', 'department_head_confirmed')
      return response(res, 201, { request: { id: requestId, ...data }, replayed: false })
    }

    const decisionMatch = path.match(/^\/requests\/([A-Za-z0-9._-]+)\/decision$/)
    if (method === 'POST' && decisionMatch) {
      if (!isAdmin) return response(res, 403, { error: 'central_admin_required' })
      return await withDecisionLock(decisionMatch[1], currentAccount.$id, () =>
        decideRequest(decisionMatch[1], body.decision, body.idempotencyKey, currentAccount.$id))
    }

    const statusMatch = path.match(/^\/staff\/([A-Za-z0-9._-]+)\/status$/)
    if (method === 'PATCH' && statusMatch) {
      if (!isAdmin) return response(res, 403, { error: 'central_admin_required' })
      return await setStaffStatus(statusMatch[1], body.active, currentAccount.$id)
    }

    const passwordMatch = path.match(/^\/staff\/([A-Za-z0-9._-]+)\/password$/)
    if (method === 'PATCH' && passwordMatch) {
      if (!isAdmin) return response(res, 403, { error: 'central_admin_required' })
      return await resetStaffPassword(passwordMatch[1], body.newPassword, body.requestId, currentAccount.$id)
    }

    const roleMatch = path.match(/^\/staff\/([A-Za-z0-9._-]+)\/role$/)
    if (method === 'PATCH' && roleMatch) {
      if (!isAdmin) return response(res, 403, { error: 'central_admin_required' })
      return await changeStaffRole(roleMatch[1], body.departmentId, body.role, currentAccount.$id)
    }

    return response(res, 404, { error: 'route_not_found' })
  } catch (cause) {
    error(`Staff administration failed (${cause?.type || cause?.status || 'unknown'}).`)
    const status = cause?.status === 401 ? 401 : cause?.status === 403 ? 403 : 503
    return response(res, status, { error: status === 503 ? 'staff_admin_service_unavailable' : 'staff_admin_access_denied' })
  }

  async function withDecisionLock(requestId, actorId, operation) {
    const lockId = `decisionlock_${hash(requestId).slice(0, 22)}`
    try {
      await createRow('command_receipts', lockId, {
        actor_user_id: actorId, command_name: 'staff_decision_lock',
        idempotency_key: lockId, request_fingerprint: hash(requestId),
        status: 'started', resulting_resource_ids: '',
      })
    } catch (cause) {
      if (cause.status === 409) return response(res, 409, { error: 'request_state_changed' })
      throw cause
    }
    let result
    try {
      result = await operation()
    } catch (cause) {
      error('Staff decision lock retained; reconciliation required.')
      throw cause
    }
    await api('DELETE', `${tablePath('command_receipts')}/${lockId}`).catch(() => {
      error('Staff decision lock release failed; reconciliation required.')
    })
    return result
  }

  async function decideRequest(requestId, decision, idempotencyKey, actorId) {
    if (!['approve', 'reject'].includes(decision)) return response(res, 400, { error: 'decision_invalid' })
    const requestRow = await getRow('access_requests', requestId)
    const requestData = requestRow.data ?? requestRow
    if (!['pending', 'provisioning_failed'].includes(requestData.status)) {
      if (requestData.status === 'active' && decision === 'approve') return response(res, 200, { request: { id: requestId, ...requestData }, replayed: true })
      if (requestData.status === 'rejected' && decision === 'reject') return response(res, 200, { request: { id: requestId, ...requestData }, replayed: true })
      return response(res, 409, { error: 'request_state_changed' })
    }
    const commandKey = cleanId(idempotencyKey) || requestId
    const fingerprint = hash(JSON.stringify({ requestId, decision, subjectEmail: requestData.subject_email }))
    const receipt = await prepareReceipt(actorId, `staff_request_${decision}`, commandKey, fingerprint)
    if (receipt.status === 'completed') return response(res, 200, { request: { id: requestId, ...requestData }, replayed: true })

    if (decision === 'reject') {
      await audit(actorId, 'access_request_rejection_started', 'access_request', requestId, 'success', 'admin_decision', requestId)
      const updated = await updateRow('access_requests', requestId, {
        status: 'rejected',
        provisioning_state: 'not_started',
        decided_by: actorId,
        decided_at: new Date().toISOString(),
      })
      await audit(actorId, 'access_request_rejected', 'access_request', requestId, 'success', 'admin_rejected')
      await finishReceipt(receipt.id, 'completed', { requestId })
      return response(res, 200, { request: { id: updated.$id, ...(updated.data ?? updated) } })
    }

    await audit(actorId, 'staff_provisioning_started', 'access_request', requestId, 'success', 'admin_decision', requestId)
    await updateRow('access_requests', requestId, { status: 'provisioning', provisioning_state: 'in_progress', last_error_code: '' })
    try {
      const departmentsNow = await listDepartments()
      const department = departmentsNow.find((item) => item.$id === requestData.department_id)
      if (!department || !department.active || requestData.requested_role !== department.claim_role) throw taggedError('department_inactive')
      const facility = await getRow('facilities', department.facility_id)
      if (!(facility.data ?? facility).active) throw taggedError('facility_inactive')
      const user = await findOrCreateUser(requestId, requestData)
      await updateRow('access_requests', requestId, { subject_user_id: user.$id })
      await upsertMembership(requestId, department.team_id, user.$id, [requestData.requested_role])
      await upsertStaffProfile(user.$id, requestData.subject_name, department.facility_id)
      const updated = await updateRow('access_requests', requestId, {
        subject_user_id: user.$id,
        status: 'active',
        provisioning_state: 'active',
        decided_by: actorId,
        decided_at: new Date().toISOString(),
        last_error_code: '',
      })
      await audit(actorId, 'staff_provisioned', 'staff_profile', user.$id, 'success', 'approved_access_request', requestId)
      await finishReceipt(receipt.id, 'completed', { requestId, userId: user.$id })
      return response(res, 200, { request: { id: updated.$id, ...(updated.data ?? updated) }, userId: user.$id })
    } catch (cause) {
      const safeCode = cause?.type || 'provisioning_failed'
      const updated = await updateRow('access_requests', requestId, {
        status: 'provisioning_failed',
        provisioning_state: 'needs_reconciliation',
        last_error_code: safeCode.slice(0, 64),
        decided_by: actorId,
        decided_at: new Date().toISOString(),
      })
      await finishReceipt(receipt.id, 'failed', { requestId }, safeCode)
      await audit(actorId, 'staff_provisioning_failed', 'access_request', requestId, 'failed', safeCode, requestId)
      return response(res, 503, { error: 'provisioning_failed_retry_available', request: { id: updated.$id, ...(updated.data ?? updated) } })
    }
  }

  async function setStaffStatus(userId, active, actorId) {
    if (typeof active !== 'boolean') return response(res, 400, { error: 'active_must_be_boolean' })
    if (userId === actorId) return response(res, 409, { error: 'cannot_deactivate_current_admin' })
    const profiles = await listRows('staff_profiles', [
      { method: 'equal', attribute: 'user_id', values: [userId] },
      { method: 'limit', values: [1] },
    ])
    const profileRow = profiles.rows[0]
    if (!profileRow) return response(res, 404, { error: 'staff_profile_not_found' })
    const profile = profileRow.data ?? profileRow
    const adminMemberships = await listMemberships(CENTRAL_ADMIN_TEAM, userId)
    if (adminMemberships.memberships.some((membership) => membership.roles.includes('central_admin'))) {
      return response(res, 409, { error: 'central_admin_requires_separate_recovery' })
    }
    const nextState = active ? 'active' : 'inactive'
    await audit(actorId, 'staff_status_change_started', 'staff_profile', userId, 'success', `admin_${nextState}`)
    const updated = await updateRow('staff_profiles', profileRow.$id, { active, provisioning_state: nextState })
    await audit(actorId, active ? 'staff_reactivated' : 'staff_deactivated', 'staff_profile', userId, 'success', `admin_${nextState}`)
    return response(res, 200, { staff: { userId, active, displayName: profile.display_name }, updatedAt: updated.$updatedAt })
  }

  async function resetStaffPassword(userId, newPassword, requestIdValue, actorId) {
    const requestId = cleanId(requestIdValue) || randomBytes(16).toString('hex')
    if (typeof newPassword !== 'string' || newPassword.length < 8) {
      return response(res, 400, { error: 'password_too_short' })
    }
    if (newPassword.length > 256) return response(res, 400, { error: 'password_too_long' })
    if (userId === actorId) return response(res, 409, { error: 'cannot_reset_current_admin_password' })

    const profiles = await listRows('staff_profiles', [
      { method: 'equal', attribute: 'user_id', values: [userId] },
      { method: 'limit', values: [1] },
    ])
    const profileRow = profiles.rows[0]
    if (!profileRow) return response(res, 404, { error: 'staff_profile_not_found' })
    const profile = profileRow.data ?? profileRow

    const adminMemberships = await listMemberships(CENTRAL_ADMIN_TEAM, userId)
    if (adminMemberships.memberships.some((membership) => membership.roles.includes('central_admin'))) {
      return response(res, 409, { error: 'central_admin_requires_separate_recovery' })
    }

    await audit(
      actorId,
      'staff_password_reset_started',
      'staff_profile',
      userId,
      'success',
      'admin_password_reset',
      requestId,
    )

    try {
      // The password is sent only to Appwrite's server Users API. It is never
      // stored in a table, receipt, audit event, response, or log.
      await api('PUT', `/users/${encodeURIComponent(userId)}/password`, keyCredential, {
        password: newPassword,
      })
    } catch (cause) {
      await audit(
        actorId,
        'staff_password_reset_failed',
        'staff_profile',
        userId,
        'failure',
        'password_reset_failed',
        requestId,
      ).catch(() => {})
      if (cause.status === 400) return response(res, 400, { error: 'password_policy_rejected' })
      if (cause.status === 404) return response(res, 404, { error: 'staff_user_not_found' })
      throw cause
    }

    try {
      await api('DELETE', `/users/${encodeURIComponent(userId)}/sessions`, keyCredential)
    } catch {
      await audit(
        actorId,
        'staff_password_reset_sessions_not_revoked',
        'staff_profile',
        userId,
        'failure',
        'sessions_not_revoked',
        requestId,
      ).catch(() => {})
      return response(res, 502, {
        error: 'password_reset_sessions_not_revoked',
        userId,
        displayName: profile.display_name,
      })
    }

    await audit(
      actorId,
      'staff_password_reset',
      'staff_profile',
      userId,
      'success',
      'admin_password_reset',
      requestId,
    )
    return response(res, 200, {
      userId,
      displayName: profile.display_name,
      passwordReset: true,
      sessionsRevoked: true,
    })
  }

  async function changeStaffRole(userId, departmentId, role, actorId) {
    const department = departments.find((item) => item.$id === departmentId)
    if (!department || !department.active || ![department.claim_role, 'department_head'].includes(role)) {
      return response(res, 400, { error: 'role_assignment_invalid' })
    }
    const profiles = await listRows('staff_profiles', [
      { method: 'equal', attribute: 'user_id', values: [userId] },
      { method: 'limit', values: [1] },
    ])
    if (!profiles.rows[0]) return response(res, 404, { error: 'staff_profile_not_found' })
    const profile = profiles.rows[0].data ?? profiles.rows[0]
    if (profile.facility_id !== department.facility_id) return response(res, 403, { error: 'staff_facility_mismatch' })
    const facility = await getRow('facilities', department.facility_id)
    if (!(facility.data ?? facility).active) return response(res, 403, { error: 'staff_facility_inactive' })
    await audit(actorId, 'staff_role_change_started', 'staff_profile', userId, 'success', `role_${role}`)
    await upsertMembership(`change-${hash(`${userId}:${departmentId}`).slice(0, 16)}`, department.team_id, userId, [role])
    await audit(actorId, 'staff_role_changed', 'staff_profile', userId, 'success', `role_${role}`)
    return response(res, 200, { userId, departmentId, role })
  }

  async function findOrCreateUser(requestId, requestData) {
    const matches = await api('GET', queryPath('/users', [
      { method: 'equal', attribute: 'email', values: [requestData.subject_email] },
      { method: 'limit', values: [2] },
    ]))
    const existing = matches.users.find((user) => user.email.toLowerCase() === requestData.subject_email.toLowerCase())
    if (existing) {
      const profiles = await listRows('staff_profiles', [
        { method: 'equal', attribute: 'user_id', values: [existing.$id] },
        { method: 'limit', values: [1] },
      ])
      if (profiles.rows.length > 0 && existing.$id !== requestData.subject_user_id) throw taggedError('account_already_has_staff_profile')
      return existing
    }
    const userId = `staff_${hash(requestId).slice(0, 24)}`
    try {
      return await api('POST', '/users', keyCredential, {
        userId,
        email: requestData.subject_email,
        name: requestData.subject_name,
        password: randomBytes(32).toString('base64url'),
      })
    } catch (cause) {
      if (cause.status !== 409) throw cause
      const user = await api('GET', `/users/${encodeURIComponent(userId)}`)
      if (user.email.toLowerCase() !== requestData.subject_email.toLowerCase()) throw taggedError('account_id_conflict')
      return user
    }
  }

  async function upsertMembership(requestId, teamId, userId, roles) {
    const memberships = await listMemberships(teamId, userId)
    if (memberships.memberships[0]) {
      const membership = memberships.memberships[0]
      if (JSON.stringify([...membership.roles].sort()) === JSON.stringify([...roles].sort())) return membership
      return api('PATCH', `/teams/${encodeURIComponent(teamId)}/memberships/${encodeURIComponent(membership.$id)}`, keyCredential, { roles })
    }
    const membershipId = `m_${hash(`${teamId}:${requestId}:${userId}`).slice(0, 32)}`
    try {
      return await api('POST', `/teams/${encodeURIComponent(teamId)}/memberships`, keyCredential, {
        membershipId,
        userId,
        roles,
      })
    } catch (cause) {
      if (cause.status !== 409) throw cause
      const current = await api('GET', `/teams/${encodeURIComponent(teamId)}/memberships/${encodeURIComponent(membershipId)}`)
      if (current.userId !== userId) throw taggedError('membership_id_conflict')
      return current
    }
  }

  async function upsertStaffProfile(userId, displayName, facilityId) {
    const profiles = await listRows('staff_profiles', [
      { method: 'equal', attribute: 'user_id', values: [userId] },
      { method: 'limit', values: [1] },
    ])
    const profile = profiles.rows[0]
    const data = { facility_id: facilityId, user_id: userId, display_name: displayName, active: true, provisioning_state: 'active' }
    if (profile) return updateRow('staff_profiles', profile.$id, data)
    const rowId = `profile_${hash(userId).slice(0, 24)}`
    try {
      return await createRow('staff_profiles', rowId, data)
    } catch (cause) {
      if (cause.status !== 409) throw cause
      const retry = await listRows('staff_profiles', [
        { method: 'equal', attribute: 'user_id', values: [userId] },
        { method: 'limit', values: [1] },
      ])
      if (!retry.rows[0]) throw cause
      return updateRow('staff_profiles', retry.rows[0].$id, data)
    }
  }

  async function prepareReceipt(actorId, commandName, keyValue, fingerprint) {
    const id = `receipt_${hash(`${actorId}:${commandName}:${keyValue}`).slice(0, 24)}`
    try {
      const row = await getRow('command_receipts', id)
      const data = row.data ?? row
      if (data.request_fingerprint !== fingerprint) throw taggedError('idempotency_key_conflict')
      if (data.status === 'failed') return { id, status: 'started' }
      return { id, status: data.status }
    } catch (cause) {
      if (cause.status !== 404) throw cause
      await createRow('command_receipts', id, {
        actor_user_id: actorId,
        command_name: commandName,
        idempotency_key: keyValue,
        request_fingerprint: fingerprint,
        status: 'started',
        resulting_resource_ids: '',
      })
      return { id, status: 'started' }
    }
  }

  async function finishReceipt(id, status, resourceIds, errorCode = '') {
    return updateRow('command_receipts', id, {
      status: status === 'completed' ? 'completed' : 'failed',
      resulting_resource_ids: JSON.stringify(resourceIds),
      error_code: errorCode,
    })
  }

  async function audit(actorId, action, resourceType, resourceId, outcome, reasonCode, requestId = '') {
    const id = hash(`${actorId}:${action}:${resourceType}:${resourceId}:${outcome}:${Date.now()}`).slice(0, 32)
    return createRow('audit_events', id, {
      actor_user_id: actorId,
      action,
      resource_type: resourceType,
      resource_id: String(resourceId).slice(0, 36),
      occurred_at: new Date().toISOString(),
      outcome,
      reason_code: String(reasonCode).slice(0, 64),
      ...(requestId ? { request_id: String(requestId).slice(0, 36) } : {}),
    })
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

function cleanId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/.test(value) ? value : ''
}

function cleanText(value, maxLength) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, maxLength) : ''
}

function cleanEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : ''
}

function taggedError(type) {
  const failure = new Error(type)
  failure.type = type
  return failure
}
