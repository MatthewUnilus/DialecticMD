import test from 'node:test'
import assert from 'node:assert/strict'
import handler from '../src/main.js'
import { hash, ruleKey, kinds } from '../src/alerts.js'

const facility = 'facility-test', old = '2020-01-01T00:00:00.000Z'
const row = ($id, data) => ({ $id, $createdAt: old, ...data })
const base = { facility_id: facility }
const rule = (kind, department = '', version = 1, enabled = true) => row(`r_${hash(`${kind}:${department}:${version}`)}`, {
  ...base, department_id: department || null, scope_key: ruleKey(facility, department, kind), kind,
  version, enabled, threshold_minutes: 5, validation_status: 'synthetic_unvalidated', updated_by: 'admin', updated_at: old,
})
function stub() {
  const tables = {
    facilities: [row(facility,{active:true})], departments: [
      row('triage',{...base,active:true,claim_role:'triage_nurse',team_id:'triage-team',name:'Triage'}),
      row('doctor',{...base,active:true,claim_role:'doctor',team_id:'doctor-team',name:'Doctor'}),
      row('lab',{...base,active:true,claim_role:'lab_staff',team_id:'lab-team',name:'Lab'}),
      row('reception',{...base,active:true,claim_role:'reception',team_id:'reception-team',name:'Reception'}),
    ],
    staff_profiles:['nurse','doc','doc2','lab','head','reception','inactive','unconfirmed'].map(id=>row(`p_${id}`,{...base,user_id:id,active:id!=='inactive',provisioning_state:'active'})),
    alert_rules:kinds.map(k=>rule(k)),alerts:[],audit_events:[],command_receipts:[],outbox_jobs:[],
    encounters:[row('triage-e',{...base,status:'awaiting_triage',arrival_at:old}),row('consult-e',{...base,status:'awaiting_consultation',arrival_at:old}),
      row('discharged-e',{...base,status:'discharged',arrival_at:old,treating_doctor_user_id:'doc'}),row('foreign-e',{facility_id:'other',status:'awaiting_consultation',arrival_at:old})],
    tasks:[row('triage-t',{...base,encounter_id:'triage-e',kind:'triage',status:'awaiting',department_id:'triage'}),
      row('lab-t',{...base,encounter_id:'discharged-e',kind:'lab',status:'queued',department_id:'lab',source_type:'order',source_id:'order-1'}),
      row('review-t',{...base,encounter_id:'discharged-e',kind:'result_review',status:'queued',department_id:'doctor',source_type:'lab_result',source_id:'result-1'})],
    followups:[row('follow-1',{...base,encounter_id:'discharged-e',status:'requested',created_at:old})],
    care_assignments:[row('assignment-1',{...base,encounter_id:'discharged-e',role:'doctor',scope:'encounter',department_id:'doctor',user_id:'doc',ended_at:null})],
    lab_results:[row('result-1',{...base,encounter_id:'discharged-e',status:'final',verified_at:old,task_id:'lab-t',order_id:'order-1',result_text:'MUST NEVER LEAK'})],
    orders:[row('order-1',{...base,encounter_id:'discharged-e',type:'lab',request_text:'MUST NEVER LEAK'})],
    result_acknowledgements:[],
  }
  const memberships = { 'central-admin':{admin:['central_admin']},'triage-team':{nurse:['triage_nurse'],inactive:['triage_nurse'],unconfirmed:['triage_nurse']},
    'doctor-team':{doc:['doctor'],doc2:['doctor']},'lab-team':{lab:['lab_staff'],head:['department_head']},'reception-team':{reception:['reception']} }
  const transactions = new Map(); let txSequence=0
  const faults={ audit:false, outbox:false }
  const ok = payload => new Response(JSON.stringify(payload),{status:200})
  const fail = status => new Response('{}',{status})
  function apply(target, op) {
    const list=target[op.table] ||= []
    if(op.method==='POST') {
      if(list.some(x=>x.$id===op.id)) throw new Error('conflict')
      if(op.table==='alerts'&&op.data.active_dedupe_key&&list.some(x=>x.active_dedupe_key===op.data.active_dedupe_key)) throw new Error('conflict')
      if(op.table==='outbox_jobs'&&list.some(x=>x.dedupe_key===op.data.dedupe_key)) throw new Error('conflict')
      list.push(row(op.id,op.data))
    } else { const r=list.find(x=>x.$id===op.id); if(!r)throw new Error('missing');Object.assign(r,op.data) }
  }
  async function fetch(input,init={}) {
    const url=new URL(input), path=url.pathname, method=init.method||'GET', body=JSON.parse(init.body||'{}')
    const headers=new Headers(init.headers)
    if(path==='/v1/account')return ok({$id:headers.get('X-Appwrite-JWT'),status:headers.get('X-Appwrite-JWT')!=='disabled-account'})
    const team=path.match(/^\/v1\/teams\/([^/]+)\/memberships$/)
    if(team)return ok({memberships:Object.entries(memberships[team[1]]||{}).map(([userId,roles])=>({userId,roles,confirm:userId!=='unconfirmed'}))})
    if(path==='/v1/tablesdb/transactions'&&method==='POST'){const id=`tx_${++txSequence}`;transactions.set(id,[]);return ok({$id:id})}
    const txPath=path.match(/^\/v1\/tablesdb\/transactions\/([^/]+)$/)
    if(txPath){const ops=transactions.get(txPath[1])||[];if(body.commit){const copy=structuredClone(tables);try{for(const op of ops)apply(copy,op)}catch{return fail(409)};for(const key of Object.keys(copy))tables[key]=copy[key]}transactions.delete(txPath[1]);return ok({})}
    const match=path.match(/^\/v1\/tablesdb\/db\/tables\/([^/]+)\/rows(?:\/([^/]+))?$/)
    if(!match)return fail(404)
    const [,table,id]=match;const list=tables[table]||[]
    if(method==='GET'&&id){const found=list.find(x=>x.$id===id);return found?ok(found):fail(404)}
    if(method==='GET'){
      let result=[...list];for(const q of url.searchParams.getAll('queries[]').map(JSON.parse)){
        if(q.method==='equal')result=result.filter(x=>q.values.includes(x[q.attribute]))
        if(q.method==='cursorAfter')result=result.slice(result.findIndex(x=>x.$id===q.values[0])+1)
        if(q.method==='limit')result=result.slice(0,q.values[0])
      }return ok({rows:result})
    }
    if(table==='audit_events'&&faults.audit)return fail(500)
    if(table==='outbox_jobs'&&faults.outbox)return fail(500)
    const op={method,table,id:id||body.rowId,data:body.data},tx=body.transactionId||url.searchParams.get('transactionId')
    if(tx){transactions.get(tx).push(op);return ok(row(op.id,op.data))}
    try{apply(tables,op);return ok(row(op.id,op.data))}catch{return fail(409)}
  }
  return {tables,fetch,memberships,faults}
}
function setup(){
  process.env.APPWRITE_FUNCTION_API_ENDPOINT='https://appwrite.test/v1';process.env.APPWRITE_FUNCTION_PROJECT_ID='project';process.env.DIALECTICMD_DATABASE_ID='db';process.env.DIALECTICMD_OPERATIONS_FACILITY_ID=facility
  const s=stub();globalThis.fetch=s.fetch;return s
}
async function call(path, actor='', method='GET', body={}, trigger='http', extra={}) {
  const {query,...extraHeaders}=extra
  return handler({req:{path,method,bodyJson:body,query,headers:{'x-appwrite-key':'synthetic-key','x-appwrite-trigger':trigger,...(actor?{'x-appwrite-user-jwt':actor,'x-appwrite-user-id':actor}:{}),...extraHeaders}},res:{json:(body,status)=>({body,status})},error:()=>{}})
}
const tick=()=>call('/','','POST',{},'schedule')

