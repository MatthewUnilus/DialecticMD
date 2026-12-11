import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useAppwrite } from '@appwrite.io/react'
import { ExecutionMethod } from 'appwrite'
import { Badge } from '@astryxdesign/core/Badge'
import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput'
import { TextArea } from '@astryxdesign/core/TextArea'
import { Heading, Text } from '@astryxdesign/core/Text'
import { Table } from '@astryxdesign/core/Table'
import { HStack, VStack } from '@astryxdesign/core/Layout'
import { Selector } from '@astryxdesign/core/Selector'
import { TextInput } from '@astryxdesign/core/TextInput'
import { appwriteConfig } from '../lib/appwrite'
import { EncounterActivity } from './OperationsWorkspace'
import { useCommandRequest } from '../lib/command-request'

export type DoctorSection = 'consultation' | 'lab' | 'medication' | 'admission' | 'discharge'

type QueueItem = {
  id: string
  label: string
  patientName: string
  urgency: string
  urgencyRank: number
  timingAt: string
  arrivalAt: string
  status: string
  taskId: string
}

type Claim = {
  encounterId: string
  taskId: string
  label: string
  patientName: string
  urgency: string
  claimedAt: string
  noteStatus: string
  encounterStatus?: string
}

type Note = {
  id: string
  revision: number
  status: 'draft' | 'signed' | 'amended'
  complaint: string
  findings: string
  assessment: string
  plan: string
  recordedAt: string
  baseRecordedAt: string
  signedBy: string
  signedAt: string
  amendmentReason: string
}

type NoteHistory = {
  revision: number
  status: string
  recordedAt: string
  signedAt: string
  amendmentReason: string
}

type ConsultationSummary = {
  id: string
  status: 'draft' | 'signed'
  revision: number
  summaryText: string
  noteVersionId: string
  noteRevision: number
  stale: boolean
}

function ConsultationSummaryCard({ encounterId, note, readOnly, signalId }: { encounterId: string; note: Note | null; readOnly: boolean; signalId: string }) {
  const { functions, client } = useAppwrite()
  const [summary, setSummary] = useState<ConsultationSummary | null>(null)
  const [sourceNote, setSourceNote] = useState<Note | null>(null)
  const [text, setText] = useState('')
  const [reviewed, setReviewed] = useState(false)
  const [ready, setReady] = useState(false)
  const [providerConfigured, setProviderConfigured] = useState(false)
  const [canWrite, setCanWrite] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const seq = useRef(0)
  const summaryLoadSequence = useRef(0)
  const pendingCommand = useRef<{ sequence: number; action: 'request' | 'edit' | 'sign'; sourceId: string; sourceRevision: number | undefined } | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const savedSnapshot = useRef('')
  const { requestId, complete } = useCommandRequest()
  const basePath = '/consultation-summary/' + encodeURIComponent(encounterId)
  const execute = useCallback(async (action = '', body?: Record<string, unknown>) => {
    const execution = await functions.createExecution({
      functionId: appwriteConfig.aiFunctionId,
      xpath: basePath + (action ? '/' + action : ''),
      method: action ? ExecutionMethod.POST : ExecutionMethod.GET,
      body: body ? JSON.stringify(body) : '',
    })
    if (execution.responseStatusCode < 200 || execution.responseStatusCode >= 300) {
      throw new Error('summary_request_failed')
    }
    return JSON.parse(execution.responseBody || '{}') as {
      summary: ConsultationSummary | null
      canWrite?: boolean
      sourceReady?: boolean
      providerConfigured?: boolean
    }
  }, [functions, basePath])
  const load = useCallback(async () => {
    const sequence = ++summaryLoadSequence.current
    const epoch = seq.current
    setRefreshing(true)
    setError('')
    setReviewed(false)
    try {
      // Read the current authorized source separately; never overwrite unsaved
      // text in the consultation editor merely to review a refreshed summary.
      const [result, execution] = await Promise.all([
        execute(),
        functions.createExecution({
          functionId: appwriteConfig.intakeFunctionId,
          xpath: `/consultation/${encodeURIComponent(encounterId)}?requestId=${crypto.randomUUID()}`,
          method: ExecutionMethod.GET,
          body: '',
        }),
      ])
      if (sequence !== summaryLoadSequence.current) return
      if (execution.responseStatusCode < 200 || execution.responseStatusCode >= 300) throw new Error('source_unavailable')
      const source = JSON.parse(execution.responseBody || '{}') as { encounterId: string; note: Note | null }
      if (source.encounterId !== encounterId) throw new Error('source_mismatch')
      // A refresh rechecks access during commands, but must not replace their
      // pending state or discard their result merely because the timer fired.
      if (pendingCommand.current) {
        const pending = pendingCommand.current
        // Regeneration may read the already-stale draft it is replacing, but
        // every action must still use the exact source present at its start.
        if (!result.canWrite || (pending.action !== 'request' && result.summary?.stale)
          || source.note?.id !== pending.sourceId || source.note?.revision !== pending.sourceRevision) throw new Error('command_access_or_source_changed')
        return
      }
      if (epoch !== seq.current) return
      setSourceNote(source.note)
      setSummary(result.summary)
      const snapshot = JSON.stringify(result.summary)
      const sourceChanged = result.summary && (result.summary.stale || source.note?.id !== result.summary.noteVersionId || source.note?.revision !== result.summary.noteRevision)
      if (sourceChanged) setText('')
      else if (snapshot !== savedSnapshot.current) setText(result.summary?.summaryText || '')
      savedSnapshot.current = snapshot
      setReady(Boolean(result.sourceReady))
      setCanWrite(Boolean(result.canWrite))
      setProviderConfigured(Boolean(result.providerConfigured))
    } catch {
      if (sequence !== summaryLoadSequence.current) return
      seq.current++ // Access/source invalidation dominates delayed commands.
      savedSnapshot.current = ''
      setSummary(null)
      setSourceNote(null)
      setText('')
      setReady(false)
      setCanWrite(false)
      setError('The summary is unavailable. Manual consultation notes remain available.')
    } finally {
      if (sequence === summaryLoadSequence.current) setRefreshing(false)
    }
  }, [execute, functions, encounterId])
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0)
    const focus = () => void load()
    const interval = window.setInterval(() => { if (navigator.onLine) void load() }, 60_000)
    window.addEventListener('focus', focus)
    window.addEventListener('online', focus)
    return () => {
      window.clearTimeout(timer)
      window.clearInterval(interval)
      window.removeEventListener('focus', focus)
      window.removeEventListener('online', focus)
      seq.current++
      summaryLoadSequence.current++
    }
  }, [load])
  useEffect(() => {
    if (!signalId) return
    const stop = client.subscribe(`databases.${appwriteConfig.databaseId}.tables.user_signals.rows.${signalId}`, () => void load())
    return () => { void stop() }
  }, [client, load, signalId])
  async function command(action: 'request' | 'edit' | 'sign') {
    if (pendingCommand.current || refreshing) return
    const sequence = ++seq.current
    pendingCommand.current = { sequence, action, sourceId: sourceNote?.id || '', sourceRevision: sourceNote?.revision }
    const payload = action === 'request' ? {} : action === 'edit'
      ? { baseRevision: summary?.revision, summaryText: text }
      : { baseRevision: summary?.revision, reviewed: true }
    setBusy(action)
    setError('')
    try {
      const id = await requestId(action, { encounterId, noteId: note?.id, ...payload })
      const result = await execute(action, { ...payload, requestId: id })
      complete(action, id)
      if (sequence !== seq.current) return
      seq.current++ // A pre-commit read cannot overwrite this committed revision.
      setSummary(result.summary)
      savedSnapshot.current = JSON.stringify(result.summary)
      setText(result.summary?.summaryText || '')
      setReviewed(false)
    } catch {
      if (sequence !== seq.current) return
      savedSnapshot.current = ''
      setSummary(null)
      setSourceNote(null)
      setText('')
      setReady(false)
      setCanWrite(false)
      setReviewed(false)
      setError('Summary action could not be confirmed. Refresh before retrying. No unsigned text is released.')
    } finally {
      if (pendingCommand.current?.sequence === sequence) {
        pendingCommand.current = null
        setBusy('')
      }
    }
  }
  const stale = summary?.stale || (summary && (sourceNote?.id !== summary.noteVersionId || sourceNote?.revision !== summary.noteRevision))
  const locked = readOnly || !canWrite || refreshing || Boolean(busy) || summary?.status === 'signed'
  const changed = text.trim() !== summary?.summaryText
  return (
    <Card padding={5} elevation="low">
      <VStack gap={3} hAlign="stretch">
        <Heading level={2}>AI case summary</Heading>
        <Text color="secondary">AI selects existing note sections. Review all source content before editing and releasing a patient-facing summary.</Text>
        {summary && <Text weight="semibold">{summary.status === 'signed' ? 'Signed and released' : 'Draft · clinician review required'} · v{summary.revision}</Text>}
        {summary && <Text color="secondary">Source consultation note v{summary.noteRevision}{stale ? ' · Source changed; draft is stale.' : ''}</Text>}
        {sourceNote && <VStack gap={1} hAlign="stretch">
          <Heading level={3}>Review source consultation note · v{sourceNote.revision}</Heading>
          <Text color="secondary">This saved source, not unsaved text in the note editor, is used for summary review.</Text>
          <Text>Complaint: {sourceNote.complaint}</Text>
          <Text>Findings: {sourceNote.findings}</Text>
          <Text>Assessment: {sourceNote.assessment}</Text>
          <Text>Plan: {sourceNote.plan}</Text>
        </VStack>}
        {error && <Text role="alert">{error}</Text>}
        {!summary && !providerConfigured && <Text color="secondary">Summary provider is unavailable for this source. Development provider requests are restricted to verified synthetic fixtures. Manual note entry is available.</Text>}
        {!ready && !error && <Text color="secondary">Sign the consultation note before requesting a summary.</Text>}
        {summary && <TextArea label="Patient-facing summary" value={text} onChange={(value) => { setText(value); setReviewed(false) }}
          isDisabled={locked || Boolean(stale)} rows={6} maxLength={8000} width="100%" />}
        <HStack gap={2} vAlign="center" wrap="wrap">
          <Button label="Refresh summary" size="sm" variant="secondary" isLoading={refreshing} isDisabled={refreshing || Boolean(busy)} onClick={() => void load()} />
          <Button label="Request AI draft" size="sm" variant="secondary" isLoading={busy === 'request'}
            isDisabled={locked || !ready || !providerConfigured} onClick={() => void command('request')} />
          {summary?.status === 'draft' && <Button label="Save summary edit" size="sm" variant="secondary" isLoading={busy === 'edit'}
            isDisabled={locked || Boolean(stale) || !changed || !text.trim()} onClick={() => void command('edit')} />}
        </HStack>
        {summary?.status === 'draft' && <>
          <CheckboxInput label="I reviewed the source and approve this saved text for the patient" value={reviewed} onChange={setReviewed}
            isDisabled={locked || Boolean(stale) || changed} />
          <Button label="Sign and release summary" isLoading={busy === 'sign'} isDisabled={locked || Boolean(stale) || changed || !reviewed}
            onClick={() => void command('sign')} />
        </>}
      </VStack>
    </Card>
  )
}

