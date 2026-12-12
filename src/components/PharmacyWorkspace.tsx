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

type PharmacyTask = {
  taskId: string
  encounterId: string
  patientName: string
  urgency: string
  placedAt: string
  status: string
}

type DispenseVersion = {
  id: string
  revision: number
  status: 'accepted' | 'dispensed' | 'partially_dispensed' | 'unavailable'
  recordedItems: string
  reason: string
  recordedAt: string
}

type PharmacyDetail = {
  taskId: string
  orderId: string
  encounterId: string
  patientName: string
  requestText: string
  clinicalContext: string
  status: string
  versions: DispenseVersion[]
}

export function PharmacyWorkspace() {
  const { client, functions } = useAppwrite()
  const [queue, setQueue] = useState<PharmacyTask[]>([])
  const [detail, setDetail] = useState<PharmacyDetail | null>(null)
  const [signalId, setSignalId] = useState('')
  const [recordedItems, setRecordedItems] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [requestId, setRequestId] = useState('')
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
    setRecordedItems('')
    setReason('')
    setRequestId('')
    setBusy('')
    setFeedback('')
  }, [])

  const execute = useCallback(async (
    path: string,
    method: ExecutionMethod,
    data?: Record<string, unknown>,
  ) => {
    let result
    try {
      result = await functions.createExecution({
        functionId: appwriteConfig.intakeFunctionId,
        xpath: path,
        method,
        body: data ? JSON.stringify(data) : '',
      })
    } catch (cause) {
      throw normalizeCommandError(cause, 'pharmacy_request_failed')
    }
    const payload = result.responseBody ? JSON.parse(result.responseBody) as Record<string, unknown> : {}
    if (result.responseStatusCode < 200 || result.responseStatusCode >= 300) {
      throw Object.assign(new Error(typeof payload.error === 'string' ? payload.error : 'pharmacy_request_failed'), { status: result.responseStatusCode })
    }
    return payload
  }, [functions])

  const load = useCallback(async (preserveDetail = false) => {
    const generation = ++queueEpoch.current
    if (!preserveDetail) clearDetail()
    setLoading(true)
    try {
      const [tasks, signal] = await Promise.all([
        execute('/pharmacy/queue', ExecutionMethod.GET) as Promise<{ queue?: PharmacyTask[] }>,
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
      setError('The pharmacy queue is unavailable or your pharmacy role has ended. Refresh to try again.')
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
      const next = await execute(`/pharmacy/tasks/${taskId}`, ExecutionMethod.GET) as unknown as PharmacyDetail
      if (generation !== detailEpoch.current) return
      setDetail(next)
      const latest = next.versions[0]
      const retry = getPendingCommand(`pharmacy:${taskId}:dispense`)
      setRecordedItems(retry ? String(retry.payload.recordedItems || '') : latest?.recordedItems || '')
      setReason(retry ? String(retry.payload.reason || '') : '')
      setRequestId(retry?.requestId || '')
      setError('')
    } catch {
      if (generation !== detailEpoch.current) return
      setDetail(null)
      setError('This task is no longer assigned to you. Pharmacy detail is unavailable.')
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

  async function claim(task: PharmacyTask) {
    if (commandPending.current) return
    commandPending.current = true
    clearDetail()
    const generation = detailEpoch.current
    setBusy(task.taskId)
    setError('')
    setFeedback('')
    try {
      await execute(`/pharmacy/tasks/${task.taskId}/claim`, ExecutionMethod.POST, {
        requestId: crypto.randomUUID(),
      })
      if (generation !== detailEpoch.current) return
      await open(task.taskId, generation)
      if (generation !== detailEpoch.current) return
      setFeedback('Task claimed. The original medication request is now available in your assigned scope.')
      await load(true)
    } catch (cause) {
      if (generation !== detailEpoch.current) return
      clearDeniedCommand(cause)
      setError(cause instanceof Error && cause.message === 'pharmacy_task_already_claimed'
        ? 'Another pharmacist claimed this task. Refresh the queue.'
        : 'The claim was not confirmed. Refresh before retrying.')
      await load(true)
    } finally {
      commandPending.current = false
      if (generation === detailEpoch.current) setBusy('')
    }
  }

  async function record(status: DispenseVersion['status']) {
    if (!detail || busy || commandPending.current) return
    const generation = detailEpoch.current
    if (['partially_dispensed', 'unavailable'].includes(status) && !reason.trim()) return
    const taskId = detail.taskId
    const scope = `pharmacy:${taskId}:dispense`
    const payload = { status, recordedItems: recordedItems.trim(), reason: reason.trim() }
    let command
    try { command = beginPendingCommand(scope, requestId || crypto.randomUUID(), payload) }
    catch {
      setError('An unconfirmed dispensing update must be retried unchanged before editing.')
      return
    }
    commandPending.current = true
    const commandId = command.requestId
    setRequestId(commandId)
    setBusy(status)
    setError('')
    setFeedback('')
    try {
      await execute(`/pharmacy/tasks/${taskId}/dispense`, ExecutionMethod.POST, { ...command.payload, requestId: commandId })
      resolvePendingCommand(scope, commandId)
      if (generation !== detailEpoch.current) return
      setFeedback(status === 'accepted'
        ? 'Acceptance recorded. Record the final supply status when dispensing is complete.'
        : 'Dispensing status recorded. The treating team has been notified.')
      await open(taskId, generation)
      if (generation !== detailEpoch.current) return
      await load(true)
    } catch (cause) {
      const failureStatus = getCommandErrorStatus(cause)
      rejectPendingCommand(scope, commandId, failureStatus)
      if (generation !== detailEpoch.current) return
      clearDeniedCommand(cause)
      setError(cause instanceof Error && cause.message === 'request_id_conflict'
        ? 'This request ID was already used for different details. Refresh the task before continuing.'
        : 'The dispensing update was not confirmed. Retry unchanged or refresh to check the saved status.')
    } finally {
      commandPending.current = false
      if (generation === detailEpoch.current) setBusy('')
    }
  }

  const columns = [
    { key: 'patientName', header: 'Patient', renderCell: (task: PharmacyTask) => <Text>{task.patientName}</Text> },
    { key: 'encounterId', header: 'Encounter', renderCell: (task: PharmacyTask) => <Text>{task.encounterId}</Text> },
    { key: 'urgency', header: 'Urgency', renderCell: (task: PharmacyTask) => <Text>{task.urgency || 'Unranked'}</Text> },
    { key: 'placedAt', header: 'Placed', renderCell: (task: PharmacyTask) => <Text>{new Date(task.placedAt).toLocaleString()}</Text> },
    { key: 'status', header: 'Status', renderCell: (task: PharmacyTask) => <Text>{task.status}</Text> },
    {
      key: 'action',
      header: 'Action',
      renderCell: (task: PharmacyTask) => task.status === 'queued'
        ? <Button label="Claim" size="sm" variant="primary" isLoading={busy === task.taskId} onClick={() => void claim(task)} />
        : <Button label="Open" size="sm" variant="secondary" onClick={() => void open(task.taskId)} />,
    },
  ]

  const latest = detail?.versions[0]
  const accepted = latest?.status === 'accepted'
  const canAccept = detail?.status === 'claimed' && !latest

  return (
    <VStack gap={4} hAlign="stretch">
      <HStack gap={3} hAlign="between" vAlign="center" wrap="wrap">
        <VStack gap={1}>
          <Heading level={1}>Pharmacy worklist</Heading>
          <Text color="secondary">Medication requests become pharmacy work when a doctor places an order.</Text>
        </VStack>
        <Button label="Refresh" variant="secondary" onClick={() => void load()} />
      </HStack>
      {error && <Text role="alert">{error}</Text>}
      {feedback && <Text role="status">{feedback}</Text>}
      <Card padding={4} elevation="low">
        <VStack gap={4} hAlign="stretch">
          <Heading level={2}>Awaiting and assigned tasks</Heading>
          <Text color="secondary">Unclaimed rows show only identity and urgency. Order details open after a committed claim.</Text>
          {loading ? <Text role="status">Loading the pharmacy worklist…</Text>
            : queue.length ? <Table data={queue} columns={columns} idKey="taskId" hasHover />
              : <Text color="secondary">No pharmacy tasks are available.</Text>}
        </VStack>
      </Card>
      {detail && (
        <Card padding={4} elevation="low">
          <VStack gap={4} hAlign="stretch">
            <Heading level={2}>Claimed medication request</Heading>
            <Text weight="semibold">{detail.patientName} · Encounter {detail.encounterId}</Text>
            <Text>Task {detail.taskId} · {detail.status}</Text>
            <Text weight="semibold">Doctor’s original request</Text>
            <Text>{detail.requestText}</Text>
            {detail.clinicalContext && <Text color="secondary">Clinical context: {detail.clinicalContext}</Text>}
            <ConsultationSummaryReader key={detail.encounterId} encounterId={detail.encounterId} signalId={signalId} />
            <EncounterActivity functionId={appwriteConfig.operationsFunctionId} encounterId={detail.encounterId} />
            <Heading level={3}>Dispensing history</Heading>
            {detail.versions.length === 0
              ? <Text color="secondary">No acceptance or dispensing status has been recorded.</Text>
              : detail.versions.map((version) => (
                <VStack key={version.id} gap={1}>
                  <Text weight="semibold">Revision {version.revision} · {version.status.replaceAll('_', ' ')}</Text>
                  {version.recordedItems && <Text>Recorded supply: {version.recordedItems}</Text>}
                  {version.reason && <Text>Reason: {version.reason}</Text>}
                  <Text color="secondary">{new Date(version.recordedAt).toLocaleString()}</Text>
                </VStack>
              ))}
            {canAccept && (
              <VStack gap={3} hAlign="stretch">
                <TextArea
                  label="Supply details (optional)"
                  value={recordedItems}
                  onChange={(value) => { setRecordedItems(value); setRequestId('') }}
                  maxLength={4000}
                  width="100%"
                  rows={2}
                />
                <Button label="Accept request" variant="primary" isLoading={busy === 'accepted'}
                  onClick={() => void record('accepted')} />
              </VStack>
            )}
            {accepted && (
              <VStack gap={3} hAlign="stretch">
                <TextArea
                  label="Supply recorded"
                  description="Optional description of what was supplied. Do not change the doctor’s original request."
                  value={recordedItems}
                  onChange={(value) => { setRecordedItems(value); setRequestId('') }}
                  maxLength={4000}
                  width="100%"
                  rows={2}
                />
                <TextArea
                  label="Reason for partial or unavailable supply"
                  description="Required for partial supply or unavailability."
                  value={reason}
                  onChange={(value) => { setReason(value); setRequestId('') }}
                  maxLength={500}
                  width="100%"
                  rows={2}
                />
                <HStack gap={2} wrap="wrap">
                  <Button label="Record dispensed" variant="primary" isLoading={busy === 'dispensed'}
                    onClick={() => void record('dispensed')} />
                  <Button label="Record partial supply" variant="secondary" isDisabled={!reason.trim()}
                    isLoading={busy === 'partially_dispensed'} onClick={() => void record('partially_dispensed')} />
                  <Button label="Record unavailable" variant="secondary" isDisabled={!reason.trim()}
                    isLoading={busy === 'unavailable'} onClick={() => void record('unavailable')} />
                </HStack>
              </VStack>
            )}
          </VStack>
        </Card>
      )}
    </VStack>
  )
}
