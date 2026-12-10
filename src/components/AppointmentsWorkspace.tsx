import { useCallback, useEffect, useRef, useState } from 'react'
import { useAppwrite } from '@appwrite.io/react'
import { ExecutionMethod } from 'appwrite'
import { Badge } from '@astryxdesign/core/Badge'
import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { Heading, Text } from '@astryxdesign/core/Text'
import { Selector } from '@astryxdesign/core/Selector'
import { Table } from '@astryxdesign/core/Table'
import { TextInput } from '@astryxdesign/core/TextInput'
import { HStack, VStack } from '@astryxdesign/core/Layout'
import { appwriteConfig } from '../lib/appwrite'
import { useCommandRequest } from '../lib/command-request'

type Appointment = {
  id: string
  patientId: string
  patientName: string
  departmentId: string
  startsAt: string
  endsAt: string
  status: string
  confirmationStatus: string
  supersedesId: string
  reason: string
  version: number
}

type QueueItem = {
  id: string
  taskId: string
  patientId: string
  patientName: string
  arrivalType: 'appointment' | 'walk_in'
  arrivalAt: string
  appointmentAt: string
  departmentId: string
  status: string
}

type FollowUp = {
  id: string
  encounterId: string
  patientId: string
  patientName: string
  departmentId: string
  departmentName: string
  doctorUserId: string
  timingIntent: string
  requestedAt: string
}

type Option = { value: string; label: string }
type PatientSearchResult = { id: string; displayName: string; phone: string }

type Props = {
  patientForCheckIn?: { id: string; displayName: string } | null
  onCheckInComplete?: () => void
}

