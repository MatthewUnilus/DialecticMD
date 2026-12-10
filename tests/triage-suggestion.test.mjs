import test from 'node:test'
import assert from 'node:assert/strict'
import { readAiSuggestion } from '../src/lib/triage-suggestion.ts'

const metadata = { runId: 'synthetic-run', provider: 'test', model: 'test-model', promptVersion: 'v1', createdAt: '2026-12-09T08:00:00Z' }
const draft = { structuredComplaint: 'Synthetic complaint', suggestedUrgency: 'urgent', rationale: 'Synthetic rationale' }

test('nested and legacy AI response envelopes preserve the run identifier', () => {
  const expected = { ...metadata, ...draft, stale: false }
  assert.deepEqual(readAiSuggestion({ suggestion: { ...metadata, ...draft } }), expected)
  assert.deepEqual(readAiSuggestion({ ...metadata, suggestion: draft }), expected)
})

test('restored drafts and stale server responses cannot be applied as fresh', () => {
  assert.equal(readAiSuggestion({ suggestion: { ...metadata, ...draft } }, true).stale, true)
  assert.equal(readAiSuggestion({ suggestion: { ...metadata, ...draft, stale: true } }).stale, true)
  assert.equal(readAiSuggestion({ suggestion: draft }), null)
  assert.equal(readAiSuggestion({ suggestion: null }), null)
})
