import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

export const PIN = Object.freeze({ endpoint: 'https://fra.cloud.appwrite.io/v1', project: '6b12ecac002e36749ae7', database: 'dialecticmd', facility: 'dev-facility', function: 'dialecticmd-operations' })
const runAppwrite = promisify(execFile)
const configFile = fileURLToPath(new URL('../../appwrite.config.json', import.meta.url))
const idPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/
const gateKeys = ['DIALECTICMD_OPERATIONS_SYNTHETIC_ENABLED', 'DIALECTICMD_OPERATIONS_SYNTHETIC_ENCOUNTERS']
const expectedScopes = ['rows.read', 'rows.write', 'tables.read', 'teams.read']
const assertApprovedFunction = fn => {
  assert.equal(fn.runtime, 'node-22', 'function_runtime_mismatch')
  assert.equal(fn.entrypoint, 'src/main.js', 'function_entrypoint_mismatch')
  assert.equal(fn.commands, 'npm install --omit=dev', 'function_commands_mismatch')
  assert.equal(fn.timeout, 120, 'function_timeout_mismatch')
  assert.equal(fn.schedule || '', '', 'function_schedule_mismatch')
  assert.equal(fn.logging, false, 'function_logging_must_remain_disabled')
  assert.deepEqual(fn.execute, ['users'], 'function_execution_policy_mismatch')
  assert.deepEqual([...(fn.scopes || [])].sort(), expectedScopes, 'function_scopes_mismatch')
  assert.deepEqual(fn.events, [], 'unexpected_function_events')
}
export const equal = (attribute, value) => JSON.stringify({ method: 'equal', attribute, values: Array.isArray(value) ? value : [value] })
export const rowData = row => ({ ...(row.data ?? row), $id: row.$id, $createdAt: row.$createdAt, $permissions: row.$permissions })

