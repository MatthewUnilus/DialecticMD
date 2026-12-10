import { useCallback, useEffect, useRef, useState } from 'react'
import { useAppwrite } from '@appwrite.io/react'
import { ExecutionMethod } from 'appwrite'
import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput'
import { Heading, Text } from '@astryxdesign/core/Text'
import { Table } from '@astryxdesign/core/Table'
import { HStack, VStack } from '@astryxdesign/core/Layout'
import { Selector } from '@astryxdesign/core/Selector'
import { TextInput } from '@astryxdesign/core/TextInput'

const labels: Record<string, string> = {
  waiting_triage: 'Waiting for triage', waiting_consultation: 'Waiting for consultation',
  unclaimed_work: 'Unclaimed department work', unopened_result: 'Final result not opened',
  result_review_pending: 'Result review task outstanding', followup_pending: 'Follow-up scheduling pending',
}
type Alert = { id: string; kind: string; departmentId: string; encounterId: string; taskId: string; resultVersionId: string; openedAt: string; conditionSince: string }
type Rule = { id: string; departmentId: string; kind: string; thresholdMinutes: number; enabled: boolean; version: number; validationStatus: string }
type Rules = { rules: Rule[]; canEdit: boolean; kinds: string[]; departments: { id: string; name: string }[]; validationStatus: string }
type AlertPage = { alerts: Alert[]; generatedAt: string; page: number; hasNext: boolean }
export type AlertsWorkspaceProps = { functionId: string; onOpenWork?: (alert: Alert) => void }

