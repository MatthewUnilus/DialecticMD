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
  assert.deepEqual(unfinishedSlices('## 15 — Ward\n**Depends on:** 14. **Status:** in progress.\n## 16 — Discharge\n**Status:** complete.\n## 20 — AI\n**Status:** pending.'), ['15', '20'])
})
