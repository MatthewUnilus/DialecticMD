import { useCallback, useEffect, useRef, useState } from 'react'
import { useAppwrite } from '@appwrite.io/react'
import { ExecutionMethod } from 'appwrite'
import { Badge } from '@astryxdesign/core/Badge'
import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { EmptyState } from '@astryxdesign/core/EmptyState'
import { Heading, Text } from '@astryxdesign/core/Text'
import { TextArea } from '@astryxdesign/core/TextArea'
import { Table } from '@astryxdesign/core/Table'
import { HStack, VStack } from '@astryxdesign/core/Layout'
import { Icon } from '@astryxdesign/core/Icon'
import {
  CheckBadgeIcon,
  ClipboardDocumentListIcon,
  IdentificationIcon,
  LinkIcon,
} from '@heroicons/react/24/outline'
import { appwriteConfig } from '../lib/appwrite'
import { PatientAppointments } from './PatientAppointments'
import { PatientProgress } from './PatientProgress'
import { useCommandRequest } from '../lib/command-request'

type Link = { patientId: string; displayName: string; verifiedAt: string }
type Me = { userId: string; email: string; name: string; link: Link | null }
type Publication = {
  id: string
  encounterId: string
  kind: string
  title: string
  releasedContent: string
  publishedAt: string
}

type Submission = {
  id: string
  complaintText: string
  details: string
  submittedAt: string
  status: string
  linkedPatientId: string | null
}