export function AlertsWorkspace({ functionId, onOpenWork }: AlertsWorkspaceProps) {
  const { functions } = useAppwrite()
  const [alerts, setAlerts] = useState<AlertPage | null>(null)
  const [settings, setSettings] = useState<Rules | null>(null)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [department, setDepartment] = useState('facility')
  const [kind, setKind] = useState('waiting_triage')
  const [threshold, setThreshold] = useState('')
  const [enabled, setEnabled] = useState(false)
  const [baseVersion, setBaseVersion] = useState(0)
  const [confirmed, setConfirmed] = useState(false)
  const epoch = useRef(0)
  const command = useRef({ fingerprint: '', requestId: '' })

  const execute = useCallback(async (path: string, method = ExecutionMethod.GET, body?: object) => {
    if (!functionId) throw new Error('operations_not_configured')
    const result = await functions.createExecution({ functionId, xpath: path, method, body: body ? JSON.stringify(body) : '' })
    if (result.responseStatusCode === 403) return { denied: true, payload: null }
    if (result.responseStatusCode < 200 || result.responseStatusCode >= 300) throw new Error('operations_request_failed')
    return { denied: false, payload: JSON.parse(result.responseBody) }
  }, [functionId, functions])

  const load = useCallback(async (page = 1) => {
    const version = ++epoch.current
    setLoading(true); setError(''); setAlerts(null); setSettings(null)
    try {
      const [alertResult, settingsResult] = await Promise.allSettled([execute(`/alerts?page=${page}`), execute('/alert-rules')])
      if (version !== epoch.current) return
      if (alertResult.status === 'fulfilled' && !alertResult.value.denied) setAlerts(alertResult.value.payload as AlertPage)
      if (settingsResult.status === 'fulfilled' && !settingsResult.value.denied) setSettings(settingsResult.value.payload as Rules)
      if (alertResult.status === 'rejected' || settingsResult.status === 'rejected') setError('Some operational data could not be loaded. Refresh before relying on the list.')
      else if (alertResult.value.denied && settingsResult.value.denied) setError('You do not have current access to alerts or settings.')
    } finally { if (version === epoch.current) setLoading(false) }
  }, [execute])
  useEffect(() => {
    void load()
    const refresh = () => { if (document.visibilityState === 'visible') void load() }
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => { epoch.current++; window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh) }
  }, [load])

  function selectRule(nextDepartment: string, nextKind: string) {
    setDepartment(nextDepartment); setKind(nextKind)
    const current = settings?.rules.find(r => r.departmentId === (nextDepartment === 'facility' ? '' : nextDepartment) && r.kind === nextKind)
    setThreshold(current ? String(current.thresholdMinutes) : '')
    setEnabled(current?.enabled ?? false); setBaseVersion(current?.version ?? 0); setConfirmed(false); command.current = { fingerprint: '', requestId: '' }
  }
  async function save() {
    if (!settings?.canEdit || saving || !confirmed || !/^\d+$/.test(threshold) || Number(threshold) < 1 || Number(threshold) > 10080) return
    const body = { departmentId: department === 'facility' ? '' : department, kind, thresholdMinutes: Number(threshold), enabled, baseVersion, validationStatus: 'synthetic_unvalidated' }
    const fingerprint = JSON.stringify(body)
    if (command.current.fingerprint !== fingerprint) command.current = { fingerprint, requestId: crypto.randomUUID() }
    setSaving(true); setError(''); setFeedback('')
    try {
      const result = await execute('/alert-rules', ExecutionMethod.POST, { ...body, requestId: command.current.requestId })
      if (result.denied) throw new Error('access_denied')
      setBaseVersion(result.payload.rule.version); command.current = { fingerprint: '', requestId: '' }; setConfirmed(false)
      setFeedback('Synthetic rule saved. The scheduled worker evaluates it on its next run.'); await load()
    } catch { setError('Rule was not confirmed. Refresh and reselect its scope before editing.'); setConfirmed(false) }
    finally { setSaving(false) }
  }
  const nameOf = (value: string) => labels[value] || 'Operational condition'
  return (
    <VStack gap={4} hAlign="stretch">
      <HStack hAlign="between" vAlign="center" wrap="wrap">
        <Heading level={1}>Operational alerts</Heading>
        <Button label="Refresh" variant="secondary" isLoading={loading} onClick={() => void load()} />
      </HStack>
      <Text color="secondary">Synthetic, unvalidated operational thresholds only. Alerts are reminders, not clinical priority or care decisions. Opening a result does not prove clinical review.</Text>
      {error && <Text role="alert">{error}</Text>}
      {feedback && <Text role="status">{feedback}</Text>}
      {loading && <Text role="status">Loading current authorized data…</Text>}
      {alerts && <Card padding={4} elevation="low">
        <VStack gap={3} hAlign="stretch">
          <Heading level={2}>Your active work alerts</Heading>
          <Text color="secondary">Checked {new Date(alerts.generatedAt).toLocaleString()}. Complete the underlying work in its usual workspace; alerts resolve on the worker's next scan.</Text>
          {alerts.alerts.length === 0 ? <Text>No active alerts in your current scope.</Text> : <Table data={alerts.alerts} idKey="id" columns={[
            {key:'kind', header:'Condition', renderCell:(a:Alert)=><Text>{nameOf(a.kind)}</Text>},
            {key:'encounter', header:'Encounter reference', renderCell:(a:Alert)=><Text>{a.encounterId}</Text>},
            {key:'since', header:'Condition since', renderCell:(a:Alert)=><Text>{new Date(a.conditionSince).toLocaleString()}</Text>},
            {key:'work', header:'Work reference', renderCell:(a:Alert)=><VStack gap={1} hAlign="start"><Text>{a.taskId || a.resultVersionId || a.departmentId}</Text>{onOpenWork && <Button label="Open work" size="sm" variant="secondary" onClick={()=>onOpenWork(a)}/>}</VStack>},
          ]} />}
          <HStack gap={2} wrap="wrap"><Button label="Previous" variant="secondary" isDisabled={alerts.page<=1} onClick={()=>void load(alerts.page-1)}/><Text>Page {alerts.page}</Text><Button label="Next" variant="secondary" isDisabled={!alerts.hasNext} onClick={()=>void load(alerts.page+1)}/></HStack>
        </VStack>
      </Card>}
      {settings && <Card padding={4} elevation="low">
        <VStack gap={3} hAlign="stretch">
          <Heading level={2}>Threshold settings</Heading>
          <Text color="secondary">No thresholds are assumed. A department-specific rule overrides the facility rule, including when disabled. Rules are synthetic until separately validated.</Text>
          {settings.rules.length === 0 ? <Text>No operational thresholds configured.</Text> : <Table data={settings.rules} idKey="id" columns={[
            {key:'kind',header:'Condition',renderCell:(r:Rule)=><Text>{nameOf(r.kind)}</Text>},
            {key:'scope',header:'Scope',renderCell:(r:Rule)=><Text>{settings.departments.find(d=>d.id===r.departmentId)?.name || (r.departmentId ? r.departmentId : 'Facility default')}</Text>},
            {key:'threshold',header:'Minutes',renderCell:(r:Rule)=><Text>{r.thresholdMinutes}</Text>},
            {key:'state',header:'State',renderCell:(r:Rule)=><Text>{r.enabled?'Enabled':'Disabled'} · v{r.version}</Text>},
            {key:'edit',header:'Action',renderCell:(r:Rule)=>settings.canEdit?<Button label="Edit" variant="secondary" size="sm" onClick={()=>selectRule(r.departmentId||'facility',r.kind)}/>:<Text>Read only</Text>},
          ]} />}
          {settings.canEdit && <VStack gap={3} hAlign="stretch">
            <Heading level={3}>Configure a synthetic rule</Heading>
            <Selector label="Scope" value={department} options={[{label:'Facility default',value:'facility'},...settings.departments.map(d=>({label:d.name,value:d.id}))]} onChange={v=>selectRule(v||'facility',kind)} />
            <Selector label="Condition" value={kind} options={settings.kinds.map(k=>({label:nameOf(k),value:k}))} onChange={v=>selectRule(department,v||kind)}/>
            <TextInput label="Threshold minutes" value={threshold} onChange={v=>{setThreshold(v);setConfirmed(false)}} inputMode="numeric" />
            <CheckboxInput label="Enabled" value={enabled} onChange={v=>{setEnabled(v);setConfirmed(false)}}/>
            <CheckboxInput label="I confirm this is a synthetic development threshold, not clinically validated." value={confirmed} onChange={setConfirmed}/>
            <Button label="Save synthetic rule" variant="primary" isLoading={saving} isDisabled={saving||!confirmed||!/^\d+$/.test(threshold)||Number(threshold)<1||Number(threshold)>10080} onClick={()=>void save()}/>
          </VStack>}
        </VStack>
      </Card>}
    </VStack>
  )
}
