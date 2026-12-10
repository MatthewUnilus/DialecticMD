export type AiSuggestion = {
  runId: string
  structuredComplaint: string
  suggestedUrgency: string
  rationale: string
  provider: string
  model: string
  promptVersion: string
  createdAt: string
  stale: boolean
}

// Accept the canonical nested contract and the earlier POST envelope while
// local and hosted deployments are being brought into sync.
export function readAiSuggestion(payload: Record<string, unknown>, restored = false): AiSuggestion | null {
  if (!payload.suggestion || typeof payload.suggestion !== 'object' || Array.isArray(payload.suggestion)) return null
  const draft = payload.suggestion as Record<string, unknown>
  const read = (key: string) => {
    const value = draft[key] ?? payload[key]
    return typeof value === 'string' ? value.trim() : ''
  }
  const result = {
    runId: read('runId'),
    structuredComplaint: read('structuredComplaint'),
    suggestedUrgency: read('suggestedUrgency'),
    rationale: read('rationale'),
    provider: read('provider'),
    model: read('model'),
    promptVersion: read('promptVersion'),
    createdAt: read('createdAt'),
    stale: restored || draft.stale === true || payload.stale === true,
  }
  if (!result.runId || !result.structuredComplaint || !result.suggestedUrgency
    || !result.rationale || !result.provider || !result.model || !result.promptVersion) return null
  return result
}
