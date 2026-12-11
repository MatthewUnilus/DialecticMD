import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSummaryHandler } from '../src/consultation-summary.js'

const row = ($id, data) => ({ $id, data })
function fixture() {
  const tables = {
    staff_profiles: [row('profile', { user_id: 'doctor', facility_id: 'f', active: true, provisioning_state: 'active' }),
      row('reader-profile', { user_id: 'reader', facility_id: 'f', active: true, provisioning_state: 'active' })],
    facilities: [row('f', { active: true })],
    departments: [row('d', { facility_id: 'f', active: true, claim_role: 'doctor', team_id: 'doctor-team' }),
      row('lab', { facility_id: 'f', active: true, claim_role: 'lab_staff', team_id: 'lab-team' })],
    encounters: [row('enc', { facility_id: 'f', patient_id: 'p', treating_doctor_user_id: 'doctor', status: 'in_consultation', version: 3 })],
    patients: [row('p', { facility_id: 'f' })],
    care_assignments: [row('assignment', { facility_id: 'f', encounter_id: 'enc', user_id: 'doctor', role: 'doctor', department_id: 'd', scope: 'encounter', ended_at: null }),
      row('reader-assignment', { facility_id: 'f', encounter_id: 'enc', user_id: 'reader', role: 'lab_staff', department_id: 'lab', scope: 'task', source_task_id: 'task', ended_at: null })],
    tasks: [row('task', { facility_id: 'f', encounter_id: 'enc', department_id: 'lab', claimed_by: 'reader', status: 'claimed' })],
    consultation_notes: [row('note', { facility_id: 'f', patient_id: 'p', encounter_id: 'enc', revision: 1, status: 'signed', signed_at: '2026-01-01', recorded_at: '2026-01-01', complaint: 'Synthetic source A', findings: 'Synthetic source B', assessment: 'Synthetic source C', plan: 'Synthetic source D' })],
    consultation_summaries: [], patient_publications: [], command_receipts: [], ai_runs: [], audit_events: [], user_signals: [], patient_account_links: [],
  }
  const transactions = new Map()
  let sequence = 0, providerCalls = 0, failPublicationAudit = false
  const conflict = () => Object.assign(new Error('conflict'), { status: 409 })
  const data = (record) => record.data
  const deps = {
    getRow: async (table, id) => tables[table].find((record) => record.$id === id) ?? null,
    listRows: async (table, queries) => {
      let rows = tables[table].filter((record) => queries.every((query) => query.method === 'equal'
        ? query.values.includes(data(record)[query.attribute]) : query.method === 'isNull' ? data(record)[query.attribute] == null : true))
      if (queries.some((query) => query.method === 'orderDesc')) rows = [...rows].sort((a, b) => data(b).revision - data(a).revision)
      return { rows: rows.slice(0, queries.find((query) => query.method === 'limit')?.values[0] ?? 100) }
    },
    listTeamMemberships: async (team, userId) => ({ memberships: team === 'doctor-team' && userId === 'doctor'
      ? [{ userId, roles: ['doctor'], confirm: true }] : team === 'lab-team' && userId === 'reader'
        ? [{ userId, roles: ['lab_staff'], confirm: true }] : [] }),
    createRow: async (table, id, payload, tx) => {
      if (tables[table].some((record) => record.$id === id)) throw conflict()
      const record = row(id, payload)
      if (tx) transactions.get(tx).push(() => {
        if (tables[table].some((item) => item.$id === id)) throw conflict()
        tables[table].push(record)
      })
      else tables[table].push(record)
      return record
    },
    updateRow: async (table, id, payload, tx) => transactions.get(tx).push(() => Object.assign(tables[table].find((record) => record.$id === id).data, payload)),
    deleteRow: async (table, id) => { tables[table] = tables[table].filter((record) => record.$id !== id) },
    createTransaction: async () => { const id = String(++sequence); transactions.set(id, []); return { $id: id } },
    commitTransaction: async (id) => {
      const snapshot = structuredClone(tables)
      try { for (const write of transactions.get(id)) write() }
      catch (cause) { Object.assign(tables, snapshot); throw cause }
      finally { transactions.delete(id) }
    },
    rollbackTransaction: async (id) => transactions.delete(id),
    reauthenticate: async () => true,
    generate: async () => { providerCalls++; return { sections: ['complaint', 'findings'] } },
    provider: { provider: 'synthetic-mock', model: 'mock' },
    audit: async (_actor, action) => {
      if (action === 'patient_publication_released' && failPublicationAudit) throw new Error('synthetic audit failure')
    },
  }
  const handler = createSummaryHandler(deps)
  const call = (actorId, action, body = {}) => handler({ actorId, encounterId: 'enc', action, body })
  return { tables, deps, call, providerCalls: () => providerCalls, failPublicationAudit: () => { failPublicationAudit = true } }
}

