import assert from 'node:assert/strict'
import { test } from 'node:test'
import { configuredWaitEstimate } from '../src/wait-estimate.js'

const validConfig = JSON.stringify({
  status: 'synthetic_unvalidated',
  method: 'configured_stage_band',
  stages: {
    awaiting_triage: { minMinutes: 15, maxMinutes: 45 },
    awaiting_consultation: { minMinutes: 30, maxMinutes: 90 },
  },
})

test('returns the configured band for a supported waiting stage', () => {
  assert.deepEqual(configuredWaitEstimate(validConfig, 'awaiting_triage'),
    { minMinutes: 15, maxMinutes: 45, status: 'synthetic_unvalidated' })
})

test('rejects unsupported stages and missing configuration instead of guessing', () => {
  assert.equal(configuredWaitEstimate(validConfig, 'in_consultation'), null)
  assert.equal(configuredWaitEstimate(validConfig, 'no_active_visit'), null)
  assert.equal(configuredWaitEstimate(validConfig, ''), null)
  assert.equal(configuredWaitEstimate(null, 'awaiting_triage'), null)
  assert.equal(configuredWaitEstimate('', 'awaiting_triage'), null)
  assert.equal(configuredWaitEstimate('{not json', 'awaiting_triage'), null)
})

test('rejects an unknown method or unsupported validation status', () => {
  const otherMethod = JSON.stringify({
    status: 'synthetic_unvalidated',
    method: 'rolling_average',
    stages: { awaiting_triage: { minMinutes: 10, maxMinutes: 20 } },
  })
  const badStatus = JSON.stringify({
    status: 'clinical',
    method: 'configured_stage_band',
    stages: { awaiting_triage: { minMinutes: 10, maxMinutes: 20 } },
  })
  assert.equal(configuredWaitEstimate(otherMethod, 'awaiting_triage'), null)
  assert.equal(configuredWaitEstimate(badStatus, 'awaiting_triage'), null)
})

test('rejects inverted, negative, non-integer or oversized bands', () => {
  const band = (minMinutes, maxMinutes) => JSON.stringify({
    status: 'synthetic_unvalidated',
    method: 'configured_stage_band',
    stages: { awaiting_triage: { minMinutes, maxMinutes } },
  })
  assert.equal(configuredWaitEstimate(band(60, 30), 'awaiting_triage'), null)
  assert.equal(configuredWaitEstimate(band(-5, 30), 'awaiting_triage'), null)
  assert.equal(configuredWaitEstimate(band(10.5, 30), 'awaiting_triage'), null)
  assert.equal(configuredWaitEstimate(band(10, 1441), 'awaiting_triage'), null)
})

test('rejects oversized or structurally invalid configuration', () => {
  assert.equal(configuredWaitEstimate('x'.repeat(4097), 'awaiting_triage'), null)
  assert.equal(configuredWaitEstimate('[]', 'awaiting_triage'), null)
  assert.equal(configuredWaitEstimate(JSON.stringify({
    status: 'synthetic_unvalidated',
    method: 'configured_stage_band',
    stages: [],
  }), 'awaiting_triage'), null)
})
