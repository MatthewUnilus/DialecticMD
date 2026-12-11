// Approved development resources only. No fixture writes or activation.
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const project = '6b12ecac002e36749ae7', database = 'dialecticmd', functionId = 'dialecticmd-operations'
export function assertTarget(config) {
  if (config.projectId !== project) throw new Error('development project mismatch')
}
export function assertFunctionSafe(fn) {
  const expectedScopes = ['rows.read','rows.write','tables.read','teams.read'].sort()
  if (fn.$id !== functionId || fn.enabled !== false || fn.interval !== 0 || (fn.schedule || '') !== ''
    || fn.logging !== false || fn.runtime !== 'node-22' || fn.entrypoint !== 'src/main.js'
    || fn.timeout !== 120 || fn.commands !== 'npm install --omit=dev'
    || !Array.isArray(fn.events) || fn.events.length !== 0
    || !Array.isArray(fn.execute) || fn.execute.slice().sort().join(',') !== 'users'
    || !Array.isArray(fn.scopes) || fn.scopes.slice().sort().join(',') !== expectedScopes.join(',')) {
    throw new Error('Function safety verification failed')
  }
  return true
}
export function assertDeploymentState(fn, deployment) {
  if (!fn.deploymentId) {
    if (deployment) throw new Error('deployment verification failed')
    return 'not_deployed'
  }
  if (!deployment || deployment.$id !== fn.deploymentId || deployment.status !== 'ready'
    || deployment.entrypoint !== 'src/main.js' || fn.live !== true) {
    throw new Error('deployment verification failed')
  }
  return 'ready'
}
export const dependencyIndexes = ['tasks','followups','care_assignments','lab_results','orders','alerts'].map(table => ({ table, key:'operations_fixture_scope', type:'key', columns:['facility_id','encounter_id'] }))
export function tableArgs(table) {
  return ['tablesdb','create-table','--database-id',database,'--table-id',table.id,'--name',table.id,
    '--row-security=true','--enabled=true',
    ...table.columns.flatMap(c => ['--columns',JSON.stringify(c)]),
    ...table.indexes.flatMap(i => ['--indexes',JSON.stringify({key:i.key,type:i.type,attributes:i.columns})])]
}
function cli(args) {
  const p = spawnSync('appwrite', [...args,'--raw','--force'], {cwd:root,encoding:'utf8',timeout:120000})
  if (p.status !== 0) throw new Error(`Appwrite ${args[0]} ${args[1]} failed; no payload logged`)
  try { return JSON.parse(p.stdout) } catch { throw new Error('Appwrite invalid JSON') }
}
async function readyTable(id, expected) {
  for (let n=0;n<30;n++) {
    const t=cli(['tablesdb','get-table','--database-id',database,'--table-id',id])
    if (t.$permissions?.length || !t.rowSecurity || !t.enabled) throw new Error(`private table verification failed: ${id}`)
    if (t.columns.some(c=>['failed','stuck'].includes(c.status)) || t.indexes.some(i=>i.status==='failed')) throw new Error(`schema failed: ${id}`)
    if (t.columns.every(c=>c.status==='available') && t.indexes.every(i=>i.status==='available')) {
      if (expected && expected.columns.some(c=>!t.columns.some(x=>x.key===c.key && x.type===c.type && x.required===c.required))) throw new Error(`schema mismatch: ${id}`)
      return t
    }
    await new Promise(r=>setTimeout(r,2000))
  }
  throw new Error(`schema readiness timeout: ${id}`)
}
export async function main() {
  assertTarget(JSON.parse(readFileSync(resolve(root,'appwrite.config.json'),'utf8')))
  const p=cli(['project','get','--project-id',project])
  if(p.$id!==project || p.region!=='fra' || p.name!=='DialecticMD') throw new Error('authenticated project mismatch')
  const manifest=JSON.parse(readFileSync(resolve(root,'functions/operations/schema.json'),'utf8'))
  const tables=cli(['tablesdb','list-tables','--database-id',database,'--limit','100']).tables
  const funcs=cli(['functions','list','--limit','100']).functions
  console.log('Verified approved development project and current resources')
  if (!process.argv.includes('--execute-development')) { console.log('Read-only preflight; no resources changed');return }
  for(const table of manifest.tables) {
    if(!tables.some(t=>t.$id===table.id)) cli(tableArgs(table))
    const t=await readyTable(table.id,table)
    for(const expected of table.indexes) {
      const actual=t.indexes.find(i=>i.key===expected.key)
      if(!actual || actual.type!==expected.type || actual.columns?.join(',')!==expected.columns.join(',')) throw new Error(`index mismatch: ${table.id}.${expected.key}`)
    }
    console.log(`Verified private ${table.id}: ${t.columns.length} columns, ${t.indexes.length} indexes available`)
  }
  for(const i of dependencyIndexes) {
    const t=cli(['tablesdb','get-table','--database-id',database,'--table-id',i.table])
    if(!t.indexes.some(x=>x.type==='key' && x.columns?.slice(0,2).join(',')===i.columns.join(','))) {
      cli(['tablesdb','create-index','--database-id',database,'--table-id',i.table,'--key',i.key,'--type',i.type,...i.columns.flatMap(c=>['--columns',c])])
    }
    const fresh=await readyTable(i.table)
    if(!fresh.indexes.some(x=>x.type==='key'&&x.columns?.slice(0,2).join(',')===i.columns.join(',')&&x.status==='available')) throw new Error(`dependency index unavailable: ${i.table}`)
  }
  if (!funcs.some(f=>f.$id===functionId)) {
    cli(['functions','create','--function-id',functionId,'--name','DialecticMD synthetic operations (NOT CLINICAL)',
      '--runtime','node-22','--execute','users','--enabled=false','--logging=false','--interval','0','--timeout','120',
      '--entrypoint','src/main.js','--commands','npm install --omit=dev','--deployment-retention','0',
      ...['tables.read','rows.read','rows.write','teams.read'].flatMap(s=>['--scopes',s])])
  }
  const f=cli(['functions','get','--function-id',functionId])
  assertFunctionSafe(f)
  const priorDeployment=f.deploymentId ? cli(['functions','get-deployment','--function-id',functionId,'--deployment-id',f.deploymentId]) : null
  assertDeploymentState(f,priorDeployment)
  const variables = {DIALECTICMD_DATABASE_ID:database,DIALECTICMD_OPERATIONS_FACILITY_ID:'dev-facility',DIALECTICMD_OPERATIONS_SYNTHETIC_ENABLED:'false',DIALECTICMD_OPERATIONS_SYNTHETIC_ENCOUNTERS:'[]'}
  for(const [index,[key,value]] of Object.entries(variables).entries()) {
    const existing=f.vars?.find(v=>v.key===key)
    if(existing) {
      const v=cli(['functions','get-variable','--function-id',functionId,'--variable-id',existing.$id])
      if(v.value!==value) throw new Error(`existing variable differs from safe default: ${key}`)
    } else {
      const v=cli(['functions','create-variable','--function-id',functionId,'--variable-id',`op22_${index}`,'--key',key,'--value',value,'--secret=false'])
      const read=cli(['functions','get-variable','--function-id',functionId,'--variable-id',v.$id])
      if(read.value!==value) throw new Error(`variable verification failed: ${key}`)
    }
  }
  const verified=cli(['functions','get','--function-id',functionId])
  assertFunctionSafe(verified)
  const selected=verified.deploymentId ? cli(['functions','get-deployment','--function-id',functionId,'--deployment-id',verified.deploymentId]) : null
  const deploymentState=assertDeploymentState(verified,selected)
  console.log(`Verified scoped Node22 Function: disabled, unscheduled, synthetic gate false, empty allowlist; deployment ${deploymentState}`)
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) main().catch(e=>{console.error(e.message);process.exitCode=1})
