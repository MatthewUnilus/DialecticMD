import { useCallback, useEffect, useRef, useState } from 'react'
import { useAppwrite } from '@appwrite.io/react'
import { ExecutionMethod } from 'appwrite'
import { Badge } from '@astryxdesign/core/Badge'
import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { Heading, Text } from '@astryxdesign/core/Text'
import { HStack, VStack } from '@astryxdesign/core/Layout'
import { ArrowPathIcon, ClockIcon } from '@heroicons/react/24/outline'
import { Icon } from '@astryxdesign/core/Icon'
import { appwriteConfig } from '../lib/appwrite'

type Progress = {
  stageLabel: string
  estimate: { minMinutes: number; maxMinutes: number; status: 'validated' | 'synthetic_unvalidated' } | null
  estimateStatus: 'validated' | 'synthetic_unvalidated' | 'unavailable'
  lastUpdatedAt: string | null
  hasActiveEncounter: boolean
}

export function PatientProgress({ onAccessLost, onSignal }: { onAccessLost: () => void; onSignal?: () => void }) {
  const { client, functions } = useAppwrite()
  const [progress, setProgress] = useState<Progress | null>(null)
  const [signalId, setSignalId] = useState('')
  const [isLoading, setIsLoading] = useState(true)
  const [isOnline, setIsOnline] = useState(navigator.onLine)
  const [lastRefresh, setLastRefresh] = useState<number | null>(null)
  const [clockNow, setClockNow] = useState(0)
  const [localError, setLocalError] = useState('')
  const loadSequence = useRef(0)

  const execute = useCallback(async (path: string) => {
    const execution = await functions.createExecution({
      functionId: appwriteConfig.patientFunctionId,
      xpath: path,
      method: ExecutionMethod.GET,
      body: '',
    })
    const payload = execution.responseBody
      ? JSON.parse(execution.responseBody) as Record<string, unknown>
      : {}
    if (execution.responseStatusCode < 200 || execution.responseStatusCode >= 300) {
      const failure = new Error(typeof payload.error === 'string' ? payload.error : 'patient_progress_unavailable') as Error & { status?: number }
      failure.status = execution.responseStatusCode
      throw failure
    }
    return payload
  }, [functions])

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current
    try {
      const [next, signal] = await Promise.all([
        execute('/progress') as Promise<Progress>,
        execute('/signal') as Promise<{ signalId: string }>,
      ])
      if (sequence !== loadSequence.current) return
      setProgress(next)
      setSignalId(signal.signalId)
      const refreshedAt = Date.now()
      setLastRefresh(refreshedAt)
      setClockNow(refreshedAt)
      setLocalError('')
    } catch (cause) {
      if (sequence !== loadSequence.current) return
      const accessDenied = cause instanceof Error
        && (['patient_link_required', 'patient_link_inactive', 'patient_link_ambiguous'].includes(cause.message)
          || ('status' in cause && [401, 403].includes(Number(cause.status))))
      if (accessDenied) {
        loadSequence.current += 1
        setProgress(null)
        setSignalId('')
        setLastRefresh(null)
        setIsLoading(false)
        onAccessLost()
        return
      }
      setLocalError('Your progress could not be refreshed. The last saved update may be out of date.')
    } finally {
      if (sequence === loadSequence.current) setIsLoading(false)
    }
  }, [execute, onAccessLost])

  useEffect(() => {
    const initialLoad = window.setTimeout(() => { void load() }, 0)
    return () => {
      loadSequence.current += 1
      window.clearTimeout(initialLoad)
    }
  }, [load])

  useEffect(() => {
    if (!signalId) return
    const channel = `databases.${appwriteConfig.databaseId}.tables.user_signals.rows.${signalId}`
    const stop = client.subscribe(channel, () => { void load(); onSignal?.() })
    return () => { stop() }
  }, [client, load, signalId, onSignal])

  useEffect(() => {
    const refresh = () => { setClockNow(Date.now()); void load() }
    const onOnline = () => { setIsOnline(true); refresh() }
    const onOffline = () => setIsOnline(false)
    const interval = window.setInterval(() => {
      setClockNow(Date.now())
      if (navigator.onLine) void load()
    }, 60_000)
    window.addEventListener('focus', refresh)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    return () => {
      window.clearInterval(interval)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
    }
  }, [load])

  const isStale = !isOnline || lastRefresh === null || clockNow - lastRefresh > 5 * 60_000
  const estimateText = progress?.estimate
    ? `About ${progress.estimate.minMinutes}–${progress.estimate.maxMinutes} minutes`
    : 'Wait estimate unavailable'

  return (
    <Card padding={5} elevation="low">
      <VStack gap={3} hAlign="stretch">
        <HStack gap={3} vAlign="center" hAlign="between" wrap="wrap">
          <HStack gap={2} vAlign="center">
            <Icon icon={ClockIcon} size="md" color="accent" />
            <Heading level={3}>Your care progress</Heading>
          </HStack>
          <Button
            label={isLoading ? 'Refreshing…' : 'Refresh'}
            variant="secondary"
            size="sm"
            icon={<Icon icon={ArrowPathIcon} size="sm" />}
            isLoading={isLoading}
            onClick={() => { void load() }}
          />
        </HStack>

        {isLoading && !progress ? (
          <Text role="status">Loading your latest update…</Text>
        ) : progress ? (
          <VStack gap={2} hAlign="stretch">
            <Text weight="semibold">{progress.stageLabel}</Text>
            {progress.hasActiveEncounter && (
              <VStack gap={0.5} hAlign="stretch">
                <Text color="secondary">Approximate wait</Text>
                <Text>{estimateText}</Text>
                {progress.estimateStatus === 'synthetic_unvalidated' && (
                  <Badge label="Development estimate · not locally validated" variant="warning" />
                )}
              </VStack>
            )}
            {!progress.hasActiveEncounter && (
              <Text color="secondary">There is no active visit linked to your hospital record.</Text>
            )}
          </VStack>
        ) : (
          <Text role="status">Your progress is not available right now.</Text>
        )}

        {progress?.lastUpdatedAt && (
          <Text color="secondary">
            Last care update: {new Date(progress.lastUpdatedAt).toLocaleString()}.
          </Text>
        )}
        {isStale && progress && (
          <Text role="status" color="secondary">
            {isOnline ? 'Refresh to check for a newer update.' : 'Offline. Showing the last saved update.'}
          </Text>
        )}
        {localError && <Text role="alert">{localError}</Text>}
      </VStack>
    </Card>
  )
}
