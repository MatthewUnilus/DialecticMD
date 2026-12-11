import { createHash } from 'node:crypto'

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const key = (prefix, value) => prefix + digest(value).slice(0, 24)
const data = (row) => row?.data ?? row
const eq = (attribute, value) => ({ method: 'equal', attribute, values: [value] })
const limit = (count) => ({ method: 'limit', values: [count] })
const latest = { method: 'orderDesc', attribute: 'revision' }
const fields = ['complaint', 'findings', 'assessment', 'plan']
const roles = ['doctor', 'triage_nurse', 'lab_staff', 'pharmacist', 'ward_nurse']
const promptVersion = 'consultation-extractive-v1'
const result = (status, body) => ({ status, body })
const fail = (status, error) => result(status, { error })
const validId = (value) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(value)

// The provider selects complete clinician-authored sections, never generates clinical
// claims. The doctor must separately review/edit text before any patient release.
export function extractSummary(output, source) {
  if (!output || Array.isArray(output) || Object.keys(output).length !== 1 || !Array.isArray(output.sections)) return null
  if (!output.sections.length || output.sections.length > fields.length || new Set(output.sections).size !== output.sections.length ||
      output.sections.some((name) => !fields.includes(name) || !source[name])) return null
  const text = fields.filter((name) => output.sections.includes(name)).map((name) => name + ': ' + source[name]).join('\n\n')
  return text.length <= 8000 ? text : null
}

