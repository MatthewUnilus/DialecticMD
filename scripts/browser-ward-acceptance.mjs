// Isolated browser acceptance for the single authorized synthetic run. No screenshots.
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'

const run = 'ward572ccf8948a7'
const label = (suffix) => `SYNTHETIC S14 S15 ${run} ${suffix}`
const hash = (value) => createHash('sha256').update(value).digest('hex').slice(0, 24)
const inpatient = (suffix) => `enc_${hash(`${run}-e${suffix}:inpatient-admission`)}`
const task = (suffix) => `tsk_${hash(`${inpatient(suffix)}:admission`)}`
const creds = JSON.parse(readFileSync('test-credentials.local', 'utf8').replace(/^\uFEFF/, ''))
const cache = join(process.env.LOCALAPPDATA, 'npm-cache', '_npx')
const candidates = readdirSync(cache).map((id) => join(cache, id, 'node_modules', 'playwright-core', 'package.json')).filter(existsSync)
const { chromium } = createRequire(import.meta.url)(join(candidates[0], '..'))
const executablePath = join(process.env.LOCALAPPDATA, 'ms-playwright', 'chromium-1255', 'chrome-win64', 'chrome.exe')
const base = process.env.WARD_APP_URL || 'http://localhost:5174'
let server, browser, passed = 0, failed = 0, blocked = 0
const contexts = []
const report = (name, status) => { console.log(`${status} ${name}`); if (status === 'PASS') passed++; else if (status === 'FAIL') failed++; else blocked++ }
const visible = async (locator) => { await locator.waitFor({state:'visible', timeout:20000}); return true }
async function verify(name, fn) { try { const result = await fn(); report(name, result === false ? 'FAIL' : 'PASS'); return result !== false } catch { report(name, 'FAIL'); return false } }
async function login(id) {
  const credential = creds.find((entry) => entry.userId === id)
  if (!credential?.email || !credential.password) throw new Error('fixture credential missing')
  const context = await browser.newContext({viewport:{width:1440,height:900}})
  contexts.push(context)
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  await page.goto(base)
  await page.locator('input[type=email]').fill(credential.email)
  await page.locator('input[type=password]').fill(credential.password)
  await page.locator('form button[type=submit]').click()
  await visible(page.getByText('Sign out', {exact:true}).first())
  return page
}
async function navigate(page, text, heading) {
  if (!await page.getByRole('heading', {name:heading, exact:true}).count()) await page.getByText(text,{exact:true}).first().click()
  await visible(page.getByRole('heading',{name:heading,exact:true}))
}
const ownRow = (page, suffix) => page.getByRole('row').filter({hasText:label(suffix)})
async function wardOpen(page, suffix) {
  await navigate(page, 'Ward admissions', 'Ward admissions')
  const row = ownRow(page, suffix)
  await visible(row)
  await row.getByRole('button',{name:/^(Claim and open|Open)$/}).click()
  await visible(page.getByRole('heading',{name:'Claimed inpatient admission',exact:true}))
  await visible(page.getByText(`Linked outpatient encounter: ${run}-e${suffix}`, {exact:true}))
}
async function doctorOpen(page, suffix) {
  await navigate(page,'Consultation','Consultation queue')
  const row = ownRow(page,suffix).filter({has:page.getByRole('button',{name:'Open',exact:true})})
  await visible(row)
  await row.getByRole('button',{name:'Open',exact:true}).click()
  await visible(page.getByRole('heading',{name:'Outpatient episode · read only',exact:true}))
  await page.getByRole('button',{name:'Open inpatient encounter',exact:true}).click()
  await visible(page.getByRole('heading',{name:"Doctor's observation plan",exact:true}))
  await visible(page.getByText(`Linked outpatient encounter: ${run}-e${suffix}`,{exact:true}))
}