export function PatientPortal() {
  const { functions } = useAppwrite()
  const [me, setMe] = useState<Me | null>(null)
  const [submissions, setSubmissions] = useState<Submission[]>([])
  const [publications, setPublications] = useState<Publication[]>([])
  const [complaintText, setComplaintText] = useState('')
  const [details, setDetails] = useState('')
  const [isLoading, setIsLoading] = useState(true)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [localError, setLocalError] = useState('')
  const [feedback, setFeedback] = useState('')
  const loadSequence = useRef(0)
  const { requestId, complete } = useCommandRequest()

  const handleProgressAccessLost = useCallback(() => {
    loadSequence.current += 1
    setMe((current) => current ? { ...current, link: null } : current)
    setPublications([])
    setIsLoading(false)
  }, [])

  const execute = useCallback(async (
    path: string,
    method: ExecutionMethod,
    data?: Record<string, unknown>,
  ) => {
    const execution = await functions.createExecution({
      functionId: appwriteConfig.patientFunctionId,
      xpath: path,
      method,
      body: data ? JSON.stringify(data) : '',
    })
    const payload = execution.responseBody ? JSON.parse(execution.responseBody) as Record<string, unknown> : {}
    if (execution.responseStatusCode < 200 || execution.responseStatusCode >= 300) {
      throw new Error(typeof payload.error === 'string' ? payload.error : 'patient_request_failed')
    }
    return payload
  }, [functions])

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current
    setLocalError('')
    try {
      const [account, list] = await Promise.all([
        execute('/me', ExecutionMethod.GET) as Promise<Me>,
        execute('/submissions', ExecutionMethod.GET) as Promise<{ submissions: Submission[] }>,
      ])
      if (sequence !== loadSequence.current) return
      // Only a verified link permits publication reads. Clear previous chart
      // content before a new link or an unlinked account can render.
      setPublications([])
      setMe(account)
      setSubmissions(list.submissions)
      if (account.link) {
        try {
          const released = await execute('/publications', ExecutionMethod.GET) as { publications: Publication[] }
          if (sequence === loadSequence.current) setPublications(released.publications || [])
        } catch (cause) {
          if (sequence !== loadSequence.current) return
          if (cause instanceof Error && ['patient_link_required', 'patient_link_inactive', 'patient_link_ambiguous'].includes(cause.message)) {
            setMe({ ...account, link: null })
          } else {
            setLocalError('Released instructions could not be loaded. Refresh to try again.')
          }
        }
      }
    } catch {
      if (sequence !== loadSequence.current) return
      setMe(null)
      setSubmissions([])
      setPublications([])
      setLocalError('Your account details could not be loaded. Check your connection and try again.')
    } finally {
      if (sequence === loadSequence.current) setIsLoading(false)
    }
  }, [execute])

  // Only recipient events notify the portal; initial progress reads never do.
  // Keep this stable so publication refreshes do not recreate subscriptions.
  const handleRecipientSignal = useCallback(() => { void load() }, [load])

  useEffect(() => {
    const refresh = () => { void load() }
    const initial = window.setTimeout(refresh, 0)
    const interval = window.setInterval(refresh, 60_000)
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    return () => {
      loadSequence.current += 1
      window.clearTimeout(initial)
      window.clearInterval(interval)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
    }
  }, [load])

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (isSubmitting || !complaintText.trim()) return
    setIsSubmitting(true)
    setLocalError('')
    setFeedback('')
    try {
      const data = {
        complaintText: complaintText.trim(),
        details: details.trim(),
      }
      await execute('/submissions', ExecutionMethod.POST, { ...data, requestId: await requestId('submit', data) })
      complete('submit')
      setComplaintText('')
      setDetails('')
      setFeedback('Your details were submitted. Reception can now match them to your hospital record.')
      await load()
    } catch {
      setLocalError('Submission could not be confirmed. Retry with the same details or refresh to check.')
    } finally {
      setIsSubmitting(false)
    }
  }

  const submissionColumns = [
    {
      key: 'submittedAt',
      header: 'Submitted',
      renderCell: (item: Submission) => <Text>{new Date(item.submittedAt).toLocaleString()}</Text>,
    },
    {
      key: 'complaintText',
      header: 'Your details',
      renderCell: (item: Submission) => (
        <VStack gap={0}>
          <Text>{item.complaintText}</Text>
          {item.details && <Text color="secondary">{item.details}</Text>}
        </VStack>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      renderCell: (item: Submission) => (
        <Badge
          label={item.status.replaceAll('_', ' ')}
          variant={item.status === 'submitted' ? 'info' : 'neutral'}
        />
      ),
    },
  ]

  return (
    <VStack gap={5} hAlign="stretch">
      <VStack gap={1}>
        <Heading level={2}>Your patient account</Heading>
        <Text color="secondary">
          {me ? `${me.name || me.email}` : 'Sign-in confirmed. Loading your account…'}
        </Text>
      </VStack>

      {isLoading ? (
        <Card padding={5} elevation="low"><Text role="status">Loading your account…</Text></Card>
      ) : !me ? (
        <Button label="Refresh account" variant="secondary" onClick={() => void load()} />
      ) : (
        <>
          <Card padding={5} elevation="low">
            <HStack gap={3} vAlign="start" wrap="wrap">
              <Icon icon={me?.link ? CheckBadgeIcon : LinkIcon} size="lg" color={me?.link ? 'accent' : 'secondary'} />
              <VStack gap={1} hAlign="stretch">
                <HStack gap={2} vAlign="center">
                  <Heading level={3}>Hospital record</Heading>
                  <Badge
                    label={me?.link ? 'Linked' : 'Not linked'}
                    variant={me?.link ? 'success' : 'neutral'}
                  />
                </HStack>
                {me?.link ? (
                  <>
                    <Text>Your account is linked to {me.link.displayName}.</Text>
                    <Text color="secondary">Hospital staff verified this link on {new Date(me.link.verifiedAt).toLocaleDateString()}. You can only see information for this record.</Text>
                  </>
                ) : (
                  <Text color="secondary">
                    No hospital record is linked yet. Matching your email or phone alone does not link a record; hospital staff must verify it at reception.
                  </Text>
                )}
              </VStack>
            </HStack>
          </Card>

          {me?.link && <PatientProgress key={me.link.patientId} onAccessLost={handleProgressAccessLost} onSignal={handleRecipientSignal} />}

          <Card padding={5} elevation="low">
            <form onSubmit={(event) => void submit(event)}>
              <VStack gap={3} hAlign="stretch">
                <HStack gap={2} vAlign="center">
                  <Icon icon={IdentificationIcon} size="md" color="accent" />
                  <Heading level={3}>Tell reception about your visit</Heading>
                </HStack>
                <Text color="secondary">Write in English. Do not include passwords or payment details.</Text>
                <TextArea
                  label="What brings you in?"
                  value={complaintText}
                  onChange={setComplaintText}
                  rows={3}
                  maxLength={4096}
                  isRequired
                  isDisabled={isSubmitting}
                  placeholder="For example: fever and cough for three days"
                />
                <TextArea
                  label="Anything else we should know?"
                  value={details}
                  onChange={setDetails}
                  rows={2}
                  maxLength={4096}
                  isOptional
                  isDisabled={isSubmitting}
                  placeholder="Optional details, such as medications or when symptoms started"
                />
                <Button
                  label={isSubmitting ? 'Submitting…' : 'Submit details'}
                  type="submit"
                  isLoading={isSubmitting}
                  isDisabled={!complaintText.trim()}
                />
              </VStack>
            </form>
          </Card>

          <Card padding={5} elevation="low">
            <VStack gap={2} hAlign="stretch">
              <Heading level={3}>Released discharge instructions</Heading>
              <Text color="secondary">Only instructions approved for patient release appear here.</Text>
              {publications.length === 0 ? (
                <Text color="secondary">No released instructions yet.</Text>
              ) : publications.map((item) => (
                <VStack key={item.id} gap={1} hAlign="stretch">
                  <HStack gap={2} vAlign="center">
                    <Text weight="semibold">{item.title}</Text>
                    <Text color="secondary">
                      {new Date(item.publishedAt).toLocaleString()}
                    </Text>
                  </HStack>
                  <Text>{item.releasedContent}</Text>
                </VStack>
              ))}
            </VStack>
          </Card>

          <VStack gap={2} hAlign="stretch">
            <HStack gap={2} vAlign="center">
              <Icon icon={ClipboardDocumentListIcon} size="md" color="secondary" />
              <Heading level={3}>Your submissions</Heading>
              <Badge label={String(submissions.length)} variant="neutral" />
            </HStack>
            <Table
              data={submissions}
              columns={submissionColumns}
              idKey="id"
              hasHover
              emptyState={(
                <EmptyState
                  isCompact
                  title="No submissions yet"
                  description="Details you submit above appear here, visible only to you and authorized hospital staff."
                  icon={<Icon icon={ClipboardDocumentListIcon} size="md" />}
                />
              )}
            />
          </VStack>

          {me.link && <PatientAppointments key={me.link.patientId} />}
        </>
      )}

      {localError && <Text role="alert">{localError}</Text>}
      {me && <Button label="Refresh account" variant="secondary" onClick={() => void load()} />}
      {feedback && <Text role="status">{feedback}</Text>}
    </VStack>
  )
}
