import { useCallback, useEffect, useRef, useState } from 'react'
import { useAppwrite } from '@appwrite.io/react'
import { ExecutionMethod } from 'appwrite'
import { Badge } from '@astryxdesign/core/Badge'
import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput'
import { Heading, Text } from '@astryxdesign/core/Text'
import { Table } from '@astryxdesign/core/Table'
import { HStack, VStack } from '@astryxdesign/core/Layout'
import { Selector } from '@astryxdesign/core/Selector'
import { TextInput } from '@astryxdesign/core/TextInput'
import { appwriteConfig } from '../lib/appwrite'
import { beginPendingCommand, getCommandErrorStatus, getPendingCommand, normalizeCommandError, rejectPendingCommand, resolvePendingCommand } from '../lib/pending-commands'
import { useCommandRequest } from '../lib/command-request'
import { wardObservationFailure } from '../lib/ward-observation'
import { EncounterActivity } from './OperationsWorkspace'
import { ConsultationSummaryReader } from './ConsultationSummaryReader'

type WardTask = {
  taskId: string
  encounterId: string
  parentEncounterId: string
  patientName: string
  status: string
  careStage: string
  arrivalAt: string
  bedId: string
  bedLabel: string
  bedState: string
}
type Bed = { id: string; label: string; state: string; suitabilityTags: string[]; isSuitable: boolean }
type ObservationPlanItem = { type: string; unit: string; frequency: string }
type ObservationPlan = {
  id: string
  revision: number
  orderedBy: string
  orderedByName?: string
  activeFrom: string
  instructions: string
  items: ObservationPlanItem[]
}
type Observation = {
  id: string
  planId: string
  planRevision: number
  type: string
  value: number
  unit: string
  measuredAt: string
  recordedAt: string
  recordedBy: string
  authorName?: string
  note: string
  revision: number
  previousVersionId: string
}
type DischargeChecklist = {
  identity_verified: boolean
  medication_reconciliation: boolean
  patient_instructions_prepared: boolean
  bed_handover_noted: boolean
}
type DischargePreparation = {
  id: string
  revision: number
  status: string
  checklist: Partial<DischargeChecklist>
  checklistCompletedBy?: string
  checklistCompletedAt?: string
}
type WardDetail = {
  taskId: string
  encounterId: string
  parentEncounterId: string
  patientName: string
  careStage: string
  requestText: string
  clinicalContext: string
  bedId: string
  bedLabel: string
  bedState: string
}