test('draft persists, permitted care reader sees draft, only doctor edits/signs, publication immutable and exact replay', async () => {
  const app = fixture()
  const request = { requestId: 'req1' }
  assert.equal((await app.call('patient', 'read')).status, 403)
  assert.equal((await app.call('reader', 'request', request)).status, 403)
  const draft = await app.call('doctor', 'request', request)
  assert.equal(draft.status, 201)
  assert.equal(draft.body.summary.status, 'draft')
  assert.equal(app.tables.patient_publications.length, 0)
  assert.equal((await app.call('reader', 'read')).body.summary.status, 'draft')
  assert.equal((await app.call('doctor', 'request', request)).status, 200)
  assert.equal(app.providerCalls(), 1)
  const edit = { requestId: 'edit1', baseRevision: 1, summaryText: 'Synthetic reviewed draft' }
  assert.equal((await app.call('reader', 'edit', edit)).status, 403)
  const edited = await app.call('doctor', 'edit', edit)
  assert.equal(edited.status, 201)
  assert.equal(app.tables.consultation_summaries.length, 2)
  const sign = { requestId: 'sign1', baseRevision: 2, reviewed: true }
  assert.equal((await app.call('doctor', 'sign', { ...sign, reviewed: false })).status, 400)
  const signed = await app.call('doctor', 'sign', sign)
  assert.equal(signed.status, 201)
  assert.equal(signed.body.summary.status, 'signed')
  assert.equal(app.tables.patient_publications.length, 1)
  assert.equal(app.tables.patient_publications[0].data.released_content, edit.summaryText)
  assert.equal((await app.call('doctor', 'sign', sign)).status, 200)
  assert.equal((await app.call('doctor', 'sign', { ...sign, baseRevision: 1 })).status, 409)
  assert.equal((await app.call('doctor', 'edit', { ...edit, requestId: 'other' })).status, 409)
  assert.equal(app.tables.patient_publications.length, 1)
  app.tables.care_assignments[0].data.ended_at = '2026-02-01'
  assert.equal((await app.call('doctor', 'sign', sign)).status, 403)
})

test('stale source refuses edit/sign; invalid provider output is never stored as a draft', async () => {
  const app = fixture()
  assert.equal((await app.call('doctor', 'request', { requestId: 'req1' })).status, 201)
  app.tables.consultation_notes.push(row('note2', { ...app.tables.consultation_notes[0].data, revision: 2, status: 'amended' }))
  assert.equal((await app.call('doctor', 'read')).body.summary.stale, true)
  assert.equal((await app.call('doctor', 'edit', { requestId: 'edit', baseRevision: 1, summaryText: 'Synthetic edit' })).status, 409)
  assert.equal((await app.call('doctor', 'sign', { requestId: 'sign', baseRevision: 1, reviewed: true })).status, 409)
  assert.equal(app.tables.patient_publications.length, 0)
  app.deps.generate = async () => ({ sections: ['fabricated'] })
  assert.equal((await app.call('doctor', 'request', { requestId: 'req2' })).status, 502)
  assert.equal((await app.call('doctor', 'request', { requestId: 'req2' })).status, 502)
  assert.equal(app.tables.consultation_summaries.length, 1)
})

test('concurrent requests make one provider call; competing sign commands cannot publish twice', async () => {
  const app = fixture()
  const request = { requestId: 'request' }
  const requested = await Promise.all([app.call('doctor', 'request', request), app.call('doctor', 'request', request)])
  assert.ok(requested.some((response) => response.status === 201))
  assert.equal(app.providerCalls(), 1)
  assert.equal(app.tables.consultation_summaries.length, 1)
  const signed = await Promise.all([
    app.call('doctor', 'sign', { requestId: 'sign-a', baseRevision: 1, reviewed: true }),
    app.call('doctor', 'sign', { requestId: 'sign-b', baseRevision: 1, reviewed: true }),
  ])
  assert.deepEqual(signed.map((response) => response.status).sort(), [201, 409])
  assert.equal(app.tables.patient_publications.length, 1)
  assert.equal(app.tables.consultation_summaries.filter((record) => record.data.status === 'signed').length, 1)
})

