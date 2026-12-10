// Authorized synthetic development fixture only; real Appwrite transport, no screenshots.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'

const [encounterId, patientName] = process.argv.slice(2)
assert.match(encounterId || '', /^enc_[a-f0-9]{24}$/)
assert.match(patientName || '', /^Synthetic AI Acceptance [a-f0-9]{8}$/)
const config = Object.fromEntries(readFileSync('.env.local','utf8').split(/\r?\n/).filter(l=>/^VITE_APPWRITE_[A-Z_]+=/.test(l)).map(l=>{const i=l.indexOf('=');return [l.slice(0,i),l.slice(i+1).trim().replace(/^['"]|['"]$/g,'')]}))
assert.equal(config.VITE_APPWRITE_PROJECT_ID, '6b12ecac002e36749ae7')
assert.equal(config.VITE_APPWRITE_ENDPOINT?.replace(/\/$/,''), 'https://fra.cloud.appwrite.io/v1')
const credential = JSON.parse(readFileSync('test-credentials.local','utf8').replace(/^\uFEFF/,'')).find(x=>x.userId==='dev-nurse-user')
assert.ok(credential?.email && credential.password, 'synthetic nurse credential missing')
const cache=join(process.env.LOCALAPPDATA,'npm-cache','_npx')
const candidate=readdirSync(cache).map(id=>join(cache,id,'node_modules','playwright-core','package.json')).find(existsSync)
assert.ok(candidate,'cached Playwright unavailable')
const { chromium }=createRequire(import.meta.url)(join(candidate,'..'))
const executablePath=join(process.env.LOCALAPPDATA,'ms-playwright','chromium-1255','chrome-win64','chrome.exe')
const origin='http://localhost:5174'
let server, browser, page, step='setup', confirmationCount=0, directProvider=false
try {
  assert.equal(await fetch(origin).then(r=>r.ok).catch(()=>false),false,'local port already in use')
  server=spawn(process.execPath,['node_modules/vite/bin/vite.js','--host','localhost','--port','5174','--strictPort'],{stdio:'ignore',windowsHide:true})
  for(let i=0;i<40;i++){if(await fetch(origin).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,250))}
  assert.ok(await fetch(origin).then(r=>r.ok).catch(()=>false),'local app unavailable')
  browser=await chromium.launch({executablePath,headless:true})
  page=await browser.newPage({viewport:{width:1440,height:900}})
  page.setDefaultTimeout(30000)
  page.on('request',r=>{if(new URL(r.url()).hostname==='api.tokenrouter.com')directProvider=true; if(r.url().includes('/executions')&&r.method()==='POST'){try{const b=r.postDataJSON();if(b.path===`/triage/${encounterId}/assessment`&&b.method==='POST')confirmationCount++}catch{}}})
  const execution=(path,method)=>page.waitForResponse(r=>{try{const req=r.request(),b=req.postDataJSON();return req.url().includes('/executions')&&b.path===path&&b.method===method}catch{return false}},{timeout:45000})
  const payload=async(response,status)=>{const e=await response.json();assert.equal(e.responseStatusCode,status,'unexpected execution status');return JSON.parse(e.responseBody)}
  step='login and verified synthetic claim'
  await page.goto(origin)
  await page.locator('input[type=email]').fill(credential.email)
  await page.locator('input[type=password]').fill(credential.password)
  await page.locator('form button[type=submit]').click()
  await page.getByText('Sign out',{exact:true}).first().waitFor()
  if(!await page.getByRole('heading',{name:'Triage workspace',exact:true}).count())await page.getByText('Patient triage',{exact:true}).first().click()
  await page.getByRole('heading',{name:'Triage workspace',exact:true}).waitFor()
  const detailResponse=execution(`/triage/${encounterId}`,'GET')
  await page.getByRole('row').filter({hasText:patientName}).getByRole('button',{name:'Open',exact:true}).click()
  const detail=await payload(await detailResponse,200)
  assert.equal(detail.urgency,'');assert.equal(detail.assessments.length,0)
  await page.getByText(patientName+' · Walk-in',{exact:true}).waitFor()
  console.log('PASS authenticated browser opens only verified unconfirmed synthetic fixture')
  step='synthetic complaint entry'
  await page.locator('textarea').first().fill('Synthetic browser acceptance marker only, not a real patient')
  step='synthetic measurements entry'
  await page.getByPlaceholder('38.4 °C · HR 98',{exact:true}).fill('Synthetic measurement marker only')
  step='real provider request'
  const draftResponse=execution('/triage-suggestion','POST')
  await page.getByRole('button',{name:'Get AI suggestion',exact:true}).click()
  step='real provider response'
  const draft=(await payload(await draftResponse,201)).suggestion
  assert.ok(draft?.runId);assert.equal(draft.model,'deepseek/deepseek-v4.1-flash-1017-free')
  step='rendered real provider draft'
  await page.getByText('Draft received. The nurse still confirms urgency.',{exact:true}).waitFor()
  const confirm=page.getByRole('button',{name:'Confirm urgency & send',exact:true})
  assert.ok(await confirm.isDisabled());assert.equal(confirmationCount,0)
  await page.getByRole('button',{name:'Apply suggestion to urgency',exact:true}).click()
  assert.ok(await confirm.isEnabled());assert.equal(confirmationCount,0)
  console.log('PASS actual provider draft and apply leave confirmation unsubmitted')
  step='explicit confirmation'
  const confirmedResponse=execution(`/triage/${encounterId}/assessment`,'POST')
  await confirm.click()
  const response=await confirmedResponse
  const request=JSON.parse(response.request().postDataJSON().body)
  assert.equal(request.aiRunId,draft.runId);assert.equal(request.urgency,draft.suggestedUrgency)
  const confirmed=await payload(response,201)
  assert.equal(confirmed.urgency,request.urgency);assert.ok(confirmed.assessmentId)
  await page.getByText(patientName+' moved to the consultation queue with confirmed urgency.',{exact:true}).waitFor()
  assert.equal(confirmationCount,1);assert.equal(directProvider,false)
  console.log('PASS explicit synthetic confirmation with matching provenance; browser never contacts TokenRouter directly')
  step='reload and sign out'
  await page.reload()
  if(!await page.getByRole('heading',{name:'Triage workspace',exact:true}).count())await page.getByText('Patient triage',{exact:true}).first().click()
  await page.getByRole('row').filter({hasText:patientName}).waitFor()
  assert.equal(await page.getByRole('row').filter({hasText:patientName}).getByRole('button',{name:'Open',exact:true}).count(),0)
  console.log('PASS confirmed fixture remains in consultation queue after reload')
}catch(cause){console.log('FAIL hosted browser step:',step,cause.name);process.exitCode=1}
finally{if(page){try{await page.getByText('Sign out',{exact:true}).first().click({timeout:3000})}catch{}}if(browser)await browser.close();if(server)server.kill()}
