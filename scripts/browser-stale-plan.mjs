// Local-only browser regression. Every non-local HTTP request is intercepted.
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
const user = { $id:'mock-ward', $createdAt:time, $updatedAt:time, name:'Synthetic ward', email:'synthetic@example.test', status:true, emailVerification:true, phoneVerification:false, prefs:{}, labels:[], registration:time, accessedAt:time }
const visit = { taskId:'mock-task', encounterId:'mock-encounter', parentEncounterId:'mock-parent', patientName:'Synthetic observation fixture', status:'claimed', careStage:'bed_reserved', arrivalAt:time, bedId:'mock-bed', bedLabel:'Synthetic bed', bedState:'reserved', requestText:'Synthetic test', clinicalContext:'' }
const plan = revision => ({ id:'mock-plan-'+revision, revision, orderedBy:'mock-doctor', activeFrom:time, instructions:'Synthetic test only', items:[{type:revision===1?'Synthetic old item':'Synthetic new item',unit:'test-unit',frequency:'test frequency'}] })
let server, browser, posts=0, revision=1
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
      let status=200,body={}
      if(url.pathname.includes('dialecticmd-session'))body={authorized:true,displayName:'Synthetic ward',roles:[{department:'Ward',role:'ward_nurse'}]}
      else if(path==='/ward/queue')body={queue:[visit]}
      else if(path==='/signal')body={signalId:''}
      else if(path==='/ward/beds')body={beds:[{id:'mock-bed',label:'Synthetic bed',state:'reserved',suitabilityTags:[],isSuitable:true}],suitabilityStatus:'synthetic_unvalidated'}
      else if(path==='/ward/tasks/mock-task')body=visit
      else if(path==='/ward/tasks/mock-task/discharge-preparation')body={preparation:{id:'mock-draft',revision:0,status:'draft',checklist:{}}}
      else if(path==='/ward/tasks/mock-task/observations'){
        if(String(input.method).toUpperCase()==='POST'){posts++;revision=2;status=409;body={error:'observation_plan_stale'}}
        else body={plan:plan(revision),observations:[]}
      }else{status=404;body={error:'unexpected_mock_route'}}
      return respond({$id:'mock-execution',status:'completed',responseStatusCode:status,responseBody:JSON.stringify(body),responseHeaders:[]},201)
    }
    return route.abort()
  })
  const page=await context.newPage()
  page.setDefaultTimeout(12000)
  await page.goto(origin)
  await page.getByRole('heading',{name:'Ward admissions',exact:true}).waitFor()
  await page.getByRole('button',{name:'Open',exact:true}).click()
  await page.getByText(/Active plan v1/).waitFor()
  await page.getByRole('textbox',{name:'Value',exact:true}).fill('12.3')
  await page.getByRole('button',{name:'Save measurement',exact:true}).click()
  await page.getByText(/doctor changed or removed the observation plan/).waitFor()
  await page.getByText(/Active plan v2/).waitFor()
  assert.equal(await page.getByRole('textbox',{name:'Value',exact:true}).inputValue(),'')
  assert.ok(await page.getByRole('button',{name:'Save measurement',exact:true}).isDisabled())
  assert.equal(posts,1)
  console.log('PASS stale-plan UI: conflict, cleared entry, new revision, disabled save, no automatic retry (mock transport only)')
} catch (cause) {
  console.log('BLOCKED local stale-plan browser check:', cause.name)
  process.exitCode=1
} finally {
  if(browser)await browser.close()
  if(server)server.kill()
}