test('trusted scheduler only; retries and concurrent ticks dedupe one active alert per condition',async()=>{
  const s=setup()
  assert.equal((await call('/worker/tick','doc','POST',{},'schedule')).status,403)
  assert.equal((await call('/worker/tick','','POST',{},'http')).status,403)
  assert.equal((await call('/','','POST',{},'schedule',{'x-appwrite-user-id':'doc'})).status,403)
  const races=await Promise.all([tick(),tick()]);assert.ok(races.every(r=>r.status===200))
  assert.equal(s.tables.alerts.length,6);assert.equal(new Set(s.tables.alerts.map(a=>a.active_dedupe_key)).size,6)
  assert.equal(s.tables.audit_events.filter(a=>a.action==='operational_alert_opened').length,6)
  assert.equal(s.tables.outbox_jobs.length,6)
  assert.equal(new Set(s.tables.outbox_jobs.map(j=>j.dedupe_key)).size,6)
  for (const job of s.tables.outbox_jobs) {
    assert.equal(job.kind,'operational_alert_in_app');assert.equal(job.status,'completed')
    assert.equal(job.attempts,1);assert.equal(job.next_attempt_at,null);assert.equal(job.source_type,'alert')
    assert.ok(s.tables.alerts.some(a=>a.$id===job.source_id&&a.generation===job.source_version&&a.recipient_scope===job.recipient_scope))
    assert.ok(!JSON.stringify(job).includes('MUST NEVER LEAK'))
  }
  assert.equal((await tick()).body.opened,0)
  assert.equal(s.tables.outbox_jobs.length,6)
})

