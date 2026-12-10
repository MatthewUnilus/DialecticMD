import test from 'node:test'
import assert from 'node:assert/strict'
import { wardObservationFailure } from '../src/lib/ward-observation.ts'

test('stale and missing plan invalidate the previous measurement and require plan refresh', () => {
  for (const code of ['observation_plan_stale', 'observation_plan_required']) {
    const result = wardObservationFailure(code, 409)
    assert.equal(result.resetEntry, true)
    assert.equal(result.refreshPlan, true)
    assert.equal(result.clearClaim, false)
    assert.match(result.message, /Review the current plan/)
  }
})

test('revoked access closes the chart rather than redisplaying a previous plan', () => {
  for (const [code, status] of [['active_ward_claim_required', 409], ['unknown', 403], ['unknown', 401]]) {
    const result = wardObservationFailure(code, status)
    assert.equal(result.clearClaim, true)
    assert.equal(result.resetEntry, true)
    assert.equal(result.refreshPlan, false)
  }
})

test('uncertain transport errors preserve the same entry for an exact retry', () => {
  const result = wardObservationFailure('network_error')
  assert.equal(result.resetEntry, false)
  assert.equal(result.refreshPlan, false)
  assert.match(result.message, /retry the same entry/)
})