async function defaultRunner(args) {
  try {
    const { stdout } = await runAppwrite('appwrite', args, { timeout: 60000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, NO_COLOR: '1' } })
    return JSON.parse(stdout)
  } catch (cause) {
    // Never expose argv, stdout, stderr, credentials, row contents, or CLI config.
    const text = `${cause.stdout || ''}\n${cause.stderr || ''}`
    const status = Number(text.match(/(?:"code"\s*:\s*|\bCode:\s*)(\d{3})/)?.[1]) || undefined
    const diagnostic = text.match(/(?:Invalid document structure|Invalid row structure|Invalid `[^`]+` param|Attribute already exists|Index already exists|row_already_exists|row_invalid_structure|general_argument_invalid|Column not found|Unknown attribute|Missing required attribute)[^\n]{0,160}/)?.[0]
    throw Object.assign(new Error('appwrite_cli_failed_output_withheld'), { status, diagnostic: diagnostic?.replace(/"[^"]*"/g, '"[field]"') })
  }
}
export function createHostedCli({ execute = false, ownedRows = {}, runner = defaultRunner } = {}) {
  const owned = new Set(Object.entries(ownedRows).flatMap(([table, ids]) => ids.map(id => `${table}/${id}`)))
  const created = new Set(), executions = new Set()
  const call = args => runner([...args, '--config-file', configFile, '--raw'])
  const guardExecution = () => { if (!execute) throw new Error('execution_required') }
  const rowArgs = (table, id) => {
    if (!idPattern.test(table) || (id !== undefined && !idPattern.test(id))) throw new Error('invalid_target_id')
    return ['--database-id', PIN.database, '--table-id', table, ...(id === undefined ? [] : ['--row-id', id])]
  }
  const payloadGuard = payload => {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload) || Object.keys(payload).some(key => key.startsWith('$')) || ('facility_id' in payload && payload.facility_id !== PIN.facility)) throw new Error('pinned_fixture_data_required')
  }
  const exact = (table, id) => {
    guardExecution(); rowArgs(table, id)
    if (!owned.has(`${table}/${id}`)) throw new Error('exact_fixture_allowlist_required')
  }
  async function preflight() {
    const config = await call(['client', '--debug'])
    if (![PIN.endpoint, 'https://cloud.appwrite.io/v1'].includes(config.endpoint) || config.projectId !== PIN.project || config.environmentId) throw new Error('pinned_configuration_required')
    if (config.endpoint !== PIN.endpoint) {
      const project = await call(['project', 'get', '--project-id', PIN.project])
      if (project.$id !== PIN.project || project.region !== 'fra') throw new Error('pinned_configuration_required')
    }
  }
  async function getRow(table, id) { await preflight(); return rowData(await call(['tablesdb', 'get-row', ...rowArgs(table, id)])) }
  const verify = (row, id, payload) => {
    assert.equal(row.$id, id, 'readback_id_mismatch'); assert.deepEqual(row.$permissions, [], 'private_permissions_required')
    for (const [key, value] of Object.entries(payload)) {
      if (key.endsWith('_at') && typeof value === 'string' && Number.isFinite(Date.parse(value))) assert.equal(Date.parse(row[key]), Date.parse(value), `readback_field_mismatch:${key}`)
      else assert.deepEqual(row[key], value, `readback_field_mismatch:${key}`)
    }
    return row
  }
  return {
    preflight, getRow,
    async metadata(table) { await preflight(); return call(['tablesdb', 'get-table', ...rowArgs(table)]) },
    async functionMetadata() { await preflight(); return call(['functions', 'get', '--function-id', PIN.function]) },
    async listRows(table, queries) {
      if (!Array.isArray(queries) || !queries.length) throw new Error('bounded_query_required')
      await preflight()
      const rows = []
      for (;;) {
        const result = await call(['tablesdb', 'list-rows', ...rowArgs(table), '--limit', '100', ...queries.flatMap(q => ['--queries', q]), ...(rows.length ? ['--cursor-after', rows.at(-1).$id] : [])])
        assert.ok(Array.isArray(result.rows), 'invalid_rows')
        assert.ok(!result.rows.some(r => rows.some(p => p.$id === r.$id)), 'pagination_failed')
        rows.push(...result.rows.map(rowData))
        if (result.rows.length < 100) return rows
        if (rows.length >= 5000) throw new Error('bounded_scan_limit')
      }
    },
    async createRow(table, id, payload) {
      exact(table, id); payloadGuard(payload); await preflight()
      // List by exact ID rather than treating arbitrary CLI failures as absence.
      const existing = await call(['tablesdb', 'list-rows', ...rowArgs(table), '--queries', equal('$id', id), '--limit', '1'])
      if (!Array.isArray(existing.rows)) throw new Error('fixture_absence_unverified')
      if (existing.rows.length) throw new Error('fixture_already_exists')
      try {
        await call(['tablesdb', 'create-row', ...rowArgs(table, id), '--data', JSON.stringify(payload), '--permissions', '[]'])
        created.add(`${table}/${id}`)
      } catch (cause) {
        // A transport timeout may follow a successful create. Adopt only an exact
        // payload/private-permissions readback; never assume an uncertain write failed.
        try { verify(await getRow(table, id), id, payload); created.add(`${table}/${id}`) } catch { /* do not adopt another row */ }
        throw cause
      }
      return verify(await getRow(table, id), id, payload)
    },
    async updateRow(table, id, payload) {
      exact(table, id); payloadGuard(payload)
      if (!created.has(`${table}/${id}`)) throw new Error('created_this_run_required')
      await preflight()
      await call(['tablesdb', 'update-row', ...rowArgs(table, id), '--data', JSON.stringify(payload), '--permissions', '[]'])
      return verify(await getRow(table, id), id, payload)
    },
    async deleteCreatedRow(table, id) {
      exact(table, id)
      if (!created.has(`${table}/${id}`)) return false
      await preflight()
      await call(['tablesdb', 'delete-row', ...rowArgs(table, id)])
      const result = await call(['tablesdb', 'list-rows', ...rowArgs(table), '--queries', equal('$id', id), '--limit', '1'])
      assert.deepEqual(result.rows, [], 'fixture_deletion_readback_failed')
      created.delete(`${table}/${id}`)
      return true
    },
    async deploymentMetadata(id) {
      if (!idPattern.test(id)) throw new Error('invalid_deployment_id')
      await preflight()
      return call(['functions', 'get-deployment', '--function-id', PIN.function, '--deployment-id', id])
    },
    async createDuplicateDeployment(sourceId) {
      guardExecution()
      if (!idPattern.test(sourceId)) throw new Error('invalid_deployment_id')
      await preflight()
      const fn = await this.functionMetadata()
      assert.equal(fn.$id, PIN.function, 'function_target_mismatch')
      assert.equal(fn.enabled, false, 'function_must_be_disabled_for_redeployment')
      assert.equal(fn.deploymentId, sourceId, 'duplicate_source_must_be_selected')
      const source = await this.deploymentMetadata(sourceId)
      assert.equal(source.$id, sourceId, 'deployment_target_mismatch')
      assert.equal(source.status, 'ready', 'deployment_not_ready')
      const created = await call(['functions', 'create-duplicate-deployment', '--function-id', PIN.function, '--deployment-id', sourceId])
      assert.ok(created && idPattern.test(created.$id) && created.$id !== sourceId, 'duplicate_deployment_id_required')
      return created
    },
    async selectDeployment(id) {
      guardExecution()
      if (!idPattern.test(id)) throw new Error('invalid_deployment_id')
      await preflight()
      const before = await this.functionMetadata()
      assert.equal(before.$id, PIN.function, 'function_target_mismatch')
      assert.equal(before.enabled, false, 'function_must_be_disabled_for_redeployment')
      const deployment = await this.deploymentMetadata(id)
      assert.equal(deployment.$id, id, 'deployment_target_mismatch')
      assert.equal(deployment.status, 'ready', 'deployment_not_ready')
      await call(['functions', 'update-function-deployment', '--function-id', PIN.function, '--deployment-id', id])
      const after = await this.functionMetadata()
      assert.equal(after.$id, PIN.function, 'function_target_mismatch')
      assert.equal(after.enabled, false, 'function_must_remain_disabled')
      assert.equal(after.deploymentId, id, 'deployment_selection_failed')
      assert.equal(after.live, true, 'function_configuration_not_deployed')
      return after
    },
    async configurationVariables() {
      await preflight()
      const result = await call(['functions', 'list-variables', '--function-id', PIN.function, '--limit', '100'])
      assert.ok(Array.isArray(result.variables) && result.total <= 100, 'variable_metadata_incomplete')
      return result.variables.filter(v => ['DIALECTICMD_DATABASE_ID', 'DIALECTICMD_OPERATIONS_FACILITY_ID'].includes(v.key))
    },
    async setFunctionActive(active) {
      guardExecution(); assert.equal(typeof active, 'boolean', 'invalid_function_activation')
      const before = await this.functionMetadata()
      assert.equal(before.$id, PIN.function, 'function_target_mismatch')
      if (active) {
        assertApprovedFunction(before)
        assert.equal(before.enabled, false, 'function_must_be_disabled_for_activation')
        assert.equal(before.interval, 0, 'function_interval_mismatch_before_activation')
        assert.equal(before.live, true, 'function_configuration_not_deployed')
      }
      // Shutdown does not depend on potentially drifted policy metadata. Always
      // command the exact Function into its disabled, zero-interval state first.
      const args = ['functions', 'update', '--function-id', PIN.function, '--name', before.name,
        `--enabled=${active}`, '--interval', active ? '60' : '0', '--logging=false', '--execute', 'users',
        '--timeout', '120', ...expectedScopes.flatMap(scope => ['--scopes', scope])]
      await call(args)
      const after = await this.functionMetadata()
      assert.equal(after.$id, PIN.function, 'function_target_mismatch')
      assert.equal(after.enabled, active, 'function_activation_readback_failed')
      assert.equal(after.interval, active ? 60 : 0, 'function_interval_readback_failed')
      assert.equal(after.logging, false, 'function_logging_must_remain_disabled')
      assertApprovedFunction(after)
      if (active) assert.equal(after.live, true, 'function_configuration_not_deployed')
      return after
    },
    async scheduleTick(scheduledAt) {
      guardExecution(); await preflight()
      const timestamp = Date.parse(scheduledAt)
      if (!Number.isFinite(timestamp) || timestamp <= Date.now() || timestamp % 60000 !== 0 || timestamp - Date.now() > 180000) throw new Error('next_minute_schedule_required')
      const execution = await call(['functions', 'create-execution', '--function-id', PIN.function, '--async', '--scheduled-at', scheduledAt, '--path', '/', '--method', 'POST', '--body', '{}'])
      assert.ok(idPattern.test(execution.$id), 'execution_id_required')
      executions.add(execution.$id)
      // Read exact target immediately; completion is separately polled and asserted.
      await this.getExecution(execution.$id)
      return execution.$id
    },
    async getExecution(id) {
      if (!executions.has(id)) throw new Error('owned_execution_required')
      await preflight()
      const execution = await call(['functions', 'get-execution', '--function-id', PIN.function, '--execution-id', id])
      assert.equal(execution.$id, id, 'execution_readback_id_mismatch')
      return execution
    },
    async gates() {
      await preflight()
      const result = await call(['functions', 'list-variables', '--function-id', PIN.function, '--limit', '100'])
      assert.ok(Array.isArray(result.variables) && result.total <= 100, 'gate_metadata_incomplete')
      return gateKeys.map(key => {
        const matches = result.variables.filter(v => v.key === key)
        assert.equal(matches.length, 1, 'gate_variable_required')
        assert.ok(matches[0].secret === false || matches[0].secret === '[hidden]', 'readable_gate_required')
        assert.equal(typeof matches[0].value, 'string', 'readable_gate_required')
        return matches[0]
      })
    },
    async setGate(key, value) {
      guardExecution()
      if (!gateKeys.includes(key)) throw new Error('gate_key_not_allowed')
      if (key === gateKeys[0] && !['true', 'false'].includes(value)) throw new Error('invalid_gate_value')
      if (key === gateKeys[1]) {
        const ids = JSON.parse(value)
        if (!Array.isArray(ids) || ids.some(id => !owned.has(`encounters/${id}`)) || new Set(ids).size !== ids.length) throw new Error('exact_encounter_allowlist_required')
      }
      const before = (await this.gates()).find(v => v.key === key)
      await call(['functions', 'update-variable', '--function-id', PIN.function, '--variable-id', before.$id, '--key', key, '--value', value, '--secret=false'])
      const after = (await this.gates()).find(v => v.key === key)
      assert.equal(after.$id, before.$id, 'gate_target_changed'); assert.equal(after.value, value, 'gate_readback_failed')
    },
  }
}
