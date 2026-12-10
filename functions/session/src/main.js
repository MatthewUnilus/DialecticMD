const json = (res, statusCode, body) =>
  res.json(body, statusCode, {
    'cache-control': 'no-store',
  })

export default async ({ req, res, error }) => {
  if (req.method !== 'GET') {
    return json(res, 405, { error: 'method_not_allowed' })
  }

  const userJwt = req.headers['x-appwrite-user-jwt']
  const ephemeralKey = req.headers['x-appwrite-key']
  if (!userJwt || !ephemeralKey) {
    return json(res, 401, { error: 'authentication_required' })
  }

  const endpoint = process.env.APPWRITE_FUNCTION_API_ENDPOINT
  const projectId = process.env.APPWRITE_FUNCTION_PROJECT_ID
  const databaseId = process.env.DIALECTICMD_DATABASE_ID
  if (!endpoint || !projectId || !databaseId) {
    error('Session access configuration is incomplete.')
    return json(res, 503, { error: 'service_unavailable' })
  }

  const apiEndpoint = endpoint.replace(/\/$/, '')
  const request = async (path, credential) => {
    const headers = { 'X-Appwrite-Project': projectId, Accept: 'application/json' }
    headers[credential.type] = credential.value
    const response = await fetch(`${apiEndpoint}${path}`, { headers })
    if (!response.ok) {
      const failure = new Error(`Appwrite request failed with status ${response.status}`)
      failure.status = response.status
      throw failure
    }
    return response.json()
  }
  const jwtCredential = { type: 'X-Appwrite-JWT', value: userJwt }
  const keyCredential = { type: 'X-Appwrite-Key', value: ephemeralKey }
  const listRows = async (tableId, queryList) => {
    const params = new URLSearchParams()
    for (const query of queryList) params.append('queries[]', JSON.stringify(query))
    params.set('total', 'false')
    return request(`/tablesdb/${databaseId}/tables/${tableId}/rows?${params}`, keyCredential)
  }
  const listTeamMemberships = async (teamId, userId) => {
    const params = new URLSearchParams()
    params.append('queries[]', JSON.stringify({ method: 'equal', attribute: 'userId', values: [userId] }))
    params.set('total', 'false')
    return request(`/teams/${encodeURIComponent(teamId)}/memberships?${params}`, keyCredential)
  }

  try {
    const account = await request('/account', jwtCredential)
    if (account.status === false) return json(res, 403, { error: 'staff_access_inactive' })
    const [profiles, centralAdminMemberships] = await Promise.all([
      listRows('staff_profiles', [
        { method: 'equal', attribute: 'user_id', values: [account.$id] },
        { method: 'limit', values: [1] },
      ]),
      listTeamMemberships('central-admin', account.$id),
    ])

    const isCentralAdmin = centralAdminMemberships.memberships.some((membership) =>
      membership.confirm !== false && membership.roles.includes('central_admin'),
    )
    const profileRow = profiles.rows[0]
    const profile = profileRow?.data ?? profileRow
    if (!profile || !profile.active || profile.provisioning_state !== 'active') {
      if (!isCentralAdmin) return json(res, 403, { error: 'staff_access_not_assigned' })
      return json(res, 200, {
        authorized: true,
        displayName: account.name || account.email,
        roles: [{ department: 'Central administration', role: 'central_admin' }],
      })
    }

    const [facility, departments] = await Promise.all([
      request(`/tablesdb/${databaseId}/tables/facilities/rows/${encodeURIComponent(profile.facility_id)}`, keyCredential),
      listRows('departments', [
        { method: 'equal', attribute: 'facility_id', values: [profile.facility_id] },
        { method: 'equal', attribute: 'active', values: [true] },
        { method: 'limit', values: [100] },
      ]),
    ])
    const facilityData = facility.data ?? facility
    if (!facilityData.active) return json(res, 403, { error: 'staff_access_inactive' })

    const roles = []
    if (isCentralAdmin) {
      roles.push({ department: 'Central administration', role: 'central_admin' })
    }
    const activeDepartments = departments.rows.map((department) => department.data ?? department)
    const departmentMemberships = await Promise.all(activeDepartments.map((department) =>
      listTeamMemberships(department.team_id, account.$id),
    ))
    activeDepartments.forEach((department, index) => {
      const membership = departmentMemberships[index].memberships.find((item) => item.confirm !== false)
      if (!membership) return
      if (membership.roles.includes(department.claim_role)) {
        roles.push({ department: department.name, role: department.claim_role })
      }
      if (membership.roles.includes('department_head')) {
        roles.push({ department: department.name, role: 'department_head' })
      }
    })

    if (roles.length === 0) return json(res, 403, { error: 'staff_access_not_assigned' })

    return json(res, 200, {
      authorized: true,
      displayName: profile.display_name,
      roles,
    })
  } catch (cause) {
    error(`Session access check failed: ${cause instanceof Error ? cause.message : 'unknown error'}`)
    const status = cause?.status === 401 || cause?.status === 403 ? 401 : 503
    return json(res, status, {
      error: status === 401 ? 'authentication_required' : 'service_unavailable',
    })
  }
}
