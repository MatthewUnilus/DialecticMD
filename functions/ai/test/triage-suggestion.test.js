import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'

const originalFetch = globalThis.fetch
const envKeys = [
  'APPWRITE_FUNCTION_API_ENDPOINT',
  'APPWRITE_FUNCTION_PROJECT_ID',
  'DIALECTICMD_DATABASE_ID',
  'AI_PROVIDER',
  'AI_API_KEY',
  'AI_MODEL',
  'AI_BASE_URL',
  'AI_TIMEOUT_MS',
  'AI_CONSULTATION_SUMMARY_ENABLED',
]
const originalEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]))

afterEach(() => {
  globalThis.fetch = originalFetch
  for (const key of envKeys) {
    if (originalEnv[key] === undefined) delete process.env[key]
    else process.env[key] = originalEnv[key]
  }
})

function configureEnv(overrides = {}) {
  process.env.APPWRITE_FUNCTION_API_ENDPOINT = 'https://appwrite.test/v1'
  process.env.APPWRITE_FUNCTION_PROJECT_ID = 'test-project'
  process.env.DIALECTICMD_DATABASE_ID = 'test-database'
  process.env.AI_PROVIDER = 'openai-compatible'
  process.env.AI_API_KEY = 'provider-secret-value'
  process.env.AI_MODEL = 'synthetic-triage-model'
  process.env.AI_BASE_URL = 'https://provider.test/v1'
  process.env.AI_TIMEOUT_MS = '1000'
  for (const [key, value] of Object.entries(overrides)) {
    if (value === null) delete process.env[key]
    else process.env[key] = value
  }
}

test('AI structures a complaint and suggests urgency without changing the encounter', async () => {
  configureEnv()
  const { default: ai } = await import('../src/main.js')
  const appwrite = createStub()
  let providerCalls = 0
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input)
    if (url.hostname === 'provider.test') {
      providerCalls += 1
      return ok({
        choices: [{
          message: {
            content: JSON.stringify({
              structuredComplaint: 'Two days of fever and cough.',
              suggestedUrgency: 'urgent',
              rationale: 'Fever with respiratory symptoms warrants prompt review.',
            }),
          },
        }],
      })
    }
    return appwrite.fetch(input, init)
  }

  const body = {
    requestId: 'ai-request-1',
    encounterId: 'enc_triage',
    complaint: 'fever and cough for two days',
    measurements: '38.4 C, HR 98',
  }
  const result = await invoke(ai, 'triage_test', '/triage-suggestion', 'POST', body)
  assert.equal(result.status, 201, JSON.stringify(result.body))
  assert.equal(result.body.suggestion.suggestedUrgency, 'urgent')
  assert.equal(result.body.suggestion.structuredComplaint, 'Two days of fever and cough.')
  assert.equal(result.body.manualTriageAvailable, true)
  assert.equal(result.body.provider, 'openai-compatible')
  assert.equal(result.body.model, 'synthetic-triage-model')
  assert.equal(result.body.promptVersion, 'triage-suggestion-v1')
  assert.equal(result.body.suggestion.runId, result.body.runId)
  assert.equal(result.body.suggestion.stale, false)
  assert.equal(result.body.suggestion.model, result.body.model)
  assert.ok(!JSON.stringify(result.body).includes('provider-secret-value'))

  assert.equal(appwrite.tables.ai_runs.length, 1)
  const run = appwrite.tables.ai_runs[0].data
  assert.equal(run.status, 'completed')
  assert.equal(run.encounter_id, 'enc_triage')
  assert.equal(run.requester_user_id, 'triage_test')
  assert.equal(run.provider, 'openai-compatible')
  assert.equal(run.model, 'synthetic-triage-model')
  assert.ok(run.output_reference.includes('Two days of fever and cough.'))
  assert.ok(!JSON.stringify(run).includes('provider-secret-value'))
  assert.equal(appwrite.tables.encounters[0].data.status, 'awaiting_triage')
  assert.equal(appwrite.tables.encounters[0].data.queue_urgency, undefined)
  assert.ok(appwrite.tables.audit_events.some((event) =>
    event.data.action === 'ai_triage_suggestion_requested' && event.data.outcome === 'success'))

  const replay = await invoke(ai, 'triage_test', '/triage-suggestion', 'POST', body)
  assert.equal(replay.status, 200)
  assert.equal(replay.body.replayed, true)
  assert.equal(replay.body.suggestion.suggestedUrgency, 'urgent')
  assert.equal(providerCalls, 1)
  assert.equal(appwrite.tables.ai_runs.length, 1)

  const readPath = '/triage-suggestion?encounterId=enc_triage'
  const latest = await invoke(ai, 'triage_test', readPath, 'GET')
  assert.equal(latest.status, 200)
  assert.deepEqual(latest.body.suggestion, result.body.suggestion)
  const hostedLatest = await invoke(ai, 'triage_test', '/triage-suggestion', 'GET', {}, {}, { query: { encounterId: 'enc_triage' } })
  assert.equal(hostedLatest.status, 200)
  assert.deepEqual(hostedLatest.body.suggestion, result.body.suggestion)
  const hostedDenied = await invoke(ai, 'triage_other', '/triage-suggestion', 'GET', {}, {}, { queryString: 'encounterId=enc_triage' })
  assert.equal(hostedDenied.status, 403)
  assert.ok(appwrite.tables.audit_events.some((event) => event.data.action === 'ai_triage_suggestion_viewed'))
  const unassigned = await invoke(ai, 'triage_other', readPath, 'GET')
  assert.equal(unassigned.status, 403)
  appwrite.tables.tasks[0].data.version += 1
  const stale = await invoke(ai, 'triage_test', readPath, 'GET')
  assert.equal(stale.body.suggestion.stale, true)
  assert.equal((await invoke(ai, 'triage_test', '/triage-suggestion', 'POST', body)).status, 409)
  appwrite.tables.tasks[0].data.version -= 1

  const conflict = await invoke(ai, 'triage_test', '/triage-suggestion', 'POST', {
    ...body, complaint: 'different complaint',
  })
  assert.equal(conflict.status, 409)
  assert.equal(conflict.body.error, 'request_id_conflict')
  appwrite.tables.care_assignments[0].data.ended_at = new Date().toISOString()
  assert.equal((await invoke(ai, 'triage_test', readPath, 'GET')).status, 403)
})

