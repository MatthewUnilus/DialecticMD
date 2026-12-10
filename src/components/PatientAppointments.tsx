import { useCallback, useEffect, useRef, useState } from 'react'
import { useAppwrite } from '@appwrite.io/react'
import { ExecutionMethod } from 'appwrite'
import { Badge } from '@astryxdesign/core/Badge'
import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { Heading, Text } from '@astryxdesign/core/Text'
import { Table } from '@astryxdesign/core/Table'
import { TextInput } from '@astryxdesign/core/TextInput'
import { HStack, VStack } from '@astryxdesign/core/Layout'
import { appwriteConfig } from '../lib/appwrite'
import { useCommandRequest } from '../lib/command-request'

type Appointment = {
  id: string
  startsAt: string
  status: string
  confirmationStatus: string
  preferredWindow: string
  reason: string
  sourceFollowUpId: string
}

type AppointmentNotice = {
  id: string
  message: string
  sentAt: string
}

export function PatientAppointments() {
  const { client, functions } = useAppwrite()
  const [appointments, setAppointments] = useState<Appointment[]>([])
  const [notifications, setNotifications] = useState<AppointmentNotice[]>([])
  const [preferredWindow, setPreferredWindow] = useState('')
  const [isLoading, setIsLoading] = useState(true)
  const [isSaving, setIsSaving] = useState(false)
  const [localError, setLocalError] = useState('')
  const [signalId, setSignalId] = useState('')
  const [isLive, setIsLive] = useState(false)
  const loadSequence = useRef(0)
  const { requestId, complete } = useCommandRequest()

  const execute = useCallback(async (path: string, method: ExecutionMethod, data?: Record<string, unknown>) => {
    const execution = await functions.createExecution({
      functionId: appwriteConfig.appointmentsFunctionId,
      xpath: path,
      method,
      body: data ? JSON.stringify(data) : '',
    })
    const payload = execution.responseBody ? JSON.parse(execution.responseBody) as Record<string, unknown> : {}
    if (execution.responseStatusCode < 200 || execution.responseStatusCode >= 300) {
      throw new Error(typeof payload.error === 'string' ? payload.error : 'appointments_request_failed')
    }
    return payload
  }, [functions])

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current
    setIsLoading(true)
    setLocalError('')
    try {
      const [mine, signal] = await Promise.all([
        execute('/mine', ExecutionMethod.GET) as Promise<{ appointments: Appointment[]; notifications: AppointmentNotice[] }>,
        execute('/signal', ExecutionMethod.GET) as Promise<{ signalId: string }>,
      ])
      if (sequence !== loadSequence.current) return
      setAppointments(mine.appointments)
      setNotifications(mine.notifications || [])
      setSignalId(signal.signalId)
    } catch {
      if (sequence !== loadSequence.current) return
      setAppointments([])
      setNotifications([])
      setSignalId('')
      setLocalError('Your appointments could not be loaded. Check your connection and try again.')
    } finally {
      if (sequence === loadSequence.current) setIsLoading(false)
    }
  }, [execute])

  useEffect(() => {
    const refresh = () => { void load() }
    const initial = window.setTimeout(refresh, 0)
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    return () => {
      loadSequence.current += 1
      window.clearTimeout(initial)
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

  async function request(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!preferredWindow.trim() || isSaving || !signalId) return
    setIsSaving(true)
    setLocalError('')
    try {
      const data = { preferredWindow: preferredWindow.trim() }
      await execute('/requests', ExecutionMethod.POST, { ...data, requestId: await requestId('request', data) })
      complete('request')
      setPreferredWindow('')
      await load()
    } catch {
      setLocalError('Your request could not be confirmed. Refresh or retry with the same details.')
    } finally {
      setIsSaving(false)
    }
  }

  const columns = [
    {
      key: 'startsAt',
      header: 'When',
      renderCell: (item: Appointment) => <Text>{item.startsAt ? new Date(item.startsAt).toLocaleString() : 'Awaiting booking'}</Text>,
    },
    {
      key: 'status',
      header: 'Status',
      renderCell: (item: Appointment) => {
        const isConfirmed = item.status === 'confirmed' && item.confirmationStatus === 'confirmed_in_app'
        return (
          <Badge
            label={isConfirmed ? 'Confirmed' : item.status.replaceAll('_', ' ')}
            variant={isConfirmed ? 'success' : item.status === 'cancelled' ? 'neutral' : 'info'}
          />
        )
      },
    },
    {
      key: 'preferredWindow',
      header: 'Your request',
      renderCell: (item: Appointment) => <Text color="secondary">{item.preferredWindow || '—'}</Text>,
    },
    {
      key: 'sourceFollowUpId',
      header: 'Booking type',
      renderCell: (item: Appointment) => <Text>{item.sourceFollowUpId ? 'Doctor follow-up' : 'Appointment'}</Text>,
    },
  ]

  return (
    <Card padding={5} elevation="low">
      <VStack gap={3} hAlign="stretch">
        <HStack gap={2} vAlign="center" wrap="wrap">
          <Heading level={3}>Your appointments</Heading>
          <Badge label={isLive ? 'Live' : 'Refresh only'} variant={isLive ? 'success' : 'neutral'} />
          <Button label="Refresh" variant="secondary" size="sm" onClick={() => void load()} />
        </HStack>
        <Text color="secondary">You only see your own appointments. A request is not a confirmed slot until reception books it.</Text>

        {localError && <Text role="alert">{localError}</Text>}
        {notifications.length > 0 && (
          <VStack gap={1} hAlign="stretch">
            <Heading level={4}>Appointment updates</Heading>
            {notifications.slice(0, 5).map((notice) => (
              <Text key={notice.id} role="status">
                {notice.message}{notice.sentAt ? ` · ${new Date(notice.sentAt).toLocaleString()}` : ''}
              </Text>
            ))}
          </VStack>
        )}

        <form onSubmit={(event) => void request(event)}>
          <VStack gap={2} hAlign="stretch">
            <TextInput
              label="Preferred time window"
              value={preferredWindow}
              onChange={setPreferredWindow}
              placeholder="e.g. Weekday afternoons"
              isRequired
              isDisabled={isSaving || !signalId}
              width="100%"
            />
            <Button label="Request an appointment" type="submit" variant="secondary" isLoading={isSaving} isDisabled={!preferredWindow.trim() || !signalId} />
          </VStack>
        </form>

        {isLoading ? (
          <Text role="status">Loading your appointments…</Text>
        ) : appointments.length === 0 ? (
          <Text color="secondary">No appointments yet.</Text>
        ) : (
          <Table data={appointments} columns={columns} idKey="id" hasHover />
        )}
      </VStack>
    </Card>
  )
}