export function WardWorkspace() {
  const { client, functions } = useAppwrite()
  const [queue, setQueue] = useState<WardTask[]>([])
  const [beds, setBeds] = useState<Bed[]>([])
  const [signalId, setSignalId] = useState('')
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState('')
  const [detail, setDetail] = useState<WardDetail | null>(null)
  const [busyTask, setBusyTask] = useState('')
  const [selectedBedId, setSelectedBedId] = useState('')
  const [moveReason, setMoveReason] = useState('')
  const [suitabilityStatus, setSuitabilityStatus] = useState('')
  const [observationPlan, setObservationPlan] = useState<ObservationPlan | null>(null)
  const [observations, setObservations] = useState<Observation[]>([])
  const [measurementType, setMeasurementType] = useState('')
  const [measurementValue, setMeasurementValue] = useState('')
  const [measurementNote, setMeasurementNote] = useState('')
  const [amendmentTarget, setAmendmentTarget] = useState('')
  const [dischargePreparation, setDischargePreparation] = useState<DischargePreparation | null>(null)
  const [dischargeChecklist, setDischargeChecklist] = useState<DischargeChecklist>({
    identity_verified: false,
    medication_reconciliation: false,
    patient_instructions_prepared: false,
    bed_handover_noted: false,
  })
  const dischargeChecklistRequestId = useRef('')
  const { requestId: observationRequestId, complete: completeObservationRequest } = useCommandRequest()
  const claimRequests = useRef<Record<string, string>>({})
  const releaseRequests = useRef<Record<string, string>>({})
  const detailEpoch = useRef(0)
  const queueEpoch = useRef(0)
  // Invalidating a view must not cancel or unlock a command already sent.
  const commandPending = useRef(false)

  // Queue refreshes and task selections have independent latest-wins scopes.
  const invalidateRequests = useCallback(() => {
    detailEpoch.current++
    queueEpoch.current++
  }, [])

  const clearDetail = useCallback(() => {
    detailEpoch.current++
    setDetail(null)
    setObservationPlan(null)
    setObservations([])
    setDischargePreparation(null)
    setDischargeChecklist({ identity_verified: false, medication_reconciliation: false, patient_instructions_prepared: false, bed_handover_noted: false })
    setMeasurementType('')
    setMeasurementValue('')
    setMeasurementNote('')
    setAmendmentTarget('')
    setSelectedBedId('')
    setMoveReason('')
    dischargeChecklistRequestId.current = ''
    setBusyTask('')
  }, [])

  const execute = useCallback(async (path: string, method: ExecutionMethod, body?: object) => {
    let result
    try {
      result = await functions.createExecution({
        functionId: appwriteConfig.intakeFunctionId, xpath: path, method,
        body: body ? JSON.stringify(body) : '',
      })
    } catch (cause) {
      throw normalizeCommandError(cause, 'ward_request_failed')
    }
    let payload
    try { payload = JSON.parse(result.responseBody) } catch { payload = {} }
    if (result.responseStatusCode < 200 || result.responseStatusCode >= 300) {
      const failure = new Error(typeof payload.error === 'string' ? payload.error : 'ward_request_failed') as Error & { status?: number }
      failure.status = result.responseStatusCode
      throw failure
    }
    return payload
  }, [functions])

  function clearDeniedCommand(cause: unknown) {
    const status = getCommandErrorStatus(cause)
    if ([401, 403].includes(status)) {
      queueEpoch.current++
      setQueue([])
      setBeds([])
      setIsLoading(false)
      clearDetail()
    }
  }

  async function openTask(task: WardTask) {
    if (task.status === 'queued') {
      if (commandPending.current) return
      commandPending.current = true
    }
    clearDetail()
    const generation = detailEpoch.current
    setBusyTask(task.taskId)
    setError('')
    try {
      if (task.status === 'queued') {
        const requestId = claimRequests.current[task.taskId] || crypto.randomUUID()
        claimRequests.current[task.taskId] = requestId
        await execute(`/ward/tasks/${task.taskId}/claim`, ExecutionMethod.POST, { requestId })
        if (generation !== detailEpoch.current) return
        delete claimRequests.current[task.taskId]
      }
      const next = await execute(`/ward/tasks/${task.taskId}`, ExecutionMethod.GET) as WardDetail
      if (generation !== detailEpoch.current) return
      const observationResult = await execute(`/ward/tasks/${task.taskId}/observations`,
        ExecutionMethod.GET) as { plan?: ObservationPlan | null; observations?: Observation[] }
      if (generation !== detailEpoch.current) return
      const dischargeResult = await execute(`/ward/tasks/${task.taskId}/discharge-preparation`,
        ExecutionMethod.GET) as { preparation?: DischargePreparation }
      if (generation !== detailEpoch.current) return
      setDetail(next)
      setObservationPlan(observationResult.plan || null)
      setObservations(observationResult.observations || [])
      setMeasurementType(observationResult.plan?.items?.[0]?.type || '')
      setMeasurementValue('')
      setMeasurementNote('')
      setAmendmentTarget('')
      const preparation = dischargeResult.preparation || null
      const checklistRetry = getPendingCommand(`ward:${task.taskId}:discharge-checklist`)
      dischargeChecklistRequestId.current = checklistRetry?.requestId || ''
      setDischargePreparation(preparation)
      setDischargeChecklist(checklistRetry?.payload.checklist as DischargeChecklist || {
        identity_verified: Boolean(preparation?.checklist.identity_verified),
        medication_reconciliation: Boolean(preparation?.checklist.medication_reconciliation),
        patient_instructions_prepared: Boolean(preparation?.checklist.patient_instructions_prepared),
        bed_handover_noted: Boolean(preparation?.checklist.bed_handover_noted),
      })
      await load(true)
    } catch {
      if (generation !== detailEpoch.current) return
      setDetail(null)
      await load(true)
      if (generation !== detailEpoch.current) return
      setError('The task could not be opened. It may have been claimed or your access may have changed. Refresh and try again.')
    } finally {
      if (task.status === 'queued') commandPending.current = false
      if (generation === detailEpoch.current) setBusyTask('')
    }
  }

  async function saveDischargeChecklist() {
    if (!detail || !dischargePreparation || busyTask || commandPending.current) return
    const generation = detailEpoch.current
    const taskId = detail.taskId
    const scope = `ward:${taskId}:discharge-checklist`
    const payload = {
      baseRevision: (getPendingCommand(scope)?.payload.baseRevision as number | undefined) ?? dischargePreparation.revision,
      checklist: dischargeChecklist,
    }
    let command
    try { command = beginPendingCommand(scope, dischargeChecklistRequestId.current || crypto.randomUUID(), payload) }
    catch {
      setError('An unconfirmed checklist must be retried unchanged before editing.')
      return
    }
    commandPending.current = true
    dischargeChecklistRequestId.current = command.requestId
    setBusyTask(taskId)
    setError('')
    try {
      await execute(`/ward/tasks/${taskId}/discharge-preparation`, ExecutionMethod.POST, { ...command.payload, requestId: command.requestId })
      resolvePendingCommand(scope, command.requestId)
      dischargeChecklistRequestId.current = ''
      if (generation !== detailEpoch.current) return
      const result = await execute(`/ward/tasks/${taskId}/discharge-preparation`,
        ExecutionMethod.GET) as { preparation?: DischargePreparation }
      if (generation !== detailEpoch.current) return
      setDischargePreparation(result.preparation || null)
    } catch (cause) {
      const status = getCommandErrorStatus(cause)
      rejectPendingCommand(scope, command.requestId, status)
      if (generation !== detailEpoch.current) return
      clearDeniedCommand(cause)
      setError('The checklist was not confirmed. Refresh the encounter before retrying.')
    } finally {
      commandPending.current = false
      if (generation === detailEpoch.current) setBusyTask('')
    }
  }

  async function recordObservation() {
    if (!detail || !observationPlan || !measurementType || !measurementValue.trim() || busyTask || commandPending.current) return
    commandPending.current = true
    const generation = detailEpoch.current
    const taskId = detail.taskId
    const command = `observation:${taskId}`
    const data = {
      planId: observationPlan.id,
      type: measurementType,
      value: measurementValue.trim(),
      note: measurementNote.trim(),
      ...(amendmentTarget ? { previousVersionId: amendmentTarget } : {}),
    }
    setBusyTask(detail.taskId)
    setError('')
    let id: string | undefined
    try {
      id = await observationRequestId(command, data)
      if (generation !== detailEpoch.current) return
      await execute(`/ward/tasks/${taskId}/observations`, ExecutionMethod.POST, {
        ...data, requestId: id,
      })
      if (generation !== detailEpoch.current) return
      completeObservationRequest(command, id)
      setMeasurementValue('')
      setMeasurementNote('')
      setAmendmentTarget('')
      const result = await execute(`/ward/tasks/${detail.taskId}/observations`,
        ExecutionMethod.GET) as { plan?: ObservationPlan | null; observations?: Observation[] }
      if (generation !== detailEpoch.current) return
      setObservationPlan(result.plan || null)
      setObservations(result.observations || [])
    } catch (cause) {
      if (generation !== detailEpoch.current) return
      const failure = wardObservationFailure(cause instanceof Error ? cause.message : '',
        cause instanceof Error && 'status' in cause ? Number(cause.status) : undefined)
      if (failure.resetEntry) {
        if (id) completeObservationRequest(command, id)
        setMeasurementType('')
        setMeasurementValue('')
        setMeasurementNote('')
        setAmendmentTarget('')
      }
      if (failure.clearClaim) {
        clearDetail()
      } else if (failure.refreshPlan) {
        // Never keep an old plan usable after a conflict, even if refresh fails.
        setObservationPlan(null)
        setObservations([])
        try {
          const updated = await execute(`/ward/tasks/${taskId}/observations`, ExecutionMethod.GET) as { plan?: ObservationPlan | null; observations?: Observation[] }
          if (generation !== detailEpoch.current) return
          setObservationPlan(updated.plan || null)
          setObservations(updated.observations || [])
        } catch {
          if (generation !== detailEpoch.current) return
          setDetail(null)
          setDischargePreparation(null)
        }
      }
      setError(failure.message)
    } finally {
      commandPending.current = false
      if (generation === detailEpoch.current) setBusyTask('')
    }
  }

  function prepareAmendment(observation: Observation) {
    setMeasurementType(observation.type)
    setMeasurementValue(String(observation.value))
    setMeasurementNote(observation.note)
    setAmendmentTarget(observation.id)
  }

  async function releaseTask() {
    if (!detail || busyTask || commandPending.current) return
    commandPending.current = true
    const generation = detailEpoch.current
    const taskId = detail.taskId
    const requestId = releaseRequests.current[taskId] || crypto.randomUUID()
    releaseRequests.current[taskId] = requestId
    setBusyTask(taskId)
    try {
      await execute(`/ward/tasks/${taskId}/release`, ExecutionMethod.POST, { requestId })
      if (generation !== detailEpoch.current) return
      delete releaseRequests.current[taskId]
      clearDetail()
      await load()
    } catch (cause) {
      if (generation !== detailEpoch.current) return
      clearDeniedCommand(cause)
      setError('Release could not be confirmed. Refresh before trying again.')
    } finally {
      commandPending.current = false
      if (generation === detailEpoch.current) setBusyTask('')
    }
  }

  async function moveBed() {
    if (!detail || !selectedBedId || !moveReason.trim() || busyTask || commandPending.current) return
    commandPending.current = true
    const generation = detailEpoch.current
    setBusyTask(detail.taskId)
    setError('')
    try {
      await execute(`/ward/tasks/${detail.taskId}/bed/move`, ExecutionMethod.POST, {
        requestId: crypto.randomUUID(),
        bedId: selectedBedId,
        reason: moveReason.trim(),
      })
      if (generation !== detailEpoch.current) return
      setMoveReason('')
      const updated = await execute(`/ward/tasks/${detail.taskId}`, ExecutionMethod.GET) as WardDetail
      if (generation !== detailEpoch.current) return
      setDetail(updated)
      await load(true)
    } catch (cause) {
      if (generation !== detailEpoch.current) return
      clearDeniedCommand(cause)
      setError('The bed change was not confirmed. Refresh to check the current assignment before retrying.')
    } finally {
      commandPending.current = false
      if (generation === detailEpoch.current) setBusyTask('')
    }
  }

  const load = useCallback(async (preserveDetail = false) => {
    const generation = ++queueEpoch.current
    if (!preserveDetail) clearDetail()
    setIsLoading(true)
    setError('')
    try {
      const [result, signal, bedResult] = await Promise.all([
        functions.createExecution({
          functionId: appwriteConfig.intakeFunctionId,
          xpath: '/ward/queue',
          method: ExecutionMethod.GET,
        }),
        functions.createExecution({
          functionId: appwriteConfig.intakeFunctionId,
          xpath: '/signal',
          method: ExecutionMethod.GET,
        }),
        functions.createExecution({
          functionId: appwriteConfig.intakeFunctionId,
          xpath: '/ward/beds',
          method: ExecutionMethod.GET,
        }),
      ])
      if (generation !== queueEpoch.current) return
      if (result.responseStatusCode < 200 || result.responseStatusCode >= 300) {
        throw new Error('ward_queue_unavailable')
      }
      const payload = JSON.parse(result.responseBody) as { queue?: WardTask[] }
      const signalPayload = JSON.parse(signal.responseBody) as { signalId?: string }
      if (bedResult.responseStatusCode < 200 || bedResult.responseStatusCode >= 300) {
        throw new Error('ward_bed_board_unavailable')
      }
      const bedPayload = JSON.parse(bedResult.responseBody) as {
        beds?: Bed[]
        suitabilityStatus?: string
      }
      setQueue(payload.queue || [])
      setSignalId(signalPayload.signalId || '')
      setBeds(bedPayload.beds || [])
      setSuitabilityStatus(bedPayload.suitabilityStatus || '')
    } catch {
      if (generation !== queueEpoch.current) return
      setQueue([])
      setBeds([])
      clearDetail()
      setError('The ward admission list could not be loaded. Refresh to retry or recheck your access.')
    } finally {
      if (generation === queueEpoch.current) setIsLoading(false)
    }
  }, [functions, clearDetail])

  useEffect(() => {
    void load()
    const refresh = () => { void load() }
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    return () => {
      invalidateRequests()
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
    }
  }, [load, invalidateRequests])

  useEffect(() => {
    if (!signalId) return
    const channel = `databases.${appwriteConfig.databaseId}.tables.user_signals.rows.${signalId}`
    const stop = client.subscribe(channel, () => { void load() })
    return () => {
      stop()
    }
  }, [client, load, signalId])

  const columns = [
    {
      key: 'patient',
      header: 'Patient / inpatient encounter',
      renderCell: (item: WardTask) => (
        <VStack gap={0.5} hAlign="start">
          <Text weight="semibold">{item.patientName} · {item.encounterId}</Text>
          <Text color="secondary">Linked outpatient encounter · {item.parentEncounterId}</Text>
        </VStack>
      ),
    },
    {
      key: 'state',
      header: 'Admission state',
      renderCell: (item: WardTask) => (
        <VStack gap={0.5} hAlign="start">
          <Badge label={item.status} variant="warning" />
          <Text>{item.careStage.replaceAll('_', ' ')}</Text>
          <Text color="secondary">{item.bedLabel ? `Bed ${item.bedLabel}` : 'Awaiting bed'}</Text>
        </VStack>
      ),
    },
    {
      key: 'placed',
      header: 'Ward responsibility since',
      renderCell: (item: WardTask) => <Text>{new Date(item.arrivalAt).toLocaleString()}</Text>,
    },
    {
      key: 'action',
      header: 'Action',
      renderCell: (item: WardTask) => (
        <Button label={item.status === 'queued' ? 'Claim and open' : 'Open'}
          variant="secondary" size="sm" isLoading={busyTask === item.taskId}
          onClick={() => void openTask(item)} />
      ),
    },
  ]

  return (
    <Card padding={5} elevation="low">
      <VStack gap={3} hAlign="stretch">
        <HStack gap={3} hAlign="between" vAlign="center" wrap="wrap">
          <VStack gap={1} hAlign="start">
            <Heading level={2}>Ward admissions</Heading>
            <Text color="secondary">
              Suitable available beds are reserved automatically when admission is placed. Ward responsibility remains active when no bed is available.
            </Text>
          </VStack>
          <Button label="Refresh" variant="secondary" isLoading={isLoading} onClick={() => void load()} />
        </HStack>
        {error && <Text role="alert">{error}</Text>}
        {!error && !isLoading && queue.length === 0 && (
          <Text color="secondary">No inpatient admissions are waiting for ward action.</Text>
        )}
        {queue.length > 0 && <Table data={queue} columns={columns} idKey="taskId" hasHover />}
        <VStack gap={2} hAlign="stretch">
          <Heading level={3}>Bed board</Heading>
          {suitabilityStatus === 'synthetic_unvalidated' && (
            <Text color="secondary">Synthetic suitability rules · not validated for local clinical use.</Text>
          )}
          {beds.length > 0 && <Table data={beds} columns={[
            { key: 'label', header: 'Bed', renderCell: (bed: Bed) => <Text>{bed.label}</Text> },
            { key: 'state', header: 'State', renderCell: (bed: Bed) => <Badge label={bed.state} variant={bed.state === 'available' ? 'success' : 'warning'} /> },
            { key: 'tags', header: 'Suitability tags', renderCell: (bed: Bed) => <Text>{bed.suitabilityTags.join(', ') || 'None configured'}</Text> },
          ]} idKey="id" hasHover />}
          {!isLoading && beds.length === 0 && !error && <Text color="secondary">No beds are configured for this ward.</Text>}
        </VStack>
        {detail && (
          <VStack gap={2} hAlign="stretch">
            <Heading level={3}>Claimed inpatient admission</Heading>
            <Text weight="semibold">{detail.patientName} · {detail.encounterId}</Text>
            <Text>Linked outpatient encounter: {detail.parentEncounterId}</Text>
            <Text>Status: {detail.careStage.replaceAll('_', ' ')}</Text>
            <Text>Current bed: {detail.bedLabel || 'Awaiting bed'}</Text>
            <Text>Admission request: {detail.requestText}</Text>
            {detail.clinicalContext && <Text>Admission context: {detail.clinicalContext}</Text>}
            <ConsultationSummaryReader key={detail.encounterId} encounterId={detail.encounterId} signalId={signalId} />
            <Heading level={4}>Nurse discharge checklist</Heading>
            <Text color="secondary">Checklist completion does not sign the treating doctor’s summary.</Text>
            <CheckboxInput label="Identity verified" value={dischargeChecklist.identity_verified}
              onChange={(value) => setDischargeChecklist((current) => ({ ...current, identity_verified: value }))} />
            <CheckboxInput label="Medication reconciliation" value={dischargeChecklist.medication_reconciliation}
              onChange={(value) => setDischargeChecklist((current) => ({ ...current, medication_reconciliation: value }))} />
            <CheckboxInput label="Patient instructions prepared" value={dischargeChecklist.patient_instructions_prepared}
              onChange={(value) => setDischargeChecklist((current) => ({ ...current, patient_instructions_prepared: value }))} />
            <CheckboxInput label="Bed handover noted" value={dischargeChecklist.bed_handover_noted}
              onChange={(value) => setDischargeChecklist((current) => ({ ...current, bed_handover_noted: value }))} />
            {dischargePreparation?.checklistCompletedAt && (
              <Badge label={`Checklist complete · ${new Date(dischargePreparation.checklistCompletedAt).toLocaleString()}`}
                variant="success" />
            )}
            <Button label="Save checklist" variant="primary" isLoading={busyTask === detail.taskId}
              onClick={() => void saveDischargeChecklist()} />
            <Heading level={4}>Doctor's observation plan</Heading>
            {observationPlan ? (
              <VStack gap={1} hAlign="stretch">
                <Text color="secondary">
                  Active plan v{observationPlan.revision} · ordered by {observationPlan.orderedByName || observationPlan.orderedBy}
                  {' · '}{new Date(observationPlan.activeFrom).toLocaleString()}
                </Text>
                {observationPlan.items.map((item) => (
                  <Text key={`${item.type}-${item.unit}`}>
                    {item.type} · {item.unit} · {item.frequency}
                  </Text>
                ))}
                {observationPlan.instructions && <Text>{observationPlan.instructions}</Text>}
                <Text color="secondary">Nursing measurements must follow this active plan. Plan edits are doctor-only.</Text>
              </VStack>
            ) : (
              <Text color="secondary">No active doctor observation plan. Measurements cannot be recorded until the treating doctor adds one.</Text>
            )}
            <Heading level={4}>Record measurement</Heading>
            <Selector label="Measurement type"
              options={(observationPlan?.items || []).map((item) => ({
                label: `${item.type} · ${item.unit}`,
                value: item.type,
              }))}
              value={measurementType} onChange={(value) => setMeasurementType(value || '')}
              isRequired width="100%" isDisabled={Boolean(busyTask) || !observationPlan} />
            <TextInput label="Value" value={measurementValue} onChange={setMeasurementValue} isDisabled={Boolean(busyTask) || !observationPlan}
              placeholder="Enter the measured value" inputMode="decimal" />
            <TextInput label="Optional note" value={measurementNote} isDisabled={Boolean(busyTask) || !observationPlan}
              onChange={(value) => setMeasurementNote(value.slice(0, 1000))}
              placeholder="Additional context" isOptional />
            {amendmentTarget && (
              <Text color="secondary">Amending a previous measurement creates a linked version; the original remains in history.</Text>
            )}
            <HStack gap={2} wrap="wrap">
              <Button label={amendmentTarget ? 'Save amended measurement' : 'Save measurement'}
                variant="primary" isLoading={busyTask === detail.taskId}
                isDisabled={!observationPlan || !measurementType || !measurementValue.trim()}
                onClick={() => void recordObservation()} />
              {amendmentTarget && (
                <Button label="Cancel amendment" variant="secondary"
                  onClick={() => { setAmendmentTarget(''); setMeasurementValue(''); setMeasurementNote('') }} />
              )}
            </HStack>
            <Heading level={4}>Observation history</Heading>
            {observations.length === 0 ? (
              <Text color="secondary">No measurements recorded for this inpatient encounter.</Text>
            ) : (
              <Table data={observations} idKey="id" hasHover columns={[
                { key: 'type', header: 'Measurement', renderCell: (item: Observation) => <Text>{item.type}</Text> },
                { key: 'value', header: 'Value', renderCell: (item: Observation) => <Text>{`${item.value} ${item.unit}`}</Text> },
                { key: 'time', header: 'Time', renderCell: (item: Observation) => <Text>{new Date(item.measuredAt).toLocaleString()}</Text> },
                { key: 'author', header: 'Author', renderCell: (item: Observation) => <Text>{item.authorName || item.recordedBy}</Text> },
                { key: 'note', header: 'Note', renderCell: (item: Observation) => (
                  <VStack gap={1} hAlign="start">
                    <Text>{item.note || '—'}{item.revision > 1 ? ` · amended v${item.revision}` : ''}</Text>
                    {observationPlan?.id === item.planId && (
                      <Button label="Amend" variant="secondary" size="sm"
                        onClick={() => prepareAmendment(item)} />
                    )}
                  </VStack>
                ) },
              ]} />
            )}
            <Heading level={4}>Correct bed assignment</Heading>
            <Selector label="Available suitable bed"
              options={beds.filter((bed) => bed.state === 'available' && bed.isSuitable)
                .map((bed) => ({ label: bed.label, value: bed.id }))}
              value={selectedBedId} onChange={(value) => setSelectedBedId(value || '')}
              hasClear isRequired width="100%" />
            <TextInput label="Reason for bed change" value={moveReason} onChange={setMoveReason}
              placeholder="Record why this assignment is changing" />
            <Button label="Move to selected bed" variant="primary" isLoading={busyTask === detail.taskId}
              isDisabled={!selectedBedId || !moveReason.trim()} onClick={() => void moveBed()} />
            <Button label="Release claim" variant="secondary" isLoading={busyTask === detail.taskId}
              onClick={() => void releaseTask()} />
            <Button label="Close detail" variant="secondary" onClick={clearDetail} />
            <EncounterActivity functionId={appwriteConfig.operationsFunctionId} encounterId={detail.encounterId} />
          </VStack>
        )}
      </VStack>
    </Card>
  )
}