test('only the claiming triage nurse can request a suggestion', async () => {
  configureEnv()
  const { default: ai } = await import('../src/main.js')
  const appwrite = createStub()
  globalThis.fetch = appwrite.fetch

  const doctor = await invoke(ai, 'doctor_test', '/triage-suggestion', 'POST', {
    requestId: 'ai-doctor', encounterId: 'enc_triage', complaint: 'fever', measurements: '38.4 C',
  })
  assert.equal(doctor.status, 403)
  assert.equal(doctor.body.error, 'triage_access_required')

  const unclaimed = await invoke(ai, 'triage_other', '/triage-suggestion', 'POST', {
    requestId: 'ai-other', encounterId: 'enc_triage', complaint: 'fever', measurements: '38.4 C',
  })
  assert.equal(unclaimed.status, 403)
  assert.equal(unclaimed.body.error, 'active_assignment_required')
  assert.equal(appwrite.tables.ai_runs.length, 0)

  const noAssignment = await invoke(ai, 'triage_test', '/triage-suggestion', 'POST', {
    requestId: 'ai-no-assignment', encounterId: 'enc_no_assignment', complaint: 'fever', measurements: '38.4 C',
  })
  assert.equal(noAssignment.status, 403)
})

test('an unconfigured provider stays unavailable and manual triage remains available', async () => {
  configureEnv({ AI_API_KEY: null })
  const { default: ai } = await import('../src/main.js')
  const appwrite = createStub()
  globalThis.fetch = appwrite.fetch

  const health = await invoke(ai, 'triage_test', '/health', 'GET')
  assert.equal(health.status, 200)
  assert.equal(health.body.configured, false)
  assert.equal(health.body.manualTriageAvailable, true)

  const result = await invoke(ai, 'triage_test', '/triage-suggestion', 'POST', {
    requestId: 'ai-unconfigured', encounterId: 'enc_triage', complaint: 'fever', measurements: '38.4 C',
  })
  assert.equal(result.status, 503)
  assert.equal(result.body.error, 'ai_provider_not_configured')
  assert.equal(result.body.manualTriageAvailable, true)
  assert.equal(appwrite.tables.ai_runs.length, 1)
  assert.equal(appwrite.tables.ai_runs[0].data.status, 'unavailable')
  assert.equal(appwrite.tables.ai_runs[0].data.error_code, 'provider_not_configured')
})

