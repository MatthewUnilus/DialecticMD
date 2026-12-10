import { useCallback, useEffect, useRef, useState } from 'react'
import { useAppwrite } from '@appwrite.io/react'
import { ExecutionMethod } from 'appwrite'
import { Button } from '@astryxdesign/core/Button'
import { Heading, Text } from '@astryxdesign/core/Text'
import { VStack } from '@astryxdesign/core/Layout'
import { appwriteConfig } from '../lib/appwrite'

type Summary = { id: string; status: 'draft' | 'signed'; revision: number; summaryText: string; stale: boolean }

// Read-only, exact-encounter view. The AI Function independently verifies current care.
export function ConsultationSummaryReader({ encounterId, signalId }: { encounterId: string; signalId: string }) {
  const { functions, client } = useAppwrite()
  const [summary, setSummary] = useState<Summary | null>(null)
  const [message, setMessage] = useState('Checking assigned summary access…')
  const seq = useRef(0)
  const load = useCallback(async () => {
    const generation = ++seq.current
    setSummary(null)
    setMessage('Checking assigned summary access…')
    try {
      const execution = await functions.createExecution({ functionId: appwriteConfig.aiFunctionId,
        xpath: '/consultation-summary/' + encodeURIComponent(encounterId), method: ExecutionMethod.GET })
      if (generation !== seq.current) return
      if (execution.responseStatusCode !== 200) throw new Error('summary denied')
      const data = JSON.parse(execution.responseBody || '{}') as { summary?: Summary | null }
      setSummary(data.summary || null)
      setMessage(data.summary ? '' : 'No consultation summary is available for this encounter.')
    } catch {
      if (generation === seq.current) setMessage('Summary unavailable in your current assigned scope.')
    }
  }, [functions, encounterId])
  useEffect(() => {
    const refresh = () => void load()
    const timer = window.setTimeout(refresh, 0)
    const interval = window.setInterval(refresh, 60_000)
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    return () => { seq.current++; window.clearTimeout(timer); window.clearInterval(interval); window.removeEventListener('focus', refresh); window.removeEventListener('online', refresh) }
  }, [load])
  useEffect(() => {
    if (!signalId) return
    const stop = client.subscribe(`databases.${appwriteConfig.databaseId}.tables.user_signals.rows.${signalId}`, () => void load())
    return () => { void stop() }
  }, [client, signalId, load])
  return <VStack gap={2} hAlign="stretch">
    <Heading level={3}>Consultation summary</Heading>
    {summary && <>
      <Text weight="semibold">{summary.status === 'draft' ? 'Draft · clinician review required' : 'Signed and released'} · v{summary.revision}</Text>
      {summary.stale && <Text>Source changed. This version does not reflect the latest consultation note.</Text>}
      <Text>{summary.summaryText}</Text>
    </>}
    {message && <Text color="secondary" role="status">{message}</Text>}
    <Button label="Refresh summary" size="sm" variant="secondary" onClick={() => void load()} />
  </VStack>
}