export function AppointmentsWorkspace({ patientForCheckIn = null, onCheckInComplete }: Props) {
  const { client, functions } = useAppwrite()
  const [appointments, setAppointments] = useState<Appointment[]>([])
  const [patients, setPatients] = useState<Option[]>([])
  const [departments, setDepartments] = useState<Option[]>([])
  const [queue, setQueue] = useState<QueueItem[]>([])
  const [followUps, setFollowUps] = useState<FollowUp[]>([])
  const [followUpId, setFollowUpId] = useState<string | null>(null)
  const [followUpStartsAt, setFollowUpStartsAt] = useState('')
  const [patientId, setPatientId] = useState<string | null>(null)
  const [departmentId, setDepartmentId] = useState<string | null>(null)
  const [checkInPatientId, setCheckInPatientId] = useState<string | null>(patientForCheckIn?.id ?? null)
  const [checkInQuery, setCheckInQuery] = useState(patientForCheckIn?.displayName ?? '')
  const [checkInPatients, setCheckInPatients] = useState<Option[]>(() => patientForCheckIn
    ? [{ value: patientForCheckIn.id, label: patientForCheckIn.displayName }]
    : [])
  const [isSearchingPatients, setIsSearchingPatients] = useState(false)
  const [patientSearchMessage, setPatientSearchMessage] = useState('Search by name or phone to find a patient.')
  const [checkInDepartmentId, setCheckInDepartmentId] = useState<string | null>(null)
  const [arrivalType, setArrivalType] = useState<'appointment' | 'walk_in'>(patientForCheckIn ? 'walk_in' : 'appointment')
  const [appointmentId, setAppointmentId] = useState<string | null>(null)
  const [startsAt, setStartsAt] = useState('')
  const [isLoading, setIsLoading] = useState(true)
  const [isSaving, setIsSaving] = useState(false)
  const [localError, setLocalError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [signalId, setSignalId] = useState('')
  const [intakeSignalId, setIntakeSignalId] = useState('')
  const [isLive, setIsLive] = useState(false)
  const [isBookingOpen, setIsBookingOpen] = useState(false)
  const [departmentNames, setDepartmentNames] = useState<Record<string, string>>({})
  const loadSequence = useRef(0)
  const patientSearchSequence = useRef(0)
  const { requestId, complete } = useCommandRequest()

  const execute = useCallback(async (
    path: string,
    method: ExecutionMethod,
    data?: Record<string, unknown>,
  ) => {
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

  const executeIntake = useCallback(async (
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
      throw new Error(typeof payload.error === 'string' ? payload.error : 'intake_request_failed')
    }
    return payload
  }, [functions])

  const searchReceptionPatients = useCallback(async (path: string) => {
    const execution = await functions.createExecution({
      functionId: appwriteConfig.receptionFunctionId,
      xpath: path,
      method: ExecutionMethod.GET,
    })
    const payload = execution.responseBody ? JSON.parse(execution.responseBody) as Record<string, unknown> : {}
    if (execution.responseStatusCode < 200 || execution.responseStatusCode >= 300) {
      throw new Error(typeof payload.error === 'string' ? payload.error : 'patient_search_failed')
    }
    return payload as { results: PatientSearchResult[] }
  }, [functions])

  const checkInTerm = checkInQuery.trim()
  const checkInDigits = checkInTerm.replace(/\D/g, '')
  const checkInLetters = checkInTerm.replace(/[^A-Za-z\s'-]/g, '').trim()
  const canSearchCheckInPatients = checkInLetters.length >= 2 || checkInDigits.length >= 3

  useEffect(() => {
    const sequence = ++patientSearchSequence.current
    const keepPreselectedPatient = Boolean(patientForCheckIn && checkInTerm === patientForCheckIn.displayName)
    if (!canSearchCheckInPatients) {
      setIsSearchingPatients(false)
      setPatientSearchMessage(checkInTerm ? 'Type at least two letters or three phone digits.' : 'Search by name or phone to find a patient.')
      if (!keepPreselectedPatient) setCheckInPatients([])
      return
    }

    setIsSearchingPatients(true)
    setPatientSearchMessage('')
    setCheckInPatients(keepPreselectedPatient && patientForCheckIn
      ? [{ value: patientForCheckIn.id, label: patientForCheckIn.displayName }]
      : [])
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ requestId: crypto.randomUUID() })
      if (checkInLetters.length >= 2) params.set('q', checkInLetters)
      if (checkInDigits.length >= 3) params.set('phone', checkInDigits)
      searchReceptionPatients(`/patients?${params.toString()}`)
        .then(({ results }) => {
          if (patientSearchSequence.current !== sequence) return
          const resultOptions = results.map((patient) => ({
            value: patient.id,
            label: patient.phone ? `${patient.displayName} · ${patient.phone}` : patient.displayName,
          }))
          if (keepPreselectedPatient && patientForCheckIn && !resultOptions.some((option) => option.value === patientForCheckIn.id)) {
            resultOptions.push({ value: patientForCheckIn.id, label: patientForCheckIn.displayName })
          }
          setCheckInPatients(resultOptions)
          setCheckInPatientId((current) => keepPreselectedPatient && patientForCheckIn
            ? patientForCheckIn.id
            : results.some((patient) => patient.id === current) ? current : null)
          setPatientSearchMessage(results.length === 0 ? 'No patient found. Register them in Reception first.' : 'Select the matching patient.')
        })
        .catch(() => {
          if (patientSearchSequence.current !== sequence) return
          setCheckInPatients(keepPreselectedPatient && patientForCheckIn
            ? [{ value: patientForCheckIn.id, label: patientForCheckIn.displayName }]
            : [])
          if (!keepPreselectedPatient) setCheckInPatientId(null)
          setPatientSearchMessage('Patient search could not be completed. Check your connection and try again.')
        })
        .finally(() => {
          if (patientSearchSequence.current === sequence) setIsSearchingPatients(false)
        })
    }, 300)
    return () => window.clearTimeout(timer)
  }, [canSearchCheckInPatients, checkInDigits, checkInLetters, checkInTerm, patientForCheckIn, searchReceptionPatients])

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current
    setIsLoading(true)
    setLocalError('')
    try {
      const [schedule, options, signal, intakeQueue, intakeSignal, followUpWork] = await Promise.all([
        execute('/schedule', ExecutionMethod.GET) as Promise<{ appointments: Appointment[] }>,
        execute('/options', ExecutionMethod.GET) as Promise<{
          patients: Array<{ id: string; displayName: string }>
          departments: Array<{ id: string; name: string }>
        }>,
        execute('/signal', ExecutionMethod.GET) as Promise<{ signalId: string }>,
        executeIntake('/queue', ExecutionMethod.GET) as Promise<{ queue: QueueItem[] }>,
        executeIntake('/signal', ExecutionMethod.GET) as Promise<{ signalId: string }>,
        execute('/follow-ups', ExecutionMethod.GET) as Promise<{ followups: FollowUp[] }>,
      ])
      if (sequence !== loadSequence.current) return
      setAppointments(schedule.appointments)
      setFollowUps(followUpWork.followups)
      setQueue(intakeQueue.queue)
      setPatients(options.patients.map((patient) => ({ value: patient.id, label: patient.displayName })))
      setDepartments(options.departments.map((department) => ({ value: department.id, label: department.name })))
      setDepartmentNames(Object.fromEntries(options.departments.map((department) => [department.id, department.name])))
      setSignalId(signal.signalId)
      setIntakeSignalId(intakeSignal.signalId)
      setPatientId((current) => options.patients.some((patient) => patient.id === current) ? current : null)
      setDepartmentId((current) => options.departments.some((department) => department.id === current) ? current : null)
      setFollowUpId((current) => followUpWork.followups.some((item) => item.id === current) ? current : null)
      setCheckInDepartmentId((current) => options.departments.some((department) => department.id === current) ? current : null)
      setAppointmentId((current) => schedule.appointments.some((item) => item.id === current && item.status === 'confirmed') ? current : null)
    } catch {
      if (sequence !== loadSequence.current) return
      setAppointments([])
      setFollowUps([])
      setQueue([])
      setPatients([])
      setDepartments([])
      setDepartmentNames({})
      setPatientId(null)
      setDepartmentId(null)
      setCheckInPatientId(null)
      setCheckInDepartmentId(null)
      setAppointmentId(null)
      setFollowUpId(null)
      setSignalId('')
      setIntakeSignalId('')
      setLocalError('The appointment schedule could not be loaded. Check your connection and try again.')
    } finally {
      if (sequence === loadSequence.current) setIsLoading(false)
    }
  }, [execute, executeIntake])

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

  useEffect(() => {
    if (!intakeSignalId) return
    const channel = `databases.${appwriteConfig.databaseId}.tables.user_signals.rows.${intakeSignalId}`
    const stop = client.subscribe(channel, () => { void load() })
    return () => { stop() }
  }, [client, intakeSignalId, load])

  async function book(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!patientId || !departmentId || !startsAt || isSaving) return
    setIsSaving(true)
    setLocalError('')
    setFeedback('')
    try {
      const data = {
        patientId,
        departmentId,
        startsAt: new Date(startsAt).toISOString(),
      }
      const result = await execute('/appointments', ExecutionMethod.POST, { ...data, requestId: await requestId('book', data) }) as { replayed: boolean }
      complete('book')
      setFeedback(result.replayed ? 'This booking was already recorded. Nothing was duplicated.' : 'Appointment confirmed. The patient has an in-app notice.')
      setStartsAt('')
      await load()
    } catch (cause) {
      setLocalError(cause instanceof Error && cause.message === 'appointment_slot_taken'
        ? 'That slot is already reserved. Choose another time.'
        : 'Booking could not be confirmed. Refresh or retry with the same details.')
    } finally {
      setIsSaving(false)
    }
  }

  async function scheduleFollowUp(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!followUpId || !followUpStartsAt || isSaving) return
    setIsSaving(true)
    setLocalError('')
    setFeedback('')
    try {
      const command = `follow-up:${followUpId}`
      const data = { startsAt: new Date(followUpStartsAt).toISOString() }
      const result = await execute(`/follow-ups/${followUpId}/schedule`, ExecutionMethod.POST, {
        ...data, requestId: await requestId(command, data),
      }) as { replayed: boolean }
      complete(command)
      setFeedback(result.replayed
        ? 'This follow-up was already scheduled. Nothing was duplicated.'
        : 'Follow-up booked. The doctor’s timing request was kept unchanged; an in-app patient notice was recorded.')
      setFollowUpStartsAt('')
      await load()
    } catch (cause) {
      setLocalError(cause instanceof Error && cause.message === 'appointment_slot_taken'
        ? 'That slot is already reserved. The follow-up remains in the worklist.'
        : cause instanceof Error && cause.message === 'followup_already_scheduled'
          ? 'This request was scheduled by another receptionist. Refresh the worklist.'
          : 'The follow-up booking could not be confirmed. Refresh or retry with the same details.')
    } finally {
      setIsSaving(false)
    }
  }

  async function change(appointment: Appointment, action: 'reschedule' | 'cancel') {
    if (isSaving) return
    setIsSaving(true)
    setLocalError('')
    setFeedback('')
    try {
      if (action === 'cancel') {
        const command = `cancel:${appointment.id}`
        const data = { reason: 'Cancelled at reception' }
        await execute(`/appointments/${appointment.id}/cancel`, ExecutionMethod.PATCH, {
          ...data, requestId: await requestId(command, data),
        })
        complete(command)
        setFeedback('Appointment cancelled.')
      } else {
        const next = window.prompt('New appointment date and time (UTC, YYYY-MM-DDTHH:mmZ):', appointment.startsAt.slice(0, 16) + 'Z')
        if (!next) { setIsSaving(false); return }
        const command = `reschedule:${appointment.id}`
        const data = { startsAt: new Date(next).toISOString(), reason: 'Rescheduled at reception' }
        await execute(`/appointments/${appointment.id}/reschedule`, ExecutionMethod.PATCH, {
          ...data, requestId: await requestId(command, data),
        })
        complete(command)
        setFeedback('Appointment rescheduled. The previous version remains in history.')
      }
      await load()
    } catch (cause) {
      setLocalError(cause instanceof Error && cause.message === 'appointment_slot_taken'
        ? 'That slot is already reserved. Nothing changed.'
        : 'The appointment change could not be confirmed. Refresh before retrying.')
    } finally {
      setIsSaving(false)
    }
  }

  async function checkIn(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!checkInPatientId || (arrivalType === 'appointment' ? !appointmentId : !checkInDepartmentId) || isSaving) return
    setIsSaving(true)
    setLocalError('')
    setFeedback('')
    try {
      const data = {
        patientId: checkInPatientId,
        arrivalType,
        ...(arrivalType === 'appointment' ? { appointmentId } : { departmentId: checkInDepartmentId }),
      }
      await executeIntake('/check-ins', ExecutionMethod.POST, { ...data, requestId: await requestId('check-in', data) })
      complete('check-in')
      setFeedback(`${arrivalType === 'appointment' ? 'Appointment' : 'Walk-in'} checked in and added to the awaiting-triage queue.`)
      if (arrivalType === 'appointment') setAppointmentId(null)
      await load()
      setCheckInPatientId(null)
      setCheckInQuery('')
      setCheckInPatients([])
      setCheckInDepartmentId(null)
      setArrivalType('appointment')
      onCheckInComplete?.()
    } catch (cause) {
      setLocalError(cause instanceof Error && cause.message === 'appointment_not_checkable'
        ? 'That appointment is not available for check-in.'
        : cause instanceof Error && cause.message === 'already_checked_in'
          ? 'This patient is already checked in for that visit.'
          : 'Check-in could not be confirmed. Refresh or retry with the same details.')
    } finally {
      setIsSaving(false)
    }
  }

  const columns = [
    {
      key: 'startsAt',
      header: 'Time',
      renderCell: (item: Appointment) => <Text>{item.startsAt ? new Date(item.startsAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Requested'}</Text>,
    },
    {
      key: 'patientName',
      header: 'Patient',
      renderCell: (item: Appointment) => <Text>{item.patientName || '—'}</Text>,
    },
    {
      key: 'departmentId',
      header: 'Department',
      renderCell: (item: Appointment) => <Text>{departmentNames[item.departmentId] || '—'}</Text>,
    },
    {
      key: 'status',
      header: 'Status',
      renderCell: (item: Appointment) => (
        <Badge label={item.status.replaceAll('_', ' ')} variant={item.status === 'confirmed' ? 'success' : item.status === 'cancelled' ? 'neutral' : 'info'} />
      ),
    },
    {
      key: 'actions',
      header: 'Action',
      renderCell: (item: Appointment) => (
        item.status === 'confirmed' ? (
          <HStack gap={1}>
            <Button label="Reschedule" variant="secondary" size="sm" isDisabled={isSaving} onClick={() => void change(item, 'reschedule')} />
            <Button label="Cancel" variant="ghost" size="sm" isDisabled={isSaving} onClick={() => void change(item, 'cancel')} />
          </HStack>
        ) : <Text color="secondary">—</Text>
      ),
    },
  ]

  const checkInAppointments = appointments
    .filter((appointment) => appointment.status === 'confirmed' && appointment.patientId === checkInPatientId)
    .map((appointment) => ({
      value: appointment.id,
      label: `${new Date(appointment.startsAt).toLocaleString()} · ${departmentNames[appointment.departmentId] || 'Department'}`,
    }))
  const selectedAppointmentIsAvailable = checkInAppointments.some((option) => option.value === appointmentId)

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
      renderCell: (item: QueueItem) => <Text>{`${Math.max(0, Math.floor((Date.now() - new Date(item.arrivalAt).getTime()) / 60000))} min`}</Text>,
    },
    {
      key: 'status',
      header: 'Action',
      renderCell: () => <Badge label="awaiting" variant="info" />,
    },
  ]

  return (
    <VStack gap={4} hAlign="stretch">
      <HStack gap={4} vAlign="center" hAlign="between" wrap="wrap">
        <VStack gap={1} hAlign="start">
          <Heading level={1}>Appointments and check-in</Heading>
          <Text color="secondary">Book, confirm, reschedule and check in arrivals.</Text>
        </VStack>
        <Button label="Book appointment" variant="primary" onClick={() => setIsBookingOpen((open) => !open)} />
      </HStack>
      <HStack gap={2} vAlign="center">
        <Text color="secondary">Live schedule</Text>
        <Badge label={isLive ? 'Live' : 'Refresh only'} variant={isLive ? 'success' : 'neutral'} />
      </HStack>

      {(localError || feedback) && (
        <Text role={localError ? 'alert' : 'status'}>{localError || feedback}</Text>
      )}

      {isBookingOpen && <Card padding={5} elevation="low">
        <form onSubmit={(event) => void book(event)}>
          <VStack gap={3} hAlign="stretch">
            <Heading level={3}>Book an appointment</Heading>
            <Selector label="Patient" options={patients} value={patientId} onChange={setPatientId} hasClear isRequired width="100%" />
            <Selector label="Department" options={departments} value={departmentId} onChange={setDepartmentId} hasClear isRequired width="100%" />
            <TextInput
              label="Date and time (UTC)"
              value={startsAt}
              onChange={setStartsAt}
              placeholder="2026-12-10T09:00:00Z"
              isRequired
              isDisabled={isSaving}
              width="100%"
            />
            <Button label="Confirm appointment" type="submit" variant="primary" isLoading={isSaving} isDisabled={!patientId || !departmentId || !startsAt} />
          </VStack>
        </form>
      </Card>}

      <Card padding={5} elevation="low">
        <VStack gap={2} hAlign="stretch">
          <HStack gap={2} vAlign="center" wrap="wrap">
            <Heading level={3}>Schedule</Heading>
            <Button label="Refresh" variant="secondary" size="sm" onClick={() => void load()} />
          </HStack>
          {isLoading ? (
            <Text role="status">Loading the schedule…</Text>
          ) : appointments.length === 0 ? (
            <Text color="secondary">No appointments in the current window.</Text>
          ) : (
            <Table data={appointments} columns={columns} idKey="id" hasHover />
          )}
        </VStack>
      </Card>

      <Card padding={5} elevation="low">
        <VStack gap={3} hAlign="stretch">
          <Heading level={3}>Doctor follow-ups to schedule</Heading>
          <Text color="secondary">Booking creates a linked appointment. The doctor’s requested timing remains unchanged.</Text>
          {isLoading ? (
            <Text role="status">Loading follow-up requests…</Text>
          ) : followUps.length === 0 ? (
            <Text color="secondary">No follow-up requests are waiting to be scheduled.</Text>
          ) : (
            <>
              <Table data={followUps} columns={[
                { key: 'patientName', header: 'Patient', renderCell: (item: FollowUp) => <Text>{item.patientName}</Text> },
                { key: 'departmentName', header: 'Department', renderCell: (item: FollowUp) => <Text>{item.departmentName}</Text> },
                { key: 'timingIntent', header: 'Doctor’s timing request', renderCell: (item: FollowUp) => <Text>{item.timingIntent || 'No timing specified'}</Text> },
                { key: 'requestedAt', header: 'Requested', renderCell: (item: FollowUp) => <Text>{item.requestedAt ? new Date(item.requestedAt).toLocaleDateString() : '—'}</Text> },
              ]} idKey="id" hasHover />
              <form onSubmit={(event) => void scheduleFollowUp(event)}>
                <VStack gap={3} hAlign="stretch">
                  <Selector
                    label="Follow-up request"
                    options={followUps.map((item) => ({
                      value: item.id,
                      label: `${item.patientName} · ${item.departmentName} · ${item.timingIntent || 'Timing not specified'}`,
                    }))}
                    value={followUpId}
                    onChange={setFollowUpId}
                    hasClear
                    isRequired
                    width="100%"
                  />
                  <TextInput
                    label="Appointment date and time (UTC)"
                    value={followUpStartsAt}
                    onChange={setFollowUpStartsAt}
                    placeholder="2026-12-10T09:00:00Z"
                    isRequired
                    isDisabled={isSaving}
                    width="100%"
                  />
                  <Button label="Schedule follow-up" type="submit" variant="primary" isLoading={isSaving} isDisabled={!followUpId || !followUpStartsAt} />
                </VStack>
              </form>
            </>
          )}
        </VStack>
      </Card>

      <HStack gap={4} hAlign="start" wrap="wrap">
        <Card padding={5} elevation="low" width="calc(50% - var(--spacing-2))">
          <form onSubmit={(event) => void checkIn(event)}>
            <VStack gap={3} hAlign="stretch">
            <Heading level={3}>Check in</Heading>
            <Text color="secondary">Walk-ins and scheduled arrivals share one queue.</Text>
            <TextInput
              label="Find patient by name or phone"
              value={checkInQuery}
              onChange={(value) => {
                patientSearchSequence.current += 1
                setCheckInQuery(value)
                setCheckInPatientId(null)
                setAppointmentId(null)
              }}
              placeholder="Type a name or phone number"
              isLoading={isSearchingPatients}
              isDisabled={isSaving}
              width="100%"
            />
            <Text role="status" color="secondary">{patientSearchMessage}</Text>
            <Selector
              label="Patient"
              options={checkInPatients}
              value={checkInPatientId}
              onChange={(value) => {
                setCheckInPatientId(value)
                setAppointmentId(null)
              }}
              placeholder="Select the matching patient"
              isDisabled={isSaving || checkInPatients.length === 0}
              hasClear
              isRequired
              width="100%"
            />
            <Selector
              label="Arrival type"
              options={[
                { value: 'appointment', label: 'Appointment' },
                { value: 'walk_in', label: 'Walk-in' },
              ]}
              value={arrivalType}
              onChange={(value) => setArrivalType(value === 'walk_in' ? 'walk_in' : 'appointment')}
              hasClear={false}
              isRequired
              width="100%"
            />
            {arrivalType === 'appointment' ? (
              <Selector label="Appointment" options={checkInAppointments} value={appointmentId} onChange={setAppointmentId} hasClear isRequired width="100%" />
            ) : (
              <Selector label="Department" options={departments} value={checkInDepartmentId} onChange={setCheckInDepartmentId} hasClear isRequired width="100%" />
            )}
            <Button label="Check in" type="submit" variant="primary" isLoading={isSaving} isDisabled={!checkInPatientId || (arrivalType === 'appointment' ? !selectedAppointmentIsAvailable : !checkInDepartmentId)} />
            <Text color="secondary">No complaint or clinical narrative is shown before claim.</Text>
            </VStack>
          </form>
        </Card>
        <Card padding={5} elevation="low" width="calc(50% - var(--spacing-2))">
          <VStack gap={3} hAlign="stretch">
            <Heading level={3}>Awaiting triage</Heading>
            <Text color="secondary">Minimal queue cards only.</Text>
            <HStack gap={3} hAlign="between">
              <Text weight="semibold">Patient</Text>
              <Text weight="semibold">Arrival</Text>
              <Text weight="semibold">Wait</Text>
              <Text weight="semibold">Action</Text>
            </HStack>
            {queue.length === 0 ? (
              <Text color="secondary">No arrivals have been checked in yet.</Text>
            ) : (
              <Table data={queue} columns={queueColumns} idKey="id" hasHover />
            )}
          </VStack>
        </Card>
      </HStack>

      <Card padding={5} elevation="low">
        <VStack gap={3} hAlign="stretch">
          <Heading level={3}>Booking rules</Heading>
          <Text color="secondary">Conflicts and retries are handled on the server.</Text>
          <Text>Unarrived appointments stay out of the care queue. A request alone does not reserve a slot.</Text>
          <Text color="secondary">Retry with the same request ID returns the existing reservation; capacity conflicts show a clear unavailable state.</Text>
        </VStack>
      </Card>
    </VStack>
  )
}