test('authorization and source are checked again after provider completion', async () => {
  const app = fixture()
  app.deps.generate = async () => {
    app.tables.care_assignments[0].data.ended_at = '2026-02-02'
    return { sections: ['complaint'] }
  }
  assert.equal((await app.call('doctor', 'request', { requestId: 'request' })).status, 403)
  assert.equal(app.tables.consultation_summaries.length, 0)
  const stale = fixture()
  stale.deps.generate = async () => {
    stale.tables.consultation_notes.push(row('note2', { ...stale.tables.consultation_notes[0].data, revision: 2, status: 'amended' }))
    return { sections: ['complaint'] }
  }
  assert.equal((await stale.call('doctor', 'request', { requestId: 'request' })).status, 409)
  assert.equal(stale.tables.consultation_summaries.length, 0)
})

test('failed publication audit rolls back the signed revision and publication; released task loses read access', async () => {
  const app = fixture()
  assert.equal((await app.call('doctor', 'request', { requestId: 'request' })).status, 201)
  app.tables.tasks[0].data.status = 'completed'
  assert.equal((await app.call('reader', 'read')).status, 403)
  app.failPublicationAudit()
  await assert.rejects(app.call('doctor', 'sign', { requestId: 'sign', baseRevision: 1, reviewed: true }), /synthetic audit failure/)
  assert.equal(app.tables.consultation_summaries.length, 1)
  assert.equal(app.tables.consultation_summaries[0].data.status, 'draft')
  assert.equal(app.tables.patient_publications.length, 0)
})

test('publication uses encounter-wide revision without superseding a different publication kind', async () => {
  const app = fixture()
  app.tables.patient_publications.push(row('prior-pub', { encounter_id: 'enc', facility_id: 'f', patient_id: 'p', kind: 'instructions', revision: 3 }))
  assert.equal((await app.call('doctor', 'request', { requestId: 'request' })).status, 201)
  assert.equal((await app.call('doctor', 'sign', { requestId: 'sign', baseRevision: 1, reviewed: true })).status, 201)
  assert.equal(app.tables.patient_publications[1].data.revision, 4)
  assert.equal(app.tables.patient_publications[1].data.supersedes_id, null)
  assert.equal(app.tables.patient_publications[0].data.revision, 3)
})

test('read response does not disclose a draft after care is revoked during its audit', async () => {
  const app = fixture()
  assert.equal((await app.call('doctor', 'request', { requestId: 'request' })).status, 201)
  app.deps.audit = async (_actor, action) => {
    if (action === 'consultation_summary_viewed') app.tables.care_assignments[1].data.ended_at = '2026-02-03'
  }
  // A new handler captures the instrumented audit dependency.
  const read = await createSummaryHandler(app.deps)({ actorId: 'reader', encounterId: 'enc', action: 'read' })
  assert.equal(read.status, 403)
  assert.equal(read.body.summary, undefined)
})

test('read detects a source revision change during its audit rather than returning a fresh-looking draft', async () => {
  const app = fixture()
  assert.equal((await app.call('doctor', 'request', { requestId: 'request' })).status, 201)
  app.deps.audit = async (_actor, action) => {
    if (action === 'consultation_summary_viewed') app.tables.consultation_notes.push(row('new-note', { ...app.tables.consultation_notes[0].data, revision: 2, status: 'amended' }))
  }
  const read = await createSummaryHandler(app.deps)({ actorId: 'doctor', encounterId: 'enc', action: 'read' })
  assert.equal(read.status, 200)
  assert.equal(read.body.summary.stale, true)
})

test('transaction creation failure releases the source lock so signing can retry', async () => {
  const app = fixture()
  assert.equal((await app.call('doctor', 'request', { requestId: 'request' })).status, 201)
  const createTransaction = app.deps.createTransaction
  app.deps.createTransaction = async () => { throw Object.assign(new Error('transaction unavailable'), { status: 503 }) }
  const handler = createSummaryHandler(app.deps)
  const sign = { requestId: 'sign', baseRevision: 1, reviewed: true }
  await assert.rejects(handler({ actorId: 'doctor', encounterId: 'enc', action: 'sign', body: sign }), /transaction unavailable/)
  assert.equal(app.tables.command_receipts.filter((record) => record.data.command_name === 'consultation_source_lock').length, 0)
  app.deps.createTransaction = createTransaction
  assert.equal((await app.call('doctor', 'sign', sign)).status, 201)
  assert.equal(app.tables.patient_publications.length, 1)
})

test('sign rechecks current care after auditing and rolls back a revoked doctor', async () => {
  const app = fixture()
  assert.equal((await app.call('doctor', 'request', { requestId: 'request' })).status, 201)
  app.deps.audit = async (_actor, action) => {
    if (action === 'consultation_summary_sign') app.tables.staff_profiles[0].data.active = false
  }
  const sign = { requestId: 'sign', baseRevision: 1, reviewed: true }
  const response = await createSummaryHandler(app.deps)({ actorId: 'doctor', encounterId: 'enc', action: 'sign', body: sign })
  assert.equal(response.status, 403)
  assert.equal(response.body.summary, undefined)
  assert.equal(app.tables.patient_publications.length, 0)
  assert.equal(app.tables.consultation_summaries.length, 1)
  assert.equal(app.tables.command_receipts.some((record) => record.data.command_name === 'consultation_summary_sign'), false)
})