export function createSummaryHandler(deps) {
  const { getRow, listRows, listTeamMemberships, createRow, updateRow, deleteRow, createTransaction,
    commitTransaction, rollbackTransaction, audit } = deps
  const now = () => new Date().toISOString()
  async function access(actorId, encounterId, write, tx) {
    if (!await deps.reauthenticate(actorId)) return null
    const profiles = await listRows('staff_profiles', [eq('user_id', actorId), limit(2)], tx)
    const profile = profiles.rows.length === 1 ? data(profiles.rows[0]) : null
    if (!profile?.active || profile.provisioning_state !== 'active') return null
    const facility = data(await getRow('facilities', profile.facility_id, tx))
    const encounter = data(await getRow('encounters', encounterId, tx))
    if (!facility?.active || !encounter || encounter.facility_id !== profile.facility_id) return null
    const patient = data(await getRow('patients', encounter.patient_id, tx))
    if (!patient || patient.facility_id !== profile.facility_id) return null
    const assignments = await listRows('care_assignments', [
      eq('facility_id', profile.facility_id), eq('encounter_id', encounterId), eq('user_id', actorId),
      { method: 'isNull', attribute: 'ended_at' }, limit(100),
    ], tx)
    if (assignments.rows.length === 100) return null
    for (const row of assignments.rows) {
      const assignment = data(row)
      if (assignment.ended_at || !roles.includes(assignment.role)) continue
      const department = data(await getRow('departments', assignment.department_id, tx))
      if (!department?.active || department.facility_id !== profile.facility_id || department.claim_role !== assignment.role || !department.team_id) continue
      const membership = await listTeamMemberships(department.team_id, actorId)
      if (!membership.memberships?.some((entry) => entry.userId === actorId && entry.confirm !== false && entry.roles?.includes(assignment.role))) continue
      const treating = assignment.role === 'doctor' && assignment.scope === 'encounter' && encounter.treating_doctor_user_id === actorId
      if (write && (!treating || encounter.status !== 'in_consultation')) continue
      if (!treating) {
        if (assignment.scope !== 'task' || !assignment.source_task_id) continue
        const task = data(await getRow('tasks', assignment.source_task_id, tx))
        if (!task || task.facility_id !== profile.facility_id || task.encounter_id !== encounterId ||
            task.department_id !== assignment.department_id || (task.responsible_department_id && task.responsible_department_id !== assignment.department_id) ||
            task.claimed_by !== actorId || !['claimed', 'in_progress'].includes(task.status)) continue
      }
      return { encounter, assignmentId: row.$id, facilityId: profile.facility_id, canWrite: treating && encounter.status === 'in_consultation' }
    }
    return null
  }
  async function source(auth, encounterId, tx) {
    const rows = await listRows('consultation_notes', [eq('facility_id', auth.facilityId), eq('encounter_id', encounterId), latest, limit(1)], tx)
    const row = rows.rows[0], note = data(row)
    if (!note || note.facility_id !== auth.facilityId || note.encounter_id !== encounterId ||
        !Number.isInteger(note.revision) || !['signed', 'amended'].includes(note.status) || !note.signed_at || note.patient_id !== auth.encounter.patient_id) return null
    const sections = Object.fromEntries(fields.map((name) => [name, typeof note[name] === 'string' ? note[name].trim() : '']))
    if (fields.some((name) => !sections[name] || sections[name].length > 4000)) return null
    return { id: row.$id, revision: note.revision, fingerprint: digest({ id: row.$id, revision: note.revision, signedAt: note.signed_at, recordedAt: note.recorded_at, sections }), sections }
  }
  async function current(auth, encounterId, tx) {
    const rows = await listRows('consultation_summaries', [eq('facility_id', auth.facilityId), eq('encounter_id', encounterId), latest, limit(1)], tx)
    const row = rows.rows[0]
    if (row && (data(row).facility_id !== auth.facilityId || data(row).encounter_id !== encounterId || data(row).patient_id !== auth.encounter.patient_id)) {
      throw new Error('summary lineage mismatch')
    }
    return row ?? null
  }
  function view(row, note) {
    if (!row) return null
    const summary = data(row)
    return { id: row.$id, status: summary.status, revision: summary.revision,
      summaryText: summary.summary_text, noteVersionId: summary.note_version_id, noteRevision: summary.note_revision,
      stale: summary.source_fingerprint !== note?.fingerprint, signedAt: summary.signed_at || '' }
  }
  async function writeReceipt(id, actorId, action, requestId, fingerprint, resourceIds, tx) {
    return createRow('command_receipts', id, {
      actor_user_id: actorId, command_name: 'consultation_summary_' + action, idempotency_key: requestId,
      request_fingerprint: fingerprint, status: 'completed', resulting_resource_ids: resourceIds.join(','),
    }, tx)
  }
  async function signal(userId, tx) {
    const id = 'sig_' + createHash('sha256').update(userId).digest('hex').slice(0, 24)
    let row = await getRow('user_signals', id)
    if (!row) {
      try { row = await createRow('user_signals', id, { recipient_user_id: userId, revision: 1, changed_at: now() }, undefined, ['read("user:' + userId + '")']) }
      catch (cause) { if (cause.status !== 409) throw cause; row = await getRow('user_signals', id) }
    }
    if (data(row)?.recipient_user_id !== userId) throw new Error('signal mismatch')
    await updateRow('user_signals', id, { revision: Number(data(row).revision) + 1, changed_at: now() }, tx)
  }

  return async function handle({ actorId, encounterId, action, body = {} }) {
    if (!validId(encounterId) || !['read', 'request', 'edit', 'sign'].includes(action)) return fail(400, 'summary_request_invalid')
    const auth = await access(actorId, encounterId, action !== 'read')
    if (!auth) return fail(403, 'active_care_required')
    const note = await source(auth, encounterId)
    const prior = await current(auth, encounterId)
    const previous = data(prior)
    if (action === 'read') {
      const freshAuth = await access(actorId, encounterId, false)
      if (!freshAuth || freshAuth.assignmentId !== auth.assignmentId) return fail(403, 'active_care_required')
      if (prior) await audit(actorId, 'consultation_summary_viewed', encounterId, 'success', 'care_assignment', prior.$id, undefined, 'consultation_summary', prior.$id)
      const latestNote = await source(freshAuth, encounterId)
      const latestSummary = await current(freshAuth, encounterId)
      const finalAuth = await access(actorId, encounterId, false)
      if (!finalAuth || finalAuth.assignmentId !== auth.assignmentId || finalAuth.encounter.patient_id !== auth.encounter.patient_id) return fail(403, 'active_care_required')
      // A newly committed summary needs its own audited read, not the earlier
      // revision's audit event. A changed source makes the existing draft stale.
      if (latestSummary?.$id !== prior?.$id) return fail(409, 'summary_revision_conflict')
      return result(200, { summary: view(latestSummary, latestNote), canWrite: finalAuth.canWrite, sourceReady: Boolean(latestNote), providerConfigured: Boolean(deps.provider && (!deps.providerAllowed || deps.providerAllowed(encounterId, latestNote))) })
    }
    if (!validId(body.requestId)) return fail(400, 'request_id_required')
    const baseRevision = body.baseRevision
    if (action !== 'request' && (!Number.isInteger(baseRevision) || baseRevision < 1)) return fail(400, 'base_revision_required')
    const edited = typeof body.summaryText === 'string' ? body.summaryText.trim() : ''
    if (action === 'edit' && (!edited || edited.length > 8000)) return fail(400, 'summary_text_invalid')
    if (action === 'sign' && body.reviewed !== true) return fail(400, 'review_confirmation_required')
    if (!note) return fail(409, 'signed_note_required')
    const requestId = body.requestId
    const receiptId = key('rcp_', [actorId, 'summary', action, requestId])
    const fingerprint = digest({ encounterId, action, source: note.fingerprint, baseRevision, edited: action === 'edit' ? edited : '', reviewed: action === 'sign' })
    const replay = async () => {
      const marker = data(await getRow('command_receipts', receiptId))
      if (!marker) return null
      if (marker.actor_user_id !== actorId || marker.command_name !== 'consultation_summary_' + action || marker.status !== 'completed' || marker.request_fingerprint !== fingerprint) return fail(409, 'request_id_conflict')
      const freshAuth = await access(actorId, encounterId, true)
      if (!freshAuth) return fail(403, 'active_care_required')
      const freshSource = await source(freshAuth, encounterId)
      if (freshSource?.fingerprint !== note.fingerprint) return fail(409, 'summary_source_stale')
      const [summaryId, publicationId] = String(marker.resulting_resource_ids).split(',')
      const saved = await getRow('consultation_summaries', summaryId)
      const savedData = data(saved)
      if (!saved || savedData.encounter_id !== encounterId || savedData.facility_id !== freshAuth.facilityId || savedData.patient_id !== freshAuth.encounter.patient_id || savedData.source_fingerprint !== freshSource.fingerprint || savedData.note_version_id !== freshSource.id || savedData.note_revision !== freshSource.revision) return fail(409, 'summary_receipt_invalid')
      if (action === 'sign') {
        if (!publicationId || savedData.status !== 'signed' || savedData.signed_by !== actorId) return fail(409, 'summary_receipt_invalid')
        const publication = data(await getRow('patient_publications', publicationId))
        if (!publication || publication.facility_id !== freshAuth.facilityId || publication.patient_id !== savedData.patient_id || publication.encounter_id !== encounterId || publication.kind !== 'consultation_summary' || publication.status !== 'released' || publication.source_type !== 'consultation_summary' || publication.source_id !== summaryId || publication.source_version !== savedData.revision || publication.published_by !== actorId || publication.released_content !== savedData.summary_text) return fail(409, 'summary_receipt_invalid')
      } else if (publicationId || savedData.status !== 'draft') return fail(409, 'summary_receipt_invalid')
      await audit(actorId, 'consultation_summary_viewed', encounterId, 'success', 'receipt_replay', requestId, undefined, 'consultation_summary', summaryId)
      const finalAuth = await access(actorId, encounterId, true)
      if (!finalAuth || finalAuth.assignmentId !== freshAuth.assignmentId || finalAuth.encounter.patient_id !== freshAuth.encounter.patient_id) return fail(403, 'active_care_required')
      const finalSource = await source(finalAuth, encounterId)
      if (finalSource?.fingerprint !== freshSource.fingerprint) return fail(409, 'summary_source_stale')
      return result(200, { summary: view(saved, finalSource), publicationId: publicationId || '', replayed: true })
    }
    const replayed = await replay()
    if (replayed) return replayed
    if (previous?.status === 'signed') return fail(409, 'signed_summary_immutable')
    if (action !== 'request' && (!previous || previous.revision !== baseRevision || previous.status !== 'draft')) return fail(409, 'summary_revision_conflict')
    if (action !== 'request' && previous.source_fingerprint !== note.fingerprint) return fail(409, 'summary_source_stale')

    // Serialize before reserving provider work: temporary source contention must
    // not consume a request ID or send an unnecessary external provider call.
    // Intake's note writer uses the same lock across Function processes.
    const lockId = 'sumlock_' + createHash('sha256').update(encounterId).digest('hex').slice(0, 24)
    try {
      await createRow('command_receipts', lockId, {
        actor_user_id: actorId, command_name: 'consultation_source_lock', idempotency_key: lockId,
        request_fingerprint: digest(encounterId), status: 'completed', resulting_resource_ids: '',
      })
    } catch (cause) {
      if (cause.status !== 409) throw cause
      return await replay() || fail(409, 'consultation_source_busy')
    }
    // Until a transaction exists, no clinical writes could have been staged.
    let tx, safeToRelease = true
    try {
      let text = edited, runId = previous?.ai_run_id || '', providerResult
      if (action === 'request') {
        if (!deps.provider || (deps.providerAllowed && !deps.providerAllowed(encounterId, note))) return fail(503, 'summary_provider_not_configured')
        runId = key('air_', [actorId, 'summary', requestId])
        const reservationId = key('rcp_', [actorId, 'reserve_summary', requestId])
        try {
          await createRow('command_receipts', reservationId, { actor_user_id: actorId, command_name: 'reserve_consultation_summary',
            idempotency_key: requestId, request_fingerprint: fingerprint, status: 'completed', resulting_resource_ids: runId })
        } catch (cause) {
          if (cause.status !== 409) throw cause
          const marker = data(await getRow('command_receipts', reservationId))
          if (marker?.request_fingerprint !== fingerprint) return fail(409, 'request_id_conflict')
          const completed = await replay()
          if (completed) return completed
          const run = data(await getRow('ai_runs', runId))
          if (run?.status === 'failed' && run.request_fingerprint === fingerprint && run.requester_user_id === actorId) return fail(502, 'summary_provider_failed')
          return fail(409, 'summary_request_already_reserved')
        }
        try { providerResult = await deps.generate(note.sections) } catch { providerResult = null }
        const afterProvider = await access(actorId, encounterId, true)
        if (!afterProvider || afterProvider.assignmentId !== auth.assignmentId) return fail(403, 'active_care_required')
        const afterSource = await source(afterProvider, encounterId)
        if (afterSource?.fingerprint !== note.fingerprint) return fail(409, 'summary_source_stale')
        text = extractSummary(providerResult, note.sections)
        if (!text) {
          const failedTx = await createTransaction()
          try {
            await createRow('ai_runs', runId, {
              facility_id: auth.facilityId, encounter_id: encounterId, requester_user_id: actorId, kind: 'consultation_summary',
              provider: deps.provider.provider, model: deps.provider.model, prompt_version: promptVersion,
              input_record_versions: JSON.stringify({ noteId: note.id, revision: note.revision }), request_id: requestId,
              request_fingerprint: fingerprint, status: 'failed', error_code: 'output_invalid', created_at: now(),
            }, failedTx.$id)
            await audit(actorId, 'consultation_summary_requested', encounterId, 'failure', 'output_invalid', requestId, failedTx.$id)
            await commitTransaction(failedTx.$id)
          } catch (cause) { await rollbackTransaction(failedTx.$id).catch(() => {}); throw cause }
          return fail(502, 'summary_provider_failed')
        }
      } else if (action === 'sign') text = previous.summary_text

      tx = await createTransaction()
      safeToRelease = false
      const freshAuth = await access(actorId, encounterId, true, tx.$id)
      if (!freshAuth) {
        await rollbackTransaction(tx.$id)
        safeToRelease = true
        return fail(403, 'active_care_required')
      }
      const freshSource = await source(freshAuth, encounterId, tx.$id)
      const fresh = await current(freshAuth, encounterId, tx.$id)
      if (freshSource?.fingerprint !== note.fingerprint || freshAuth.assignmentId !== auth.assignmentId ||
          fresh?.$id !== prior?.$id) {
        await rollbackTransaction(tx.$id)
        safeToRelease = true
        return fail(409, 'summary_source_or_revision_changed')
      }
      const revision = Number(previous?.revision || 0) + 1
      const summaryId = key('sum_', [encounterId, revision])
      const summary = {
        facility_id: auth.facilityId, encounter_id: encounterId, patient_id: auth.encounter.patient_id,
        note_version_id: note.id, note_revision: note.revision, source_fingerprint: note.fingerprint,
        ai_run_id: runId, summary_text: text, status: action === 'sign' ? 'signed' : 'draft',
        revision, authored_by: actorId, created_at: now(), previous_version_id: prior?.$id || null,
        ...(action === 'sign' ? { signed_by: actorId, signed_at: now() } : {}),
      }
      // Both note amendments and summary writes update encounter version in their
      // transaction, to contend with concurrent source or care changes.
      await updateRow('encounters', encounterId, { version: Number(freshAuth.encounter.version) + 1 }, tx.$id)
      await createRow('consultation_summaries', summaryId, summary, tx.$id)
      if (action === 'request') await createRow('ai_runs', runId, {
        facility_id: auth.facilityId, encounter_id: encounterId, requester_user_id: actorId,
        kind: 'consultation_summary', provider: deps.provider.provider, model: deps.provider.model,
        prompt_version: promptVersion, input_record_versions: JSON.stringify({ noteId: note.id, revision: note.revision, fingerprint: note.fingerprint }),
        request_id: requestId, request_fingerprint: fingerprint, status: 'completed',
        output_reference: summaryId, created_at: now(), completed_at: now(),
      }, tx.$id)
      let publicationId = ''
      if (action === 'sign') {
        publicationId = key('pub_', ['consultation_summary', encounterId])
        // Publications share one encounter-wide unique revision index across kinds.
        const priorPublications = await listRows('patient_publications', [eq('encounter_id', encounterId), latest, limit(1)], tx.$id)
        const previousPublication = data(priorPublications.rows[0])
        if (previousPublication && (previousPublication.facility_id !== auth.facilityId || previousPublication.patient_id !== auth.encounter.patient_id)) throw new Error('publication lineage mismatch')
        await createRow('patient_publications', publicationId, {
          facility_id: auth.facilityId, patient_id: auth.encounter.patient_id, encounter_id: encounterId,
          kind: 'consultation_summary', status: 'released', title: 'Consultation summary',
          released_content: text, signed_summary: text, source_type: 'consultation_summary', source_id: summaryId,
          source_version: revision, followup_needed: false, followup_timing: '', published_by: actorId,
          published_at: summary.signed_at, supersedes_id: null, revision: Number(previousPublication?.revision || 0) + 1,
        }, tx.$id)
        const links = await listRows('patient_account_links', [eq('patient_id', auth.encounter.patient_id), eq('status', 'active'), limit(100)], tx.$id)
        for (const userId of new Set(links.rows.map((link) => data(link).user_id).filter(Boolean))) await signal(userId, tx.$id)
      }
      const assignments = await listRows('care_assignments', [eq('facility_id', auth.facilityId), eq('encounter_id', encounterId), { method: 'isNull', attribute: 'ended_at' }, limit(100)], tx.$id)
      for (const userId of new Set([actorId, ...assignments.rows.map((row) => data(row).user_id).filter(Boolean)])) await signal(userId, tx.$id)
      await writeReceipt(receiptId, actorId, action, requestId, fingerprint, [summaryId, ...(publicationId ? [publicationId] : [])], tx.$id)
      await audit(actorId, 'consultation_summary_' + action, encounterId, 'success', promptVersion, requestId, tx.$id, 'consultation_summary', summaryId)
      if (publicationId) await audit(actorId, 'patient_publication_released', encounterId, 'success', 'doctor_signature', requestId, tx.$id, 'patient_publication', publicationId)
      // Read current authorization outside the transaction snapshot after all
      // awaited staging/audit work. A changed staff profile must fail closed.
      const beforeCommit = await access(actorId, encounterId, true)
      if (!beforeCommit || beforeCommit.assignmentId !== auth.assignmentId ||
          beforeCommit.facilityId !== auth.facilityId || beforeCommit.encounter.patient_id !== auth.encounter.patient_id) {
        await rollbackTransaction(tx.$id)
        safeToRelease = true
        return fail(403, 'active_care_required')
      }
      await commitTransaction(tx.$id)
      safeToRelease = true
      // A committed command remains durable, but no longer-authorized callers
      // must not receive its clinical text. Exact retries use the stored receipt.
      const afterCommit = await access(actorId, encounterId, true)
      if (!afterCommit || afterCommit.assignmentId !== auth.assignmentId ||
          afterCommit.facilityId !== auth.facilityId || afterCommit.encounter.patient_id !== auth.encounter.patient_id) return fail(403, 'active_care_required')
      return result(201, { summary: view({ $id: summaryId, data: summary }, note), publicationId, replayed: false })
    } catch (cause) {
      if (tx) {
        try { await rollbackTransaction(tx.$id); safeToRelease = true } catch { /* uncertain state: keep lock */ }
      }
      const saved = await replay()
      if (saved?.status === 200) { safeToRelease = true; return saved }
      if (saved) return saved
      if (cause.status === 409) return fail(409, 'summary_revision_conflict')
      throw cause
    } finally {
      if (safeToRelease) await deleteRow('command_receipts', lockId).catch(() => {})
    }
  }
}
