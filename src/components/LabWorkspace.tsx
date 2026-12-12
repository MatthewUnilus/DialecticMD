import { useCallback, useEffect, useRef, useState } from 'react'
import { useAppwrite } from '@appwrite.io/react'
import { ExecutionMethod } from 'appwrite'
import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { TextArea } from '@astryxdesign/core/TextArea'
import { Heading, Text } from '@astryxdesign/core/Text'
import { Table } from '@astryxdesign/core/Table'
import { HStack, VStack } from '@astryxdesign/core/Layout'
import { appwriteConfig } from '../lib/appwrite'
import { beginPendingCommand, getCommandErrorStatus, getPendingCommand, normalizeCommandError, rejectPendingCommand, resolvePendingCommand } from '../lib/pending-commands'
import { ConsultationSummaryReader } from './ConsultationSummaryReader'
import { EncounterActivity } from './OperationsWorkspace'

type LabTask = {
  taskId: string
  encounterId: string
  patientName: string
  urgency: string
  placedAt: string
  status: string
}

type LabDetail = {
  taskId: string
  orderId: string
  encounterId: string
  requestText: string
  clinicalContext: string
  status: string
  blockedReason: string
}

type ResultVersion = {
  id: string
  revision: number
  status: 'draft' | 'final'
  specimenReference: string
  resultText: string
  measurements: string
  correctionReason: string
  enteredAt: string
  verifiedAt: string
}

