import { useState } from 'react'

// An uncertain response must not turn a retry into a second command.
export function createCommandTracker() {
  const pending = new Map<string, Map<string, string>>()
  const latest = new Map<string, string>()
  return {
    async requestId(command: string, payload: object) {
      // Keep only a digest, not clinical text, in the retry tracker.
      const bytes = new TextEncoder().encode(JSON.stringify(payload))
      const digest = await crypto.subtle.digest('SHA-256', bytes)
      const fingerprint = Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('')
      let entries = pending.get(command)
      if (!entries) {
        entries = new Map()
        pending.set(command, entries)
      }
      const id = entries.get(fingerprint) || crypto.randomUUID()
      entries.set(fingerprint, id)
      latest.set(command, id)
      return id
    },
    complete(command: string, id = latest.get(command)) {
      const entries = pending.get(command)
      if (!entries) return
      for (const [fingerprint, pendingId] of entries) {
        if (pendingId === id) entries.delete(fingerprint)
      }
      if (entries.size === 0) pending.delete(command)
      if (latest.get(command) === id) latest.delete(command)
    },
  }
}

export function useCommandRequest() {
  const [tracker] = useState(createCommandTracker)
  return tracker
}