test('malformed provider output is rejected and never becomes a suggestion', async () => {
  configureEnv()
  const { default: ai } = await import('../src/main.js')
  const appwrite = createStub()
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input)
    if (url.hostname === 'provider.test') {
      return ok({
        choices: [{
          message: {
            content: JSON.stringify({
              structuredComplaint: 'Fever',
              suggestedUrgency: 'invented-level',
              rationale: 'Out of scheme.',
            }),
          },
        }],
      })
    }
    return appwrite.fetch(input, init)
  }

  const result = await invoke(ai, 'triage_test', '/triage-suggestion', 'POST', {
    requestId: 'ai-invalid', encounterId: 'enc_triage', complaint: 'fever', measurements: '38.4 C',
  })
  assert.equal(result.status, 502)
  assert.equal(result.body.error, 'ai_output_invalid')
  assert.equal(result.body.manualTriageAvailable, true)
  assert.equal(appwrite.tables.ai_runs[0].data.status, 'failed')
  assert.equal(appwrite.tables.ai_runs[0].data.error_code, 'output_invalid')
})

test('a provider timeout is recorded and manual triage remains available', async () => {
  configureEnv({ AI_TIMEOUT_MS: '10' })
  const { default: ai } = await import('../src/main.js')
  const appwrite = createStub()
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input)
    if (url.hostname === 'provider.test') {
      return await new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const failure = new Error('aborted')
          failure.name = 'AbortError'
          reject(failure)
        })
      })
    }
    return appwrite.fetch(input, init)
  }

  const result = await invoke(ai, 'triage_test', '/triage-suggestion', 'POST', {
    requestId: 'ai-timeout', encounterId: 'enc_triage', complaint: 'fever', measurements: '38.4 C',
  })
  assert.equal(result.status, 504)
  assert.equal(result.body.error, 'ai_timeout')
  assert.equal(appwrite.tables.ai_runs[0].data.status, 'failed')
  assert.equal(appwrite.tables.ai_runs[0].data.error_code, 'provider_timeout')
})

test('a provider HTTP failure is recorded without exposing provider details', async () => {
  configureEnv()
  const { default: ai } = await import('../src/main.js')
  const appwrite = createStub()
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input)
    if (url.hostname === 'provider.test') return fail(500, 'provider_internal')
    return appwrite.fetch(input, init)
  }

  const result = await invoke(ai, 'triage_test', '/triage-suggestion', 'POST', {
    requestId: 'ai-http', encounterId: 'enc_triage', complaint: 'fever', measurements: '38.4 C',
  })
  assert.equal(result.status, 502)
  assert.equal(result.body.error, 'ai_provider_failed')
  assert.equal(appwrite.tables.ai_runs[0].data.error_code, 'provider_http_500')
  assert.ok(!JSON.stringify(result.body).includes('provider-secret-value'))
})

test('concurrent duplicate requests reserve exactly one provider call', async () => {
  configureEnv()
  const { default: ai } = await import('../src/main.js')
  const appwrite = createStub()
  let releaseProvider, startedProvider
  const started = new Promise((resolve) => { startedProvider = resolve })
  const pending = new Promise((resolve) => { releaseProvider = resolve })
  let calls = 0
  globalThis.fetch = async (input, init) => {
    if (new URL(input).hostname !== 'provider.test') return appwrite.fetch(input, init)
    calls += 1
    startedProvider()
    await pending
    return validProviderResult()
  }
  const body = { requestId: 'race', encounterId: 'enc_triage', complaint: 'fever', measurements: '38 C' }
  const first = invoke(ai, 'triage_test', '/triage-suggestion', 'POST', body)
  await started
  try {
    const second = await invoke(ai, 'triage_test', '/triage-suggestion', 'POST', body)
    assert.equal(second.status, 409)
    assert.equal(second.body.error, 'ai_request_in_progress')
  } finally { releaseProvider() }
  assert.equal((await first).status, 201)
  assert.equal((await invoke(ai, 'triage_test', '/triage-suggestion', 'POST', body)).status, 200)
  assert.equal(calls, 1)
  assert.equal(appwrite.tables.ai_runs.length, 1)
})

