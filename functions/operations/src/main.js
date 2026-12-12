import { randomUUID } from 'node:crypto'
import { kinds, hash, data, equal, ruleKey, latestRules, validateRule, snapshot, canReceive, reconcile } from './alerts.js'
import { syntheticRows } from './synthetic.js'
import { createReports } from './reports.js'

const response = (res, status, body) => res.json(body, status, { 'cache-control': 'no-store' })
const now = () => new Date().toISOString()
const maxRows = 5000
const readBody = req => {
  try { return req.bodyJson ?? (typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {}) } catch { return {} }
}
export default async ({ req, res, error }) => {
  const h = req.headers || {}, jwt = h['x-appwrite-user-jwt'], key = h['x-appwrite-key']
  const endpoint = process.env.APPWRITE_FUNCTION_API_ENDPOINT?.replace(/\/$/, '')
  const project = process.env.APPWRITE_FUNCTION_PROJECT_ID, database = process.env.DIALECTICMD_DATABASE_ID
  if (endpoint !== 'https://fra.cloud.appwrite.io/v1') return response(res, 503, { error: 'operations_configuration_unavailable' })
  let encounterIds
  try { encounterIds = JSON.parse(process.env.DIALECTICMD_OPERATIONS_SYNTHETIC_ENCOUNTERS) } catch { /* fail closed below */ }
  if (process.env.DIALECTICMD_OPERATIONS_SYNTHETIC_ENABLED !== 'true'
    || project !== '6b12ecac002e36749ae7' || database !== 'dialecticmd'
    || process.env.DIALECTICMD_OPERATIONS_FACILITY_ID !== 'dev-facility'
    || !Array.isArray(encounterIds) || !encounterIds.length
    || encounterIds.some(id => typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/.test(id))
    || new Set(encounterIds).size !== encounterIds.length) {
    return response(res, 503, { error: 'synthetic_operations_disabled' })
  }
  const [rawPath, query = ''] = (req.path || '/').split('?')
  const path = rawPath.replace(/\/$/, '') || '/', params = new URLSearchParams(query)
  // Appwrite exposes decoded query parameters separately from req.path.
  // Preserve path-only query compatibility; reject ambiguous repeated values.
  for (const name of new Set(params.keys())) {
    if (params.getAll(name).length !== 1) return response(res, 400, { error: 'invalid_query' })
  }
  if (req.query && typeof req.query === 'object') {
    for (const [name, value] of Object.entries(req.query)) {
      if (typeof value !== 'string' || (params.has(name) && params.get(name) !== value)) {
        return response(res, 400, { error: 'invalid_query' })
      }
      params.set(name, value)
    }
  }
  const schedule = path === '/worker/tick' || path === '/'
  const scheduled = schedule && ['GET', 'POST'].includes(req.method) && h['x-appwrite-trigger'] === 'schedule'
    && !jwt && !h['x-appwrite-user-id']
  if (path === '/worker/tick' || h['x-appwrite-trigger'] === 'schedule') {
    if (!scheduled) return response(res, 403, { error: 'worker_only' })
  }
  if (!key || (!scheduled && !jwt)) return response(res, 401, { error: 'authentication_required' })
  if (!endpoint || !project || !database) return response(res, 503, { error: 'operations_configuration_unavailable' })
  if (!['/', '/worker/tick', '/synthetic/tick', '/alerts', '/alert-rules', '/reports', '/security-audit'].includes(path)
    && !/^\/activity\/[A-Za-z0-9._-]{1,36}$/.test(path)) return response(res, 404, { error: 'route_not_found' })
  const api = async (method, path, body, user = false) => {
    const r = await fetch(`${endpoint}${path}`, { method, headers: { 'X-Appwrite-Project': project,
      [user ? 'X-Appwrite-JWT' : 'X-Appwrite-Key']: user ? jwt : key, Accept: 'application/json',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    if (!r.ok) throw Object.assign(new Error('appwrite_request_failed'), { status: r.status })
    return r.json()
  }
  const tablePath = t => `/tablesdb/${database}/tables/${t}/rows`
  const queryPath = (path, queries) => {
    const q = new URLSearchParams(); q.set('total', 'false')
    for (const item of queries) q.append('queries[]', JSON.stringify(item))
    return `${path}?${q}`
  }
  const rawListRows = async (table, queries = []) => {
    const rows = [], bounded = queries.find(q => q.method === 'limit')
    // The final supported audit page needs one extra exhaustion sentinel.
    const limit = bounded ? Math.min(Number(bounded.values[0]), table === 'audit_events' ? maxRows + 1 : maxRows) : maxRows
    const clean = queries.filter(q => q.method !== 'limit')
    while (rows.length < limit) {
      const pageSize = Math.min(100, limit - rows.length)
      const result = await api('GET', queryPath(tablePath(table), [...clean,
        { method: 'limit', values: [pageSize] }, ...(rows.length ? [{ method: 'cursorAfter', values: [rows.at(-1).$id] }] : [])]))
      if (!Array.isArray(result.rows)) throw new Error('invalid_rows')
      if (result.rows.some(row => rows.some(previous => previous.$id === row.$id))) throw new Error('pagination_failed')
      rows.push(...result.rows)
      if (result.rows.length < pageSize) break
    }
    if (!bounded && rows.length >= limit) throw new Error('scope_scan_limit_reached')
    return rows
  }
  const rawGetRow = async (table, id) => {
    if (!id) return null
    try { return await api('GET', `${tablePath(table)}/${encodeURIComponent(id)}`) }
    catch (cause) { if (cause.status === 404) return null; throw cause }
  }
  const { listRows, getRow, createRow, updateRow } = syntheticRows({ listRows: rawListRows, getRow: rawGetRow,
    createRow: (table, id, payload, tx) => api('POST', tablePath(table), { rowId: id, data: payload, permissions: [], ...(tx ? { transactionId: tx } : {}) }),
    updateRow: (table, id, payload, tx) => api('PATCH', `${tablePath(table)}/${encodeURIComponent(id)}`, { data: payload, ...(tx ? { transactionId: tx } : {}) }),
  }, { encounterIds, facilityId: process.env.DIALECTICMD_OPERATIONS_FACILITY_ID })
  async function atomic(operation) {
    const transaction = await api('POST', '/tablesdb/transactions', {})
    try {
      const result = await operation(transaction.$id)
      await api('PATCH', `/tablesdb/transactions/${transaction.$id}`, { commit: true }); return result
    } catch (cause) { await api('PATCH', `/tablesdb/transactions/${transaction.$id}`, { rollback: true }).catch(() => {}); throw cause }
  }
  const audit = (actorId, action, resourceType, resourceId, reason, tx, id = `au_${hash(randomUUID())}`) => createRow('audit_events', id, {
    actor_user_id: actorId, action, resource_type: resourceType, resource_id: resourceId,
    occurred_at: now(), outcome: 'success', reason_code: reason,
  }, tx)
  async function teamRoles(teamId, userId) {
    if (!teamId) return []
    const result = await api('GET', queryPath(`/teams/${encodeURIComponent(teamId)}/memberships`, [equal('userId', userId)]))
    return (result.memberships || []).filter(m => m.userId === userId && m.confirm !== false).flatMap(m => m.roles || [])
  }
  async function staffAccess(actorId) {
    const profiles = await listRows('staff_profiles', [equal('user_id', actorId)])
    if (profiles.length > 1) return null
    const profile = data(profiles[0])
    const isAdmin = (await teamRoles('central-admin', actorId)).includes('central_admin')
    if (profile && (!profile.active || profile.provisioning_state !== 'active')) return null
    if (!profile && !isAdmin) return null
    const facilityId = profile?.facility_id || process.env.DIALECTICMD_OPERATIONS_FACILITY_ID
    if (facilityId !== process.env.DIALECTICMD_OPERATIONS_FACILITY_ID) return null
    const facility = data(await getRow('facilities', facilityId))
    if (!facility?.active) return null
    if (!profile) {
      const activeFacilities = (await listRows('facilities', [equal('active', true)])).map(data)
      if (activeFacilities.length !== 1 || activeFacilities[0].$id !== facilityId) return null
    }
    const departments = (await listRows('departments', [equal('facility_id', facilityId), equal('active', true)]))
      .map(data).filter(d => d.facility_id === facilityId && d.active)
    const roleDepartmentIds = Object.create(null), headDepartmentIds = []
    if (profile) for (const d of departments) {
      const roles = await teamRoles(d.team_id, actorId)
      if (roles.includes('department_head')) headDepartmentIds.push(d.$id)
      if (roles.includes(d.claim_role) && ['reception','triage_nurse','doctor','lab_staff','pharmacist','ward_nurse'].includes(d.claim_role)) {
        (roleDepartmentIds[d.claim_role] ||= []).push(d.$id)
      }
    }
    if (!isAdmin && !headDepartmentIds.length && !Object.keys(roleDepartmentIds).length) return null
    return { facilityId, isAdmin, departments, roleDepartmentIds, headDepartmentIds }
  }
  const ruleView = r => ({ id: r.$id, departmentId: r.department_id || '', kind: r.kind,
    thresholdMinutes: r.threshold_minutes, enabled: r.enabled, version: r.version, validationStatus: r.validation_status })
  async function runTick() {
    const facilityId = process.env.DIALECTICMD_OPERATIONS_FACILITY_ID
    const facility = data(await getRow('facilities', facilityId))
    if (!facility?.active) return response(res, 503, { error: 'worker_facility_unavailable' })
    const { conditions } = await snapshot({ facilityId, listRows, getRow, now })
    const result = await reconcile({ facilityId, listRows, createRow, updateRow, atomic, audit, now, conditions })
    return response(res, 200, { ...result, conditionsDetected: conditions.size,
      conditionKinds: [...new Set([...conditions.values()].map(item => item.kind))].sort(), generatedAt: now() })
  }
  try {
    if (scheduled) return await runTick()
    const account = await api('GET', '/account', undefined, true)
    if (account.status === false || !account.$id) return response(res, 403, { error: 'account_inactive' })
    const actorId = account.$id, staff = await staffAccess(actorId)
    if (!staff) return response(res, 403, { error: 'staff_access_required' })
    const facilityId = staff.facilityId
    if (path === '/synthetic/tick' && req.method === 'POST') {
      if (!staff.isAdmin) return response(res, 403, { error: 'central_admin_required' })
      if (readBody(req)?.syntheticOnly !== true) return response(res, 400, { error: 'synthetic_only_required' })
      return await runTick()
    }
    if (path === '/alerts' && req.method === 'GET') {
      if (!Object.keys(staff.roleDepartmentIds).length) return response(res, 403, { error: 'alert_recipient_required' })
      const { conditions } = await snapshot({ facilityId, listRows, getRow, now })
      const alerts = (await listRows('alerts', [equal('facility_id', facilityId), equal('status', 'active')])).map(data)
        .filter(a => a.facility_id === facilityId && a.status === 'active')
        .filter(a => { const c = conditions.get(a.dedupe_key); return c && canReceive(staff, c, actorId)
          && c.department_id === a.department_id && c.recipient_role === a.recipient_role
          && (c.recipient_user_id || '') === (a.recipient_user_id || '') && c.rule_id === a.rule_id })
        .sort((a,b) => a.opened_at.localeCompare(b.opened_at) || a.$id.localeCompare(b.$id))
      const page = Number(params.get('page') || 1)
      if (!Number.isInteger(page) || page < 1 || page > 200) return response(res, 400, { error: 'invalid_page' })
      const visible = alerts.slice((page - 1) * 50, page * 50)
      for (const a of visible) await audit(actorId, 'operational_alert_viewed', 'alert', a.$id, 'current_recipient')
      return response(res, 200, { alerts: visible.map(a => ({ id: a.$id, kind: a.kind, departmentId: a.department_id,
        encounterId: a.encounter_id, taskId: a.task_id || '', resultVersionId: a.result_version_id || '',
        openedAt: a.opened_at, conditionSince: a.condition_since })), generatedAt: now(), page, hasNext: alerts.length > page * 50 })
    }
    if (path === '/alert-rules' && ['GET','POST'].includes(req.method)) {
      if (!staff.isAdmin && !staff.headDepartmentIds.length) return response(res, 403, { error: 'operations_access_required' })
      const allRows = (await listRows('alert_rules', [equal('facility_id', facilityId)])).filter(row => data(row).facility_id === facilityId)
      const currentRules = latestRules(allRows)
      if (req.method === 'GET') {
        const visible = currentRules.filter(r => staff.isAdmin || staff.headDepartmentIds.includes(r.department_id) || !r.department_id)
        await audit(actorId, 'operational_alert_rules_viewed', 'facility', facilityId, 'scoped_settings')
        return response(res, 200, { rules: visible.map(ruleView), canEdit: staff.isAdmin, kinds,
          departments: staff.departments.filter(d => staff.isAdmin || staff.headDepartmentIds.includes(d.$id)).map(d => ({ id:d.$id,name:d.name })), validationStatus: 'synthetic_unvalidated' })
      }
      if (!staff.isAdmin) return response(res, 403, { error: 'central_admin_required' })
      const input = validateRule(readBody(req), staff)
      if (!input) return response(res, 400, { error: 'invalid_synthetic_alert_rule' })
      const scopeKey = ruleKey(facilityId, input.departmentId, input.kind)
      const current = currentRules.find(r => r.scope_key === scopeKey)
      const fingerprint = hash(JSON.stringify(input))
      const receiptId = `rcp_${hash(`${actorId}:save_alert_rule:${input.requestId}`)}`
      const replay = async () => {
        const receipt = data(await getRow('command_receipts', receiptId))
        if (!receipt) return null
        if (receipt.actor_user_id !== actorId || receipt.request_fingerprint !== fingerprint) return response(res, 409, { error: 'request_id_conflict' })
        const row = data(await getRow('alert_rules', receipt.resulting_resource_ids))
        if (!row || row.facility_id !== facilityId || row.scope_key !== scopeKey) return response(res, 409, { error: 'rule_receipt_invalid' })
        return response(res, 200, { rule: ruleView(row), replayed: true })
      }
      const saved = await replay(); if (saved) return saved
      if ((current?.version || 0) !== input.baseVersion) return response(res, 409, { error: 'alert_rule_stale' })
      const version = input.baseVersion + 1, id = `rl_${hash(`${scopeKey}:${version}`)}`
      const payload = { facility_id: facilityId, department_id: input.departmentId || null, kind: input.kind,
        scope_key: scopeKey, threshold_minutes: input.thresholdMinutes, enabled: input.enabled, version,
        validation_status: 'synthetic_unvalidated', updated_by: actorId, updated_at: now() }
      try {
        await atomic(async tx => {
          await createRow('alert_rules', id, payload, tx)
          await createRow('command_receipts', receiptId, { actor_user_id: actorId, command_name: 'save_alert_rule',
            idempotency_key: input.requestId, request_fingerprint: fingerprint, resulting_resource_ids: id, status: 'completed' }, tx)
          await audit(actorId, 'operational_alert_rule_saved', 'alert_rule', id, 'synthetic_unvalidated', tx)
        })
      } catch (cause) { const saved = await replay(); if (saved) return saved; if (cause.status === 409) return response(res, 409, { error: 'alert_rule_stale' }); throw cause }
      return response(res, 201, { rule: ruleView({ ...payload, $id: id }), replayed: false })
    }
    if (req.method === 'GET') {
      const reports = createReports({ staff, actorId, params, res, listRows, getRow, audit, now,
        reauthorize: async () => {
          const current = await api('GET', '/account', undefined, true)
          return current.status !== false && current.$id === actorId ? staffAccess(actorId) : null
        } })
      const result = await reports(path)
      if (result !== undefined) return result
    }
    return response(res, 404, { error: 'route_not_found' })
  } catch (cause) {
    error('Operations request failed; no clinical data logged.')
    const status = [401,403,409].includes(cause.status) ? cause.status : 503
    return response(res, status, { error: 'operations_request_failed' })
  }
}
