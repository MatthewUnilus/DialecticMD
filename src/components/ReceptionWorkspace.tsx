import { useCallback, useEffect, useRef, useState } from 'react'
import { useAppwrite } from '@appwrite.io/react'
import { ExecutionMethod } from 'appwrite'
import { Avatar } from '@astryxdesign/core/Avatar'
import { Badge } from '@astryxdesign/core/Badge'
import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { EmptyState } from '@astryxdesign/core/EmptyState'
import { Heading, Text } from '@astryxdesign/core/Text'
import { TextInput } from '@astryxdesign/core/TextInput'
import { Table } from '@astryxdesign/core/Table'
import { Grid } from '@astryxdesign/core/Grid'
import { HStack, VStack } from '@astryxdesign/core/Layout'
import { Icon } from '@astryxdesign/core/Icon'
import {
  CalendarDaysIcon,
  EnvelopeIcon,
  IdentificationIcon,
  LinkIcon,
  MagnifyingGlassIcon,
  PhoneIcon,
  ShieldCheckIcon,
  UserIcon,
  UserPlusIcon,
} from '@heroicons/react/24/outline'
import { appwriteConfig } from '../lib/appwrite'
import { useCommandRequest } from '../lib/command-request'

type Patient = {
  id: string
  displayName: string
  phone: string
  dateOfBirth: string
  demographicDetails: string
  createdAt: string
}

type Registration = {
  name: string
  phone: string
  dateOfBirth: string
  details: string
}

type AccountLink = {
  id: string
  patientId: string
  patientName: string
  userId: string
  email: string
  verifiedAt: string
}

const emptyRegistration: Registration = { name: '', phone: '', dateOfBirth: '', details: '' }

type Props = {
  onStartCheckIn: (patient: Pick<Patient, 'id' | 'displayName'>) => void
}