test('revocation immediately after commit withholds clinical response and preserves exactly-once signing', async () => {
  const app = fixture()
  assert.equal((await app.call('doctor', 'request', { requestId: 'request' })).status, 201)
  const commit = app.deps.commitTransaction
  app.deps.commitTransaction = async (id) => {
    await commit(id)
    app.tables.staff_profiles[0].data.active = false
  }
  const sign = { requestId: 'sign', baseRevision: 1, reviewed: true }
  const response = await createSummaryHandler(app.deps)({ actorId: 'doctor', encounterId: 'enc', action: 'sign', body: sign })
  assert.equal(response.status, 403)
  assert.equal(response.body.summary, undefined)
  assert.equal(app.tables.patient_publications.length, 1)
  assert.equal(app.tables.consultation_summaries.filter((record) => record.data.status === 'signed').length, 1)
  app.tables.staff_profiles[0].data.active = true
  assert.equal((await app.call('doctor', 'sign', sign)).status, 200)
  assert.equal(app.tables.patient_publications.length, 1)
})

test('temporary source lock contention does not consume the provider request ID', async () => {
  const app = fixture()
  const createRow = app.deps.createRow
  let contend = true
  app.deps.createRow = async (table, id, payload, ...rest) => {
    if (payload.command_name === 'consultation_source_lock' && contend) {
      contend = false
      throw Object.assign(new Error('source busy'), { status: 409 })
    }
    return createRow(table, id, payload, ...rest)
  }
  const handler = createSummaryHandler(app.deps)
  const request = { actorId: 'doctor', encounterId: 'enc', action: 'request', body: { requestId: 'request' } }
  assert.equal((await handler(request)).body.error, 'consultation_source_busy')
  assert.equal(app.providerCalls(), 0)
  assert.equal(app.tables.command_receipts.some((record) => record.data.command_name === 'reserve_consultation_summary'), false)
  assert.equal((await handler(request)).status, 201)
  assert.equal((await handler(request)).status, 200)
  assert.equal(app.providerCalls(), 1)
  assert.equal(app.tables.consultation_summaries.length, 1)
})

test('uncertain rollback retains the source lock and prevents competing publication', async () => {
  const app = fixture()
  assert.equal((await app.call('doctor', 'request', { requestId: 'request' })).status, 201)
  app.failPublicationAudit()
  app.deps.rollbackTransaction = async () => { throw new Error('rollback outcome unknown') }
  const handler = createSummaryHandler(app.deps)
  const sign = { actorId: 'doctor', encounterId: 'enc', action: 'sign', body: { requestId: 'sign', baseRevision: 1, reviewed: true } }
  await assert.rejects(handler(sign), /synthetic audit failure/)
  assert.equal(app.tables.command_receipts.filter((record) => record.data.command_name === 'consultation_source_lock').length, 1)
  assert.equal((await handler({ ...sign, body: { ...sign.body, requestId: 'competing-sign' } })).body.error, 'consultation_source_busy')
  assert.equal(app.tables.patient_publications.length, 0)
})

test('provider failure releases source lock but preserves the exactly-once provider reservation', async () => {
  const app = fixture()
  const generate = app.deps.generate
  app.deps.generate = async () => { await generate(); return { sections: ['fabricated'] } }
  const request = { requestId: 'request' }
  assert.equal((await app.call('doctor', 'request', request)).status, 502)
  assert.equal(app.tables.command_receipts.filter((record) => record.data.command_name === 'consultation_source_lock').length, 0)
  assert.equal(app.tables.command_receipts.filter((record) => record.data.command_name === 'reserve_consultation_summary').length, 1)
  assert.equal((await app.call('doctor', 'request', request)).status, 502)
  assert.equal(app.providerCalls(), 1)
  assert.equal(app.tables.consultation_summaries.length, 0)
})

test('signed receipt replay rejects mismatched patient publication lineage', async () => {
  const app = fixture()
  assert.equal((await app.call('doctor', 'request', { requestId: 'request' })).status, 201)
  const sign = { requestId: 'sign', baseRevision: 1, reviewed: true }
  assert.equal((await app.call('doctor', 'sign', sign)).status, 201)
  app.tables.patient_publications[0].data.patient_id = 'other-patient'
  const replay = await app.call('doctor', 'sign', sign)
  assert.equal(replay.status, 409)
  assert.equal(replay.body.summary, undefined)
})
