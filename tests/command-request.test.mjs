import test from 'node:test'
import assert from 'node:assert/strict'
import { createCommandTracker } from '../src/lib/command-request.ts'

test('an uncertain command retains its ID only for the same payload and command', async () => {
  const tracker = createCommandTracker()
  const data = { patientId: 'synthetic-a', startsAt: '2026-12-15T09:00:00Z' }
  const first = await tracker.requestId('book', data)
  assert.equal(await tracker.requestId('book', { ...data }), first)
  assert.notEqual(await tracker.requestId('check-in', data), first)
  const different = await tracker.requestId('book', { ...data, patientId: 'synthetic-b' })
  assert.notEqual(different, first)
  assert.equal(await tracker.requestId('book', data), first)
  assert.equal(await tracker.requestId('book', { ...data, patientId: 'synthetic-b' }), different)
  tracker.complete('book')
  assert.notEqual(await tracker.requestId('book', { ...data, patientId: 'synthetic-b' }), different)
  assert.equal(await tracker.requestId('book', data), first)
})

test('concurrent identical request-ID lookups share one ID', async () => {
  const tracker = createCommandTracker()
  const values = await Promise.all(Array.from({ length: 8 }, () =>
    tracker.requestId('claim:synthetic-task', {})))
  assert.equal(new Set(values).size, 1)
})