export function ReceptionWorkspace({ onStartCheckIn }: Props) {
  const { functions } = useAppwrite()
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Patient[]>([])
  const [selected, setSelected] = useState<Patient | null>(null)
  const [hasSearched, setHasSearched] = useState(false)
  const [isSearching, setIsSearching] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [registration, setRegistration] = useState<Registration>(emptyRegistration)
  const [links, setLinks] = useState<AccountLink[]>([])
  const [linkEmail, setLinkEmail] = useState('')
  const [isLinking, setIsLinking] = useState(false)
  const [isLoadingLinks, setIsLoadingLinks] = useState(true)
  const [localError, setLocalError] = useState('')
  const [feedback, setFeedback] = useState('')
  const linksSequence = useRef(0)
  const { requestId, complete } = useCommandRequest()

  const execute = useCallback(async (
    path: string,
    method: ExecutionMethod,
    data?: Record<string, unknown>,
  ) => {
    const execution = await functions.createExecution({
      functionId: appwriteConfig.receptionFunctionId,
      xpath: path,
      method,
      body: data ? JSON.stringify(data) : '',
    })
    const payload = execution.responseBody ? JSON.parse(execution.responseBody) as Record<string, unknown> : {}
    if (execution.responseStatusCode < 200 || execution.responseStatusCode >= 300) {
      throw new Error(typeof payload.error === 'string' ? payload.error : 'reception_request_failed')
    }
    return payload
  }, [functions])

  const term = query.trim()
  const digits = term.replace(/\D/g, '')
  const letters = term.replace(/[^A-Za-z\s'-]/g, '').trim()
  const canSearch = letters.length >= 2 || digits.length >= 3
  const searchSequence = useRef(0)

  function changeQuery(value: string) {
    searchSequence.current += 1
    setQuery(value)
    const next = value.trim()
    const nextDigits = next.replace(/\D/g, '')
    const nextLetters = next.replace(/[^A-Za-z\s'-]/g, '').trim()
    if (nextLetters.length < 2 && nextDigits.length < 3) {
      setResults([])
      setHasSearched(false)
      setIsSearching(false)
    } else {
      setIsSearching(true)
    }
  }

  useEffect(() => {
    if (!canSearch) return
    const sequence = searchSequence.current + 1
    searchSequence.current = sequence
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ requestId: crypto.randomUUID() })
      if (letters.length >= 2) params.set('q', letters)
      if (digits.length >= 3) params.set('phone', digits)
      execute(`/patients?${params.toString()}`, ExecutionMethod.GET)
        .then((payload) => {
          if (searchSequence.current !== sequence) return
          setResults((payload as { results: Patient[] }).results)
          setHasSearched(true)
          setLocalError('')
        })
        .catch(() => {
          if (searchSequence.current !== sequence) return
          setResults([])
          setHasSearched(false)
          setLocalError('Patient search could not be completed. Check your connection and try again.')
        })
        .finally(() => {
          if (searchSequence.current === sequence) setIsSearching(false)
        })
    }, 350)
    return () => clearTimeout(timer)
  }, [canSearch, digits, execute, letters])

  async function registerPatient(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (isSubmitting) return
    setIsSubmitting(true)
    setLocalError('')
    setFeedback('')
    try {
      const data = {
        displayName: registration.name,
        phone: registration.phone,
        dateOfBirth: registration.dateOfBirth,
        demographicDetails: registration.details,
      }
      const payload = await execute('/patients', ExecutionMethod.POST, { ...data, requestId: await requestId('register', data) }) as { patient: Patient; replayed?: boolean }
      complete('register')
      setRegistration(emptyRegistration)
      setSelected(payload.patient)
      setResults((current) => current.some((item) => item.id === payload.patient.id) ? current : [payload.patient, ...current])
      setFeedback(payload.replayed ? 'This registration was already saved.' : 'The patient was registered.')
      onStartCheckIn({ id: payload.patient.id, displayName: payload.patient.displayName })
    } catch (cause) {
      const message = cause instanceof Error && cause.message === 'patient_fields_invalid'
        ? 'Enter a name of at least two characters and a valid phone number.'
        : cause instanceof Error && cause.message === 'date_of_birth_invalid'
          ? 'Enter the date of birth as YYYY-MM-DD or leave it blank.'
          : 'Registration could not be confirmed. Search for the patient or retry with the same details.'
      setLocalError(message)
    } finally {
      setIsSubmitting(false)
    }
  }

  const loadLinks = useCallback(async () => {
    const sequence = ++linksSequence.current
    setIsLoadingLinks(true)
    try {
      const payload = await execute('/account-links', ExecutionMethod.GET) as { links: AccountLink[] }
      if (sequence !== linksSequence.current) return
      setLinks(payload.links)
    } catch {
      if (sequence !== linksSequence.current) return
      setLinks([])
      searchSequence.current += 1
      setResults([])
      setSelected(null)
      setIsSearching(false)
      setHasSearched(false)
      setLinkEmail('')
      setLocalError('Account links could not be refreshed. Recheck your access or connection.')
    } finally {
      if (sequence === linksSequence.current) setIsLoadingLinks(false)
    }
  }, [execute])

  useEffect(() => {
    const refresh = () => { void loadLinks() }
    const initial = window.setTimeout(refresh, 0)
    const interval = window.setInterval(refresh, 60_000)
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    return () => {
      linksSequence.current += 1
      searchSequence.current += 1
      window.clearTimeout(initial)
      window.clearInterval(interval)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
    }
  }, [loadLinks])

  async function linkAccount() {
    if (!selected || !linkEmail.trim() || isLinking) return
    setIsLinking(true)
    setLocalError('')
    setFeedback('')
    try {
      await execute(`/patients/${selected.id}/link`, ExecutionMethod.POST, { email: linkEmail.trim() })
      setLinkEmail('')
      setFeedback(`The account was linked to ${selected.displayName}.`)
      await loadLinks()
    } catch (cause) {
      const message = cause instanceof Error && cause.message === 'account_already_linked'
        ? 'That account is already linked to another patient. Revoke the old link first.'
        : cause instanceof Error && cause.message === 'account_not_found'
          ? 'No account uses that email address. The patient must sign up first.'
          : cause instanceof Error && cause.message === 'ambiguous_account_links'
            ? 'This account has conflicting record links. Review and resolve them before linking.'
            : cause instanceof Error && cause.message === 'link_state_conflict'
              ? 'Another link operation may be in progress. Refresh before trying again.'
              : 'The account link could not be confirmed. Refresh the list before trying again.'
      setLocalError(message)
    } finally {
      setIsLinking(false)
    }
  }

  async function revokeLink(link: AccountLink) {
    setIsLinking(true)
    setLocalError('')
    setFeedback('')
    try {
      await execute(`/links/${link.id}/revoke`, ExecutionMethod.PATCH, { reason: 'reception_revoked' })
      setFeedback(`The link for ${link.email} was revoked. That account loses access immediately.`)
      await loadLinks()
    } catch {
      setLocalError('The link could not be revoked. Refresh the list and try again.')
    } finally {
      setIsLinking(false)
    }
  }

  const resultColumns = [
    {
      key: 'patient',
      header: 'Patient',
      renderCell: (item: Patient) => (
        <HStack gap={2} vAlign="center">
          <Avatar name={item.displayName} size="sm" />
          <VStack gap={0}>
            <Text>{item.displayName}</Text>
            <Text color="secondary">{item.dateOfBirth ? `Born ${item.dateOfBirth}` : 'Date of birth not recorded'}</Text>
          </VStack>
        </HStack>
      ),
    },
    {
      key: 'phone',
      header: 'Phone',
      renderCell: (item: Patient) => (
        <HStack gap={1} vAlign="center">
          <Icon icon={PhoneIcon} size="sm" color="secondary" />
          <Text>{item.phone}</Text>
        </HStack>
      ),
    },
    {
      key: 'details',
      header: 'Demographics',
      renderCell: (item: Patient) => <Text color="secondary">{item.demographicDetails || 'No additional details'}</Text>,
    },
    {
      key: 'select',
      header: 'Confirm',
      renderCell: (item: Patient) => (
        <Button
          label={selected?.id === item.id ? 'Selected' : 'Select patient'}
          size="sm"
          variant={selected?.id === item.id ? 'primary' : 'secondary'}
          onClick={() => { setSelected(item); setFeedback('') }}
        />
      ),
    },
  ]

  const linkColumns = [
    {
      key: 'patient',
      header: 'Patient',
      renderCell: (item: AccountLink) => (
        <HStack gap={2} vAlign="center">
          <Avatar name={item.patientName} size="sm" />
          <Text>{item.patientName || item.patientId}</Text>
        </HStack>
      ),
    },
    { key: 'account', header: 'Account', renderCell: (item: AccountLink) => <Text>{item.email || item.userId}</Text> },
    {
      key: 'verified',
      header: 'Verified',
      renderCell: (item: AccountLink) => <Text color="secondary">{new Date(item.verifiedAt).toLocaleDateString()}</Text>,
    },
    {
      key: 'action',
      header: 'Action',
      renderCell: (item: AccountLink) => (
        <Button label="Revoke" variant="secondary" size="sm" isDisabled={isLinking} onClick={() => void revokeLink(item)} />
      ),
    },
  ]

  return (
    <VStack gap={4} hAlign="stretch">
      <HStack gap={3} vAlign="center" hAlign="between" wrap="wrap">
        <VStack gap={0.5}>
          <Heading level={2}>Reception</Heading>
          <Text color="secondary">Find an existing patient before registering a new one.</Text>
        </VStack>
        <Badge label="Reception access" variant="info" icon={<Icon icon={ShieldCheckIcon} size="sm" />} />
      </HStack>

      <Card padding={4} elevation="low">
        <VStack gap={3} hAlign="stretch">
          <HStack gap={2} vAlign="center">
            <Icon icon={MagnifyingGlassIcon} size="md" color="accent" />
            <Heading level={3}>Find a patient</Heading>
          </HStack>
          <TextInput
            label="Name or phone number"
            type="search"
            autoComplete="off"
            value={query}
            onChange={changeQuery}
            placeholder="Type a name or phone number"
            hasClear
            isLoading={isSearching}
            startIcon={<Icon icon={MagnifyingGlassIcon} size="sm" />}
            size="lg"
          />
          <Text color="secondary">
            {canSearch
              ? 'Results update as you type. Shared names or phone numbers stay separate candidates.'
              : 'Type at least two characters of a name or three digits of a phone number.'}
          </Text>
        </VStack>
      </Card>

      {hasSearched && (
        <VStack gap={2} hAlign="stretch">
          <HStack gap={2} vAlign="center">
            <Heading level={3}>Matches</Heading>
            <Badge label={String(results.length)} variant={results.length > 0 ? 'info' : 'neutral'} />
          </HStack>
          <Table
            data={results}
            columns={resultColumns}
            idKey="id"
            hasHover
            emptyState={(
              <EmptyState
                isCompact
                title="No matching patient"
                description="Register the patient below if they are new."
                icon={<Icon icon={UserIcon} size="md" />}
              />
            )}
          />
        </VStack>
      )}

      <Grid columns={{ minWidth: 320, repeat: 'fit' }} gap={4}>
        <Card padding={4} elevation="low">
          <form onSubmit={(event) => void registerPatient(event)}>
            <VStack gap={3} hAlign="stretch">
              <HStack gap={2} vAlign="center">
                <Icon icon={UserPlusIcon} size="md" color="accent" />
                <Heading level={3}>Register a new patient</Heading>
              </HStack>
              <Text color="secondary">Only register when no existing candidate above is the same person.</Text>
              <Grid columns={{ minWidth: 200, repeat: 'fit' }} gap={2}>
                <TextInput
                  label="Full name"
                  autoComplete="name"
                  value={registration.name}
                  onChange={(value) => setRegistration((current) => ({ ...current, name: value }))}
                  isRequired
                  isDisabled={isSubmitting}
                  startIcon={<Icon icon={UserIcon} size="sm" />}
                />
                <TextInput
                  label="Phone"
                  type="tel"
                  autoComplete="tel"
                  value={registration.phone}
                  onChange={(value) => setRegistration((current) => ({ ...current, phone: value }))}
                  isRequired
                  isDisabled={isSubmitting}
                  startIcon={<Icon icon={PhoneIcon} size="sm" />}
                />
                <TextInput
                  label="Date of birth"
                  description="Optional. YYYY-MM-DD."
                  value={registration.dateOfBirth}
                  onChange={(value) => setRegistration((current) => ({ ...current, dateOfBirth: value }))}
                  isDisabled={isSubmitting}
                  placeholder="1980-01-02"
                  startIcon={<Icon icon={CalendarDaysIcon} size="sm" />}
                />
                <TextInput
                  label="Demographic details"
                  description="Optional."
                  value={registration.details}
                  onChange={(value) => setRegistration((current) => ({ ...current, details: value }))}
                  isDisabled={isSubmitting}
                  startIcon={<Icon icon={IdentificationIcon} size="sm" />}
                />
              </Grid>
              <HStack gap={3} vAlign="center" wrap="wrap">
                <Button
                  label={isSubmitting ? 'Registering…' : 'Continue to check-in'}
                  type={selected ? 'button' : 'submit'}
                  icon={<Icon icon={UserPlusIcon} size="sm" />}
                  isLoading={isSubmitting}
                  isDisabled={!hasSearched}
                  onClick={selected ? () => onStartCheckIn({ id: selected.id, displayName: selected.displayName }) : undefined}
                />
                {!hasSearched && <Text color="secondary">Search first to check for an existing patient.</Text>}
              </HStack>
            </VStack>
          </form>
        </Card>

        <Card padding={4} elevation="low">
          {selected ? (
            <VStack gap={3} hAlign="stretch">
              <HStack gap={2} vAlign="center" hAlign="between" wrap="wrap">
                <Heading level={3}>Selected patient</Heading>
                <Button label="Clear" variant="secondary" size="sm" onClick={() => setSelected(null)} />
              </HStack>
              <HStack gap={3} vAlign="center">
                <Avatar name={selected.displayName} size="md" />
                <VStack gap={0}>
                  <Text>{selected.displayName}</Text>
                  <Text color="secondary">Registered {new Date(selected.createdAt).toLocaleDateString()}</Text>
                </VStack>
              </HStack>
              <VStack gap={1} hAlign="stretch">
                <HStack gap={1} vAlign="center">
                  <Icon icon={PhoneIcon} size="sm" color="secondary" />
                  <Text color="secondary">{selected.phone}</Text>
                </HStack>
                <HStack gap={1} vAlign="center">
                  <Icon icon={CalendarDaysIcon} size="sm" color="secondary" />
                  <Text color="secondary">{selected.dateOfBirth ? `Date of birth ${selected.dateOfBirth}` : 'Date of birth not recorded'}</Text>
                </HStack>
                {selected.demographicDetails && (
                  <HStack gap={1} vAlign="start">
                    <Icon icon={IdentificationIcon} size="sm" color="secondary" />
                    <Text color="secondary">{selected.demographicDetails}</Text>
                  </HStack>
                )}
              </VStack>
              <Text color="secondary">Continue to check-in to add this patient to the triage queue.</Text>
            </VStack>
          ) : (
            <EmptyState
              isCompact
              headingLevel={3}
              title="No patient selected"
              description="Choose a match above to keep their details in view while you register."
              icon={<Icon icon={IdentificationIcon} size="md" />}
            />
          )}
        </Card>
      </Grid>

      <Card padding={4} elevation="low">
        <VStack gap={3} hAlign="stretch">
          <HStack gap={2} vAlign="center">
            <Icon icon={LinkIcon} size="md" color="accent" />
            <Heading level={3}>Patient account links</Heading>
            <Badge label={String(links.length)} variant="neutral" />
          </HStack>
          <Text color="secondary">Link a portal account only after confirming identity in person. A matching email or phone is not proof.</Text>
          <HStack gap={2} vAlign="end" wrap="wrap">
            <TextInput
              label="Account email"
              type="email"
              autoComplete="off"
              value={linkEmail}
              onChange={setLinkEmail}
              isDisabled={isLinking}
              placeholder="patient@example.com"
              startIcon={<Icon icon={EnvelopeIcon} size="sm" />}
            />
            <Button
              label={isLinking ? 'Working…' : 'Link to selected patient'}
              onClick={() => void linkAccount()}
              isLoading={isLinking}
              isDisabled={!selected || !linkEmail.trim()}
            />
          </HStack>
          {!selected && <Text color="secondary">Select a patient above to enable linking.</Text>}
          <Table
            data={links}
            columns={linkColumns}
            idKey="id"
            hasHover
            emptyState={isLoadingLinks ? (
              <Text role="status" color="secondary">Loading linked accounts…</Text>
            ) : (
              <EmptyState
                isCompact
                title="No linked accounts"
                description="Accounts verified at reception appear here."
                icon={<Icon icon={LinkIcon} size="md" />}
              />
            )}
          />
        </VStack>
      </Card>

      {localError && <Text role="alert">{localError}</Text>}
      {feedback && <Text role="status">{feedback}</Text>}
    </VStack>
  )
}