export function LabWorkspace() {
  const { client, functions } = useAppwrite()
  const [queue, setQueue] = useState<LabTask[]>([])
  const [detail, setDetail] = useState<LabDetail | null>(null)
  const [signalId, setSignalId] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [versions, setVersions] = useState<ResultVersion[]>([])
  const [canVerify, setCanVerify] = useState(false)
  const [specimenReference, setSpecimenReference] = useState('')
  const [resultText, setResultText] = useState('')
  const [measurements, setMeasurements] = useState('')
  const [correctionReason, setCorrectionReason] = useState('')
  const [draftRequestId, setDraftRequestId] = useState('')
  const [verifyRequestId, setVerifyRequestId] = useState('')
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
    setVersions([])
    setCanVerify(false)
    setReason('')
    setSpecimenReference('')
    setResultText('')
    setMeasurements('')
    setCorrectionReason('')
    setDraftRequestId('')
    setVerifyRequestId('')
    setBusy('')
    setFeedback('')
  }, [])

  const execute = useCallback(async (path: string, method: ExecutionMethod, data?: Record<string, unknown>) => {
    let result
    try {
      result = await functions.createExecution({
        functionId: appwriteConfig.intakeFunctionId,
        xpath: path,
        method,
        body: data ? JSON.stringify(data) : '',
      })
    } catch (cause) {
      throw normalizeCommandError(cause, 'lab_request_failed')
    }
    const payload = result.responseBody ? JSON.parse(result.responseBody) as Record<string, unknown> : {}
    if (result.responseStatusCode < 200 || result.responseStatusCode >= 300) {
      throw Object.assign(new Error(typeof payload.error === 'string' ? payload.error : 'lab_request_failed'), { status: result.responseStatusCode })
    }
    return payload
  }, [functions])

  const load = useCallback(async (preserveDetail = false) => {
    const generation = ++queueEpoch.current
    if (!preserveDetail) clearDetail()
    setLoading(true)
    try {
      const [tasks, signal] = await Promise.all([
        execute('/lab/queue', ExecutionMethod.GET) as Promise<{ queue?: LabTask[] }>,
        execute('/signal', ExecutionMethod.GET) as Promise<{ signalId?: string }>,
      ])
      if (generation !== queueEpoch.current) return
      setQueue(tasks.queue || [])
      setSignalId(signal.signalId || '')
      setError('')
    } catch {
      if (generation !== queueEpoch.current) return
      setQueue([])
      clearDetail()
      setError('The lab queue is unavailable or your lab role has ended. Refresh to try again.')
    } finally {
      if (generation === queueEpoch.current) setLoading(false)
    }
  }, [execute, clearDetail])

  const open = useCallback(async (taskId: string, commandGeneration?: number) => {
    if (commandGeneration === undefined) clearDetail()
    const generation = commandGeneration ?? detailEpoch.current
    if (generation !== detailEpoch.current) return
    setDetail(null)
    try {
      const next = await execute(`/lab/tasks/${taskId}`, ExecutionMethod.GET) as unknown as LabDetail
      if (generation !== detailEpoch.current) return
      const result = await execute(`/lab/tasks/${taskId}/results`, ExecutionMethod.GET) as {
        versions?: ResultVersion[]; canVerify?: boolean
      }
      if (generation !== detailEpoch.current) return
      setDetail(next)
      setReason(next.blockedReason || '')
      const rows = result.versions || []
      setVersions(rows)
      setCanVerify(Boolean(result.canVerify))
      const latest = rows[0]
      const draftRetry = getPendingCommand(`lab:${taskId}:draft`)
      const verifyRetry = getPendingCommand(`lab:${taskId}:verify`)
      setSpecimenReference(draftRetry ? String(draftRetry.payload.specimenReference || '') : latest?.specimenReference || '')
      setResultText(draftRetry ? String(draftRetry.payload.resultText || '') : latest?.resultText || '')
      setMeasurements(draftRetry ? String(draftRetry.payload.measurements || '') : latest?.measurements || '')
      setCorrectionReason(draftRetry ? String(draftRetry.payload.correctionReason || '') : latest?.status === 'draft' ? latest.correctionReason || '' : '')
      setDraftRequestId(draftRetry?.requestId || '')
      setVerifyRequestId(verifyRetry?.requestId || '')
      setError('')
    } catch {
      if (generation !== detailEpoch.current) return
      setDetail(null)
      setVersions([])
      setError('This task is no longer assigned to you. The order detail is unavailable.')
    }
  }, [execute, clearDetail])

  function clearDeniedCommand(cause: unknown) {
    const status = getCommandErrorStatus(cause)
    if ([401, 403].includes(status)) {
      queueEpoch.current++
      setQueue([])
      setLoading(false)
      clearDetail()
    }
  }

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
    const stop = client.subscribe(
      `databases.${appwriteConfig.databaseId}.tables.user_signals.rows.${signalId}`,
      () => { void load() },
    )
    return () => stop()
  }, [client, load, signalId])

  async function claim(task: LabTask) {
    if (commandPending.current) return
    commandPending.current = true
    clearDetail()
    const generation = detailEpoch.current
    setBusy(task.taskId)
    setError('')
    setFeedback('')
    try {
      await execute(`/lab/tasks/${task.taskId}/claim`, ExecutionMethod.POST, { requestId: crypto.randomUUID() })
      if (generation !== detailEpoch.current) return
      await open(task.taskId, generation)
      if (generation !== detailEpoch.current) return
      setFeedback('Task claimed. The lab request is now available in your assigned scope.')
      await load(true)
    } catch (cause) {
      if (generation !== detailEpoch.current) return
      clearDeniedCommand(cause)
      setError(cause instanceof Error && cause.message === 'lab_task_already_claimed'
        ? 'Another lab worker claimed this task. Refresh the queue.'
        : 'The claim was not committed. Refresh and try again.')
      await load(true)
    } finally {
      commandPending.current = false
      if (generation === detailEpoch.current) setBusy('')
    }
  }

  async function block() {
    if (!detail || !reason.trim() || busy || commandPending.current) return
    commandPending.current = true
    const generation = detailEpoch.current
    setBusy('block')
    setError('')
    setFeedback('')
    try {
      await execute(`/lab/tasks/${detail.taskId}/block`, ExecutionMethod.POST, {
        requestId: crypto.randomUUID(),
        reason: reason.trim(),
      })
      if (generation !== detailEpoch.current) return
      setFeedback('Blocked for clarification. The ordering doctor has been notified in the workspace.')
      await open(detail.taskId, generation)
      if (generation !== detailEpoch.current) return
      await load(true)
    } catch (cause) {
      if (generation !== detailEpoch.current) return
      clearDeniedCommand(cause)
      setError('The clarification request was not saved. Refresh and try again.')
    } finally {
      commandPending.current = false
      if (generation === detailEpoch.current) setBusy('')
    }
  }

  async function saveDraft() {
    if (!detail || !resultText.trim() || busy || commandPending.current || detail.status !== 'claimed') return
    const generation = detailEpoch.current
    const scope = `lab:${detail.taskId}:draft`
    const payload = {
      baseRevision: (getPendingCommand(scope)?.payload.baseRevision as number | undefined) ?? (versions[0]?.revision || 0),
      specimenReference: specimenReference.trim(),
      resultText: resultText.trim(), measurements: measurements.trim(),
      correctionReason: correctionReason.trim(),
    }
    let command
    try { command = beginPendingCommand(scope, draftRequestId || crypto.randomUUID(), payload) }
    catch {
      setError('An unconfirmed draft must be retried unchanged before editing.')
      return
    }
    const requestId = command.requestId
    commandPending.current = true
    setDraftRequestId(requestId)
    setBusy('draft')
    setError('')
    try {
      await execute(`/lab/tasks/${detail.taskId}/results/draft`, ExecutionMethod.POST, { ...command.payload, requestId })
      resolvePendingCommand(scope, requestId)
      if (generation !== detailEpoch.current) return
      setFeedback('Draft saved in lab scope. It is not a final result.')
      await open(detail.taskId, generation)
    } catch (cause) {
      const status = getCommandErrorStatus(cause)
      rejectPendingCommand(scope, requestId, status)
      if (generation !== detailEpoch.current) return
      clearDeniedCommand(cause)
      setError(cause instanceof Error && cause.message === 'lab_result_revision_conflict'
        ? 'A newer result version exists. Refresh before editing.'
        : 'Draft could not be confirmed. Retry unchanged or refresh before editing.')
    } finally {
      commandPending.current = false
      if (generation === detailEpoch.current) setBusy('')
    }
  }

  async function verify() {
    if (!detail || !canVerify || versions[0]?.status !== 'draft' || busy || commandPending.current) return
    const generation = detailEpoch.current
    const scope = `lab:${detail.taskId}:verify`
    let command
    try { command = beginPendingCommand(scope, verifyRequestId || crypto.randomUUID(), { baseRevision: versions[0].revision }) }
    catch {
      setError('An unconfirmed verification must be retried unchanged before continuing.')
      return
    }
    const requestId = command.requestId
    commandPending.current = true
    setVerifyRequestId(requestId)
    setBusy('verify')
    setError('')
    try {
      await execute(`/lab/tasks/${detail.taskId}/results/verify`, ExecutionMethod.POST, { ...command.payload, requestId })
      resolvePendingCommand(scope, requestId)
      if (generation !== detailEpoch.current) return
      setFeedback('Final version verified. New review work is assigned to the treating doctor.')
      await open(detail.taskId, generation)
    } catch (cause) {
      const status = getCommandErrorStatus(cause)
      rejectPendingCommand(scope, requestId, status)
      if (generation !== detailEpoch.current) return
      clearDeniedCommand(cause)
      setError(cause instanceof Error && cause.message === 'lab_result_revision_conflict'
        ? 'A newer result version exists. Refresh before verifying.'
        : 'Verification was not confirmed. Retry with the same version or refresh.')
    } finally {
      commandPending.current = false
      if (generation === detailEpoch.current) setBusy('')
    }
  }

  const columns = [
    { key: 'patientName', header: 'Patient', renderCell: (task: LabTask) => <Text>{task.patientName}</Text> },
    { key: 'encounterId', header: 'Encounter', renderCell: (task: LabTask) => <Text>{task.encounterId}</Text> },
    { key: 'urgency', header: 'Urgency', renderCell: (task: LabTask) => <Text>{task.urgency || 'Unranked'}</Text> },
    { key: 'placedAt', header: 'Placed', renderCell: (task: LabTask) => <Text>{new Date(task.placedAt).toLocaleString()}</Text> },
    { key: 'status', header: 'Status', renderCell: (task: LabTask) => <Text>{task.status}</Text> },
    {
      key: 'action',
      header: 'Action',
      renderCell: (task: LabTask) => task.status === 'queued'
        ? <Button label="Claim" size="sm" variant="primary" isLoading={busy === task.taskId} onClick={() => void claim(task)} />
        : <Button label="Open" size="sm" variant="secondary" onClick={() => void open(task.taskId)} />,
    },
  ]

  return (
    <VStack gap={4} hAlign="stretch">
      <HStack gap={3} hAlign="between" vAlign="center" wrap="wrap">
        <VStack gap={1}>
          <Heading level={1}>Laboratory worklist</Heading>
          <Text color="secondary">Shared requests become department work when a doctor places an order.</Text>
        </VStack>
        <Button label="Refresh" variant="secondary" onClick={() => void load()} />
      </HStack>
      {error && <Text role="alert">{error}</Text>}
      {feedback && <Text role="status">{feedback}</Text>}
      <Card padding={4} elevation="low">
        <VStack gap={4} hAlign="stretch">
          <Heading level={2}>Awaiting and assigned tasks</Heading>
          <Text color="secondary">Unclaimed rows show only identity and priority. The order text opens after a committed claim.</Text>
          {loading ? <Text role="status">Loading the worklist…</Text>
            : queue.length ? <Table data={queue} columns={columns} idKey="taskId" hasHover />
              : <Text color="secondary">No lab tasks are available.</Text>}
        </VStack>
      </Card>
      {detail && (
        <Card padding={4} elevation="low">
          <VStack gap={4} hAlign="stretch">
            <Heading level={2}>Claimed lab request</Heading>
            <Text color="secondary">Task {detail.taskId} · Encounter {detail.encounterId}</Text>
            <Text weight="semibold">Doctor’s request</Text>
            <Text>{detail.requestText}</Text>
            {detail.clinicalContext && <Text color="secondary">Order context: {detail.clinicalContext}</Text>}
            <Text>Status: {detail.status}</Text>
            <ConsultationSummaryReader key={detail.encounterId} encounterId={detail.encounterId} signalId={signalId} />
            <EncounterActivity functionId={appwriteConfig.operationsFunctionId} encounterId={detail.encounterId} />
            {detail.blockedReason && <Text>Clarification needed: {detail.blockedReason}</Text>}
            {detail.status === 'claimed' && (
              <VStack gap={3} hAlign="stretch">
                <TextArea
                  label="Reason for clarification"
                  description="Do not rewrite the doctor’s original order."
                  value={reason}
                  onChange={setReason}
                  rows={3}
                  width="100%"
                  maxLength={500}
                />
                <Button
                  label="Block for clarification"
                  variant="secondary"
                  isDisabled={!reason.trim()}
                  isLoading={busy === 'block'}
                  onClick={() => void block()}
                />
              </VStack>
            )}
            {detail.status === 'claimed' && (
              <VStack gap={3} hAlign="stretch">
                <Heading level={3}>Result editor · lab scope</Heading>
                <Text color="secondary">Drafts are not available to the doctor or patient. A final correction keeps earlier versions.</Text>
                {versions.map((version) => (
                  <VStack key={version.id} gap={1}>
                    <Text weight="semibold">Version {version.revision} · {version.status === 'final' ? 'Final, verified' : 'Draft'}</Text>
                    <Text>{version.resultText}</Text>
                    {version.measurements && <Text>Measurements: {version.measurements}</Text>}
                    {version.correctionReason && <Text>Correction reason: {version.correctionReason}</Text>}
                  </VStack>
                ))}
                <TextArea label="Specimen reference" value={specimenReference} onChange={(value) => {
                  setSpecimenReference(value); setDraftRequestId('')
                }} maxLength={200} width="100%" rows={1} />
                <TextArea label="Result text" value={resultText} onChange={(value) => {
                  setResultText(value); setDraftRequestId('')
                }} maxLength={4000} width="100%" rows={4} />
                <TextArea label="Measurements (optional text)" value={measurements} onChange={(value) => {
                  setMeasurements(value); setDraftRequestId('')
                }} maxLength={4000} width="100%" rows={2} />
                {versions.some((version) => version.status === 'final') && (
                  <TextArea label="Correction reason" value={correctionReason} onChange={(value) => {
                    setCorrectionReason(value); setDraftRequestId('')
                  }} maxLength={500} width="100%" rows={2} />
                )}
                <HStack gap={2} wrap="wrap">
                  <Button label="Save lab draft" variant="secondary"
                    isDisabled={!resultText.trim() || (versions.some((version) => version.status === 'final') && !correctionReason.trim())}
                    isLoading={busy === 'draft'} onClick={() => void saveDraft()} />
                  {canVerify && <Button label="Verify final version" variant="primary"
                    isDisabled={versions[0]?.status !== 'draft'} isLoading={busy === 'verify'}
                    onClick={() => void verify()} />}
                </HStack>
              </VStack>
            )}
          </VStack>
        </Card>
      )}
    </VStack>
  )
}