// Use existing authenticated REST workflow for narrowly scoped cleanup, not direct DB mutations.
const config = Object.fromEntries(readFileSync('.env.local','utf8').split(/\r?\n/).filter(l=>/^VITE_APPWRITE_[A-Z_]+=/.test(l)).map(l=>{const i=l.indexOf('=');return [l.slice(0,i),l.slice(i+1).trim().replace(/^['"]|['"]$/g,'')]}))
const endpoint = config.VITE_APPWRITE_ENDPOINT?.replace(/\/$/,'')
const project = '6b12ecac002e36749ae7'
const functionId = config.VITE_APPWRITE_INTAKE_FUNCTION_ID
const apiSessions = []
async function apiLogin(id) {
  if (config.VITE_APPWRITE_PROJECT_ID !== project || !endpoint?.startsWith('https://fra.cloud.appwrite.io/v1')) throw new Error('wrong dev project')
  const entry = creds.find(x=>x.userId===id)
  const headers = {'X-Appwrite-Project':project,'Content-Type':'application/json'}
  const r = await fetch(`${endpoint}/account/sessions/email`,{method:'POST',headers,body:JSON.stringify({email:entry.email,password:entry.password})})
  if (!r.ok) throw new Error('login failed')
  const fallback=r.headers.get('x-fallback-cookies'), cookies=r.headers.getSetCookie().map(x=>x.split(';')[0]).join('; ')
  const auth={...headers,...(fallback?{'X-Fallback-Cookies':fallback}:{}),...(cookies?{Cookie:cookies}:{})}
  const account=await fetch(`${endpoint}/account`,{headers:auth})
  if (!account.ok||(await account.json()).$id!==id) throw new Error('account mismatch')
  apiSessions.push(auth);return auth
}
async function invoke(headers,path,method='GET',body) {
  const response=await fetch(`${endpoint}/functions/${functionId}/executions`,{method:'POST',headers,body:JSON.stringify({async:false,path,method,...(body?{body:JSON.stringify(body)}:{})}),signal:AbortSignal.timeout(90000)})
  if (!response.ok) throw new Error('execution transport failure')
  const e=await response.json();return {status:e.responseStatusCode,body:JSON.parse(e.responseBody)}
}
async function need(headers,path,method,body,status) {const r=await invoke(headers,path,method,body);if(r.status!==status)throw new Error(`HTTP ${r.status}`);return r.body}
const req=()=>randomUUID()
async function cleanup() {
  const [nurse,doctor,doctor2]=await Promise.all(['dev-nurse-user','dev-doctor-user','dev-doctor-user-2'].map(apiLogin))
  const boardBefore=await need(nurse,'/ward/beds','GET',null,200)
  const queue=await need(nurse,'/ward/queue','GET',null,200)
  for (const suffix of ['a','b','c']) {
    const entry=queue.queue.find(x=>x.taskId===task(suffix)&&x.encounterId===inpatient(suffix)&&x.parentEncounterId===`${run}-e${suffix}`&&x.patientName===label(suffix))
    if(!entry){report(`cleanup ${suffix} verified fixture not visible`,'BLOCKED');continue}
    const actor=suffix==='c'?doctor2:doctor
    const wardPath=`/ward/tasks/${task(suffix)}`
    const doctorPath=`/discharge-preparation/${inpatient(suffix)}`
    try {
      if(entry.status==='queued') await need(nurse,`${wardPath}/claim`,'POST',{requestId:req()},201)
      const detail=await need(nurse,wardPath,'GET',null,200)
      if(detail.patientName!==label(suffix)||detail.encounterId!==inpatient(suffix)||detail.parentEncounterId!==`${run}-e${suffix}`)throw new Error('fixture mismatch')
      if(detail.bedId&&!boardBefore.beds.some(b=>b.id===detail.bedId&&['DEV-101','DEV-102',`SYNTHETIC-${run}`].includes(b.label)))throw new Error('nonfixture bed')
      const checklist=await need(nurse,`${wardPath}/discharge-preparation`,'GET',null,200)
      await need(nurse,`${wardPath}/discharge-preparation`,'POST',{requestId:req(),baseRevision:checklist.preparation.revision,checklist:{identity_verified:true,medication_reconciliation:true,patient_instructions_prepared:true,bed_handover_noted:true}},201)
      const prep=await need(actor,doctorPath,'GET',null,200)
      // Only finalize isolated fixtures with zero unrelated work. Never assign or change other work.
      if(prep.pendingWork.length!==0){report(`cleanup ${suffix} pending work`,'BLOCKED');continue}
      const saved=await need(actor,doctorPath,'POST',{requestId:req(),baseRevision:prep.preparation.revision,summary:'Synthetic acceptance fixture closure only; no clinical content.',followupNeeded:false,followupTiming:'',dispositions:[]},201)
      const result=await need(actor,`${doctorPath}/finalize`,'POST',{requestId:req(),baseRevision:saved.preparation.revision,patientInstructions:'Synthetic test record closure only. Not patient care instructions.'},201)
      report(`synthetic inpatient ${suffix} discharged; expected bed release=${Boolean(detail.bedId)}`,result.bedReleased===Boolean(detail.bedId)?'PASS':'FAIL')
    }catch(error){report(`cleanup ${suffix} stopped (${/^HTTP \d+$/.test(error.message)?error.message:'guard or workflow unavailable'})`,'BLOCKED')}
  }
  const boardAfter=await need(nurse,'/ward/beds','GET',null,200)
  const reserved=boardAfter.beds.filter(b=>['DEV-101','DEV-102',`SYNTHETIC-${run}`].includes(b.label)&&b.state==='reserved').map(b=>b.label)
  console.log(`Reserved allowlisted synthetic inventory: ${reserved.length?reserved.join(', '):'none'}`)
}

try {
  if(!await fetch(base).then(r=>r.ok).catch(()=>false)) {
    server=spawn(process.execPath,['node_modules/vite/bin/vite.js','--host','localhost','--port','5174','--strictPort'],{stdio:'ignore',windowsHide:true})
    for(let i=0;i<40;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,250))}
    if(!await fetch(base).then(r=>r.ok).catch(()=>false))throw new Error('local app unavailable')
  }
  browser=await chromium.launch({executablePath,headless:true})
  const nurse=await login('dev-nurse-user')
  if(await verify('ward bed board renders',async()=>{await navigate(nurse,'Ward admissions','Ward admissions');await visible(nurse.getByRole('heading',{name:'Bed board',exact:true}));const bed=nurse.getByRole('row').filter({has:nurse.getByText(`SYNTHETIC-${run}`,{exact:true})});await visible(bed);return /reserved/i.test(await bed.innerText())})) {
    await verify('ward synthetic claim and persisted bed detail',async()=>{await wardOpen(nurse,'a');await visible(nurse.getByText(`Current bed: SYNTHETIC-${run}`,{exact:true}));return visible(nurse.getByText(/Active plan v2/))})
    await verify('ward measurement history shows original and amendment',async()=>{await visible(nurse.getByRole('heading',{name:'Observation history',exact:true}));await visible(nurse.getByText('12.3 test-unit',{exact:true}));return visible(nurse.getByText(/amended v2/))})
    await verify('ward reload preserves bed, active plan and observation history',async()=>{await nurse.reload();await wardOpen(nurse,'a');await visible(nurse.getByText(`Current bed: SYNTHETIC-${run}`,{exact:true}));await visible(nurse.getByText(/Active plan v2/));return visible(nurse.getByText(/amended v2/))})
    await verify('ward no-plan fixture disables measurement',async()=>{await wardOpen(nurse,'b');await visible(nurse.getByText(/No active doctor observation plan/));return nurse.getByRole('button',{name:'Save measurement',exact:true}).isDisabled()})
  }
  const doctor=await login('dev-doctor-user')
  await verify('doctor sees own inpatient observation plan revision',async()=>{await doctorOpen(doctor,'a');await visible(doctor.getByText(/Active plan v2/));return visible(doctor.getByText('Synthetic measurement · test-unit · synthetic schedule',{exact:true}))})
  await verify('doctor reload preserves active observation plan',async()=>{await doctor.reload();await doctorOpen(doctor,'a');return visible(doctor.getByText(/Active plan v2/))})
  report('stale-plan UI conflict not injected; hosted API previously verified','BLOCKED')
  if(process.argv.includes('--cleanup'))await cleanup()
}catch{report('browser setup or synthetic workflow unavailable','BLOCKED')}
finally {
  for(const context of contexts){try{const page=context.pages()[0];if(page&&await page.getByText('Sign out',{exact:true}).count())await page.getByText('Sign out',{exact:true}).first().click({timeout:5000})}catch{}await context.close().catch(()=>{})}
  for(const headers of apiSessions)await fetch(`${endpoint}/account/sessions/current`,{method:'DELETE',headers}).catch(()=>{})
  if(browser)await browser.close().catch(()=>{})
  if(server)server.kill()
  console.log(JSON.stringify({passed,failed,blocked}));if(failed||blocked)process.exitCode=1
}