test('AI outcome audit failure rolls back the run and leaves no readable draft', async () => {
  configureEnv()
  const { default: ai } = await import('../src/main.js')
  const appwrite = createStub()
  globalThis.fetch = async (input, init) => {
    const url = new URL(input)
    if (url.hostname === 'provider.test') return validProviderResult()
    if (url.pathname.endsWith('/audit_events/rows') && init.method === 'POST') return fail(500, 'audit_failed')
    return appwrite.fetch(input, init)
  }
  await assert.rejects(invoke(ai, 'triage_test', '/triage-suggestion', 'POST', {
    requestId: 'audit-failure', encounterId: 'enc_triage', complaint: 'fever', measurements: '38 C',
  }), /AI request failed/)
  assert.equal(appwrite.tables.ai_runs.length, 0)
  assert.equal(appwrite.tables.audit_events.length, 0)
})

test('claim revoked while provider works prevents suggestion persistence and disclosure', async () => {
  configureEnv()
  const { default: ai } = await import('../src/main.js')
  const appwrite = createStub()
  globalThis.fetch = async (input, init) => {
    if (new URL(input).hostname !== 'provider.test') return appwrite.fetch(input, init)
    appwrite.tables.care_assignments[0].data.ended_at = '2026-12-09T10:00:00Z'
    return validProviderResult()
  }
  const result = await invoke(ai, 'triage_test', '/triage-suggestion', 'POST', {
    requestId: 'revoked', encounterId: 'enc_triage', complaint: 'fever', measurements: '38 C',
  })
  assert.equal(result.status, 403)
  assert.equal(result.body.suggestion, undefined)
  assert.equal(appwrite.tables.ai_runs.length, 0)
})

test('timeout covers response body after headers are received', async () => {
  configureEnv()
  const { default: ai } = await import('../src/main.js')
  const appwrite = createStub()
  let cancelled = false
  globalThis.fetch = async (input, init) => {
    if (new URL(input).hostname !== 'provider.test') return appwrite.fetch(input, init)
    return new Response(new ReadableStream({ cancel() { cancelled = true } }), { status: 200 })
  }
  const result = await invoke(ai, 'triage_test', '/triage-suggestion', 'POST', {
    requestId: 'body-timeout', encounterId: 'enc_triage', complaint: 'fever', measurements: '38 C',
  })
  assert.equal(result.status, 504)
  assert.equal(cancelled, true)
  assert.equal(appwrite.tables.ai_runs[0].data.error_code, 'provider_timeout')
})

test('AI health, GET and POST deny inactive accounts, unconfirmed membership and non-triage roles', async () => {
  configureEnv()
  const { default: ai } = await import('../src/main.js')
  const appwrite = createStub()
  let accountStatus = true, confirmed = true, roles = ['triage_nurse']
  let providerCalls = 0
  globalThis.fetch = async (input, init) => {
    const url = new URL(input)
    if (url.hostname === 'provider.test') { providerCalls += 1; return validProviderResult() }
    if (url.pathname === '/v1/account') return ok({ $id: 'triage_test', status: accountStatus })
    if (url.pathname === '/v1/teams/triage_team/memberships') return ok({ memberships: [{ userId: 'triage_test', roles, confirm: confirmed }] })
    return appwrite.fetch(input, init)
  }
  const body = { requestId: 'denial', encounterId: 'enc_triage', complaint: 'fever', measurements: '38 C' }
  for (const state of [{ accountStatus: false, confirmed: true, roles: ['triage_nurse'] },
    { accountStatus: true, confirmed: false, roles: ['triage_nurse'] },
    { accountStatus: true, confirmed: true, roles: ['owner', 'admin'] }]) {
    ({ accountStatus, confirmed, roles } = state)
    assert.equal((await invoke(ai, 'triage_test', '/health', 'GET')).status, 403)
    assert.equal((await invoke(ai, 'triage_test', '/triage-suggestion?encounterId=enc_triage', 'GET')).status, 403)
    assert.equal((await invoke(ai, 'triage_test', '/triage-suggestion', 'POST', body)).status, 403)
  }
  assert.equal(providerCalls, 0)
  assert.equal(appwrite.tables.command_receipts.length, 0)
})

