import test from 'node:test'
import assert from 'node:assert/strict'
import { tableArgs, dependencyIndexes, assertTarget, assertFunctionSafe, assertDeploymentState } from '../scripts/provision-operations.mjs'

test('provisioning pins the approved development project', () => {
  assert.throws(() => assertTarget({ projectId: 'other' }), /project/)
  assert.doesNotThrow(() => assertTarget({ projectId: '6b12ecac002e36749ae7' }))
})
test('existing Function configuration is fully verified before provisioning reports success', () => {
  const fn = { $id:'dialecticmd-operations',enabled:false,interval:0,schedule:'',events:[],logging:false,runtime:'node-22',entrypoint:'src/main.js',timeout:120,commands:'npm install --omit=dev',execute:['users'],scopes:['rows.read','rows.write','tables.read','teams.read'] }
  assert.doesNotThrow(() => assertFunctionSafe(fn))
  for (const bad of [
    {...fn,runtime:'python-3.12'}, {...fn,entrypoint:'other.js'}, {...fn,logging:true},
    {...fn,events:['database.*']}, {...fn,enabled:true}, {...fn,interval:60},
    {...fn,execute:['users','any']}, {...fn,scopes:['rows.read']},
  ]) assert.throws(() => assertFunctionSafe(bad))
})

test('selected Function deployment is verified ready and uses the expected entrypoint', () => {
  const noDeployment = { $id:'dialecticmd-operations', deploymentId:'' }
  assert.equal(assertDeploymentState(noDeployment, null), 'not_deployed')
  const fn = {...noDeployment,deploymentId:'dep-1',live:true}
  assert.equal(assertDeploymentState(fn, {$id:'dep-1',status:'ready',entrypoint:'src/main.js'}), 'ready')
  assert.throws(() => assertDeploymentState({...fn,live:false}, {$id:'dep-1',status:'ready',entrypoint:'src/main.js'}), /deployment/)
  assert.throws(() => assertDeploymentState(fn, {$id:'dep-1',status:'building',entrypoint:'src/main.js'}), /deployment/)
  assert.throws(() => assertDeploymentState(fn, {$id:'dep-2',status:'ready',entrypoint:'src/main.js'}), /deployment/)
  assert.throws(() => assertDeploymentState(fn, {$id:'dep-1',status:'ready',entrypoint:'other.js'}), /deployment/)
})

test('table payload explicitly enables private row security with typed columns and indexes', () => {
  const args = tableArgs({ id:'alerts', columns:[{key:'generation',type:'integer',min:1,required:true}], indexes:[{key:'generation_unique',type:'unique',columns:['dedupe_key','generation']}] })
  assert.ok(args.includes('--row-security=true'))
  assert.ok(args.includes('--enabled=true'))
  assert.ok(!args.includes('--permissions'))
  const index = JSON.parse(args[args.indexOf('--indexes') + 1])
  assert.deepEqual(index.attributes, ['dedupe_key','generation'])
  assert.equal(index.type, 'unique')
  assert.equal(JSON.parse(args[args.indexOf('--columns') + 1]).min, 1)
})
test('exact encounter scope scans have facility-first indexes on every dependency', () => {
  assert.deepEqual(dependencyIndexes.map(x=>x.table).sort(), ['alerts','care_assignments','followups','lab_results','orders','tasks'])
  assert.ok(dependencyIndexes.every(x=>x.columns.join(',') === 'facility_id,encounter_id'))
})
