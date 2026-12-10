import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useAppwrite } from '@appwrite.io/react'
import { ExecutionMethod } from 'appwrite'
import { Badge } from '@astryxdesign/core/Badge'
import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { TextArea } from '@astryxdesign/core/TextArea'
import { Heading, Text } from '@astryxdesign/core/Text'
import { Selector } from '@astryxdesign/core/Selector'
import { Table } from '@astryxdesign/core/Table'
import { TextInput } from '@astryxdesign/core/TextInput'
import { HStack, VStack } from '@astryxdesign/core/Layout'
import { appwriteConfig } from '../lib/appwrite'
import { useCommandRequest } from '../lib/command-request'
import { readAiSuggestion, type AiSuggestion } from '../lib/triage-suggestion'

type QueueItem = {
  id: string
  taskId: string
  patientName: string
  arrivalType: 'appointment' | 'walk_in'
  arrivalAt: string
  appointmentAt: string
  status: string
}

type Claim = {
  encounterId: string
  taskId: string
  patientName: string
  arrivalType: 'appointment' | 'walk_in'
  claimedAt: string
}

type ConsultationItem = {
  id: string
  patientName: string
  urgency: string
  timingAt: string
}

type UrgencyLevel = { key: string; label: string; rank: number }

type Detail = {
  encounterId: string
  patientName: string
  arrivalType: 'appointment' | 'walk_in'
  careStage: string
  complaint: string
  measurements: string
  submittedComplaint: string
  urgency: string
  assessments: Array<{
    version: number
    urgency: string
    changedAt: string
    changeReason: string
    aiRunId: string
    suggestedUrgency: string
  }>
}

type Selection = { encounterId: string; taskId: string; patientName: string }