test('account deactivation during provider execution blocks output', async () => {
  configureEnv()
  const { default: ai } = await import('../src/main.js')
  const appwrite = createStub()
  let active = true
  globalThis.fetch = async (input, init) => {
    const url = new URL(input)
    if (url.pathname === '/v1/account') return ok({ $id: 'triage_test', status: active })
    if (url.hostname === 'provider.test') { active = false; return validProviderResult() }
    return appwrite.fetch(input, init)
  }
  const result = await invoke(ai, 'triage_test', '/triage-suggestion', 'POST', {
    requestId: 'deactivated', encounterId: 'enc_triage', complaint: 'fever', measurements: '38 C',
  })
  assert.equal(result.status, 403)
  assert.equal(appwrite.tables.ai_runs.length, 0)
})

function validProviderResult() {
  return ok({ choices: [{ message: { content: JSON.stringify({
    structuredComplaint: 'Synthetic complaint', suggestedUrgency: 'urgent', rationale: 'Synthetic rationale',
  }) } }] })
}

test('summary Function routes require current doctor care, use a gated synthetic provider, and publish only on sign', async () => {
  configureEnv({ AI_CONSULTATION_SUMMARY_ENABLED: 'false' })
  const { default: ai } = await import('../src/main.js')
  const { default: patient } = await import('../../patient/src/main.js')
  const stub = createStub()
  const { tables } = stub
  tables.patients = [row('patient_test', { facility_id: 'facility_test' })]
  tables.encounters.push(row('enc_consult', {
    facility_id: 'facility_test', patient_id: 'patient_test', status: 'in_consultation',
    treating_doctor_user_id: 'doctor_test', version: 5,
  }))
  tables.care_assignments.push(row('doctor_assignment', {
    facility_id: 'facility_test', encounter_id: 'enc_consult', user_id: 'doctor_test',
    role: 'doctor', department_id: 'doctor_dept', scope: 'encounter', ended_at: null,
  }))
  tables.consultation_notes = [row('source_note', {
    facility_id: 'facility_test', encounter_id: 'enc_consult', patient_id: 'patient_test',
    revision: 1, status: 'signed', signed_at: '2026-01-01T00:00:00Z', recorded_at: '2026-01-01T00:00:00Z',
    complaint: 'Synthetic Slice 21 complaint A', findings: 'Synthetic Slice 21 findings B', assessment: 'Synthetic Slice 21 assessment C', plan: 'Synthetic Slice 21 plan D',
  })]
  tables.consultation_summaries = []
  tables.patient_publications = []
  tables.patient_account_links = [row('portal_link', {
    user_id: 'portal_test', patient_id: 'patient_test', status: 'active', verified_at: '2026-01-01T00:00:00Z',
  })]
  let calls = 0
  globalThis.fetch = async (url, init) => {
    if (new URL(url).hostname === 'provider.test') {
      calls++
      return ok({ choices: [{ message: { content: JSON.stringify({ sections: ['complaint', 'findings'] }) } }] })
    }
    return stub.fetch(url, init)
  }
  const path = '/consultation-summary/enc_consult'
  assert.equal((await invoke(ai, 'triage_test', path, 'GET')).status, 403)
  assert.equal((await invoke(ai, 'doctor_test', path, 'GET')).body.providerConfigured, false)
  assert.equal((await invoke(ai, 'doctor_test', path + '/request', 'POST', { requestId: 'summary-request' })).status, 503)
  assert.equal(calls, 0)
  process.env.AI_CONSULTATION_SUMMARY_ENABLED = 'true'
  process.env.AI_CONSULTATION_SUMMARY_SYNTHETIC_ENCOUNTERS = ''
  assert.equal((await invoke(ai, 'doctor_test', path + '/request', 'POST', { requestId: 'summary-request' })).status, 503)
  assert.equal(calls, 0)
  process.env.AI_CONSULTATION_SUMMARY_SYNTHETIC_ENCOUNTERS = 'enc_consult'
  tables.consultation_notes[0].data.complaint = 'Not an exact synthetic marker'
  assert.equal((await invoke(ai, 'doctor_test', path + '/request', 'POST', { requestId: 'summary-request' })).status, 503)
  assert.equal(calls, 0)
  tables.consultation_notes[0].data.complaint = 'Synthetic Slice 21 complaint A'
  const draft = await invoke(ai, 'doctor_test', path + '/request', 'POST', { requestId: 'summary-request' })
  assert.equal(draft.status, 201)
  assert.equal(draft.body.summary.status, 'draft')
  assert.equal(tables.patient_publications.length, 0)
  assert.equal((await invoke(ai, 'portal_test', path, 'GET')).status, 403)
  const beforeRelease = await invoke(patient, 'portal_test', '/publications', 'GET')
  assert.equal(beforeRelease.status, 200)
  assert.deepEqual(beforeRelease.body.publications, [])
  const edited = await invoke(ai, 'doctor_test', path + '/edit', 'POST', { requestId: 'edit', baseRevision: 1, summaryText: 'Synthetic reviewed text' })
  assert.equal(edited.status, 201)
  const sign = { requestId: 'sign', baseRevision: 2, reviewed: true }
  assert.equal((await invoke(ai, 'doctor_test', path + '/sign', 'POST', sign)).status, 201)
  assert.equal(tables.patient_publications.length, 1)
  assert.equal(tables.patient_publications[0].data.released_content, 'Synthetic reviewed text')
  const released = await invoke(patient, 'portal_test', '/publications', 'GET')
  assert.equal(released.status, 200)
  assert.equal(released.body.publications.length, 1)
  assert.equal(released.body.publications[0].releasedContent, 'Synthetic reviewed text')
  assert.equal(released.body.publications[0].summaryText, undefined)
  assert.equal(released.body.publications[0].ai_run_id, undefined)
  assert.equal((await invoke(ai, 'doctor_test', path + '/sign', 'POST', sign)).status, 200)
  assert.equal(calls, 1)
  tables.care_assignments.find((record) => record.$id === 'doctor_assignment').data.ended_at = '2026-02-01T00:00:00Z'
  assert.equal((await invoke(ai, 'doctor_test', path, 'GET')).status, 403)
})

