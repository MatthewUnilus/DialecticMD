import { createHash, randomUUID } from 'node:crypto'

const response = (res, status, body) => res.json(body, status, { 'cache-control': 'no-store' })
const DATABASE_ID = process.env.DIALECTICMD_DATABASE_ID
const MAX_RESULTS = 10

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
    error('Reception configuration is incomplete.')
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
  const createRow = async (tableId, rowId, data, transactionId, permissions = []) => {
    return api('POST', tablePath(tableId), keyCredential, {
      rowId, data, permissions,
      ...(transactionId ? { transactionId } : {}),
    })
  }
  const updateRow = async (tableId, rowId, data, transactionId) => {
    return api('PATCH', `${tablePath(tableId)}/${encodeURIComponent(rowId)}`, keyCredential, {
      data,
      ...(transactionId ? { transactionId } : {}),
    })
  }
  const listTeamMemberships = async (teamId, userId) => api('GET', queryPath(
    `/teams/${encodeURIComponent(teamId)}/memberships`,
    [{ method: 'equal', attribute: 'userId', values: [userId] }],
  ))
  const createTransaction = () => api('POST', '/tablesdb/transactions', keyCredential, {})
  const commitTransaction = (id) => api('PATCH', `/tablesdb/transactions/${id}`, keyCredential, { commit: true })
  const rollbackTransaction = (id) => api('PATCH', `/tablesdb/transactions/${id}`, keyCredential, { rollback: true })

  async function ensureSignal(userId) {
    const rowId = `sig_${hash(userId).slice(0, 24)}`
    let row = await getRow('user_signals', rowId).catch((cause) => {
      if (cause.status === 404) return null
      throw cause
    })
    if (!row) {
      try {
        row = await createRow('user_signals', rowId, {
          recipient_user_id: userId,
          revision: 1,
          changed_at: new Date().toISOString(),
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
      changed_at: new Date().toISOString(),
    }, transactionId)
  }

  const account = await api('GET', '/account', jwtCredential)
  if (account.status === false) return response(res, 403, { error: 'staff_access_inactive' })
  const profiles = await listRows('staff_profiles', [
    { method: 'equal', attribute: 'user_id', values: [account.$id] },
    { method: 'limit', values: [1] },
  ])
  const profile = profiles.rows[0]?.data ?? profiles.rows[0]
  if (!profile || !profile.active || profile.provisioning_state !== 'active') {
    return response(res, 403, { error: 'staff_access_not_assigned' })
  }
  const facility = await getRow('facilities', profile.facility_id)
  const facilityData = facility.data ?? facility
  if (!facilityData.active) return response(res, 403, { error: 'staff_access_inactive' })
  const departments = await listRows('departments', [
    { method: 'equal', attribute: 'facility_id', values: [profile.facility_id] },
    { method: 'equal', attribute: 'active', values: [true] },
    { method: 'limit', values: [100] },
  ])
  const departmentRows = departments.rows.map((row) => ({ $id: row.$id, ...(row.data ?? row) }))
  const memberships = await Promise.all(departmentRows.map((department) => listTeamMemberships(department.team_id, account.$id)))
  const hasReception = departmentRows.some((department, index) =>
    department.claim_role === 'reception'
      && memberships[index].memberships.some((membership) => membership.roles.includes('reception') && membership.confirm !== false),
  )
  if (!hasReception) return response(res, 403, { error: 'reception_access_required' })

  const method = req.method
  const rawPath = req.path || '/'
  const [pathOnly, queryString = ''] = rawPath.split('?')
  const path = pathOnly.replace(/\/$/, '') || '/'
  const params = new URLSearchParams(queryString)
  const body = readBody(req)

  try {
    if (method === 'GET' && path === '/patients') {
      return await searchPatients(account.$id, profile.facility_id, params, req.query)
    }

    const detailMatch = path.match(/^\/patients\/([A-Za-z0-9._-]+)$/)
    if (method === 'GET' && detailMatch) {
      return await getPatient(account.$id, profile.facility_id, detailMatch[1], params.get('requestId'))
    }

    if (method === 'POST' && path === '/patients') {
      return await registerPatient(account.$id, profile.facility_id, body)
    }

    if (method === 'GET' && path === '/account-links') {
      return await listAccountLinks(account.$id, profile.facility_id)
    }

    const linkMatch = path.match(/^\/patients\/([A-Za-z0-9._-]+)\/link$/)
    if (method === 'POST' && linkMatch) {
      return await linkAccount(account.$id, profile.facility_id, linkMatch[1], body)
    }

    const revokeMatch = path.match(/^\/links\/([A-Za-z0-9._-]+)\/revoke$/)
    if (method === 'PATCH' && revokeMatch) {
      return await revokeLink(account.$id, profile.facility_id, revokeMatch[1], body)
    }

    return response(res, 404, { error: 'route_not_found' })
  } catch (cause) {
    error(`Reception request failed (${cause?.type || cause?.status || 'unknown'}): ${cause?.message || ''}`)
    const status = cause?.status === 401 ? 401 : cause?.status === 403 ? 403 : 503
    return response(res, status, { error: status === 503 ? 'reception_service_unavailable' : 'reception_access_denied' })
  }

  async function searchPatients(actorId, facilityId, searchParams, queryObject) {
    const nameTerm = normalizeName(searchParams.get('q') ?? queryObject?.q ?? '')
    const phoneTerm = normalizePhone(searchParams.get('phone') ?? queryObject?.phone ?? '')
    if ((!nameTerm || nameTerm.length < 2) && (!phoneTerm || phoneTerm.length < 3)) {
      return response(res, 400, { error: 'search_term_too_short' })
    }
    const requestId = cleanId(searchParams.get('requestId')) || randomUUID()
    const found = new Map()
    if (nameTerm.length >= 2) {
      const rows = await listRows('patients', [
        { method: 'equal', attribute: 'facility_id', values: [facilityId] },
        { method: 'startsWith', attribute: 'name_search', values: [nameTerm] },
        { method: 'limit', values: [MAX_RESULTS] },
      ])
      for (const row of rows.rows) found.set(row.$id, row)
    }
    if (phoneTerm.length >= 3) {
      const rows = await listRows('patients', [
        { method: 'equal', attribute: 'facility_id', values: [facilityId] },
        { method: 'startsWith', attribute: 'phone_search', values: [phoneTerm] },
        { method: 'limit', values: [MAX_RESULTS] },
      ])
      for (const row of rows.rows) found.set(row.$id, row)
    }
    const results = [...found.values()].slice(0, MAX_RESULTS)
    if (results.length === 0) {
      await audit(actorId, 'patient_search_viewed', 'patient_search', 'no_matches', 'success', 'reception_search', requestId)
    } else {
      for (const row of results) {
        await audit(actorId, 'patient_search_viewed', 'patient', row.$id, 'success', 'reception_search', requestId)
      }
    }
    return response(res, 200, { requestId, results: results.map(publicPatient) })
  }

  async function getPatient(actorId, facilityId, patientId, requestIdValue) {
    const row = await getRow('patients', patientId).catch((cause) => {
      if (cause.status === 404) return null
      throw cause
    })
    if (!row) return response(res, 404, { error: 'patient_not_found' })
    const patient = row.data ?? row
    if (patient.facility_id !== facilityId) return response(res, 404, { error: 'patient_not_found' })
    const requestId = cleanId(requestIdValue) || randomUUID()
    await audit(actorId, 'patient_viewed', 'patient', row.$id, 'success', 'reception_detail', requestId)
    return response(res, 200, { patient: publicPatient(row) })
  }

  async function registerPatient(actorId, facilityId, input) {    const displayName = cleanText(input.displayName, 128)
    const phone = cleanPhone(input.phone)
    const dateOfBirth = cleanDate(input.dateOfBirth)
    const demographicDetails = cleanText(input.demographicDetails, 1024)
    const requestId = cleanId(input.requestId)
    if (!displayName || displayName.length < 2 || !phone || !requestId) {
      return response(res, 400, { error: 'patient_fields_invalid' })
    }
    if (input.dateOfBirth && !dateOfBirth) return response(res, 400, { error: 'date_of_birth_invalid' })

    const rowId = `pat_${hash(requestId).slice(0, 24)}`
    const existing = await getRow('patients', rowId).catch((cause) => {
      if (cause.status === 404) return null
      throw cause
    })
    if (existing) {
      const data = existing.data ?? existing
      if (data.created_by === actorId && data.facility_id === facilityId && data.display_name === displayName && data.phone === phone
        && (data.date_of_birth || '') === (dateOfBirth || '') && (data.demographic_details || '') === (demographicDetails || '')) {
        return response(res, 200, { patient: publicPatient(existing), replayed: true })
      }
      return response(res, 409, { error: 'request_id_conflict' })
    }

    const data = {
      facility_id: facilityId,
      display_name: displayName,
      name_search: normalizeName(displayName),
      phone,
      phone_search: normalizePhone(phone),
      ...(dateOfBirth ? { date_of_birth: dateOfBirth } : {}),
      ...(demographicDetails ? { demographic_details: demographicDetails } : {}),
      created_by: actorId,
      version: 1,
    }
    const transaction = await createTransaction()
    try {
      const created = await createRow('patients', rowId, data, transaction.$id)
      await audit(actorId, 'patient_registered', 'patient', rowId, 'success', 'reception_registration', requestId, transaction.$id)
      await commitTransaction(transaction.$id)
      return response(res, 201, { patient: publicPatient(created), replayed: false })
    } catch (cause) {
      await rollbackTransaction(transaction.$id).catch(() => {})
      throw cause
    }
  }

  async function listAccountLinks(actorId, facilityId) {
    const requestId = randomUUID()
    const rows = await listRows('patient_account_links', [
      { method: 'equal', attribute: 'status', values: ['active'] },
      { method: 'orderDesc', attribute: 'verified_at' },
      { method: 'limit', values: [100] },
    ])
    const links = []
    for (const row of rows.rows) {
      const link = row.data ?? row
      const patient = await getRow('patients', link.patient_id).catch((cause) => {
        if (cause.status === 404) return null
        throw cause
      })
      if (!patient || (patient.data ?? patient).facility_id !== facilityId) continue
      const user = await api('GET', `/users/${encodeURIComponent(link.user_id)}`).catch(() => null)
      await audit(actorId, 'patient_account_link_viewed', 'patient_account_link', row.$id, 'success', 'reception_links', requestId)
      links.push({
        id: row.$id,
        patientId: link.patient_id,
        patientName: patient ? (patient.data ?? patient).display_name : '',
        userId: link.user_id,
        email: user?.email ?? '',
        verifiedAt: link.verified_at,
      })
    }
    return response(res, 200, { links })
  }

  async function linkAccount(actorId, facilityId, patientId, input) {
    const email = cleanEmail(input.email)
    if (!email) return response(res, 400, { error: 'email_invalid' })
    const patientRow = await getRow('patients', patientId).catch((cause) => {
      if (cause.status === 404) return null
      throw cause
    })
    if (!patientRow) return response(res, 404, { error: 'patient_not_found' })
    const patient = patientRow.data ?? patientRow
    if (patient.facility_id !== facilityId) return response(res, 404, { error: 'patient_not_found' })

    const users = await api('GET', queryPath('/users', [
      { method: 'equal', attribute: 'email', values: [email] },
      { method: 'limit', values: [2] },
    ]))
    const matched = users.users.filter((user) => user.email.toLowerCase() === email)
    if (matched.length !== 1) return response(res, 404, { error: 'account_not_found' })
    const user = matched[0]
    if (user.status === false) return response(res, 403, { error: 'account_inactive' })

    // Serialize all account-link mutations for this user with a private,
    // deterministic receipt row. A crashed owner leaves a fail-closed lock.
    return withLinkLock(actorId, user.$id, async () => {

    const activeLinks = await listRows('patient_account_links', [
      { method: 'equal', attribute: 'user_id', values: [user.$id] },
      { method: 'equal', attribute: 'status', values: ['active'] },
      { method: 'limit', values: [2] },
    ])
    if (activeLinks.rows.length > 1) return response(res, 409, { error: 'ambiguous_account_links' })
    const existing = activeLinks.rows[0] ? (activeLinks.rows[0].data ?? activeLinks.rows[0]) : null
    if (existing) {
      if (existing.patient_id === patientId) {
        return response(res, 200, { link: { id: activeLinks.rows[0].$id, patientId, userId: user.$id }, replayed: true })
      }
      return response(res, 409, { error: 'account_already_linked' })
    }

    const rowId = `lnk_${hash(`${patientId}:${user.$id}`).slice(0, 24)}`
    const pairRows = await listRows('patient_account_links', [
      { method: 'equal', attribute: 'patient_id', values: [patientId] },
      { method: 'equal', attribute: 'user_id', values: [user.$id] },
      { method: 'limit', values: [1] },
    ])
    const pairRow = pairRows.rows[0]
    if (pairRow && (pairRow.data ?? pairRow).status === 'revoked') {
      const transaction = await createTransaction()
      try {
        await updateRow('patient_account_links', pairRow.$id, {
          status: 'active',
          verified_by: actorId,
          verified_at: new Date().toISOString(),
          revoked_at: null,
          revoked_by: null,
        }, transaction.$id)
        await audit(actorId, 'patient_account_relinked', 'patient_account_link', pairRow.$id, 'success', 'reception_verified', '', transaction.$id)
        await commitTransaction(transaction.$id)
        return response(res, 201, { link: { id: pairRow.$id, patientId, userId: user.$id }, replayed: false, reactivated: true })
      } catch (cause) {
        await rollbackTransaction(transaction.$id).catch(() => {})
        throw cause
      }
    }
    const transaction = await createTransaction()
    try {
      await createRow('patient_account_links', rowId, {
        patient_id: patientId,
        user_id: user.$id,
        status: 'active',
        verified_by: actorId,
        verified_at: new Date().toISOString(),
      }, transaction.$id)
      await audit(actorId, 'patient_account_linked', 'patient_account_link', rowId, 'success', 'reception_verified', '', transaction.$id)
      await commitTransaction(transaction.$id)
    } catch (cause) {
      await rollbackTransaction(transaction.$id).catch(() => {})
      if (cause.status !== 409) throw cause
      const current = await getRow('patient_account_links', rowId)
      const data = current.data ?? current
      if (data.patient_id === patientId && data.user_id === user.$id && data.status === 'active') {
        return response(res, 200, { link: { id: rowId, patientId, userId: user.$id }, replayed: true })
      }
      return response(res, 409, { error: 'link_state_conflict' })
    }
    return response(res, 201, { link: { id: rowId, patientId, userId: user.$id }, replayed: false })
    })
  }

  async function revokeLink(actorId, facilityId, linkId, input) {
    const reason = cleanText(input.reason, 256)
    const row = await getRow('patient_account_links', linkId).catch((cause) => {
      if (cause.status === 404) return null
      throw cause
    })
    if (!row) return response(res, 404, { error: 'link_not_found' })
    const link = row.data ?? row
    const patient = await getRow('patients', link.patient_id).catch((cause) => {
      if (cause.status === 404) return null
      throw cause
    })
    if (!patient || (patient.data ?? patient).facility_id !== facilityId) return response(res, 404, { error: 'link_not_found' })
    return withLinkLock(actorId, link.user_id, async () => {
    const current = await getRow('patient_account_links', linkId)
    const currentLink = current.data ?? current
    if (currentLink.patient_id !== link.patient_id || currentLink.user_id !== link.user_id) return response(res, 409, { error: 'link_state_conflict' })
    if (currentLink.status === 'revoked') return response(res, 200, { link: { id: linkId, status: 'revoked' }, replayed: true })
    const transaction = await createTransaction()
    try {
      const updated = await updateRow('patient_account_links', linkId, {
        status: 'revoked',
        revoked_at: new Date().toISOString(),
        revoked_by: actorId,
      }, transaction.$id)
      await audit(actorId, 'patient_account_link_revoked', 'patient_account_link', linkId, 'success', reason ? 'reception_reason_recorded' : 'reception_revoked', '', transaction.$id)
      await bumpSignal(link.user_id, transaction.$id)
      await commitTransaction(transaction.$id)
      return response(res, 200, { link: { id: updated.$id, status: 'revoked' } })
    } catch (cause) {
      await rollbackTransaction(transaction.$id).catch(() => {})
      throw cause
    }
    })
  }

  async function withLinkLock(actorId, userId, operation) {
    const lockId = `linklock_${hash(userId).slice(0, 24)}`
    try {
      await createRow('command_receipts', lockId, {
        actor_user_id: actorId, command_name: 'patient_link_lock',
        idempotency_key: lockId, request_fingerprint: hash(userId),
        status: 'started', resulting_resource_ids: '',
      })
    } catch (cause) {
      if (cause.status === 409) return response(res, 409, { error: 'link_state_conflict' })
      throw cause
    }
    let result
    try {
      result = await operation()
    } catch (cause) {
      // An unexpected failure may leave an uncertain transaction outcome.
      error('Patient link lock retained; reconciliation required.')
      throw cause
    }
    await api('DELETE', `${tablePath('command_receipts')}/${lockId}`).catch(() => {
      error('Patient link lock release failed; reconciliation required.')
    })
    return result
  }

  async function audit(actorId, action, resourceType, resourceId, outcome, reasonCode, requestId = '', transactionId) {
    const id = hash(`${actorId}:${action}:${resourceType}:${resourceId}:${outcome}:${Date.now()}:${Math.random()}`).slice(0, 32)
    return createRow('audit_events', id, {
      actor_user_id: actorId,
      action,
      resource_type: resourceType,
      resource_id: String(resourceId).slice(0, 36),
      occurred_at: new Date().toISOString(),
      outcome,
      reason_code: String(reasonCode).slice(0, 64),
      ...(requestId ? { request_id: String(requestId).slice(0, 36) } : {}),
    }, transactionId)
  }
}

function publicPatient(row) {
  const data = row.data ?? row
  return {
    id: row.$id,
    displayName: data.display_name,
    phone: data.phone,
    dateOfBirth: data.date_of_birth ?? '',
    demographicDetails: data.demographic_details ?? '',
    createdAt: row.$createdAt,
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

function normalizeName(value) {
  return String(value ?? '').toLowerCase().normalize('NFKC').replace(/[^a-z0-9\s'-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 128)
}

function normalizePhone(value) {
  return String(value ?? '').replace(/\D/g, '').slice(0, 32)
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

function cleanPhone(value) {
  const text = typeof value === 'string' ? value.trim().slice(0, 32) : ''
  return /^[0-9+()\-\s]{3,32}$/.test(text) && text.replace(/\D/g, '').length >= 3 ? text : ''
}

function cleanDate(value) {
  if (value === undefined || value === null || value === '') return ''
  const text = typeof value === 'string' ? value.trim() : ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return ''
  const date = new Date(`${text}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text ? text : ''
}
