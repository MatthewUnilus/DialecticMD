import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAppwrite } from '@appwrite.io/react'
import { ExecutionMethod } from 'appwrite'
import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { Heading, Text } from '@astryxdesign/core/Text'
import { HStack, VStack } from '@astryxdesign/core/Layout'
import { Table } from '@astryxdesign/core/Table'

type Department = { id: string; department: string; waiting: number; claimed: number; blocked: number; completed: number }
type Report = { departments: Department[]; generatedAt: string; scope: 'facility' | 'department' }
type ActivityEvent = { id: string; action: string; outcome: string; occurredAt: string }
type EventPage = { events: ActivityEvent[]; generatedAt: string; page: number; hasNext: boolean }

function useOperationsRead<T>(functionId: string, path: string, accessScope = '') {
  const { functions } = useAppwrite()
  // Stamp snapshots with their request identity. Clearing in an effect alone
  // leaves a committed render of the previous function/path/role's data.
  const scope = useMemo(() => ({ functions, functionId, path, accessScope }), [functions, functionId, path, accessScope])
  const [snapshot, setSnapshot] = useState<{ scope: typeof scope; data: T | null; error: string; loading: boolean } | null>(null)
  const sequence = useRef(0)
  const load = useCallback(async () => {
    const epoch = ++sequence.current
    setSnapshot({ scope, data: null, error: '', loading: true })
    try {
      if (!functionId) throw new Error('operations_unconfigured')
      const result = await functions.createExecution({ functionId, xpath: path, method: ExecutionMethod.GET })
      if (result.responseStatusCode !== 200) throw new Error('operations_unavailable')
      const body = JSON.parse(result.responseBody) as T
      if (sequence.current === epoch) setSnapshot({ scope, data: body, error: '', loading: false })
    } catch {
      if (sequence.current === epoch) setSnapshot({ scope, data: null, error: 'This information could not be verified. Recheck access and refresh.', loading: false })
    }
  }, [functions, functionId, path, scope])
  useEffect(() => {
    const refresh = () => { void load() }
    const initial = window.setTimeout(refresh, 0)
    const interval = window.setInterval(refresh, 60_000)
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    return () => {
      sequence.current += 1
      window.clearTimeout(initial)
      window.clearInterval(interval)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
    }
  }, [load])
  const current = snapshot?.scope === scope ? snapshot : null
  return { data: current?.data ?? null, error: current?.error ?? '', loading: current?.loading ?? true, load }
}

function ActivityTable({ functionId, path, title }: { functionId: string; path: string; title: string }) {
  // A new function or activity resource starts at page one, not the previous
  // resource's page; the keyed boundary also discards its pending requests.
  return <ActivityPages key={JSON.stringify([functionId, path])} functionId={functionId} path={path} title={title} />
}

function ActivityPages({ functionId, path, title }: { functionId: string; path: string; title: string }) {
  const [page, setPage] = useState(1)
  const { data, error, loading, load } = useOperationsRead<EventPage>(functionId, `${path}?page=${page}`)
  const columns = [
    { key: 'time', header: 'Time', renderCell: (event: ActivityEvent) => <Text>{new Date(event.occurredAt).toLocaleString()}</Text> },
    { key: 'action', header: 'Action', renderCell: (event: ActivityEvent) => <Text>{event.action.replaceAll('_', ' ')}</Text> },
    { key: 'outcome', header: 'Outcome', renderCell: (event: ActivityEvent) => <Text>{event.outcome}</Text> },
  ]
  return (
    <VStack gap={2} hAlign="stretch">
      <HStack gap={2} hAlign="between" vAlign="center" wrap="wrap">
        <Heading level={3}>{title}</Heading>
        <Button label="Refresh activity" onClick={() => void load()} isLoading={loading} />
      </HStack>
      {error && <Text role="alert">{error}</Text>}
      {loading && <Text role="status">Checking current access and activity…</Text>}
      {data && (
        <VStack gap={2} hAlign="stretch">
          <Text color="secondary">Verified {new Date(data.generatedAt).toLocaleString()} · Redacted metadata only</Text>
          <Table data={data.events} columns={columns} idKey="id" />
          <HStack gap={2} vAlign="center">
            <Button label="Previous page" isDisabled={page <= 1 || loading} onClick={() => setPage(value => value - 1)} />
            <Text>Page {page}</Text>
            <Button label="Next page" isDisabled={!data.hasNext || loading} onClick={() => setPage(value => value + 1)} />
          </HStack>
        </VStack>
      )}
    </VStack>
  )
}

export function EncounterActivity({ functionId, encounterId }: { functionId: string; encounterId: string }) {
  if (!functionId || !encounterId) return null
  return <ActivityTable key={encounterId} functionId={functionId} path={`/activity/${encodeURIComponent(encounterId)}`} title="Encounter activity" />
}

export function OperationsWorkspace({ functionId, isAdmin }: { functionId: string; isAdmin: boolean }) {
  const { data, error, loading, load } = useOperationsRead<Report>(functionId, '/reports', isAdmin ? 'admin' : 'head')
  const columns = [
    { key: 'department', header: 'Department', renderCell: (item: Department) => <Text weight="semibold">{item.department}</Text> },
    { key: 'waiting', header: 'Waiting', renderCell: (item: Department) => <Text>{item.waiting}</Text> },
    { key: 'claimed', header: 'Claimed', renderCell: (item: Department) => <Text>{item.claimed}</Text> },
    { key: 'blocked', header: 'Blocked', renderCell: (item: Department) => <Text>{item.blocked}</Text> },
    { key: 'completed', header: 'Completed', renderCell: (item: Department) => <Text>{item.completed}</Text> },
  ]
  return (
    <Card padding={5} elevation="low">
      <VStack gap={3} hAlign="stretch">
        <HStack gap={3} hAlign="between" vAlign="center" wrap="wrap">
          <VStack gap={1} hAlign="start">
            <Heading level={2}>Operations overview</Heading>
            <Text color="secondary">Department task counts. No patient records or chart links.</Text>
          </VStack>
          <Button label="Refresh" isLoading={loading} onClick={() => void load()} />
        </HStack>
        {error && <Text role="alert">{error}</Text>}
        {loading && <Text role="status">Loading current operations…</Text>}
        {data && (
          <VStack gap={2} hAlign="stretch">
            <Text color="secondary">{data.scope === 'facility' ? 'Facility overview' : 'Your departments'} · Snapshot {new Date(data.generatedAt).toLocaleString()}</Text>
            <Table data={data.departments} columns={columns} idKey="id" />
          </VStack>
        )}
        {isAdmin && <ActivityTable functionId={functionId} path="/security-audit" title="Redacted security activity" />}
      </VStack>
    </Card>
  )
}
