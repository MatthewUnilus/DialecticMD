import { useCallback, useEffect, useState } from 'react'
import { useAppwrite } from '@appwrite.io/react'
import { ExecutionMethod } from 'appwrite'
import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { TextArea } from '@astryxdesign/core/TextArea'
import { Heading, Text } from '@astryxdesign/core/Text'
import { Table } from '@astryxdesign/core/Table'
import { HStack, VStack } from '@astryxdesign/core/Layout'
import { appwriteConfig } from '../lib/appwrite'
import { ConsultationSummaryReader } from './ConsultationSummaryReader'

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

  const execute = useCallback(async (path: string, method: ExecutionMethod, data?: Record<string, unknown>) => {
    const result = await functions.createExecution({
      functionId: appwriteConfig.intakeFunctionId,
      xpath: path,
      method,
      body: data ? JSON.stringify(data) : '',
    })
    const payload = result.responseBody ? JSON.parse(result.responseBody) as Record<string, unknown> : {}
    if (result.responseStatusCode < 200 || result.responseStatusCode >= 300) {
      throw new Error(typeof payload.error === 'string' ? payload.error : 'lab_request_failed')
    }
    return payload
  }, [functions])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [tasks, signal] = await Promise.all([
        execute('/lab/queue', ExecutionMethod.GET) as Promise<{ queue?: LabTask[] }>,
        execute('/signal', ExecutionMethod.GET) as Promise<{ signalId?: string }>,
      ])
      setQueue(tasks.queue || [])
      setSignalId(signal.signalId || '')
      setError('')
    } catch {
      setQueue([])
      setDetail(null)
      setError('The lab queue is unavailable or your lab role has ended. Refresh to try again.')
    } finally {
      setLoading(false)
    }
  }, [execute])

  const open = useCallback(async (taskId: string) => {
    try {
      const next = await execute(`/lab/tasks/${taskId}`, ExecutionMethod.GET) as unknown as LabDetail
      const result = await execute(`/lab/tasks/${taskId}/results`, ExecutionMethod.GET) as {
        versions?: ResultVersion[]; canVerify?: boolean
      }
      setDetail(next)
      setReason(next.blockedReason || '')
      const rows = result.versions || []
      setVersions(rows)
      setCanVerify(Boolean(result.canVerify))
      const latest = rows[0]
      setSpecimenReference(latest?.specimenReference || '')
      setResultText(latest?.resultText || '')
      setMeasurements(latest?.measurements || '')
      setCorrectionReason(latest?.status === 'draft' ? latest.correctionReason || '' : '')
      setDraftRequestId('')
      setVerifyRequestId('')
      setError('')
    } catch {
      setDetail(null)
      setVersions([])
      setError('This task is no longer assigned to you. The order detail is unavailable.')
    }
  }, [execute])

  useEffect(() => { void load() }, [load])
  useEffect(() => {
    if (!signalId) return
    const stop = client.subscribe(
      `databases.${appwriteConfig.databaseId}.tables.user_signals.rows.${signalId}`,
      () => { void load() },
    )
    return () => stop()
  }, [client, load, signalId])

  async function claim(task: LabTask) {
    setBusy(task.taskId)
    setError('')
    setFeedback('')
    try {
      await execute(`/lab/tasks/${task.taskId}/claim`, ExecutionMethod.POST, { requestId: crypto.randomUUID() })
      await open(task.taskId)
      setFeedback('Task claimed. The lab request is now available in your assigned scope.')
      await load()
    } catch (cause) {
      setError(cause instanceof Error && cause.message === 'lab_task_already_claimed'
        ? 'Another lab worker claimed this task. Refresh the queue.'
        : 'The claim was not committed. Refresh and try again.')
      await load()
    } finally {
      setBusy('')
    }
  }

  async function block() {
    if (!detail || !reason.trim() || busy) return
    setBusy('block')
    setError('')
    setFeedback('')
    try {
      await execute(`/lab/tasks/${detail.taskId}/block`, ExecutionMethod.POST, {
        requestId: crypto.randomUUID(),
        reason: reason.trim(),
      })
      setFeedback('Blocked for clarification. The ordering doctor has been notified in the workspace.')
      await open(detail.taskId)
      await load()
    } catch {
      setError('The clarification request was not saved. Refresh and try again.')
    } finally {
      setBusy('')
    }
  }

  async function saveDraft() {
    if (!detail || !resultText.trim() || busy || detail.status !== 'claimed') return
    const requestId = draftRequestId || crypto.randomUUID()
    setDraftRequestId(requestId)
    setBusy('draft')
    setError('')
    try {
      await execute(`/lab/tasks/${detail.taskId}/results/draft`, ExecutionMethod.POST, {
        requestId, baseRevision: versions[0]?.revision || 0,
        specimenReference: specimenReference.trim(),
        resultText: resultText.trim(), measurements: measurements.trim(),
        correctionReason: correctionReason.trim(),
      })
      setFeedback('Draft saved in lab scope. It is not a final result.')
      await open(detail.taskId)
    } catch (cause) {
      setError(cause instanceof Error && cause.message === 'lab_result_revision_conflict'
        ? 'A newer result version exists. Refresh before editing.'
        : 'Draft could not be confirmed. Retry unchanged or refresh before editing.')
    } finally {
      setBusy('')
    }
  }

  async function verify() {
    if (!detail || !canVerify || versions[0]?.status !== 'draft' || busy) return
    const requestId = verifyRequestId || crypto.randomUUID()
    setVerifyRequestId(requestId)
    setBusy('verify')
    setError('')
    try {
      await execute(`/lab/tasks/${detail.taskId}/results/verify`, ExecutionMethod.POST, {
        requestId, baseRevision: versions[0].revision,
      })
      setFeedback('Final version verified. New review work is assigned to the treating doctor.')
      await open(detail.taskId)
    } catch (cause) {
      setError(cause instanceof Error && cause.message === 'lab_result_revision_conflict'
        ? 'A newer result version exists. Refresh before verifying.'
        : 'Verification was not confirmed. Retry with the same version or refresh.')
    } finally {
      setBusy('')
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
