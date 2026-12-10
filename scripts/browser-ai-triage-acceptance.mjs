// Browser contract regression only. Synthetic fixtures, no remote requests or credentials.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { spawn } from 'node:child_process'

const cache = join(process.env.LOCALAPPDATA, 'npm-cache', '_npx')
const candidates = readdirSync(cache).map(id => join(cache, id, 'node_modules', 'playwright-core', 'package.json')).filter(existsSync)
assert.ok(candidates.length, 'cached Playwright unavailable')
const { chromium } = createRequire(import.meta.url)(join(candidates[0], '..'))
const executablePath = join(process.env.LOCALAPPDATA, 'ms-playwright', 'chromium-1255', 'chrome-win64', 'chrome.exe')
const origin = 'http://localhost:5174'
const time = '2026-12-09T10:00:00.000Z'
const user = { $id:'mock-nurse', $createdAt:time, $updatedAt:time, name:'Synthetic nurse', email:'synthetic@example.test', status:true, emailVerification:true, phoneVerification:false, prefs:{}, labels:[], registration:time, accessedAt:time }
const claim = { encounterId:'mock-encounter', taskId:'mock-task', patientName:'Synthetic triage fixture', arrivalType:'walk_in', claimedAt:time }
const detail = { ...claim, careStage:'awaiting_triage', complaint:'Synthetic input A', measurements:'Synthetic measurement A', submittedComplaint:'', urgency:'', assessments:[] }
const levels = [{key:'urgent',label:'Urgent',rank:1},{key:'routine',label:'Routine',rank:2}]
const suggestion = id => ({ runId:id, structuredComplaint:'Synthetic structured draft', suggestedUrgency:'urgent', rationale:'Synthetic fixture rationale', provider:'openai-compatible', model:'synthetic-mock', promptVersion:'triage-suggestion-v1', createdAt:time, stale:false })
let server, browser, step='setup', providerMode='success', posts=[], confirmations=[], currentClaim=true, saved=null, readDraft=true
try {
  assert.equal(await fetch(origin).then(r=>r.ok).catch(()=>false), false, 'local port already in use')
  server=spawn(process.execPath,['node_modules/vite/bin/vite.js','--host','localhost','--port','5174','--strictPort'],{stdio:'ignore',windowsHide:true})
  for(let i=0;i<40;i++){if(await fetch(origin).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,250))}
  assert.ok(await fetch(origin).then(r=>r.ok).catch(()=>false), 'local app unavailable')
  browser=await chromium.launch({executablePath,headless:true})
  const context=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'})
  if (context.routeWebSocket) await context.routeWebSocket('**/*', socket=>socket.close())
  await context.route('**/*', async route=>{
    const request=route.request(), url=new URL(request.url())
    if(url.origin===origin) return route.continue()
    const headers={'access-control-allow-origin':origin,'access-control-allow-credentials':'true','access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,OPTIONS','content-type':'application/json'}
    const respond=(body,status=200)=>route.fulfill({status,headers,body:JSON.stringify(body)})
    if(request.method()==='OPTIONS')return route.fulfill({status:204,headers})
    if(url.pathname.endsWith('/account'))return respond(user)
    if(url.pathname.includes('/functions/')&&url.pathname.endsWith('/executions')){
      const input=request.postDataJSON(), path=(input.path||input.xpath||'/').split('?')[0]
      const method=String(input.method||'GET').toUpperCase()
      let status=200,body={}
      if(url.pathname.includes('dialecticmd-session'))body={authorized:true,displayName:'Synthetic nurse',roles:[{department:'Triage',role:'triage_nurse'}]}
      else if(path==='/queue')body={queue:[],serverNow:time,urgencyLevels:levels,urgencyConfigurationLabel:'Synthetic unvalidated'}
      else if(path==='/triage/claims')body={claims:currentClaim?[claim]:[]}
      else if(path==='/consultation-queue')body={queue:saved?[{id:claim.encounterId,patientName:claim.patientName,urgency:saved.urgency,timingAt:time}]:[]}
      else if(path==='/signal')body={signalId:''}
      else if(path==='/triage/mock-encounter')body=detail
      else if(path==='/triage-suggestion'&&method==='GET')body={suggestion:readDraft?suggestion('mock-restored'):null}
      else if(path==='/triage-suggestion'&&method==='POST'){
        posts.push(JSON.parse(input.body))
        if(providerMode==='unavailable'){status=503;body={error:'ai_provider_not_configured',manualTriageAvailable:true}}
        else {status=201;body={suggestion:suggestion('mock-run-'+posts.length)}}
      }else if(path==='/triage/mock-encounter/assessment'&&method==='POST'){
        const data=JSON.parse(input.body);confirmations.push(data);saved=data;currentClaim=false
        status=201;body={assessmentId:'mock-assessment',urgency:data.urgency}
      }else{status=404;body={error:'unexpected_mock_route'}}
      return respond({$id:'mock-execution',status:'completed',responseStatusCode:status,responseBody:JSON.stringify(body),responseHeaders:[]},201)
    }
    return route.abort()
  })
  const page=await context.newPage()
  page.setDefaultTimeout(12000)
  const get=()=>page.getByRole('button',{name:'Get AI suggestion',exact:true})
  const apply=()=>page.getByRole('button',{name:'Apply suggestion to urgency',exact:true})
  const confirm=()=>page.getByRole('button',{name:'Confirm urgency & send',exact:true})
  const open=async()=>{
    await page.goto(origin)
    await page.getByRole('heading',{name:'Triage workspace',exact:true}).waitFor()
    await page.getByRole('button',{name:'Open',exact:true}).click()
    await get().waitFor()
  }
  const chooseRoutine=async()=>{
    await page.getByRole('combobox',{name:'Confirmed urgency'}).click()
    await page.getByText('Routine',{exact:true}).last().click()
  }
  step='restored draft'
  await open()
  await page.getByText('Previous draft only. Request a new suggestion for the current inputs.',{exact:true}).waitFor()
  assert.ok(await apply().isDisabled())
  assert.ok(await confirm().isDisabled())
  console.log('PASS restored draft is stale and cannot set urgency')
  step='fresh draft'
  await get().click()
  await page.getByText('Draft received. The nurse still confirms urgency.',{exact:true}).waitFor()
  assert.ok(await confirm().isDisabled())
  assert.equal(confirmations.length,0)
  assert.ok(!saved)
  await apply().click()
  assert.ok(await confirm().isEnabled())
  assert.equal(confirmations.length,0)
  console.log('PASS fresh draft and apply shortcut never submit an assessment')
  step='edited input'
  await page.locator('textarea').first().fill('Synthetic input B')
  await page.getByText('Assessment inputs changed. Request a new AI draft or continue manually.',{exact:true}).waitFor()
  assert.equal(await apply().count(),0)
  assert.ok(await confirm().isDisabled())
  console.log('PASS editing source discards applied AI choice and provenance')
  step='override and confirmation'
  await get().click()
  await page.getByText('Draft received. The nurse still confirms urgency.',{exact:true}).waitFor()
  await chooseRoutine()
  await page.locator('textarea').last().fill('Synthetic override reason')
  await confirm().click()
  await page.getByText(/moved to the consultation queue with confirmed urgency/).waitFor()
  assert.equal(confirmations.length,1)
  assert.equal(confirmations[0].urgency,'routine')
  assert.equal(confirmations[0].aiRunId,'mock-run-2')
  assert.equal(confirmations[0].changeReason,'Synthetic override reason')
  console.log('PASS explicit nurse override submits chosen urgency and AI provenance')
  step='provider failure and manual fallback'
  currentClaim=true;saved=null;readDraft=false;providerMode='unavailable'
  await open()
  await page.getByText('No AI draft yet. Manual triage is unaffected.',{exact:true}).waitFor()
  await get().click()
  await page.getByText('AI suggestions are not configured. Manual triage works.',{exact:true}).waitFor()
  await chooseRoutine()
  await confirm().click()
  await page.getByText(/moved to the consultation queue with confirmed urgency/).waitFor()
  assert.equal(confirmations.length,2)
  assert.equal(confirmations[1].urgency,'routine')
  assert.equal('aiRunId' in confirmations[1],false)
  console.log('PASS unavailable AI preserves manual confirmation without AI provenance')
} catch(cause){
  console.log('FAIL synthetic triage browser step:',step,cause.name, String(cause.message).split('\n').slice(0,5).join(' '))
  process.exitCode=1
} finally {
  if(browser)await browser.close()
  if(server)server.kill()
}
