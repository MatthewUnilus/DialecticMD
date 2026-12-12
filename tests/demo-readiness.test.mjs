import test from 'node:test'
import assert from 'node:assert/strict'
import { inspectPublicEnvironment, publicNames, unsafeBundle, unfinishedSlices } from '../scripts/demo-readiness.mjs'

const valid = publicNames.map(name => `${name}=${name.endsWith('ENDPOINT') ? 'https://fra.cloud.appwrite.io/v1' : name.endsWith('PROJECT_ID') ? '6b12ecac002e36749ae7' : name.endsWith('DATABASE_ID') ? 'dialecticmd' : 'synthetic-id'}`).join('\n')

test('deployment preflight accepts only pinned public development identifiers', () => {
  assert.deepEqual(inspectPublicEnvironment(valid), { missing: [], invalid: [], unexpected: [] })
  const result = inspectPublicEnvironment(valid + '\nVITE_UNKNOWN=synthetic\nAI_API_KEY=synthetic')
  assert.deepEqual(result.unexpected, ['VITE_UNKNOWN', 'AI_API_KEY'])
  assert.ok(inspectPublicEnvironment(valid.replace('6b12ecac002e36749ae7', 'other-project')).invalid.includes('VITE_APPWRITE_PROJECT_ID'))
})
test('bundle pattern check detects sample server-only values but allows public identifiers', () => {
  assert.equal(unsafeBundle('const project="synthetic-id"'), false)
  assert.equal(unsafeBundle('const token="sk-' + 'x'.repeat(32) + '"'), true)
  assert.equal(unsafeBundle('AI_API_KEY'), true)
})
test('preflight never treats partial acceptance as complete', () => {
  const source = Array.from({ length: 24 }, (_, i) => `## ${String(i + 1).padStart(2, '0')} — Test\n**Status:** complete.`).join('\n')
  assert.deepEqual(unfinishedSlices(source), [])
  assert.deepEqual(unfinishedSlices(source.replace('**Status:** complete.', '**Status:** completed locally; hosted acceptance pending.')), ['01'])
  assert.deepEqual(unfinishedSlices(source.replace('## 02 — Test\n**Status:** complete.\n', '')), ['02'])
  assert.deepEqual(unfinishedSlices(source + '\n## 02 — Duplicate\n**Status:** complete.'), ['02'])
  assert.deepEqual(unfinishedSlices(source.replace('**Status:** complete.', '**Status:** complete locally, hosted acceptance pending.')), ['01'])
  assert.deepEqual(unfinishedSlices(source.replace('**Status:** complete.', '**Status:** complete, hosted acceptance pending.')), ['01'])
  assert.deepEqual(unfinishedSlices(source.replace('**Status:** complete.', '**Status:** synthetic development acceptance complete, 11 December 2026; separate clinical/provider approval remains pending.')), [])
  assert.deepEqual(unfinishedSlices(source.replace('**Status:** complete.', '**Status:** complete.\n**Status:** pending.')), ['01'])
  for (const suffix of ['hosted acceptance failed.', 'hosted acceptance not complete.', 'acceptance pending.', 'unverified.', 'hosted acceptance outstanding.', 'hosted acceptance not executed.', 'awaiting hosted acceptance.', 'hosted acceptance not tested.', 'arbitrary qualifier.']) {
    assert.deepEqual(unfinishedSlices(source.replace('**Status:** complete.', '**Status:** complete; ' + suffix)), ['01'])
  }
  for (const status of [
    'complete, 5 December 2026.',
    'complete for synthetic development, 11 December 2026; clinical validation remains out of scope.',
    'complete, 9 December 2026 (synthetic development acceptance only; no clinical approval).',
    'complete for synthetic development, 9 December 2026 (hosted API, authenticated browser workflow and local stale-plan UI regression).',
  ]) assert.deepEqual(unfinishedSlices(source.replace('**Status:** complete.', '**Status:** ' + status)), [])
})