test('recipient membership and facility scope; opened result is not review; discharged work persists',async()=>{
  const s=setup();await tick()
  const doc=await call('/alerts','doc');assert.equal(doc.status,200)
  assert.deepEqual(doc.body.alerts.map(a=>a.kind).sort(),['result_review_pending','unopened_result','waiting_consultation'])
  assert.ok(!JSON.stringify(doc.body).includes('MUST NEVER LEAK'))
  assert.deepEqual((await call('/alerts','doc2')).body.alerts.map(a=>a.kind),['waiting_consultation'])
  assert.deepEqual((await call('/alerts','lab')).body.alerts.map(a=>a.kind),['unclaimed_work'])
  assert.deepEqual((await call('/alerts','reception')).body.alerts.map(a=>a.kind),['followup_pending'])
  for(const user of ['admin','head','inactive','unconfirmed','disabled-account','stranger'])assert.equal((await call('/alerts',user)).status,403)
  assert.ok(!(await call('/alerts','doc')).body.alerts.some(a=>a.encounterId==='foreign-e'))
  s.tables.result_acknowledgements.push(row(`ack_${hash('result-1:doc')}`,{result_version_id:'result-1',encounter_id:'discharged-e',doctor_user_id:'doc',opened_at:old}))
  assert.deepEqual((await call('/alerts','doc')).body.alerts.map(a=>a.kind).sort(),['result_review_pending','waiting_consultation'])
  await tick();assert.equal(s.tables.alerts.find(a=>a.kind==='unopened_result').status,'resolved')
  assert.equal(s.tables.alerts.find(a=>a.kind==='result_review_pending').status,'active')
  s.tables.tasks.find(t=>t.$id==='review-t').status='completed';await tick()
  assert.equal(s.tables.alerts.find(a=>a.kind==='result_review_pending').status,'resolved')
  s.memberships['doctor-team'].doc=[];assert.equal((await call('/alerts','doc')).status,403)
})