type RelevantHistory = {
  encounterId: string
  label: string
  revision: number
  complaint: string
  assessment: string
  plan: string
  signedAt: string
}

type Detail = {
  encounterId: string
  label: string
  patientName: string
  patientId: string
  arrivalType: 'appointment' | 'walk_in'
  arrivalAt: string
  careStage: string
  status: string
  urgency: string
  triage: { complaint: string; measurements: string; urgency: string; confirmedAt: string } | null
  submittedComplaint: string
  note: Note | null
  noteHistory: NoteHistory[]
  relevantHistory: RelevantHistory[]
}

type Selection = { encounterId: string; taskId: string; patientName: string; label: string }

type NoteText = { complaint: string; findings: string; assessment: string; plan: string }
type ClinicalOrder = {
  id: string
  type: 'lab' | 'medication' | 'admission'
  requestText: string
  status: string
  placedAt: string
  blockedReason?: string
  dispenseStatus?: string
  dispenseReason?: string
  recordedItems?: string
  dispenseRecordedAt?: string
  inpatientEncounterId?: string
  inpatientStatus?: string
}
type FinalLabResult = {
  id: string; orderId: string; revision: number; test: string; openedAt: string
  reviewTaskId: string; reviewStatus: string
}
type OpenedLabResult = {
  id: string; orderId: string; revision: number; test: string; status: string
  specimenReference: string; resultText: string; measurements: string
  verifiedAt: string; correctionReason: string; openedAt: string
  replayed: boolean
}
type InpatientDetail = {
  encounterId: string
  parentEncounterId: string
  patientName: string
  status: string
  careStage: string
  observationPlan?: ObservationPlan | null
}
type ObservationPlanItem = { type: string; unit: string; frequency: string }
type ObservationPlan = {
  id: string
  revision: number
  orderedBy: string
  activeFrom: string
  instructions: string
  items: ObservationPlanItem[]
}
type PendingDischargeWork = {
  id: string
  category: string
  label: string
  status: string
  ownerDepartmentId: string
  ownerUserId: string
  sourceId: string
  disposition: string
  dispositionOwnerRole: string
  dispositionOwnerId: string
}
type DischargePreparation = {
  id: string
  encounterId: string
  kind: 'outpatient' | 'inpatient'
  wardChecklistApplicable: boolean
  revision: number
  status: string
  checklist: Record<string, boolean>
  checklistCompletedBy: string
  checklistCompletedAt: string
  summary: string
  followup: { needed: boolean; timing: string }
}

class FunctionError extends Error {
  code: string
  details: Record<string, unknown>

  constructor(code: string, details: Record<string, unknown>) {
    super(code)
    this.code = code
    this.details = details
  }
}

const emptyText: NoteText = { complaint: '', findings: '', assessment: '', plan: '' }

function noteToText(note: Note | null): NoteText {
  if (!note) return emptyText
  return {
    complaint: note.complaint,
    findings: note.findings,
    assessment: note.assessment,
    plan: note.plan,
  }
}

