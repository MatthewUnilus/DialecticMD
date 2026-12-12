import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fixturePlan, assertSafeFunction } from '../scripts/hosted-reports-acceptance.mjs'
import { PIN } from '../scripts/lib/operations-hosted.mjs'

test('reports harness defaults to a credential-free zero-mutation plan', () => {
  const result = JSON.parse(execFileSync(process.execPath, ['scripts/hosted-reports-acceptance.mjs'], { encoding: 'utf8' }))
  assert.equal(result.mode, 'plan'); assert.equal(result.mutations, false)
  assert.deepEqual(result.pin, PIN)
})

test('reports fixture ownership is exact and includes an excluded same-facility neighbour', () => {
  const plan = fixturePlan('op23_1234abcd', '2026-12-12T12:00:00.000Z')
  assert.equal(new Set(plan.rows.map(([table, id]) => `${table}/${id}`)).size, plan.rows.length)
  assert.deepEqual(plan.encounterIds, [plan.ids.encounter])
  assert.ok(plan.ownedRows.encounters.includes(plan.ids.excluded))
  assert.ok(!plan.encounterIds.includes(plan.ids.excluded))
  for (const [table, id, payload] of plan.rows) {
    assert.ok(id.length <= 36)
    assert.ok(plan.ownedRows[table].includes(id))
    assert.ok(!Object.keys(payload).some(k => k.startsWith('$')))
  }
  assert.equal(plan.ownedRows.audit_events.length, 29)
  assert.throws(() => fixturePlan('production'), /invalid|match/i)
})

test('reports activation requires zero scheduling and exact runtime policy', () => {
  const fn = { $id: PIN.function, enabled: false, interval: 0, runtime: 'node-22', entrypoint: 'src/main.js', commands: 'npm install --omit=dev', timeout: 120, logging: false, schedule: '', events: [], execute: ['users'], scopes: ['rows.read', 'rows.write', 'tables.read', 'teams.read'] }
  assert.doesNotThrow(() => assertSafeFunction(fn))
  for (const mutation of [{ interval: 60 }, { enabled: true }, { logging: true }, { events: ['*'] }, { execute: ['any'] }, { scopes: ['users.write'] }, { runtime: 'node-20' }]) assert.throws(() => assertSafeFunction({ ...fn, ...mutation }))
})
