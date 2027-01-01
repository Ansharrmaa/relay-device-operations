import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import http from 'node:http'
import {setTimeout as sleep} from 'node:timers/promises'

// Comprehensive test for newly added backend engineering features against isolated instances only.
const mode = process.env.TEST_MODE
assert(['backpressure','features','webhook'].includes(mode),'Set TEST_MODE=backpressure|features|webhook')
const api = process.env.TEST_API
assert(api && /^http:\/\/127\.0\.0\.1:\d+\/api\/v1$/.test(api),'Set loopback TEST_API')
const actuator = api.replace('/api/v1','/actuator')

if (mode === 'backpressure') {
  const ids = Array.from({length:5},()=>'BP_'+randomUUID().slice(0,8))
  for (const id of ids) {
    const r = await fetch(api+'/events',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({eventId:id,deviceId:'D1',timestamp:new Date().toISOString(),eventType:'temperature',payload:{value:70,unit:'C'}})})
    assert.equal(r.status,202,'Expected 202 for '+id)
  }
  const over = await fetch(api+'/events',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({eventId:'BP_OVER',deviceId:'D1',timestamp:new Date().toISOString(),eventType:'temperature',payload:{value:70,unit:'C'}})})
  assert.equal(over.status,429,'Expected 429 overload shedding')
  assert.equal(over.headers.get('Retry-After'),'2')
  // Idempotent retry of already-accepted event MUST still succeed with 200 even under overload!
  const dup = await fetch(api+'/events',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({eventId:ids[0],deviceId:'D1',timestamp:new Date().toISOString(),eventType:'temperature',payload:{value:70,unit:'C'}})})
  // Exact timestamp differs so expect 409 conflict (NOT 429!), proving dedup runs BEFORE backpressure!
  assert.equal(dup.status,409,'Expected dedup check before 429 backpressure')
  console.log('PASS backpressure 429 + Retry-After + pre-backpressure dedup check')
}