function createStub() {
  const tables = {
    staff_profiles: [
      row('triage_profile', { user_id: 'triage_test', facility_id: 'facility_test', active: true, provisioning_state: 'active' }),
      row('triage_other_profile', { user_id: 'triage_other', facility_id: 'facility_test', active: true, provisioning_state: 'active' }),
      row('doctor_profile', { user_id: 'doctor_test', facility_id: 'facility_test', active: true, provisioning_state: 'active' }),
    ],
    facilities: [row('facility_test', {
      active: true,
      urgency_scheme: JSON.stringify({
        label: 'Synthetic urgency scheme',
        status: 'synthetic_unvalidated',
        levels: [
          { key: 'routine', label: 'Routine', rank: 10 },
          { key: 'urgent', label: 'Urgent', rank: 20 },
        ],
      }),
    })],
    departments: [
      row('triage_dept', { facility_id: 'facility_test', active: true, claim_role: 'triage_nurse', team_id: 'triage_team' }),
      row('doctor_dept', { facility_id: 'facility_test', active: true, claim_role: 'doctor', team_id: 'doctor_team' }),
    ],
    encounters: [
      row('enc_triage', {
        facility_id: 'facility_test', status: 'awaiting_triage', care_stage: 'awaiting_triage',
        patient_id: 'patient_test', kind: 'walk_in', version: 1,
      }),
      row('enc_no_assignment', {
        facility_id: 'facility_test', status: 'awaiting_triage', care_stage: 'awaiting_triage',
        patient_id: 'patient_test', kind: 'walk_in', version: 1,
      }),
    ],
    tasks: [
      row('tsk_triage', {
        facility_id: 'facility_test', encounter_id: 'enc_triage', kind: 'triage',
        department_id: 'triage_dept', status: 'claimed', claimed_by: 'triage_test', version: 2,
      }),
      row('tsk_no_assignment', {
        facility_id: 'facility_test', encounter_id: 'enc_no_assignment', kind: 'triage',
        department_id: 'triage_dept', status: 'claimed', claimed_by: 'triage_test', version: 2,
      }),
    ],
    care_assignments: [
      row('ca_triage', {
        facility_id: 'facility_test', encounter_id: 'enc_triage', user_id: 'triage_test',
        role: 'triage_nurse', source_task_id: 'tsk_triage', ended_at: null,
      }),
    ],
    ai_runs: [],
    audit_events: [],
    command_receipts: [],
  }
  const transactions = new Map()
  let nextTransaction = 0
  const teamRoles = {
    triage_test: { triage_team: ['triage_nurse'] },
    triage_other: { triage_team: ['triage_nurse'] },
    doctor_test: { doctor_team: ['doctor'] },
  }

  async function fetch(input, init = {}) {
    const url = new URL(input)
    const path = url.pathname
    const method = init.method || 'GET'
    const body = init.body ? JSON.parse(init.body) : {}
    if (path === '/v1/account' && method === 'GET') {
      const jwt = new Headers(init.headers).get('X-Appwrite-JWT')
      const userId = jwt === 'triage_other-jwt' ? 'triage_other'
        : jwt === 'doctor_test-jwt' ? 'doctor_test' : jwt === 'portal_test-jwt' ? 'portal_test' : 'triage_test'
      return ok({ $id: userId })
    }
    if (path === '/v1/tablesdb/transactions' && method === 'POST') {
      const id = `tx_${++nextTransaction}`
      transactions.set(id, [])
      return ok({ $id: id })
    }
    const txMatch = path.match(/^\/v1\/tablesdb\/transactions\/([^/]+)$/)
    if (txMatch && method === 'PATCH') {
      const writes = transactions.get(txMatch[1]) || []
      if (body.commit) {
        if (writes.some(({ table, row, update }) => !update && tables[table].some((existing) => existing.$id === row.$id))) return fail(409, 'row_already_exists')
        for (const { table, row, update } of writes) {
          if (update) Object.assign(tables[table].find((existing) => existing.$id === row.$id).data, row.data)
          else tables[table].push(row)
        }
      }
      transactions.delete(txMatch[1])
      return ok({ $id: txMatch[1] })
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
    const tableMatch = path.match(/^\/v1\/tablesdb\/test-database\/tables\/([^/]+)\/rows(?:\/([^/]+))?$/)
    if (!tableMatch) return fail(404, 'not_found')
    const [, table, rowId] = tableMatch
    tables[table] ||= []
    if (method === 'GET' && rowId) {
      const found = tables[table].find((item) => item.$id === rowId)
      return found ? ok(found) : fail(404, 'row_not_found')
    }
    if (method === 'GET') {
      const queries = url.searchParams.getAll('queries[]').map((query) => JSON.parse(query))
      let rows = tables[table].filter((item) => matches(item, queries))
      const ordered = queries.find((query) => query.method === 'orderDesc')
      if (ordered) rows = [...rows].sort((a, b) => String((b.data ?? b)[ordered.attribute])
        .localeCompare(String((a.data ?? a)[ordered.attribute])))
      const limit = queries.find((query) => query.method === 'limit')
      if (limit) rows = rows.slice(0, Number(limit.values[0]))
      return ok({ rows, total: rows.length })
    }
    if (method === 'POST') {
      const created = row(body.rowId, body.data)
      if (tables[table].some((existing) => existing.$id === created.$id)) return fail(409, 'row_already_exists')
      const txId = body.transactionId || url.searchParams.get('transactionId')
      if (txId) transactions.get(txId).push({ table, row: created })
      else tables[table].push(created)
      return ok(created)
    }
    if (method === 'PATCH' && rowId) {
      const existing = tables[table].find((record) => record.$id === rowId)
      if (!existing) return fail(404, 'row_not_found')
      const txId = body.transactionId || url.searchParams.get('transactionId')
      if (txId) transactions.get(txId).push({ table, row: row(rowId, body.data), update: true })
      else Object.assign(existing.data, body.data)
      return ok(existing)
    }
    if (method === 'DELETE' && rowId) {
      tables[table] = tables[table].filter((record) => record.$id !== rowId)
      return ok({})
    }
    return fail(405, 'method_not_allowed')
  }
  return { fetch, tables }
}

function matches(item, queries) {
  const data = item.data ?? item
  return queries.every((filter) => {
    if (filter.method === 'equal') return filter.values.includes(data[filter.attribute])
    if (filter.method === 'isNull') return data[filter.attribute] === null || data[filter.attribute] === undefined
    return true
  })
}

async function invoke(fn, userId, path, method, body = {}, extraHeaders = {}, runtimeFields = {}) {
  let result
  await fn({
    req: {
      method, path, ...runtimeFields,
      headers: {
        'x-appwrite-user-jwt': `${userId}-jwt`,
        'x-appwrite-key': 'function-key',
        ...extraHeaders,
      },
      body: JSON.stringify(body), bodyJson: body,
    },
    res: { json(payload, status) { result = { body: payload, status }; return result } },
    error(message) { throw new Error(message) },
  })
  return result
}

function row($id, data) { return { $id, data } }

function ok(payload) {
  return new Response(JSON.stringify(payload), { status: 200 })
}

function fail(status, type) {
  return new Response(JSON.stringify({ type }), { status })
}