export function DoctorWorkspace({
  section = 'consultation',
  onSectionChange,
}: {
  section?: DoctorSection
  onSectionChange?: (section: DoctorSection) => void
} = {}) {
  const activeSection = section
  const { client, functions } = useAppwrite()
  const [queue, setQueue] = useState<QueueItem[]>([])
  const [claims, setClaims] = useState<Claim[]>([])
  const [signalId, setSignalId] = useState('')
  const [selected, setSelected] = useState<Selection | null>(null)
  const selectedEncounterIdRef = useRef('')
  const detailEpoch = useRef(0)
  const loadSequence = useRef(0)
  const [detail, setDetail] = useState<Detail | null>(null)
  const [text, setText] = useState<NoteText>(emptyText)
  const [amendmentReason, setAmendmentReason] = useState('')
  const [conflict, setConflict] = useState<Note | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [isLive, setIsLive] = useState(false)
  const [busyAction, setBusyAction] = useState('')
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [labRequest, setLabRequest] = useState('')
  const [labContext, setLabContext] = useState('')
  const [medicationRequest, setMedicationRequest] = useState('')
  const [medicationContext, setMedicationContext] = useState('')
  const [admissionRequest, setAdmissionRequest] = useState('')
  const [admissionContext, setAdmissionContext] = useState('')
  const [admissionEncounterId, setAdmissionEncounterId] = useState('')
  const [inpatientDetail, setInpatientDetail] = useState<InpatientDetail | null>(null)
  const observationPlanRequestId = useRef('')
  const [observationPlanItems, setObservationPlanItems] = useState<ObservationPlanItem[]>([
    { type: '', unit: '', frequency: '' },
  ])
  const [observationInstructions, setObservationInstructions] = useState('')
  const [orders, setOrders] = useState<ClinicalOrder[]>([])
  const [finalLabResults, setFinalLabResults] = useState<FinalLabResult[]>([])
  const [openedLabResult, setOpenedLabResult] = useState<OpenedLabResult | null>(null)
  const [openRequestId, setOpenRequestId] = useState('')
  const [openRequestTarget, setOpenRequestTarget] = useState('')
  const [openingResultId, setOpeningResultId] = useState('')
  const [dischargePreparation, setDischargePreparation] = useState<DischargePreparation | null>(null)
  const [pendingDischargeWork, setPendingDischargeWork] = useState<PendingDischargeWork[]>([])
  const [dischargeSummary, setDischargeSummary] = useState('')
  const [followupNeeded, setFollowupNeeded] = useState(false)
  const [followupTiming, setFollowupTiming] = useState('')
  const [dischargeDispositions, setDischargeDispositions] = useState<Record<string, string>>({})
  const [patientInstructions, setPatientInstructions] = useState('')
  const dischargeRequestId = useRef('')
  const finalizeRequestId = useRef('')
  const { requestId: commandRequestId, complete: completeCommand } = useCommandRequest()

  const clearChart = useCallback(() => {
    selectedEncounterIdRef.current = ''
    detailEpoch.current += 1
    setSelected(null)
    setDetail(null)
    setText(emptyText)
    setAmendmentReason('')
    setConflict(null)
    setOrders([])
    setFinalLabResults([])
    setOpenedLabResult(null)
    setOpenRequestId('')
    setOpenRequestTarget('')
    setInpatientDetail(null)
    setAdmissionEncounterId('')
    setLabRequest('')
    setLabContext('')
    setMedicationRequest('')
    setMedicationContext('')
    setAdmissionRequest('')
    setAdmissionContext('')
    setObservationPlanItems([{ type: '', unit: '', frequency: '' }])
    setObservationInstructions('')
    setDischargePreparation(null)
    setPendingDischargeWork([])
    setDischargeSummary('')
    setFollowupNeeded(false)
    setFollowupTiming('')
    setDischargeDispositions({})
    setPatientInstructions('')
    dischargeRequestId.current = ''
    finalizeRequestId.current = ''
    observationPlanRequestId.current = ''
  }, [])

  const execute = useCallback(async (
    path: string,
    method: ExecutionMethod,
    data?: Record<string, unknown>,
  ) => {
    const execution = await functions.createExecution({
      functionId: appwriteConfig.intakeFunctionId,
      xpath: path,
      method,
      body: data ? JSON.stringify(data) : '',
    })
    const payload = execution.responseBody
      ? JSON.parse(execution.responseBody) as Record<string, unknown>
      : {}
    if (execution.responseStatusCode < 200 || execution.responseStatusCode >= 300) {
      throw new FunctionError(
        typeof payload.error === 'string' ? payload.error : 'consultation_request_failed',
        payload,
      )
    }
    return payload
  }, [functions])

  const loadOrders = useCallback(async (encounterId: string) => {
    const epoch = detailEpoch.current
    const [orders, results] = await Promise.all([
      execute(`/consultation/${encounterId}/orders`, ExecutionMethod.GET) as Promise<{ orders?: ClinicalOrder[] }>,
      execute(`/consultation/${encounterId}/lab-results`, ExecutionMethod.GET) as Promise<{ versions?: FinalLabResult[] }>,
    ])
    if (epoch !== detailEpoch.current || selectedEncounterIdRef.current !== encounterId) return
    setOrders(orders.orders || [])
    setFinalLabResults(results.versions || [])
  }, [execute])

  const loadDischargePreparation = useCallback(async (encounterId: string) => {
    const epoch = detailEpoch.current
    try {
      const result = await execute(`/discharge-preparation/${encounterId}`, ExecutionMethod.GET) as {
        encounterId: string
        kind: 'outpatient' | 'inpatient'
        wardChecklistApplicable: boolean
        preparation: Omit<DischargePreparation, 'encounterId' | 'kind' | 'wardChecklistApplicable'>
        pendingWork: PendingDischargeWork[]
      }
      if (epoch !== detailEpoch.current) return
      setDischargePreparation({
        ...result.preparation,
        encounterId: result.encounterId,
        kind: result.kind,
        wardChecklistApplicable: result.wardChecklistApplicable,
      })
      setPendingDischargeWork(result.pendingWork || [])
      setDischargeSummary(result.preparation.summary || '')
      setFollowupNeeded(Boolean(result.preparation.followup?.needed))
      setFollowupTiming(result.preparation.followup?.timing || '')
      setPatientInstructions('')
      finalizeRequestId.current = ''
      setDischargeDispositions(Object.fromEntries((result.pendingWork || [])
        .filter((item) => item.disposition)
        .map((item) => [item.id, item.disposition])))
    } catch (cause) {
      if (epoch !== detailEpoch.current) return
      // Preparation is unavailable before admission is ordered or after closure.
      if (cause instanceof FunctionError && ['discharge_preparation_not_available', 'encounter_not_found'].includes(cause.code)) {
        setDischargePreparation(null)
        setPendingDischargeWork([])
        setDischargeSummary('')
        setFollowupNeeded(false)
        setFollowupTiming('')
        setPatientInstructions('')
        setDischargeDispositions({})
        finalizeRequestId.current = ''
        return
      }
      throw cause
    }
  }, [execute])

  const loadDetail = useCallback(async (encounterId: string) => {
    const changed = selectedEncounterIdRef.current !== encounterId
    selectedEncounterIdRef.current = encounterId
    const epoch = ++detailEpoch.current
    if (changed) {
      setDetail(null)
      setText(emptyText)
      setOrders([])
      setFinalLabResults([])
      setLabRequest('')
      setLabContext('')
      setMedicationRequest('')
      setMedicationContext('')
      setAdmissionRequest('')
      setAdmissionContext('')
      setAdmissionEncounterId('')
      setObservationPlanItems([{ type: '', unit: '', frequency: '' }])
      setObservationInstructions('')
    }
    setOpenedLabResult(null)
    setInpatientDetail(null)
    try {
      setDischargePreparation(null)
      setPendingDischargeWork([])
      setDischargeSummary('')
      setFollowupNeeded(false)
      setFollowupTiming('')
      setDischargeDispositions({})
      setPatientInstructions('')
      finalizeRequestId.current = ''
      const payload = await execute(
        `/consultation/${encounterId}?requestId=${crypto.randomUUID()}`,
        ExecutionMethod.GET,
      ) as unknown as Detail
      if (epoch !== detailEpoch.current) return
      setDetail(payload)
      setText(noteToText(payload.note))
      setOpenedLabResult(null)
      setInpatientDetail(null)
      setOpenRequestId('')
      setOpenRequestTarget('')
      setAmendmentReason('')
      setConflict(null)
      setError('')
      dischargeRequestId.current = ''
      finalizeRequestId.current = ''
      await Promise.all([loadOrders(encounterId), loadDischargePreparation(encounterId)])
    } catch (cause) {
      if (epoch !== detailEpoch.current) return
      clearChart()
      setError(cause instanceof Error && cause.message === 'active_assignment_required'
        ? 'Assignment ended. Clinical detail access is blocked.'
        : 'The assigned encounter could not be loaded.')
    }
  }, [execute, loadDischargePreparation, loadOrders, clearChart])

  async function placeLabOrder() {
    if (!selected || !labRequest.trim() || busyAction || detail?.status === 'admission_ordered') return
    const command = `lab-order:${selected.encounterId}`
    const data = { requestText: labRequest.trim(), clinicalContext: labContext.trim() }
    setBusyAction('lab-order')
    setError('')
    setFeedback('')
    try {
      await execute(`/consultation/${selected.encounterId}/orders/lab`, ExecutionMethod.POST, {
        ...data, requestId: await commandRequestId(command, data),
      })
      completeCommand(command)
      setLabRequest('')
      setLabContext('')
      setFeedback('Lab order placed. Responsibility is with the lab department now.')
      await loadOrders(selected.encounterId)
    } catch {
      setError('The order could not be confirmed. Retry without changing the text to avoid a duplicate request.')
    } finally {
      setBusyAction('')
    }
  }

  async function placeMedicationOrder() {
    if (!selected || !medicationRequest.trim() || busyAction || detail?.status === 'admission_ordered') return
    const command = `medication-order:${selected.encounterId}`
    const data = { requestText: medicationRequest.trim(), clinicalContext: medicationContext.trim() }
    setBusyAction('medication-order')
    setError('')
    setFeedback('')
    try {
      await execute(`/consultation/${selected.encounterId}/orders/medication`, ExecutionMethod.POST, {
        ...data, requestId: await commandRequestId(command, data),
      })
      completeCommand(command)
      setMedicationRequest('')
      setMedicationContext('')
      setFeedback('Medication request placed. The pharmacy department owns the next action.')
      await loadOrders(selected.encounterId)
    } catch {
      setError('The medication request could not be confirmed. Retry without changing the text to avoid a duplicate request.')
    } finally {
      setBusyAction('')
    }
  }

  async function placeAdmissionOrder() {
    if (!selected || !admissionRequest.trim() || busyAction || detail?.status === 'admission_ordered') return
    const command = `admission-order:${selected.encounterId}`
    const data = { requestText: admissionRequest.trim(), clinicalContext: admissionContext.trim() }
    setBusyAction('admission-order')
    setError('')
    setFeedback('')
    try {
      const result = await execute(
        `/consultation/${selected.encounterId}/orders/admission`,
        ExecutionMethod.POST,
        {
          ...data, requestId: await commandRequestId(command, data),
        },
      ) as { encounterId?: string }
      completeCommand(command)
      clearChart()
      setAdmissionEncounterId(result.encounterId || '')
      setFeedback('Admission placed. The inpatient encounter is awaiting a bed; ward responsibility is active.')
      await load()
    } catch {
      setError('Admission was not confirmed. Retry without changing the text to avoid creating a duplicate admission.')
    } finally {
      setBusyAction('')
    }
  }

  async function openInpatient(encounterId: string) {
    const sourceEncounterId = selected?.encounterId
    if (!sourceEncounterId || busyAction) return
    const epoch = detailEpoch.current
    observationPlanRequestId.current = ''
    setBusyAction('inpatient-detail')
    setError('')
    try {
      const [result, planResult] = await Promise.all([
        execute(`/inpatient/${encounterId}`, ExecutionMethod.GET) as Promise<InpatientDetail>,
        execute(`/inpatient/${encounterId}/observation-plan`, ExecutionMethod.GET) as Promise<{ plan?: ObservationPlan | null }>,
      ])
      if (epoch === detailEpoch.current && selectedEncounterIdRef.current === sourceEncounterId) {
        await loadDischargePreparation(encounterId)
        if (epoch !== detailEpoch.current) return
        const plan = planResult.plan || null
        setInpatientDetail({ ...result, observationPlan: plan })
        setObservationPlanItems(plan?.items?.length
          ? plan.items.map((item) => ({ ...item }))
          : [{ type: '', unit: '', frequency: '' }])
        setObservationInstructions(plan?.instructions || '')
      }
    } catch {
      setInpatientDetail(null)
      setError('The inpatient encounter could not be opened. Refresh to recheck your assignment.')
    } finally {
      setBusyAction('')
    }
  }

  async function saveDischargePreparation() {
    const encounterId = inpatientDetail?.encounterId || selected?.encounterId
    if (!encounterId || !dischargePreparation || busyAction) return
    if (followupNeeded && !followupTiming.trim()) {
      setError('Add the doctor’s requested follow-up timing, or mark follow-up as not needed.')
      return
    }
    if (!dischargeRequestId.current) dischargeRequestId.current = crypto.randomUUID()
    setBusyAction('discharge-preparation')
    setError('')
    setFeedback('')
    try {
      await execute(`/discharge-preparation/${encounterId}`, ExecutionMethod.POST, {
        requestId: dischargeRequestId.current,
        baseRevision: dischargePreparation.revision,
        summary: dischargeSummary.trim(),
        followupNeeded,
        followupTiming: followupNeeded ? followupTiming.trim() : '',
        dispositions: pendingDischargeWork.flatMap((item) => {
          const disposition = dischargeDispositions[item.id]
          return disposition ? [{ itemId: item.id, disposition }] : []
        }),
      })
      dischargeRequestId.current = ''
      setFeedback('Discharge preparation saved as a draft. Nothing has been signed or published.')
      await loadDischargePreparation(encounterId)
    } catch (cause) {
      setError(cause instanceof FunctionError && cause.code === 'discharge_preparation_stale'
        ? 'Preparation changed elsewhere. Refresh this encounter and review the latest pending work.'
        : 'Discharge preparation was not confirmed. Refresh before retrying.')
    } finally {
      setBusyAction('')
    }
  }

  async function finalizeDischargePreparation() {
    const encounterId = inpatientDetail?.encounterId || selected?.encounterId
    if (!encounterId || !dischargePreparation || busyAction) return
    if (!patientInstructions.trim()) {
      setError('Add the approved patient-facing instructions before signing.')
      return
    }
    if (pendingDischargeWork.some((item) => !dischargeDispositions[item.id])) {
      setError('Record a disposition for every listed pending item before signing.')
      return
    }
    if (!finalizeRequestId.current) finalizeRequestId.current = crypto.randomUUID()
    setBusyAction('discharge-finalize')
    setError('')
    setFeedback('')
    try {
      const result = await execute(`/discharge-preparation/${encounterId}/finalize`, ExecutionMethod.POST, {
        requestId: finalizeRequestId.current,
        baseRevision: dischargePreparation.revision,
        patientInstructions: patientInstructions.trim(),
      }) as { releasedContent?: string }
      finalizeRequestId.current = ''
      setFeedback('Discharge signed and approved instructions released to the patient. Nothing else was published.')
      setPatientInstructions(result.releasedContent || '')
      await Promise.all([loadDischargePreparation(encounterId), load()])
    } catch (cause) {
      setError(cause instanceof FunctionError && cause.code === 'discharge_preparation_stale'
        ? 'Preparation changed elsewhere. Refresh and review the latest work before signing.'
        : 'Discharge was not signed. Refresh before retrying.')
    } finally {
      setBusyAction('')
    }
  }

  async function saveInpatientObservationPlan() {
    if (!inpatientDetail || busyAction) return
    const items = observationPlanItems.map((item) => ({
      type: item.type.trim(), unit: item.unit.trim(), frequency: item.frequency.trim(),
    }))
    if (items.some((item) => !item.type || !item.unit || !item.frequency)) {
      setError('Complete the measurement, unit and frequency for every plan row.')
      return
    }
    if (!observationPlanRequestId.current) observationPlanRequestId.current = crypto.randomUUID()
    setBusyAction('observation-plan')
    setError('')
    try {
      const result = await execute(`/inpatient/${inpatientDetail.encounterId}/observation-plan`,
        ExecutionMethod.POST, {
          requestId: observationPlanRequestId.current,
          basePlanId: inpatientDetail.observationPlan?.id || '',
          items,
          instructions: observationInstructions.trim(),
        }) as { plan: ObservationPlan }
      setInpatientDetail({ ...inpatientDetail, observationPlan: result.plan })
      setObservationPlanItems(result.plan.items.map((item) => ({ ...item })))
      setObservationInstructions(result.plan.instructions || '')
      observationPlanRequestId.current = ''
      setFeedback('Observation plan saved. Nurses will record only the measurements in this active plan.')
    } catch (cause) {
      setError(cause instanceof FunctionError && cause.code === 'observation_plan_stale'
        ? 'The plan changed elsewhere. Close and reopen the inpatient encounter before editing it.'
        : 'The observation plan could not be saved. Refresh the inpatient encounter and retry.')
    } finally {
      setBusyAction('')
    }
  }

  async function openFinalResult(result: FinalLabResult) {
    if (!selected || openingResultId) return
    const encounterId = selected.encounterId
    const requestId = openRequestTarget === result.id && openRequestId
      ? openRequestId : crypto.randomUUID()
    setOpenRequestId(requestId)
    setOpenRequestTarget(result.id)
    setOpeningResultId(result.id)
    setError('')
    setFeedback('')
    try {
      const opened = await execute(
        `/consultation/${encounterId}/lab-results/${result.id}/open`,
        ExecutionMethod.POST,
        { requestId },
      ) as unknown as OpenedLabResult
      if (selectedEncounterIdRef.current !== encounterId) return
      setOpenedLabResult(opened)
      setOpenRequestId('')
      setOpenRequestTarget('')
      setFinalLabResults((current) => current.map((item) =>
        item.id === opened.id ? { ...item, openedAt: opened.openedAt } : item))
      setFeedback('Result opened. This records access, not clinical review or action.')
    } catch {
      if (selectedEncounterIdRef.current === encounterId) {
        setError('The result was not confirmed as opened. Retry or refresh before continuing.')
      }
    } finally {
      setOpeningResultId('')
    }
  }

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current
    const epoch = detailEpoch.current
    setIsLoading(true)
    setError('')
    try {
      const [nextQueue, myClaims, signal] = await Promise.all([
        execute('/doctor/queue', ExecutionMethod.GET) as Promise<{ queue?: QueueItem[] }>,
        execute('/consultation/claims', ExecutionMethod.GET) as Promise<{ claims?: Claim[] }>,
        execute('/signal', ExecutionMethod.GET) as Promise<{ signalId?: string }>,
      ])
      if (sequence !== loadSequence.current) return
      setQueue(nextQueue.queue || [])
      setClaims(myClaims.claims || [])
      setSignalId(signal.signalId || '')
      if (epoch === detailEpoch.current && selectedEncounterIdRef.current
        && !(myClaims.claims || []).some((item) => item.encounterId === selectedEncounterIdRef.current)) {
        clearChart()
        setError('Your assignment is no longer active. Clinical details were closed.')
      }
    } catch (cause) {
      if (sequence !== loadSequence.current) return
      setError(cause instanceof Error && cause.message === 'doctor_access_required'
        ? 'Your doctor role is no longer active. Refresh to recheck access.'
        : 'The consultation workspace could not be loaded. Check your connection and try again.')
      setQueue([])
      setClaims([])
      if (epoch === detailEpoch.current) clearChart()
    } finally {
      if (sequence === loadSequence.current) setIsLoading(false)
    }
  }, [execute, clearChart])

  useEffect(() => {
    const refresh = () => { void load() }
    const initial = window.setTimeout(refresh, 0)
    const interval = window.setInterval(refresh, 60_000)
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    return () => {
      detailEpoch.current += 1
      loadSequence.current += 1
      window.clearTimeout(initial)
      window.clearInterval(interval)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
    }
  }, [load])

  useEffect(() => {
    if (!signalId) return
    const channel = `databases.${appwriteConfig.databaseId}.tables.user_signals.rows.${signalId}`
    const stop = client.subscribe(channel, () => { void load() })
    setIsLive(true)
    return () => {
      stop()
      setIsLive(false)
    }
  }, [client, load, signalId])

  async function claim(taskId: string, item: QueueItem) {
    if (busyAction || openingResultId) return
    setBusyAction(`claim:${taskId}`)
    setError('')
    setFeedback('')
    try {
      const command = `claim:${taskId}`
      await execute(`/consultation-tasks/${item.id}/claim`, ExecutionMethod.POST, {
        requestId: await commandRequestId(command, {}),
      })
      completeCommand(command)
      setSelected({ encounterId: item.id, taskId, patientName: item.patientName, label: item.label })
      await loadDetail(item.id)
      setFeedback(`${item.patientName} is assigned to you. Open the note when ready.`)
      await load()
    } catch (cause) {
      clearChart()
      setError(cause instanceof Error && cause.message === 'claimed_by_another_doctor'
        ? 'Claimed by another doctor. Refresh and choose another encounter.'
        : 'The claim was not saved. Refresh and try again.')
    } finally {
      setBusyAction('')
    }
  }

  async function openClaim(claimItem: Claim) {
    if (busyAction || openingResultId) return
    setBusyAction(`open:${claimItem.taskId}`)
    setError('')
    setFeedback('')
    setSelected({
      encounterId: claimItem.encounterId,
      taskId: claimItem.taskId,
      patientName: claimItem.patientName,
      label: claimItem.label,
    })
    await loadDetail(claimItem.encounterId)
    setBusyAction('')
  }

  async function release() {
    if (!selected || busyAction || detail?.status === 'admission_ordered') return
    setBusyAction('release')
    setError('')
    setFeedback('')
    try {
      const command = `release:${selected.encounterId}`
      await execute(`/consultation-tasks/${selected.encounterId}/release`, ExecutionMethod.POST, {
        requestId: await commandRequestId(command, {}),
      })
      completeCommand(command)
      clearChart()
      setFeedback('Claim released. The encounter is back in the queue and detail access is closed.')
      await load()
    } catch {
      setError('The claim could not be released. Refresh and try again.')
    } finally {
      setBusyAction('')
    }
  }

  async function save(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault()
    if (!selected || busyAction) return
    setBusyAction('save')
    setError('')
    setFeedback('')
    setConflict(null)
    try {
      const command = `save-note:${selected.encounterId}`
      const data = {
        baseRevision: detail?.note?.revision ?? 1,
        baseRecordedAt: detail?.note?.baseRecordedAt ?? '',
        ...text,
      }
      await execute(`/consultation/${selected.encounterId}/note/save`, ExecutionMethod.POST, { ...data, requestId: await commandRequestId(command, data) })
      completeCommand(command)
      setFeedback('Draft saved. It is not final until you sign it.')
      await loadDetail(selected.encounterId)
      await load()
    } catch (cause) {
      if (cause instanceof FunctionError && cause.code === 'edit_conflict') {
        const current = cause.details.currentNote as Note | null
        setConflict(current)
        setError('Another edit was saved first. Review the current note before saving your text.')
      } else if (cause instanceof FunctionError && cause.code === 'signed_note_immutable') {
        setError('This version is signed and immutable. Use an amendment to add a change.')
      } else {
        setError('The draft save could not be confirmed. Refresh or retry the same note.')
      }
    } finally {
      setBusyAction('')
    }
  }

  async function sign() {
    if (!selected || !detail?.note || busyAction || detail.status === 'admission_ordered') return
    setBusyAction('sign')
    setError('')
    setFeedback('')
    try {
      const command = `sign-note:${selected.encounterId}`
      const data = {
        baseRevision: detail.note.revision,
        baseRecordedAt: detail.note.baseRecordedAt,
      }
      await execute(`/consultation/${selected.encounterId}/note/sign`, ExecutionMethod.POST, { ...data, requestId: await commandRequestId(command, data) })
      completeCommand(command)
      setFeedback('Note signed. This version is now immutable.')
      await loadDetail(selected.encounterId)
      await load()
    } catch (cause) {
      if (cause instanceof FunctionError && cause.code === 'edit_conflict') {
        setConflict(cause.details.currentNote as Note | null)
        setError('The note changed before signing. Review the current version and sign again.')
      } else {
        setError('The note was not signed. Try again.')
      }
    } finally {
      setBusyAction('')
    }
  }

  async function amend() {
    if (!selected || !detail?.note || busyAction || detail.status === 'admission_ordered') return
    if (!amendmentReason.trim()) {
      setError('An amendment reason is required.')
      return
    }
    setBusyAction('amend')
    setError('')
    setFeedback('')
    try {
      const command = `amend-note:${selected.encounterId}`
      const data = {
        baseRevision: detail.note.revision,
        amendmentReason: amendmentReason.trim(),
        ...text,
      }
      await execute(`/consultation/${selected.encounterId}/note/amend`, ExecutionMethod.POST, { ...data, requestId: await commandRequestId(command, data) })
      completeCommand(command)
      setFeedback('Amendment added as a new version. The signed version is preserved.')
      await loadDetail(selected.encounterId)
      await load()
    } catch (cause) {
      if (cause instanceof FunctionError && cause.code === 'edit_conflict') {
        setConflict(cause.details.currentNote as Note | null)
        setError('The note changed before amending. Review the current version and try again.')
      } else {
        setError('The amendment was not saved. Try again.')
      }
    } finally {
      setBusyAction('')
    }
  }

  const queueColumns = [
    {
      key: 'urgency',
      header: 'Urgency',
      renderCell: (item: QueueItem) => <Badge label={item.urgency} variant={item.urgency === 'Emergency' ? 'error' : item.urgency === 'Urgent' ? 'warning' : 'info'} />,
    },
    {
      key: 'timingAt',
      header: 'Timing',
      renderCell: (item: QueueItem) => <Text>{item.timingAt ? new Date(item.timingAt).toLocaleString() : '—'}</Text>,
    },
    {
      key: 'patient',
      header: 'Patient / Encounter',
      renderCell: (item: QueueItem) => <Text>{item.patientName} · {item.label}</Text>,
    },
    {
      key: 'status',
      header: 'Status',
      renderCell: (item: QueueItem) => <Badge label={item.status === 'assigned_to_you' ? 'assigned' : 'unclaimed'} variant={item.status === 'assigned_to_you' ? 'success' : 'warning'} />,
    },
    {
      key: 'action',
      header: 'Action',
      renderCell: (item: QueueItem) => item.status === 'assigned_to_you' ? (
        <Button
          label="Open"
          size="sm"
          variant="secondary"
          onClick={() => void openClaim({ encounterId: item.id, taskId: item.taskId, label: item.label, patientName: item.patientName, urgency: item.urgency, claimedAt: '', noteStatus: '' })}
        />
      ) : (
        <Button
          label="Claim"
          size="sm"
          variant="primary"
          isLoading={busyAction === `claim:${item.taskId}`}
          onClick={() => void claim(item.taskId, item)}
        />
      ),
    },
  ]

  const claimColumns = [
    {
      key: 'patient',
      header: 'Patient',
      renderCell: (item: Claim) => <Text>{item.patientName} · {item.label}</Text>,
    },
    {
      key: 'claimedAt',
      header: 'Claimed',
      renderCell: (item: Claim) => <Text>{item.claimedAt ? new Date(item.claimedAt).toLocaleTimeString() : '—'}</Text>,
    },
    {
      key: 'noteStatus',
      header: 'Episode',
      renderCell: (item: Claim) => (
        <VStack gap={0.5} hAlign="start">
          <Badge label={(item.encounterStatus || 'in_consultation').replaceAll('_', ' ')} variant="info" />
          <Text>{item.noteStatus}</Text>
        </VStack>
      ),
    },
    {
      key: 'action',
      header: 'Action',
      renderCell: (item: Claim) => (
        <Button label="Open" size="sm" variant="secondary" onClick={() => void openClaim(item)} />
      ),
    },
  ]

  const isFinal = detail?.note?.status === 'signed' || detail?.note?.status === 'amended'
  const isReadOnly = detail?.status === 'admission_ordered'
  const sectionOrders = activeSection === 'lab'
    ? orders.filter((order) => order.type === 'lab')
    : activeSection === 'medication'
      ? orders.filter((order) => order.type === 'medication')
      : activeSection === 'admission'
        ? orders.filter((order) => order.type === 'admission')
        : []
  const sectionHeading = !detail
    ? activeSection === 'consultation' ? 'Consultation queue' : 'Select an encounter'
    : {
        consultation: 'Consultation note',
        lab: 'Lab orders and verified results',
        medication: 'Medication requests',
        admission: 'Admission and ward handoff',
        discharge: 'Discharge review',
      }[activeSection]
  const sectionDescription = !detail
    ? activeSection === 'consultation'
      ? 'Claim the next encounter and open the chart you are assigned to.'
      : 'Claim or open an assigned encounter from the consultation queue to use this workspace.'
    : {
        consultation: 'Structured note with clinician review of any AI draft.',
        lab: 'Place laboratory requests and open verified final results.',
        medication: 'Send free-text medication requests to pharmacy and follow supply status.',
        admission: 'Hand the patient to the ward through a linked inpatient encounter.',
        discharge: 'Review pending work, prepare the summary, and sign approved instructions.',
      }[activeSection]
  const sectionCardHeading = {
    lab: 'Lab orders and verified results',
    medication: 'Medication requests · pharmacy',
    admission: 'Admission and ward handoff',
    discharge: 'Doctor discharge review',
    consultation: 'Orders and handoffs',
  }[activeSection]
  const sectionCardDescription = {
    lab: 'Responsibility transfers to Laboratory when an order is placed.',
    medication: 'Responsibility transfers to Pharmacy when a request is placed.',
    admission: 'Responsibility transfers to Ward when an admission order is placed.',
    discharge: 'Unsigned preparation until the treating doctor signs and releases approved instructions.',
    consultation: 'Free-text requests transfer the next action to the receiving department when placed.',
  }[activeSection]
  const sectionOrdersEmpty = {
    lab: 'No lab orders for this encounter yet.',
    medication: 'No medication requests for this encounter yet.',
    admission: 'No admission order for this encounter yet.',
    discharge: '',
    consultation: 'No lab or medication orders for this encounter.',
  }[activeSection]
  const updateText = (key: keyof NoteText) => (value: string) => setText((current) => ({ ...current, [key]: value }))

  return (
    <VStack gap={4} hAlign="stretch">
      <HStack gap={3} vAlign="center" hAlign="between" wrap="wrap">
        <VStack gap={1} hAlign="start">
          <Heading level={1}>{sectionHeading}</Heading>
          <Text color="secondary">
            {sectionDescription}
          </Text>
        </VStack>
        <HStack gap={2} vAlign="center">
          <Badge label={isLive ? 'Live' : 'Refresh only'} variant={isLive ? 'success' : 'neutral'} />
          <Button label="Refresh" variant="secondary" size="sm" onClick={() => void load()} />
          {detail && (
            <Button label="Back to queue" variant="secondary" size="sm" isDisabled={Boolean(busyAction || openingResultId)} onClick={() => { clearChart(); onSectionChange?.('consultation') }} />
          )}
        </HStack>
      </HStack>
      {error && <Text role="alert">{error}</Text>}
      {feedback && <Text role="status">{feedback}</Text>}
      {activeSection === 'admission' && admissionEncounterId && (
        <Card padding={4} elevation="low">
          <VStack gap={1} hAlign="stretch">
            <Heading level={3}>Linked inpatient encounter</Heading>
            <Text>{admissionEncounterId} · awaiting bed</Text>
            <Text color="secondary">The outpatient encounter remains separate. Existing outpatient orders keep their original links and owners.</Text>
          </VStack>
        </Card>
      )}

      {!detail ? (
        <>
          <Card padding={5} elevation="low">
            <VStack gap={3} hAlign="stretch">
              <Heading level={2}>Priority queue</Heading>
              <Text color="secondary">Urgency, then timing, then arrival</Text>
              {isLoading ? (
                <Text role="status">Loading the queue…</Text>
              ) : queue.length === 0 ? (
                <Text color="secondary">No patients are awaiting consultation.</Text>
              ) : (
                <Table data={queue} columns={queueColumns} idKey="id" hasHover />
              )}
            </VStack>
          </Card>

          <Card padding={5} elevation="low">
            <VStack gap={3} hAlign="stretch">
              <Heading level={2}>My consultation claims</Heading>
              <Text color="secondary">Active consultation and admission-ordered outpatient episodes assigned to you</Text>
              {claims.length === 0 ? (
                <Text color="secondary">You have no active consultation claims.</Text>
              ) : (
                <Table data={claims} columns={claimColumns} idKey="taskId" hasHover />
              )}
              <Text color="secondary">Unassigned doctors and administrators cannot read an encounter.</Text>
            </VStack>
          </Card>

          <Card padding={5} elevation="low">
            <VStack gap={3} hAlign="stretch">
              <Heading level={2}>Queue rules</Heading>
              <Text color="secondary">Tie-break uses appointment start or walk-in arrival</Text>
              <Text>Appointments and walk-ins share one priority order after triage confirmation.</Text>
              <Text color="secondary">A stable ID tie-break keeps the list consistent on reload.</Text>
            </VStack>
          </Card>
        </>
      ) : (
        <HStack gap={4} hAlign="start" wrap="wrap">
          {activeSection === 'consultation' && (
          <Card padding={5} elevation="low" width="calc(56% - var(--spacing-3))">
            <form onSubmit={(event) => void save(event)}>
              <VStack gap={3} hAlign="stretch">
                  <Heading level={2}>{detail.status === 'admission_ordered' ? 'Outpatient episode · read only' : 'Clinical notes'}</Heading>
                  {detail.status === 'admission_ordered' && (
                    <Text color="secondary">Admission created a separate inpatient episode. Existing orders and their department ownership remain on this outpatient encounter.</Text>
                  )}
                <Text color="secondary">{detail.patientName} · {detail.label} · {detail.arrivalType === 'walk_in' ? 'Walk-in' : 'Appointment'}</Text>
                <Text weight="semibold">{detail.urgency} · nurse-confirmed triage</Text>
                {detail.submittedComplaint && <Text color="secondary">Patient submission: {detail.submittedComplaint}</Text>}
                {detail.triage && (
                  <Text color="secondary">
                    Triage: {detail.triage.complaint} · {detail.triage.measurements}
                  </Text>
                )}
                <TextArea
                  label="Complaint / subjective"
                  value={text.complaint}
                  onChange={updateText('complaint')}
                  placeholder="Fever and cough for two days."
                  isRequired
                  width="100%"
                  rows={3}
                  isDisabled={isReadOnly}
                />
                <TextArea
                  label="Findings / objective"
                  value={text.findings}
                  onChange={updateText('findings')}
                  placeholder="Review the nurse assessment and recorded measurements."
                  isRequired
                  width="100%"
                  rows={3}
                  isDisabled={isReadOnly}
                />
                <TextArea
                  label="Assessment"
                  value={text.assessment}
                  onChange={updateText('assessment')}
                  isRequired
                  width="100%"
                  rows={3}
                  isDisabled={isReadOnly}
                />
                <TextArea
                  label="Plan"
                  value={text.plan}
                  onChange={updateText('plan')}
                  isRequired
                  width="100%"
                  rows={3}
                  isDisabled={isReadOnly}
                />
                <HStack gap={3} vAlign="center" wrap="wrap">
                  <Badge
                    label={detail.note ? `${detail.note.status} · v${detail.note.revision}` : 'Draft'}
                    variant={isFinal ? 'success' : 'warning'}
                  />
                  <Text color="secondary">Signed versions are immutable; amendments add a new version.</Text>
                </HStack>
                {conflict && (
                  <Card padding={4} elevation="low">
                    <VStack gap={2} hAlign="stretch">
                      <Text weight="semibold">Current saved note · v{conflict.revision} · {conflict.status}</Text>
                      <Text color="secondary">Complaint: {conflict.complaint || '—'}</Text>
                      <Text color="secondary">Findings: {conflict.findings || '—'}</Text>
                      <Text color="secondary">Assessment: {conflict.assessment || '—'}</Text>
                      <Text color="secondary">Plan: {conflict.plan || '—'}</Text>
                    </VStack>
                  </Card>
                )}
                <HStack gap={3} vAlign="center" wrap="wrap">
                  <Button label="Save draft" type="submit" variant="secondary" isLoading={busyAction === 'save'} isDisabled={isFinal || isReadOnly} />
                  <Button label="Sign note" variant="primary" isLoading={busyAction === 'sign'} isDisabled={!detail.note || isFinal || isReadOnly} onClick={() => void sign()} />
                  <Button label="Release claim" variant="secondary" isLoading={busyAction === 'release'} isDisabled={isReadOnly} onClick={() => void release()} />
                </HStack>
                <TextArea
                  label="Amendment reason"
                  value={amendmentReason}
                  onChange={setAmendmentReason}
                  placeholder="Required when amending a signed note"
                  width="100%"
                  rows={2}
                  isDisabled={isReadOnly}
                />
                <Button
                  label="Add amendment"
                  variant="primary"
                  isLoading={busyAction === 'amend'}
                  isDisabled={!isFinal || !amendmentReason.trim() || isReadOnly}
                  onClick={() => void amend()}
                />
              </VStack>
            </form>
          </Card>
          )}

          <VStack gap={4} hAlign="stretch" width={activeSection === 'consultation' ? 'calc(44% - var(--spacing-3))' : '100%'}>
            {activeSection === 'consultation' && (
              <>
            <ConsultationSummaryCard key={detail.encounterId + ':' + (detail.note?.id || '') + ':' + (detail.note?.recordedAt || '')}
              encounterId={detail.encounterId} note={detail.note} readOnly={isReadOnly} signalId={signalId} />
            <EncounterActivity functionId={appwriteConfig.operationsFunctionId} encounterId={detail.encounterId} />
              </>
            )}

            {activeSection === 'consultation' && (
              <>
            <Card padding={5} elevation="low">
              <VStack gap={3} hAlign="stretch">
                <Heading level={2}>Version history</Heading>
                <Text color="secondary">Signed versions are immutable</Text>
                {detail.noteHistory.length === 0 ? (
                  <Text color="secondary">No note versions saved yet.</Text>
                ) : (
                  detail.noteHistory.map((version) => (
                    <Text key={version.revision}>
                      {`v${version.revision} · ${version.status}`}
                      {version.signedAt ? ` · ${new Date(version.signedAt).toLocaleTimeString()}` : ''}
                      {version.amendmentReason ? ` · ${version.amendmentReason}` : ''}
                    </Text>
                  ))
                )}
                <Text color="secondary">Patients never read internal notes or drafts.</Text>
              </VStack>
            </Card>

            <Card padding={5} elevation="low">
              <VStack gap={3} hAlign="stretch">
                <Heading level={2}>Relevant signed history</Heading>
                <Text color="secondary">Final notes from this patient’s earlier encounters</Text>
                {detail.relevantHistory.length === 0 ? (
                  <Text color="secondary">No earlier signed notes are available.</Text>
                ) : (
                  detail.relevantHistory.map((item) => (
                    <Text key={`${item.encounterId}-${item.revision}`}>
                      {`${item.label} v${item.revision} · ${item.assessment}`}
                    </Text>
                  ))
                )}
              </VStack>
            </Card>
              </>
            )}
            {activeSection !== 'consultation' && (
            <Card padding={5} elevation="low">
              <VStack gap={3} hAlign="stretch">
                <Heading level={2}>{sectionCardHeading}</Heading>
                <Text color="secondary">{sectionCardDescription}</Text>
                <Text color="secondary">{detail.patientName} · {detail.label} · {detail.urgency} · nurse-confirmed triage</Text>
                {activeSection !== 'discharge' && (sectionOrders.length === 0
                  ? <Text color="secondary">{sectionOrdersEmpty}</Text>
                  : sectionOrders.map((order) => (
                    <VStack key={order.id} gap={1}>
                      <Text>
                        {order.type === 'medication' ? 'Pharmacy' : order.type === 'admission' ? 'Ward admission' : 'Laboratory'}
                        {' · '}{order.requestText}{' · '}{order.status}{' · '}{new Date(order.placedAt).toLocaleString()}
                      </Text>
                      {order.type === 'admission' && order.inpatientEncounterId && (
                        <VStack gap={1} hAlign="start">
                          <Text color="secondary">
                            Linked inpatient encounter {order.inpatientEncounterId} · {(order.inpatientStatus || 'awaiting_bed').replaceAll('_', ' ')}
                          </Text>
                          <Button label="Open inpatient encounter" size="sm" variant="secondary"
                            isLoading={busyAction === 'inpatient-detail'}
                            onClick={() => void openInpatient(order.inpatientEncounterId!)} />
                        </VStack>
                      )}
                      {order.blockedReason && <Text color="secondary">Clarification requested: {order.blockedReason}</Text>}
                      {order.type === 'medication' && order.dispenseStatus && (
                        <VStack gap={1}>
                          <Text weight="semibold">Pharmacy status: {order.dispenseStatus.replaceAll('_', ' ')}</Text>
                          {order.recordedItems && <Text>Supply recorded: {order.recordedItems}</Text>}
                          {order.dispenseReason && <Text>Supply reason: {order.dispenseReason}</Text>}
                          {order.dispenseRecordedAt && (
                            <Text color="secondary">Recorded {new Date(order.dispenseRecordedAt).toLocaleString()}</Text>
                          )}
                        </VStack>
                      )}
                    </VStack>
                  )))}
                {activeSection === 'admission' && inpatientDetail && (
                  <VStack gap={1} hAlign="stretch">
                    <Heading level={3}>Inpatient encounter</Heading>
                    <Text weight="semibold">{inpatientDetail.patientName} · {inpatientDetail.encounterId}</Text>
                    <Text>Linked outpatient encounter: {inpatientDetail.parentEncounterId}</Text>
                    <Text>Status: {inpatientDetail.careStage.replaceAll('_', ' ')}</Text>
                    <Heading level={4}>Doctor's observation plan</Heading>
                    {inpatientDetail.observationPlan && (
                      <VStack gap={1} hAlign="stretch">
                        <Text color="secondary">
                          Active plan v{inpatientDetail.observationPlan.revision} · {new Date(inpatientDetail.observationPlan.activeFrom).toLocaleString()}
                        </Text>
                        {inpatientDetail.observationPlan.items.map((item) => (
                          <Text key={`${item.type}-${item.unit}`}>
                            {item.type} · {item.unit} · {item.frequency}
                          </Text>
                        ))}
                        {inpatientDetail.observationPlan.instructions && (
                          <Text>{inpatientDetail.observationPlan.instructions}</Text>
                        )}
                        <Text color="secondary">Plan amendments create a new version. Nurses cannot edit this plan.</Text>
                      </VStack>
                    )}
                    {observationPlanItems.map((item, index) => (
                      <HStack key={index} gap={2} wrap="wrap">
                        <TextInput label="Measurement" value={item.type}
                          onChange={(value) => setObservationPlanItems((current) => current.map((entry, i) =>
                            i === index ? { ...entry, type: value.slice(0, 64) } : entry))} />
                        <TextInput label="Unit" value={item.unit}
                          onChange={(value) => setObservationPlanItems((current) => current.map((entry, i) =>
                            i === index ? { ...entry, unit: value.slice(0, 32) } : entry))} />
                        <TextInput label="Frequency" value={item.frequency}
                          onChange={(value) => setObservationPlanItems((current) => current.map((entry, i) =>
                            i === index ? { ...entry, frequency: value.slice(0, 100) } : entry))} />
                        {observationPlanItems.length > 1 && (
                          <Button label="Remove measurement" variant="secondary" size="sm"
                            onClick={() => setObservationPlanItems((current) =>
                              current.filter((_, i) => i !== index))} />
                        )}
                      </HStack>
                    ))}
                    <HStack gap={2} wrap="wrap">
                      <Button label="Add measurement" variant="secondary" size="sm"
                        isDisabled={observationPlanItems.length >= 20}
                        onClick={() => setObservationPlanItems((items) =>
                          items.length < 20 ? [...items, { type: '', unit: '', frequency: '' }] : items)} />
                      <Button label={inpatientDetail.observationPlan ? 'Amend observation plan' : 'Save observation plan'}
                        variant="primary" isLoading={busyAction === 'observation-plan'}
                        isDisabled={Boolean(busyAction)}
                        onClick={() => void saveInpatientObservationPlan()} />
                    </HStack>
                    <Button label="Close inpatient detail" variant="secondary"
                      onClick={() => {
                        setInpatientDetail(null)
                        if (selected) void loadDischargePreparation(selected.encounterId)
                      }} />
                  </VStack>
                )}
                {activeSection === 'discharge' && !dischargePreparation && (
                  <Text color="secondary">Discharge preparation is not available for this encounter yet. It becomes available after consultation/admission preparation can be loaded.</Text>
                )}
                {activeSection === 'discharge' && dischargePreparation && (
                  <Card padding={5} elevation="low">
                    <VStack gap={3} hAlign="stretch">
                      <Heading level={2}>Doctor discharge review</Heading>
                      <Text color="secondary">
                        Draft preparation for {dischargePreparation.kind} encounter {dischargePreparation.encounterId}.
                        It is not signed or published.
                      </Text>
                      {dischargePreparation.wardChecklistApplicable ? (
                        <VStack gap={1} hAlign="start">
                          <Text weight="semibold">Ward nurse checklist</Text>
                          {Object.entries(dischargePreparation.checklist).length === 0
                            ? <Text color="secondary">The nurse checklist has not been started.</Text>
                            : Object.entries(dischargePreparation.checklist).map(([key, complete]) => (
                              <Text key={key}>{`${key.replaceAll('_', ' ')} · ${complete ? 'complete' : 'not complete'}`}</Text>
                            ))}
                          {dischargePreparation.checklistCompletedAt && (
                            <Text color="secondary">
                              Checklist completed {new Date(dischargePreparation.checklistCompletedAt).toLocaleString()}
                              {dischargePreparation.checklistCompletedBy
                                ? ` by ${dischargePreparation.checklistCompletedBy}` : ''}
                            </Text>
                          )}
                        </VStack>
                      ) : (
                        <Text color="secondary">Ward checklist and bed handover are not applicable to this outpatient encounter.</Text>
                      )}
                      <TextArea label="Discharge summary draft" value={dischargeSummary}
                        onChange={(value) => setDischargeSummary(value.slice(0, 4000))}
                        placeholder="Draft the summary for later clinician sign-off."
                        width="100%" rows={4} />
                      <CheckboxInput label="Follow-up requested" value={followupNeeded}
                        onChange={(value) => {
                          setFollowupNeeded(value)
                          if (!value) setFollowupTiming('')
                        }} />
                      {followupNeeded && (
                        <TextInput label="Doctor’s requested follow-up timing"
                          value={followupTiming}
                          onChange={(value) => setFollowupTiming(value.slice(0, 256))}
                          placeholder="For example, within 7 days" />
                      )}
                      <Heading level={3}>Pending work review</Heading>
                      <Text color="secondary">
                        Current server state is refreshed on open. Opening a result does not mean it has been clinically reviewed.
                      </Text>
                      {pendingDischargeWork.length === 0 ? (
                        <Text color="secondary">No pending order, result, medication, or task items are currently listed.</Text>
                      ) : (
                        <Table data={pendingDischargeWork} idKey="id" hasHover columns={[
                          { key: 'item', header: 'Pending item', renderCell: (item: PendingDischargeWork) => (
                            <VStack gap={0.5} hAlign="start">
                              <Text>{item.label}</Text>
                              <Text color="secondary">
                                {item.ownerUserId ? `Current owner ${item.ownerUserId}` :
                                  item.ownerDepartmentId ? `Responsible department ${item.ownerDepartmentId}` : 'Owner needs review'}
                              </Text>
                            </VStack>
                          ) },
                          { key: 'status', header: 'Current state', renderCell: (item: PendingDischargeWork) => (
                            <Badge label={item.status.replaceAll('_', ' ')} variant="warning" />
                          ) },
                          { key: 'disposition', header: 'Disposition', renderCell: (item: PendingDischargeWork) => (
                            <VStack gap={0.5} hAlign="stretch">
                              <Selector label={`Disposition for ${item.category}`}
                                options={[
                                  { label: 'Select disposition', value: '' },
                                  { label: 'Retain current owner', value: 'retain_current_owner' },
                                  { label: 'Treating doctor follow-up', value: 'treating_doctor_follow_up' },
                                ]}
                                value={dischargeDispositions[item.id] || ''}
                                onChange={(value) => setDischargeDispositions((current) => ({
                                  ...current, [item.id]: value || '',
                                }))}
                                width="100%" />
                              {!dischargeDispositions[item.id] && (
                                <Text color="secondary">Disposition not recorded</Text>
                              )}
                            </VStack>
                          ) },
                        ]} />
                      )}
                      <Text color="secondary">
                        Unfinished work remains visible with its recorded owner. Signing releases only the approved patient instructions below.
                      </Text>
                      <TextArea label="Approved patient-facing instructions" value={patientInstructions}
                        onChange={(value) => setPatientInstructions(value.slice(0, 4000))}
                        placeholder="Enter only the instructions approved for patient release."
                        width="100%" rows={4} />
                      <Button label="Save preparation draft" variant="secondary"
                        isLoading={busyAction === 'discharge-preparation'}
                        isDisabled={Boolean(busyAction)}
                        onClick={() => void saveDischargePreparation()} />
                      <Button label="Sign discharge and release instructions" variant="primary"
                        isLoading={busyAction === 'discharge-finalize'}
                        isDisabled={Boolean(busyAction)}
                        onClick={() => void finalizeDischargePreparation()} />
                    </VStack>
                  </Card>
                )}
                {activeSection === 'lab' && (
                  <>
                <Heading level={3}>Verified results · final versions only</Heading>
                {finalLabResults.length === 0
                  ? <Text color="secondary">No verified results yet. Lab drafts are not visible here.</Text>
                  : finalLabResults.map((version) => (
                    <HStack key={version.id} gap={3} hAlign="between" vAlign="center" wrap="wrap">
                      <VStack gap={1}>
                        <Text weight="semibold">{detail?.patientName || 'Assigned encounter'} · {version.test} · v{version.revision}</Text>
                        <Text color="secondary">Final · {version.openedAt ? `Opened ${new Date(version.openedAt).toLocaleString()}` : 'Unopened'}</Text>
                        {version.reviewTaskId && <Text color="secondary">Doctor review: {version.reviewStatus}</Text>}
                      </VStack>
                      <Button
                        label={version.openedAt ? 'Open again' : version.revision > 1 ? 'Open corrected version' : 'Open final result'}
                        variant="primary"
                        isLoading={openingResultId === version.id}
                        onClick={() => void openFinalResult(version)}
                      />
                    </HStack>
                  ))}
                {openedLabResult && (
                  <VStack gap={2} hAlign="stretch">
                    <Heading level={3}>Opened result</Heading>
                    <Text color="secondary">This records opening, not clinical review.</Text>
                    <Text weight="semibold">{openedLabResult.test} · final v{openedLabResult.revision}</Text>
                    <Text>{openedLabResult.resultText}</Text>
                    {openedLabResult.specimenReference && <Text>Specimen: {openedLabResult.specimenReference}</Text>}
                    {openedLabResult.measurements && <Text>Measurements: {openedLabResult.measurements}</Text>}
                    {openedLabResult.correctionReason && <Text>Correction reason: {openedLabResult.correctionReason}</Text>}
                    <Text color="secondary">Verified {new Date(openedLabResult.verifiedAt).toLocaleString()} · Opened {new Date(openedLabResult.openedAt).toLocaleString()}</Text>
                  </VStack>
                )}
                <Text color="secondary">Patients cannot access raw results or acknowledgement records.</Text>
                <TextArea
                  label="Lab request"
                  value={labRequest}
                  onChange={setLabRequest}
                  maxLength={4000}
                  width="100%"
                  rows={3}
                  isDisabled={isReadOnly}
                />
                <TextArea
                  label="Clinical context for this order"
                  value={labContext}
                  onChange={setLabContext}
                  maxLength={4000}
                  width="100%"
                  rows={2}
                  isDisabled={isReadOnly}
                />
                <Button
                  label="Place lab order"
                  variant="primary"
                  isDisabled={!labRequest.trim() || isReadOnly}
                  isLoading={busyAction === 'lab-order'}
                  onClick={() => void placeLabOrder()}
                />
                  </>
                )}
                {activeSection === 'medication' && (
                  <>
                <Heading level={3}>Medication request · pharmacy</Heading>
                <TextArea
                  label="Medication request"
                  description="Free text is preserved as written; pharmacy records supply status."
                  value={medicationRequest}
                  onChange={setMedicationRequest}
                  maxLength={4000}
                  width="100%"
                  rows={3}
                  isDisabled={isReadOnly}
                />
                <TextArea
                  label="Clinical context for this medication request"
                  value={medicationContext}
                  onChange={setMedicationContext}
                  maxLength={4000}
                  width="100%"
                  rows={2}
                  isDisabled={isReadOnly}
                />
                <Button
                  label="Place medication request"
                  variant="primary"
                  isDisabled={!medicationRequest.trim() || isReadOnly}
                  isLoading={busyAction === 'medication-order'}
                  onClick={() => void placeMedicationOrder()}
                />
                  </>
                )}
                {activeSection === 'admission' && (
                  <>
                <Heading level={3}>Admission · ward</Heading>
                <Text color="secondary">
                  Creates a separate linked inpatient encounter. Bed selection happens after ward responsibility begins.
                </Text>
                <TextArea
                  label="Admission request"
                  value={admissionRequest}
                  onChange={setAdmissionRequest}
                  maxLength={4000}
                  width="100%"
                  rows={3}
                  isDisabled={isReadOnly}
                />
                <TextArea
                  label="Clinical context for admission"
                  value={admissionContext}
                  onChange={setAdmissionContext}
                  maxLength={4000}
                  width="100%"
                  rows={2}
                  isDisabled={isReadOnly}
                />
                <Button
                  label="Place admission order"
                  variant="primary"
                  isDisabled={!admissionRequest.trim() || isReadOnly}
                  isLoading={busyAction === 'admission-order'}
                  onClick={() => void placeAdmissionOrder()}
                />
                  </>
                )}
              </VStack>
            </Card>
            )}
          </VStack>
        </HStack>
      )}
    </VStack>
  )
}