test('rule revisions are authorized, idempotent and conflicting concurrent saves have one winner',async()=>{
  const s=setup()
  const body={kind:'unclaimed_work',departmentId:'lab',thresholdMinutes:30,enabled:false,baseVersion:0,validationStatus:'synthetic_unvalidated',requestId:'r1'}
  assert.equal((await call('/alert-rules','head')).status,200)
  assert.equal((await call('/alert-rules','head','POST',body)).status,403)
  assert.equal((await call('/alert-rules','doc','POST',body)).status,403)
  assert.equal((await call('/alert-rules','admin','POST',{...body,validationStatus:'validated'})).status,400)
  const results=await Promise.all([call('/alert-rules','admin','POST',body),call('/alert-rules','admin','POST',{...body,requestId:'r2'})])
  assert.deepEqual(results.map(r=>r.status).sort(),[201,409])
  const winner=results[0].status===201?body:{...body,requestId:'r2'}
  assert.equal((await call('/alert-rules','admin','POST',winner)).status,200)
  assert.equal((await call('/alert-rules','admin','POST',{...winner,thresholdMinutes:31})).status,409)
  assert.equal(s.tables.alert_rules.filter(r=>r.department_id==='lab').length,1)
  await tick();assert.ok(!s.tables.alerts.some(a=>a.kind==='unclaimed_work'))
})

test('failed audit rolls back creation; completion resolves and renewed condition opens a new generation',async()=>{
  const s=setup();s.faults.audit=true;assert.equal((await tick()).status,503);assert.equal(s.tables.alerts.length,0);assert.equal(s.tables.outbox_jobs.length,0)
  s.faults.audit=false;s.faults.outbox=true;assert.equal((await tick()).status,503);assert.equal(s.tables.alerts.length,0);assert.equal(s.tables.audit_events.length,0);assert.equal(s.tables.outbox_jobs.length,0)
  s.faults.outbox=false;await tick()
  const task=s.tables.tasks.find(t=>t.$id==='lab-t');task.status='claimed';await tick()
  assert.equal(s.tables.alerts.find(a=>a.kind==='unclaimed_work').status,'resolved')
  s.tables.tasks.find(t=>t.$id==='lab-t').status='queued';await tick()
  const history=s.tables.alerts.filter(a=>a.kind==='unclaimed_work');assert.equal(history.length,2)
  assert.deepEqual(history.map(a=>[a.generation,a.status]),[[1,'resolved'],[2,'active']])
  assert.equal(s.tables.outbox_jobs.length,7)
  assert.deepEqual(s.tables.outbox_jobs.filter(j=>history.some(a=>a.$id===j.source_id)).map(j=>j.source_version),[1,2])
})

test('hosted req.query pagination works and ambiguous input fails closed',async()=>{
  const s=setup();await tick()
  const second=await call('/alerts','doc','GET',{},'http',{query:{page:'2'}})
  assert.equal(second.status,200);assert.equal(second.body.page,2);assert.deepEqual(second.body.alerts,[])
  assert.equal((await call('/alerts?page=1','doc','GET',{},'http',{query:{page:'2'}})).status,400)
  assert.equal((await call('/alerts?page=1&page=2','doc')).status,400)
  assert.equal((await call('/alerts','doc','GET',{},'http',{query:{page:['1','2']}})).status,400)
})

test('mislinked final result is never routed and reassignment hides the former recipient immediately',async()=>{
  const s=setup();await tick()
  const encounter=s.tables.encounters.find(e=>e.$id==='discharged-e')
  encounter.treating_doctor_user_id='doc2'
  s.tables.care_assignments[0].user_id='doc2'
  assert.deepEqual((await call('/alerts','doc')).body.alerts.map(a=>a.kind),['waiting_consultation'])
  await tick()
  assert.deepEqual((await call('/alerts','doc2')).body.alerts.map(a=>a.kind).sort(),['result_review_pending','unopened_result','waiting_consultation'])
  s.tables.orders[0].encounter_id='foreign-e'
  assert.deepEqual((await call('/alerts','doc2')).body.alerts.map(a=>a.kind),['waiting_consultation'])
  await tick();assert.ok(s.tables.alerts.filter(a=>a.kind==='unopened_result'||a.kind==='result_review_pending').every(a=>a.status==='resolved'))
})
