import { data, hash } from './alerts.js'

const encounterTables = new Set(['encounters', 'tasks', 'followups', 'care_assignments', 'lab_results', 'orders', 'alerts',
  'consultation_notes', 'consultation_summaries', 'handoffs', 'dispenses', 'observations', 'bed_assignments', 'discharges', 'patient_publications'])

// Wrap every storage entry point, not only the current snapshot's callers.
export function syntheticRows(store, { encounterIds, facilityId }) {
  const known = new Map()
  const key = (table, id) => `${table}:${id}`
  const inScope = (table, row) => {
    const r = data(row)
    return r && r.facility_id === facilityId
      && encounterIds.includes(table === 'encounters' ? r.$id : r.encounter_id)
  }
  const remember = (table, rows) => {
    for (const row of rows) known.set(key(table, row.$id), data(row))
    return rows
  }
  // Acknowledgements have no facility column. Derive exact IDs only from
  // scoped final results and the encounter's current active doctor assignment.
  const acknowledgement = id => {
    for (const [k, result] of known) {
      if (!k.startsWith('lab_results:') || result.status !== 'final') continue
      const encounter = known.get(key('encounters', result.encounter_id))
      const doctor = encounter?.treating_doctor_user_id
      if (!doctor || id !== `ack_${hash(`${result.$id}:${doctor}`)}`) continue
      const assigned = [...known].filter(([k, a]) => k.startsWith('care_assignments:')
        && a.encounter_id === encounter.$id && a.user_id === doctor && a.role === 'doctor' && a.scope === 'encounter' && !a.ended_at)
      if (assigned.length === 1) return { encounter_id: encounter.$id, result_version_id: result.$id, doctor_user_id: doctor }
    }
    return null
  }
  const checkWrite = (table, id, payload, previous = {}) => {
    const r = { ...previous, ...payload, $id: id }
    if (table === 'result_acknowledgements' || (encounterTables.has(table) && !inScope(table, r))
      || (r.encounter_id !== undefined && !encounterIds.includes(r.encounter_id))) throw new Error('synthetic_scope_violation')
    return r
  }
  return {
    ...store,
    async listRows(table, queries = []) {
      // This worker needs only deterministic, individually scoped ack lookups.
      if (table === 'result_acknowledgements') throw new Error('synthetic_scope_violation')
      const fence = encounterTables.has(table)
        ? [{ method: 'equal', attribute: table === 'encounters' ? '$id' : 'encounter_id', values: encounterIds }]
        : []
      const rows = await store.listRows(table, [...queries, ...fence])
      return remember(table, encounterTables.has(table) ? rows.filter(row => inScope(table, row)) : rows)
    },
    async getRow(table, id) {
      if (encounterTables.has(table) && !(table === 'encounters' ? encounterIds.includes(id) : known.has(key(table, id)))) return null
      const expected = table === 'result_acknowledgements' ? acknowledgement(id) : null
      if (table === 'result_acknowledgements' && !expected) return null
      const row = await store.getRow(table, id)
      if (!row || row.$id !== id || (encounterTables.has(table) && !inScope(table, row))) return null
      if (expected && Object.entries(expected).some(([field, value]) => data(row)[field] !== value)) return null
      remember(table, [row]); return row
    },
    async createRow(table, id, payload, tx) {
      const r = checkWrite(table, id, payload)
      const result = await store.createRow(table, id, payload, tx)
      remember(table, [r]); return result
    },
    async updateRow(table, id, payload, tx) {
      const previous = known.get(key(table, id))
      if (encounterTables.has(table) && !previous) throw new Error('synthetic_scope_violation')
      const r = checkWrite(table, id, payload, previous)
      const result = await store.updateRow(table, id, payload, tx)
      remember(table, [r]); return result
    },
  }
}
