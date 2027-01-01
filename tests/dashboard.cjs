const assert = require('node:assert/strict')
const {randomUUID} = require('node:crypto')
const {setTimeout: pause} = require('node:timers/promises')
const {chromium} = require('playwright-core')

const url = process.env.TEST_UI
assert(['http://127.0.0.1:4173/', 'http://127.0.0.1:15183/'].includes(url),
  'Use the isolated preview or test Compose instance. This test writes disposable fixtures.')
const button = (p,name) => p.getByRole('button',{name,exact:true})
const stream = '**/api/v1/stream'
const sent = []
let reconnectValue = 42.625
let fallbackValue = 41.125
async function api(path,body,method=body?'POST':'GET') {
  const r = await fetch(url+'api/v1'+path,{
    method,headers:body?{'Content-Type':'application/json'}:{},body:JSON.stringify(body)
  })
  assert(r.ok, path+' returned '+r.status)
  return r.json()
}
async function waitUntil(check) {
  for (let i=0; i<60; i++) {
    if (await check()) return
    await pause(250)
  }
  throw Error('Timed out waiting for '+check)
}
async function send(deviceId,value) {
  const eventId = randomUUID()
  await api('/events',{deviceId,eventId,eventType:'temperature',
    timestamp:new Date().toISOString(),payload:{value,unit:'C'}})
  sent.push(eventId)
  await waitUntil(async()=> (await api('/events/'+eventId)).sample.status==='COMPLETED')
  return eventId
}
async function checkReopen(browser) {
  const p = await browser.newPage()
  p.setDefaultTimeout(12000)
  // Give the native EventSource a closed stream, then a heartbeat-only
  // reconnection. No change message can trigger the catch-up request.
  let requests = 0, release
  const resume = new Promise(resolve=>{release=resolve})
  await p.route(stream,async route=>{
    if (++requests>1) await resume
    await route.fulfill({contentType:'text/event-stream',body:'retry: 600\n: heartbeat\n\n'})
  })
  try {
    await p.goto(url)
    await waitUntil(()=>requests>1)
    await button(p,'Events').click()
    await button(p,'Trace').first().waitFor()
    const reading = p.getByText('D2 · '+reconnectValue+'°C',{exact:true})
    await send('D2',reconnectValue)
    assert.equal(await reading.count(),0)
    release()
    await reading.waitFor({timeout:3500})
    assert.equal(await reading.count(),1)
    console.log('PASS stream reopens without another change message')
  } finally {
    release()
    await p.close()
  }
}
async function checkDashboard(browser) {
  const p = await browser.newPage()
  p.setDefaultTimeout(15000)
  await p.route(stream,route=>route.abort())
  await p.goto(url)
  await p.getByText(/Connected · polling/).waitFor()
  await button(p,'Events').click()
  await p.getByLabel('Filter devices').selectOption('D2')
  await p.getByText('D2 · '+reconnectValue+'°C',{exact:true}).waitFor()
  await send('D2',fallbackValue)
  const reading = p.getByText('D2 · '+fallbackValue+'°C',{exact:true})
  await reading.waitFor()
  assert.equal(await reading.count(),1)
  assert.equal(await p.getByLabel('Filter devices').inputValue(),'D2')
  await button(p,'Incidents').click()
  await p.getByLabel('Filter devices').selectOption('D1')
  await p.getByLabel('Incident state').selectOption('OPEN')
  await p.getByText('No incidents for this view.').waitFor()
  const evidence = await send('D1',95)
  await button(p,'Inspect').waitFor()
  const target = (await api('/overview')).incidents.find(i=>i.state==='OPEN' && i.device==='D1')
  assert(target)
  assert.equal(await p.getByLabel('Incident state').inputValue(),'OPEN')
  console.log('PASS Events and Incidents catch up while SSE is blocked, filters retained')

  const fixtures = []
  try {
    for (let n=1;n<=15;n++) {
      const body={name:'Paging test '+n,kind:'THRESHOLD',targetDeviceId:'D3',eventType:'temperature',
        comparison:'GT',limit:80,enabled:true,recipient:'Test'}
      const rule = await api('/rules',body)
      fixtures.push({body,id:rule.rule_id})
    }
    await send('D3',96)
    const open = (await api('/overview')).incidents.filter(i=>i.state==='OPEN')
    assert.equal(open.length,17)
    assert.equal(open.at(-1).id,target.id)
    const first = await api('/history/incidents?limit=15')
    assert(!first.items.some(i=>i.id===target.id))
    await p.getByLabel('Filter devices').selectOption('')
    await button(p,'Overview').click()
    const row = p.locator('section .row').filter({hasText:'#'+target.id+' · D1'})
    await button(row,'Inspect').click()
    const panel = p.getByRole('article',{name:'Incident #'+target.id,exact:true})
    await panel.getByText(evidence,{exact:false}).waitFor()
    await panel.getByLabel('Note').fill('Inspected older case')
    await send('D2',97)
    await p.locator('section .row').filter({hasText:' · D2 · '}).first().waitFor()
    assert.equal(await panel.getByLabel('Note').inputValue(),'Inspected older case')
    await button(panel,'Acknowledge').click()
    await button(panel,'Confirm resolution').waitFor()
    const detail = await api('/incidents/'+target.id)
    assert.equal(detail.incident.state,'ACKNOWLEDGED')
    assert.equal(detail.actions[0].note,'Inspected older case')
    assert.equal((await api('/overview')).open,17)
    await send('D1',72)
    await button(panel,'Confirm resolution').click()
    await panel.getByText('RESOLVED',{exact:true}).waitFor()
    assert.equal((await api('/incidents/'+target.id)).incident.state,'RESOLVED')
    console.log('PASS oldest of 17 inspected by ID, note survived new arrival, correct case acknowledged and resolved')
  } finally {
    for (const {body,id} of fixtures)
      await api('/rules/'+id,{...body,enabled:false,expectedVersion:1},'PATCH')
    await p.close()
  }
}
async function main() {
  const before = await api('/overview')
  assert(before.health.demo && !before.open && !before.ack,'Requires isolated demo data and no active incidents')
  const seen = (await api('/history/events?deviceId=D2&limit=15')).items.map(e=>Number(e.reading))
  while (seen.includes(reconnectValue)) reconnectValue += 0.125
  while (seen.includes(fallbackValue) || fallbackValue===reconnectValue) fallbackValue += 0.125
  const browser = await chromium.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true})
  try {
    await send('D2',72)
    await checkReopen(browser)
    await checkDashboard(browser)
  } finally {
    await browser.close()
    // Only close cases linked to this run's readings in the isolated demo.
    const affected = new Set()
    for (const id of sent) {
      const {decisions} = await api('/events/'+id)
      for (const d of decisions) if (d.incident) affected.add(d.incident)
    }
    for (const id of affected) {
      const path = '/incidents/'+id
      let {incident} = await api(path)
      if (incident.state==='OPEN') incident = await api(path+'/acknowledge',{expectedRevision:incident.revision})
      if (incident.state==='ACKNOWLEDGED')
        await api(path+'/resolve',{expectedRevision:incident.revision,note:'End of browser fixture'})
    }
  }
}
main().catch(error=>{console.error(error);process.exitCode=1})