if (mode === 'features') {
  const adminPw = process.env.OPS_ADMIN_PASSWORD
  assert(adminPw,'Missing OPS_ADMIN_PASSWORD')
  let cookie='', csrf=''
  async function call(path,body,status=200,opts={}){
    const headers={...opts.headers}
    if(cookie)headers.Cookie=cookie
    if(csrf && !opts.skipCsrf)headers['X-CSRF-TOKEN']=csrf
    const form=body instanceof URLSearchParams
    if(body && !form)headers['Content-Type']='application/json'
    const r=await fetch(api+path,{method:body?(opts.method||'POST'):'GET',headers,body:form?body:body?JSON.stringify(body):undefined})
    const sc=r.headers.getSetCookie().find(c=>c.startsWith('JSESSIONID='))
    if(sc)cookie=sc.split(';')[0]
    const text=await r.text()
    assert.equal(r.status,status,path+' got '+r.status+' '+text)
    const data=text?JSON.parse(text):null
    if(data?.csrf)csrf=data.csrf
    return {data,headers:r.headers}
  }
  await call('/auth/session')
  await call('/auth/login',new URLSearchParams({username:'admin',password:adminPw}),204)
  await call('/auth/session')

  // 1. Dynamic device D4 creation + hashed DB key + rotation
  const d4=(await call('/devices',{id:'D4',site:'Hyderabad'},201)).data
  const evD4={eventId:'D4_'+randomUUID().slice(0,8),deviceId:'D4',timestamp:new Date().toISOString(),eventType:'temperature',payload:{value:74,unit:'C'}}
  const reqId='req-trace-check-42'
  const accepted=await call('/events',evD4,202,{headers:{'X-Device-Key':d4.deviceKey,'X-Request-Id':reqId}})
  assert.equal(accepted.headers.get('X-Request-Id'),reqId)
  const rotated=(await call('/devices/D4/rotate-key',{},200)).data
  assert.notEqual(rotated.deviceKey,d4.deviceKey)
  await call('/events',{...evD4,eventId:'D4_OLD'},401,{headers:{'X-Device-Key':d4.deviceKey}})
  await call('/events',{...evD4,eventId:'D4_NEW'},202,{headers:{'X-Device-Key':rotated.deviceKey}})
  console.log('PASS dynamic device D4 onboarding, key rotation, and X-Request-Id echo')

  // 2. End-to-end trace_id persisted + richer decision reason
  await sleep(1200)
  const traced=(await call('/events/'+evD4.eventId)).data
  assert.equal(traced.sample.trace_id,reqId)
  assert(traced.sample.reason.includes('74.000 not > 80.000'),traced.sample.reason)
  console.log('PASS trace_id persisted end-to-end and enriched decision reason: '+traced.sample.reason)

  // 3. Future-timestamp poisoning immunity (+55s future event must NOT suppress real 96C event)
  const futureId='FUT_'+randomUUID().slice(0,8)
  const realId='REAL_'+randomUUID().slice(0,8)
  await call('/events',{eventId:futureId,deviceId:'D1',timestamp:new Date(Date.now()+55000).toISOString(),eventType:'temperature',payload:{value:70,unit:'C'}},202,{headers:{'X-Device-Key':process.env.OPS_KEY_D1}})
  await call('/events',{eventId:realId,deviceId:'D1',timestamp:new Date().toISOString(),eventType:'temperature',payload:{value:96,unit:'C'}},202,{headers:{'X-Device-Key':process.env.OPS_KEY_D1}})
  await sleep(1500)
  const realSample=(await call('/events/'+realId)).data.sample
  assert(realSample.reason.startsWith('Opened (96.000 > 80.000)'),'Future sample poisoned alert: '+realSample.reason)
  console.log('PASS future-timestamp poisoning immunity: '+realSample.reason)

  // 4. Real Spring Boot Actuator metrics available to ADMIN
  const metricsRes=await fetch(actuator+'/metrics/relay.events.accepted',{headers:{Cookie:cookie}})
  assert.equal(metricsRes.status,200)
  const metric=await metricsRes.json()
  assert(metric.measurements[0].value>=3)
  console.log('PASS real Actuator Micrometer metric relay.events.accepted='+metric.measurements[0].value)

  // 5. Fair per-device batching: 35 events on D1 + 1 smoke on D2
  for(let i=0;i<35;i++){
    await call('/events',{eventId:'FAIR_D1_'+i+'_'+randomUUID().slice(0,6),deviceId:'D1',timestamp:new Date().toISOString(),eventType:'temperature',payload:{value:65,unit:'C'}},202,{headers:{'X-Device-Key':process.env.OPS_KEY_D1}})
  }
  const smokeRule=(await call('/rules',{name:'Smoke D2',targetDeviceId:'D2',kind:'NAMED_EVENT',eventType:'smoke_detected',recipient:'Asha',enabled:true},201)).data
  const d2Smoke='FAIR_D2_'+randomUUID().slice(0,8)
  await call('/events',{eventId:d2Smoke,deviceId:'D2',timestamp:new Date().toISOString(),eventType:'smoke_detected',payload:{detected:true}},202,{headers:{'X-Device-Key':process.env.OPS_KEY_D2}})
  await sleep(2000)
  const d2Row=(await call('/events/'+d2Smoke)).data.sample
  assert.equal(d2Row.status,'COMPLETED')
  assert(d2Row.reason.includes('smoke_detected=true'),d2Row.reason)
  console.log('PASS fair per-device batching processed D2 smoke promptly: '+d2Row.reason)

  // 6. Login brute-force throttling (5 bad attempts -> 6th returns 429 + Retry-After)
  let tCookie='', tCsrf=''
  const sr=await fetch(api+'/auth/session')
  tCookie=sr.headers.getSetCookie().find(c=>c.startsWith('JSESSIONID=')).split(';')[0]
  tCsrf=(await sr.json()).csrf
  for(let i=0;i<5;i++){
    const r=await fetch(api+'/auth/login',{method:'POST',headers:{Cookie:tCookie,'X-CSRF-TOKEN':tCsrf},body:new URLSearchParams({username:'viewer',password:'wrong'})})
    assert.equal(r.status,401)
  }
  const blocked=await fetch(api+'/auth/login',{method:'POST',headers:{Cookie:tCookie,'X-CSRF-TOKEN':tCsrf},body:new URLSearchParams({username:'viewer',password:'wrong'})})
  assert.equal(blocked.status,429)
  assert.equal(blocked.headers.get('Retry-After'),'30')
  console.log('PASS login brute-force throttling returns 429 + Retry-After: 30')
}

if (mode === 'webhook') {
  const port=Number(process.env.WEBHOOK_PORT||19999)
  let calls=0
  const seenKeys=new Set()
  const server=http.createServer((req,res)=>{
    let raw=''
    req.on('data',c=>raw+=c)
    req.on('end',()=>{
      calls++
      if(req.headers['idempotency-key'])seenKeys.add(req.headers['idempotency-key'])
      assert.equal(req.headers['x-webhook-secret'],process.env.OPS_WEBHOOK_SECRET)
      // Fail first delivery with 500, succeed on retry with 200.
      res.writeHead(calls===1?500:200)
      res.end('ok')
    })
  })
  await new Promise(r=>server.listen(port,'127.0.0.1',r))
  try{
    const ev=await fetch(api+'/events',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({eventId:'WH_'+randomUUID().slice(0,8),deviceId:'D1',timestamp:new Date().toISOString(),eventType:'temperature',payload:{value:98,unit:'C'}})})
    assert.equal(ev.status,202)
    let delivered=false
    for(let i=0;i<30;i++){
      const ops=await (await fetch(api+'/operations')).json()
      if(ops.deliveries.some(d=>d.status==='DELIVERED' && d.attempts===2)){delivered=true;break}
      await sleep(300)
    }
    assert(delivered,'Expected webhook retry to deliver on attempt 2')
    assert.equal(calls,2)
    assert.equal(seenKeys.size,1,'Expected stable Idempotency-Key across retry')
    console.log('PASS webhook notifier failed once (500), retried with identical Idempotency-Key, and delivered')
  }finally{
    server.close()
  }
}