export function TriageQueueWorkspace() {
  const { client, functions } = useAppwrite()
  const [queue, setQueue] = useState<QueueItem[]>([])
  const [claims, setClaims] = useState<Claim[]>([])
  const [consultation, setConsultation] = useState<ConsultationItem[]>([])
  const [levels, setLevels] = useState<UrgencyLevel[]>([])
  const [configLabel, setConfigLabel] = useState('')
  const [serverNow, setServerNow] = useState('')
  const [signalId, setSignalId] = useState('')
  const [selected, setSelected] = useState<Selection | null>(null)
  const [detail, setDetail] = useState<Detail | null>(null)
  const [complaint, setComplaint] = useState('')
  const [measurements, setMeasurements] = useState('')
  const [urgency, setUrgency] = useState('')
  const [changeReason, setChangeReason] = useState('')
  const [isLoading, setIsLoading] = useState(true)
  const [isLive, setIsLive] = useState(false)
  const [busyAction, setBusyAction] = useState('')
  const [error, setError] = useState('')
  const [claimError, setClaimError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [aiSuggestion, setAiSuggestion] = useState<AiSuggestion | null>(null)
  const [aiState, setAiState] = useState<'idle' | 'loading' | 'ready' | 'unavailable'>('idle')
  const [aiMessage, setAiMessage] = useState('')
  const activeEncounter = useRef('')
  const detailEpoch = useRef(0)
  const draftEpoch = useRef(0)
  const aiApplied = useRef(false)
  const loadSequence = useRef(0)
  const { requestId, complete } = useCommandRequest()

  const clearClaim = useCallback(() => {
    activeEncounter.current = ''
    detailEpoch.current += 1
    draftEpoch.current += 1
    aiApplied.current = false
    setSelected(null)
    setDetail(null)
    setComplaint('')
    setMeasurements('')
    setUrgency('')
    setChangeReason('')
    setAiSuggestion(null)
    setAiState('idle')
    setAiMessage('')
  }, [])

  function invalidateDraft() {
    draftEpoch.current += 1
    if (aiApplied.current) setUrgency('')
    aiApplied.current = false
    setAiSuggestion(null)
    setAiState('idle')
    setAiMessage('Assessment inputs changed. Request a new AI draft or continue manually.')
  }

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
    const payload = execution.responseBody ? JSON.parse(execution.responseBody) as Record<string, unknown> : {}
    if (execution.responseStatusCode < 200 || execution.responseStatusCode >= 300) {
      throw new Error(typeof payload.error === 'string' ? payload.error : 'triage_request_failed')
    }
    return payload
  }, [functions])

  const executeAi = useCallback(async (
    path: string,
    method: ExecutionMethod,
    data?: Record<string, unknown>,
  ) => {
    const execution = await functions.createExecution({
      functionId: appwriteConfig.aiFunctionId,
      xpath: path,
      method,
      body: data ? JSON.stringify(data) : '',
    })
    const payload = execution.responseBody ? JSON.parse(execution.responseBody) as Record<string, unknown> : {}
    if (execution.responseStatusCode < 200 || execution.responseStatusCode >= 300) {
      const failure = new Error(typeof payload.error === 'string' ? payload.error : 'ai_request_failed') as Error & { status?: number }
      failure.status = execution.responseStatusCode
      throw failure
    }
    return payload
  }, [functions])

  const loadSuggestion = useCallback(async (encounterId: string) => {
    const epoch = ++draftEpoch.current
    setAiSuggestion(null)
    setAiMessage('')
    setAiState('loading')
    try {
      const payload = await executeAi(
        `/triage-suggestion?encounterId=${encodeURIComponent(encounterId)}`,
        ExecutionMethod.GET,
      )
      if (epoch !== draftEpoch.current || activeEncounter.current !== encounterId) return
      const suggestion = readAiSuggestion(payload, true)
      if (suggestion) {
        // Reloaded drafts cannot be tied to unsaved form text. Require a
        // fresh request before offering a shortcut or recording provenance.
        setAiSuggestion(suggestion)
        setAiState('ready')
        setAiMessage('Previous draft only. Request a new suggestion for the current inputs.')
      } else {
        setAiState('idle')
        setAiMessage('No AI draft yet. Manual triage is unaffected.')
      }
    } catch (cause) {
      if (epoch !== draftEpoch.current || activeEncounter.current !== encounterId) return
      const status = cause instanceof Error && 'status' in cause ? (cause as { status?: number }).status : 0
      setAiState('unavailable')
      setAiMessage(status === 503
        ? 'AI suggestions are not configured. Manual triage works.'
        : 'AI drafts are unavailable for this claim. Manual triage works.')
    }
  }, [executeAi])

  const loadDetail = useCallback(async (encounterId: string) => {
    activeEncounter.current = encounterId
    const epoch = ++detailEpoch.current
    draftEpoch.current += 1
    aiApplied.current = false
    setDetail(null)
    setAiSuggestion(null)
    setAiState('idle')
    setAiMessage('')
    try {
      const payload = await execute(`/triage/${encounterId}`, ExecutionMethod.GET) as unknown as Detail
      if (epoch !== detailEpoch.current) return
      setDetail(payload)
      setComplaint(payload.complaint || payload.submittedComplaint || '')
      setMeasurements(payload.measurements || '')
      setUrgency(payload.urgency || '')
      setChangeReason('')
      void loadSuggestion(encounterId)
    } catch (cause) {
      if (epoch !== detailEpoch.current) return
      clearClaim()
      setClaimError(cause instanceof Error && cause.message === 'assignment_required'
        ? 'Assignment ended. Detail access is blocked.'
        : 'The claimed assessment could not be loaded.')
    }
  }, [execute, loadSuggestion, clearClaim])

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current
    const epoch = detailEpoch.current
    setIsLoading(true)
    setError('')
    try {
      const [schedule, myClaims, confirmed, signal] = await Promise.all([
        execute('/queue', ExecutionMethod.GET) as Promise<{
          queue?: QueueItem[]
          serverNow?: string
          urgencyLevels?: UrgencyLevel[]
          urgencyConfigurationLabel?: string
        }>,
        execute('/triage/claims', ExecutionMethod.GET) as Promise<{ claims?: Claim[] }>,
        execute('/consultation-queue', ExecutionMethod.GET) as Promise<{ queue?: ConsultationItem[] }>,
        execute('/signal', ExecutionMethod.GET) as Promise<{ signalId?: string }>,
      ])
      if (sequence !== loadSequence.current) return
      setQueue(schedule.queue || [])
      setServerNow(schedule.serverNow || '')
      setLevels(schedule.urgencyLevels || [])
      setConfigLabel(schedule.urgencyConfigurationLabel || '')
      setClaims(myClaims.claims || [])
      setConsultation(confirmed.queue || [])
      setSignalId(signal.signalId || '')
      if (epoch === detailEpoch.current && activeEncounter.current
        && !(myClaims.claims || []).some((item) => item.encounterId === activeEncounter.current)) {
        clearClaim()
        setClaimError('Your assignment is no longer active. The assessment was closed.')
      }
    } catch (cause) {
      if (sequence !== loadSequence.current) return
      setError(cause instanceof Error && cause.message === 'triage_access_required'
        ? 'Your triage role is no longer active. Refresh to recheck access.'
        : 'The triage workspace could not be loaded. Check your connection and try again.')
      setQueue([])
      setClaims([])
      setConsultation([])
      if (epoch === detailEpoch.current) clearClaim()
    } finally {
      if (sequence === loadSequence.current) setIsLoading(false)
    }
  }, [execute, clearClaim])

  useEffect(() => {
    const refresh = () => { void load() }
    const initial = window.setTimeout(refresh, 0)
    const interval = window.setInterval(refresh, 60_000)
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    return () => {
      loadSequence.current += 1
      detailEpoch.current += 1
      draftEpoch.current += 1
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

  async function claim(taskId: string, selection: Selection) {
    if (busyAction) return
    setBusyAction(`claim:${taskId}`)
    setClaimError('')
    setFeedback('')
    try {
      const command = `claim:${taskId}`
      await execute(`/triage-tasks/${taskId}/claim`, ExecutionMethod.POST, { requestId: await requestId(command, {}) })
      complete(command)
      setSelected(selection)
      await loadDetail(selection.encounterId)
      setFeedback(`${selection.patientName} is claimed. Record the assessment and confirm urgency.`)
      await load()
    } catch (cause) {
      clearClaim()
      setClaimError(cause instanceof Error && cause.message === 'claimed_by_another_nurse'
        ? 'Claimed by another nurse'
        : cause instanceof Error && cause.message === 'task_not_available'
          ? 'This patient is no longer awaiting triage.'
          : 'The claim was not saved. Refresh and try again.')
    } finally {
      setBusyAction('')
    }
  }

  async function openClaim(claim: Claim) {
    if (busyAction) return
    setBusyAction(`open:${claim.taskId}`)
    setClaimError('')
    setFeedback('')
    setSelected({ encounterId: claim.encounterId, taskId: claim.taskId, patientName: claim.patientName })
    await loadDetail(claim.encounterId)
    setBusyAction('')
  }

  async function release() {
    if (!selected || busyAction) return
    setBusyAction('release')
    setClaimError('')
    setFeedback('')
    try {
      const command = `release:${selected.taskId}`
      await execute(`/triage-tasks/${selected.taskId}/release`, ExecutionMethod.POST, { requestId: await requestId(command, {}) })
      complete(command)
      clearClaim()
      setFeedback('Claim released. The patient is back in the awaiting-triage queue and detail access is closed.')
      await load()
    } catch {
      setClaimError('The claim could not be released. Refresh and try again.')
    } finally {
      setBusyAction('')
    }
  }

  async function requestSuggestion() {
    if (!selected || !complaint.trim() || !measurements.trim() || busyAction) return
    const epoch = ++draftEpoch.current
    const encounterId = selected.encounterId
    const command = `suggestion:${encounterId}`
    if (aiApplied.current) setUrgency('')
    aiApplied.current = false
    setBusyAction('ai')
    setClaimError('')
    setFeedback('')
    setAiSuggestion(null)
    setAiMessage('')
    setAiState('loading')
    try {
      const data = {
        encounterId,
        complaint: complaint.trim(),
        measurements: measurements.trim(),
      }
      const payload = await executeAi('/triage-suggestion', ExecutionMethod.POST, {
        ...data, requestId: await requestId(command, data),
      })
      complete(command)
      if (epoch !== draftEpoch.current || activeEncounter.current !== encounterId) return
      const suggestion = readAiSuggestion(payload)
      if (suggestion) {
        setAiSuggestion(suggestion)
        setAiState('ready')
        setAiMessage('Draft received. The nurse still confirms urgency.')
      } else {
        setAiState('unavailable')
        setAiMessage('No draft was returned. Manual triage is unaffected.')
      }
    } catch (cause) {
      if (epoch !== draftEpoch.current || activeEncounter.current !== encounterId) return
      const code = cause instanceof Error ? cause.message : ''
      // Recorded provider failures are terminal. A deliberate new request
      // may use a fresh ID; uncertain transport failures keep their ID.
      if (['ai_provider_not_configured', 'ai_provider_failed', 'ai_output_invalid', 'ai_timeout', 'ai_run_stale'].includes(code)) complete(command)
      if (['active_assignment_required', 'triage_access_required', 'encounter_not_available'].includes(code)) {
        clearClaim()
        setClaimError('Your assignment is no longer active. The assessment was closed.')
        return
      }
      setAiState('unavailable')
      setAiMessage(code === 'ai_provider_not_configured'
        ? 'AI suggestions are not configured. Manual triage works.'
        : code === 'ai_request_in_progress'
          ? 'A previous draft request may still be running. Retry to check it, or continue manually.'
          : 'The AI draft is unavailable. Manual triage works.')
    } finally {
      setBusyAction('')
    }
  }

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selected || !complaint.trim() || !measurements.trim() || !urgency || busyAction) return
    setBusyAction('confirm')
    setClaimError('')
    setFeedback('')
    try {
      const command = `confirm:${selected.encounterId}`
      const data = {
        complaint: complaint.trim(),
        measurements: measurements.trim(),
        urgency,
        ...(changeReason.trim() ? { changeReason: changeReason.trim() } : {}),
        ...(aiSuggestion && !aiSuggestion.stale ? { aiRunId: aiSuggestion.runId } : {}),
      }
      await execute(`/triage/${selected.encounterId}/assessment`, ExecutionMethod.POST, {
        ...data, requestId: await requestId(command, data),
      })
      complete(command)
      clearClaim()
      setFeedback(`${selected.patientName} moved to the consultation queue with confirmed urgency.`)
      await load()
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : ''
      if (message === 'active_assignment_required' || message === 'triage_access_required') clearClaim()
      if (message === 'ai_run_stale') invalidateDraft()
      setClaimError(message === 'change_reason_required'
        ? 'A change reason is required when you change a confirmed urgency.'
        : message === 'active_assignment_required'
          ? 'Your assignment ended. Detail access is blocked.'
          : message === 'ai_run_stale'
            ? 'The AI draft no longer matches this assessment. Review urgency and confirm manually or request a new draft.'
            : 'Urgency could not be confirmed. Refresh or retry with the same assessment.')
    } finally {
      setBusyAction('')
    }
  }

  const urgencyOptions = levels.map((level) => ({ value: level.key, label: level.label }))
  const previousUrgency = detail?.urgency || ''

  const queueColumns = [
    {
      key: 'patientName',
      header: 'Patient',
      renderCell: (item: QueueItem) => <Text>{item.patientName}</Text>,
    },
    {
      key: 'arrivalType',
      header: 'Arrival',
      renderCell: (item: QueueItem) => <Text>{item.arrivalType === 'walk_in' ? 'Walk-in' : 'Appointment'}</Text>,
    },
    {
      key: 'wait',
      header: 'Wait',
      renderCell: (item: QueueItem) => <Text>{`${Math.max(0, Math.floor(((serverNow ? new Date(serverNow).getTime() : Date.now()) - new Date(item.arrivalAt).getTime()) / 60000))} min`}</Text>,
    },
    {
      key: 'urgency',
      header: 'Urgency',
      renderCell: () => <Badge label="awaiting" variant="warning" />,
    },
    {
      key: 'claim',
      header: 'Claim',
      renderCell: (item: QueueItem) => (
        <Button
          label="Claim"
          size="sm"
          variant="primary"
          isLoading={busyAction === `claim:${item.taskId}`}
          isDisabled={Boolean(busyAction)}
          onClick={() => void claim(item.taskId, {
            encounterId: item.id,
            taskId: item.taskId,
            patientName: item.patientName,
          })}
        />
      ),
    },
  ]

  const claimColumns = [
    {
      key: 'patientName',
      header: 'Patient',
      renderCell: (item: Claim) => <Text>{item.patientName}</Text>,
    },
    {
      key: 'claimedAt',
      header: 'Claimed',
      renderCell: (item: Claim) => <Text>{item.claimedAt ? new Date(item.claimedAt).toLocaleTimeString() : '—'}</Text>,
    },
    {
      key: 'open',
      header: 'Action',
      renderCell: (item: Claim) => (
        <Button label="Open" size="sm" variant="secondary" isDisabled={Boolean(busyAction)} onClick={() => void openClaim(item)} />
      ),
    },
  ]

  const consultationColumns = [
    {
      key: 'patientName',
      header: 'Patient',
      renderCell: (item: ConsultationItem) => <Text>{item.patientName}</Text>,
    },
    {
      key: 'urgency',
      header: 'Urgency',
      renderCell: (item: ConsultationItem) => <Badge label={item.urgency} variant={item.urgency === 'Emergency' ? 'error' : item.urgency === 'Urgent' ? 'warning' : 'info'} />,
    },
    {
      key: 'timingAt',
      header: 'Timing',
      renderCell: (item: ConsultationItem) => <Text>{item.timingAt ? new Date(item.timingAt).toLocaleString() : '—'}</Text>,
    },
  ]

  return (
    <VStack gap={4} hAlign="stretch">
      <HStack gap={3} vAlign="center" hAlign="between" wrap="wrap">
        <VStack gap={1} hAlign="start">
          <Heading level={1}>Triage workspace</Heading>
          <Text color="secondary">Claim, assess and let the nurse confirm urgency.</Text>
        </VStack>
        <HStack gap={2} vAlign="center">
          <Badge label={isLive ? 'Live' : 'Refresh only'} variant={isLive ? 'success' : 'neutral'} />
          <Button label="Refresh" variant="secondary" size="sm" onClick={() => void load()} />
        </HStack>
      </HStack>
      {error && <Text role="alert">{error}</Text>}
      {feedback && <Text role="status">{feedback}</Text>}

      <Card padding={5} elevation="low">
        <VStack gap={3} hAlign="stretch">
          <Heading level={2}>Awaiting triage</Heading>
          <Text color="secondary">No urgency is fabricated before confirmation</Text>
          {isLoading ? (
            <Text role="status">Loading the queue…</Text>
          ) : queue.length === 0 ? (
            <Text color="secondary">No patients are awaiting triage.</Text>
          ) : (
            <Table data={queue} columns={queueColumns} idKey="id" hasHover />
          )}
        </VStack>
      </Card>

      <HStack gap={4} hAlign="start" wrap="wrap">
        <Card padding={5} elevation="low" width="calc(60% - var(--spacing-3))">
          <form onSubmit={(event) => void confirm(event)}>
            <VStack gap={3} hAlign="stretch">
              <Heading level={2}>Claimed assessment</Heading>
              <Text color="secondary">Complaint, measurements and nurse-confirmed urgency</Text>
              {!selected || !detail ? (
                <Text color="secondary">Claim a patient to open their assessment. Clinical detail is unavailable until the claim is committed.</Text>
              ) : (
                <>
                  <Text weight="semibold">{selected.patientName} · {detail.arrivalType === 'walk_in' ? 'Walk-in' : 'Appointment'}</Text>
                  {detail.submittedComplaint && <Text color="secondary">Patient submission: {detail.submittedComplaint}</Text>}
                  <TextArea label="Complaint" value={complaint} onChange={(value) => { setComplaint(value); invalidateDraft() }} placeholder="Fever and cough for two days" isRequired isDisabled={Boolean(busyAction)} width="100%" />
                  <HStack gap={3} hAlign="start" wrap="wrap">
                    <TextInput label="Measurements" value={measurements} onChange={(value) => { setMeasurements(value); invalidateDraft() }} placeholder="38.4 °C · HR 98" isRequired isDisabled={Boolean(busyAction)} width="45%" />
                    <Selector label="Confirmed urgency" options={urgencyOptions} value={urgency} onChange={(value) => { aiApplied.current = false; setUrgency(value || '') }} hasClear={false} isRequired isDisabled={Boolean(busyAction)} width="45%" />
                  </HStack>
                  <VStack gap={2} hAlign="stretch">
                    <HStack gap={2} vAlign="center" wrap="wrap">
                      <Badge label="AI draft — nurse confirmation required" variant="warning" />
                      <Button
                        label="Get AI suggestion"
                        type="button"
                        size="sm"
                        variant="secondary"
                        isLoading={busyAction === 'ai'}
                        isDisabled={Boolean(busyAction) || !complaint.trim() || !measurements.trim()}
                        onClick={() => void requestSuggestion()}
                      />
                    </HStack>
                    {aiState === 'loading' && <Text color="secondary">Requesting a draft suggestion…</Text>}
                    {aiSuggestion && (
                      <VStack gap={1} hAlign="stretch">
                        <Text weight="semibold">
                          {`Suggested urgency: ${levels.find((level) => level.key === aiSuggestion.suggestedUrgency)?.label || aiSuggestion.suggestedUrgency}`}
                        </Text>
                        <Text color="secondary">{aiSuggestion.rationale}</Text>
                        <Text color="secondary">{`Structured complaint: ${aiSuggestion.structuredComplaint}`}</Text>
                        <Text color="secondary">{`${aiSuggestion.provider} · ${aiSuggestion.model} · ${aiSuggestion.promptVersion}`}</Text>
                        {aiSuggestion.stale && <Badge label="Stale — review before use" variant="error" />}
                        <HStack gap={2} wrap="wrap">
                          <Button
                            label="Apply suggestion to urgency"
                            type="button"
                            size="sm"
                            variant="secondary"
                            isDisabled={Boolean(busyAction) || aiSuggestion.stale || !levels.some((level) => level.key === aiSuggestion.suggestedUrgency)}
                            onClick={() => { aiApplied.current = true; setUrgency(aiSuggestion.suggestedUrgency) }}
                          />
                        </HStack>
                      </VStack>
                    )}
                    {aiMessage && <Text color="secondary">{aiMessage}</Text>}
                  </VStack>
                  <TextArea label="Change reason" value={changeReason} onChange={setChangeReason} placeholder="Required when changing a previously confirmed urgency" width="100%" />
                  <HStack gap={3} vAlign="center" wrap="wrap">
                    <Button
                      label="Confirm urgency & send"
                      type="submit"
                      variant="primary"
                      isLoading={busyAction === 'confirm'}
                      isDisabled={!complaint.trim() || !measurements.trim() || !urgency || (Boolean(previousUrgency) && previousUrgency !== urgency && !changeReason.trim())}
                    />
                    <Button label="Release claim" type="button" variant="secondary" isLoading={busyAction === 'release'} onClick={() => void release()} />
                  </HStack>
                  {detail.assessments.length > 0 && (
                    <Text color="secondary">
                      {`Confirmed versions retained: ${detail.assessments.length}${detail.assessments.some((item) => item.aiRunId) ? ' · AI draft references recorded' : ''}`}
                    </Text>
                  )}
                </>
              )}
            </VStack>
          </form>
        </Card>

        <Card padding={5} elevation="low" width="calc(40% - var(--spacing-3))">
          <VStack gap={3} hAlign="stretch">
            <Heading level={2}>Claim outcome</Heading>
            <Text color="secondary">Competing claims are resolved on the server</Text>
            <Text>Two nurses racing produce one winner.</Text>
            {claimError && <Badge label={claimError} variant="error" />}
            <Text color="secondary">Removing assignment blocks detail access immediately.</Text>
            <Text color="secondary">{configLabel || 'Urgency configuration is unavailable.'}</Text>
            <Text color="secondary">AI suggestion alone never changes queue urgency.</Text>
            <Heading level={3}>My claims</Heading>
            {claims.length === 0 ? (
              <Text color="secondary">You have no active triage claims.</Text>
            ) : (
              <Table data={claims} columns={claimColumns} idKey="taskId" hasHover />
            )}
          </VStack>
        </Card>
      </HStack>

      <Card padding={5} elevation="low">
        <VStack gap={3} hAlign="stretch">
          <Heading level={2}>Consultation queue</Heading>
          <Text color="secondary">Confirmed urgency first, then appointment/arrival timing. Unconfirmed patients stay in awaiting triage.</Text>
          {consultation.length === 0 ? (
            <Text color="secondary">No confirmed urgencies yet.</Text>
          ) : (
            <Table data={consultation} columns={consultationColumns} idKey="id" hasHover />
          )}
        </VStack>
      </Card>
    </VStack>
  )
}
