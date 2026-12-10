import { createHash, randomUUID } from 'node:crypto'
import { configuredWaitEstimate } from './wait-estimate.js'

const response = (res, status, body) => res.json(body, status, { 'cache-control': 'no-store' })
const DATABASE_ID = process.env.DIALECTICMD_DATABASE_ID
const MAX_LIST = 50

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
    error('Patient portal configuration is incomplete.')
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
  const createTransaction = () => api('POST', '/tablesdb/transactions', keyCredential, {})
  const commitTransaction = (id) => api('PATCH', `/tablesdb/transactions/${id}`, keyCredential, { commit: true })
  const rollbackTransaction = (id) => api('PATCH', `/tablesdb/transactions/${id}`, keyCredential, { rollback: true })
  async function ensureSignal(userId) {
    const rowId = `sig_${hash(userId).slice(0, 24)}`
    try {
      return await api('GET', `${tablePath('user_signals')}/${encodeURIComponent(rowId)}`)
    } catch (cause) {
      if (cause.status !== 404) throw cause
    }
    try {
      return await createRow('user_signals', rowId, {
        recipient_user_id: userId,
        revision: 1,
        changed_at: new Date().toISOString(),
      }, undefined, [`read("user:${userId}")`])
    } catch (cause) {
      if (cause.status !== 409) throw cause
      return api('GET', `${tablePath('user_signals')}/${encodeURIComponent(rowId)}`)
    }
  }

  const account = await api('GET', '/account', jwtCredential)
  if (account.status === false) return response(res, 403, { error: 'authentication_required' })
  const links = await listRows('patient_account_links', [
    { method: 'equal', attribute: 'user_id', values: [account.$id] },
    { method: 'equal', attribute: 'status', values: ['active'] },
    { method: 'limit', values: [2] },
  ])
  const activeLink = links.rows.length === 1 ? (links.rows[0].data ?? links.rows[0]) : null
  let linkedPatient = null
  if (activeLink) {
    const patientRow = await getRow('patients', activeLink.patient_id).catch((cause) => {
      if (cause.status === 404) return null
      throw cause
    })
    if (patientRow) {
      const patient = patientRow.data ?? patientRow
      const facility = await getRow('facilities', patient.facility_id).catch((cause) => {
        if (cause.status === 404) return null
        throw cause
      })
      if ((facility?.data ?? facility)?.active) linkedPatient = {
        patientId: patientRow.$id,
        displayName: patient.display_name,
        facilityId: patient.facility_id,
        verifiedAt: activeLink.verified_at,
      }
    }
  }

  const method = req.method
  const rawPath = req.path || '/'
  const [pathOnly] = rawPath.split('?')
  const path = pathOnly.replace(/\/$/, '') || '/'
  const body = readBody(req)

  try {
    if (method === 'GET' && path === '/me') {
      await audit(account.$id, 'patient_portal_opened', 'patient_account', account.$id, 'success', 'self_service')
      return response(res, 200, {
        userId: account.$id,
        email: account.email,
        name: account.name || '',
        link: linkedPatient,
      })
    }

    if (method === 'GET' && path === '/submissions') {
      const rows = await listRows('patient_submissions', [
        { method: 'equal', attribute: 'submitter_user_id', values: [account.$id] },
        { method: 'orderDesc', attribute: 'submitted_at' },
        { method: 'limit', values: [MAX_LIST] },
      ])
      for (const row of rows.rows) await audit(account.$id, 'patient_submission_viewed', 'patient_submission', row.$id, 'success', 'self_service')
      return response(res, 200, {
        submissions: rows.rows.map((row) => publicSubmission(row)),
        linkedPatient,
      })
    }

    const detailMatch = path.match(/^\/submissions\/([A-Za-z0-9._-]+)$/)
    if (method === 'GET' && detailMatch) {
      const row = await getRow('patient_submissions', detailMatch[1]).catch((cause) => {
        if (cause.status === 404) return null
        throw cause
      })
      const data = row ? (row.data ?? row) : null
      if (!row || data.submitter_user_id !== account.$id) return response(res, 404, { error: 'submission_not_found' })
      await audit(account.$id, 'patient_submission_viewed', 'patient_submission', row.$id, 'success', 'self_service')
      return response(res, 200, { submission: publicSubmission(row) })
    }

    if (method === 'GET' && path === '/publications') {
      if (!linkedPatient) return response(res, 403, { error: 'patient_link_required' })
      const rows = await listRows('patient_publications', [
        { method: 'equal', attribute: 'patient_id', values: [linkedPatient.patientId] },
        { method: 'equal', attribute: 'status', values: ['released'] },
        { method: 'limit', values: [MAX_LIST] },
      ])
      for (const row of rows.rows) await audit(account.$id, 'patient_publication_viewed', 'patient_publication',
        row.$id, 'success', 'verified_patient_link')
      return response(res, 200, {
        publications: rows.rows.map((row) => {
          const data = row.data ?? row
          return {
            id: row.$id,
            encounterId: data.encounter_id || '',
            kind: data.kind || '',
            title: data.title || '',
            releasedContent: data.released_content || '',
            publishedAt: data.published_at || '',
          }
        }),
        linkedPatient,
      })
    }

    if (method === 'GET' && path === '/progress') {
      if (!linkedPatient) return response(res, 403, { error: 'patient_link_required' })
      const facilityRow = await getRow('facilities', linkedPatient.facilityId)
      const facility = facilityRow?.data ?? facilityRow
      if (!facility || !facility.active) return response(res, 403, { error: 'patient_link_inactive' })
      const rows = await listRows('encounters', [
        { method: 'equal', attribute: 'patient_id', values: [linkedPatient.patientId] },
        { method: 'orderDesc', attribute: 'arrival_at' },
        { method: 'limit', values: [100] },
      ])
      const encounters = rows.rows.map((row) => ({ row, data: row.data ?? row }))
      const activeEncounter = encounters.find(({ data }) =>
        !data.closed_at && !['closed', 'discharged'].includes(data.status))
      const current = activeEncounter ?? encounters[0]
      const stage = current?.data.care_stage || current?.data.status || 'no_active_visit'
      const stageLabel = stageLabels[stage] || (current ? 'Care in progress' : 'No current visit')
      const estimate = activeEncounter
        ? configuredWaitEstimate(facility.wait_estimate_config, stage)
        : null
      const lastUpdatedAt = current?.row.$updatedAt || current?.data.arrival_at || null
      await audit(account.$id, 'patient_progress_viewed', current ? 'encounter' : 'patient_progress',
        current?.row.$id || linkedPatient.patientId,
        'success', activeEncounter ? 'active_encounter' : 'no_active_encounter')
      return response(res, 200, {
        stage,
        stageLabel,
        estimate,
        estimateStatus: estimate?.status || 'unavailable',
        lastUpdatedAt,
        hasActiveEncounter: Boolean(activeEncounter),
      })
    }

    if (method === 'GET' && path === '/signal') {
      if (!linkedPatient) return response(res, 403, { error: 'patient_link_required' })
      const signal = await ensureSignal(account.$id)
      const data = signal.data ?? signal
      return response(res, 200, { signalId: signal.$id, revision: Number(data.revision) || 0 })
    }

    if (method === 'POST' && path === '/submissions') {
      return registerSubmission()
    }

    return response(res, 404, { error: 'route_not_found' })
  } catch (cause) {
    error(`Patient portal request failed (${cause?.type || cause?.status || 'unknown'}).`)
    const status = cause?.status === 401 ? 401 : cause?.status === 403 ? 403 : 503
    return response(res, status, { error: status === 503 ? 'patient_portal_service_unavailable' : 'authentication_required' })
  }

  async function registerSubmission() {
    const complaintText = cleanText(body.complaintText, 4096)
    const details = cleanText(body.details, 4096)
    const requestId = cleanId(body.requestId)
    if (!complaintText || !requestId) return response(res, 400, { error: 'submission_fields_invalid' })
    const rowId = `sub_${hash(requestId).slice(0, 24)}`
    const existing = await getRow('patient_submissions', rowId).catch((cause) => {
      if (cause.status === 404) return null
      throw cause
    })
    if (existing) {
      const data = existing.data ?? existing
      if (data.submitter_user_id === account.$id && data.complaint_text === complaintText
        && (data.submitted_details || '') === (details || '')) {
        return response(res, 200, { submission: publicSubmission(existing), replayed: true })
      }
      return response(res, 409, { error: 'request_id_conflict' })
    }
    const transaction = await createTransaction()
    try {
      const created = await createRow('patient_submissions', rowId, {
        submitter_user_id: account.$id,
        ...(activeLink && linkedPatient ? { linked_patient_id: linkedPatient.patientId } : {}),
        complaint_text: complaintText,
        ...(details ? { submitted_details: details } : {}),
        submitted_at: new Date().toISOString(),
        status: 'submitted',
      }, transaction.$id)
      await audit(
        account.$id,
        'patient_submission_created',
        'patient_submission',
        rowId,
        'success',
        activeLink ? 'linked_account' : 'unlinked_account',
        transaction.$id,
      )
      await commitTransaction(transaction.$id)
      return response(res, 201, { submission: publicSubmission(created), replayed: false })
    } catch (cause) {
      await rollbackTransaction(transaction.$id).catch(() => {})
      throw cause
    }
  }

  async function audit(actorId, action, resourceType, resourceId, outcome, reasonCode, transactionId) {
    const id = hash(`${actorId}:${action}:${resourceType}:${resourceId}:${outcome}:${Date.now()}:${Math.random()}`).slice(0, 32)
    return createRow('audit_events', id, {
      actor_user_id: actorId,
      action,
      resource_type: resourceType,
      resource_id: String(resourceId).slice(0, 36),
      occurred_at: new Date().toISOString(),
      outcome,
      reason_code: String(reasonCode).slice(0, 64),
      request_id: randomUUID().slice(0, 36),
    }, transactionId)
  }
}

function publicSubmission(row) {
  const data = row.data ?? row
  return {
    id: row.$id,
    complaintText: data.complaint_text,
    details: data.submitted_details ?? '',
    submittedAt: data.submitted_at,
    status: data.status,
    linkedPatientId: data.linked_patient_id ?? null,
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
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : ''
}

const stageLabels = {
  awaiting_triage: 'Waiting for triage',
  awaiting_consultation: 'Waiting for consultation',
  in_consultation: 'In consultation',
  consultation_signed: 'Consultation completed',
  admission_ordered: 'Admission requested',
  awaiting_bed: 'Waiting for a bed',
  bed_reserved: 'Bed assigned',
  discharged: 'Visit completed',
  closed: 'Visit closed',
}

