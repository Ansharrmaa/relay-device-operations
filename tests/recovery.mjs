import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'

const api=process.env.TEST_API
assert(api && /^http:\/\/127\.0\.0\.1:\d+\/api\/v1$/.test(api),'Set TEST_API to a loopback protected test URL')
assert.equal(process.env.RELAY_RECOVERY_TEST,'isolated','Set RELAY_RECOVERY_TEST=isolated on a clean test instance')
for (const name of ['OPS_KEY_D1','OPS_ADMIN_PASSWORD','OPS_OPERATOR_PASSWORD','OPS_VIEWER_PASSWORD'])
  assert(process.env[name],'Missing '+name)

function client(){
  let cookie='',csrf=''
  async function call(path,body,status=200,options={}){
    const headers={...options.headers}
    if(cookie)headers.Cookie=cookie
    if(csrf && !options.skipCsrf)headers['X-CSRF-TOKEN']=csrf
    const form=body instanceof URLSearchParams
    if(body && !form)headers['Content-Type']='application/json'
    const response=await fetch(api+path,{method:body?'POST':'GET',headers,
      body:form?body:JSON.stringify(body),signal:AbortSignal.timeout(10000)})
    const value=response.headers.getSetCookie().find(c=>c.startsWith('JSESSIONID='))
    if(value)cookie=value.split(';')[0]
    const text=await response.text()
    if(status!==null)assert.equal(response.status,status,path+' returned HTTP '+response.status)
    if(status===null)return response.status
    const data=text?JSON.parse(text):null
    if(data?.csrf)csrf=data.csrf
    return data
  }
  async function login(username) {
    assert((await call('/auth/session')).enabled)
    const password=process.env['OPS_'+username.toUpperCase()+'_PASSWORD']
    await call('/auth/login',new URLSearchParams({username,password}),204)
    const identity=await call('/auth/session')
    assert.equal(identity.role,username.toUpperCase())
  }
  return {call,login}
}
async function until(read,timeout=15000) {
  const end=Date.now()+timeout
  do{const result=await read();if(result)return result;await delay(400)}while(Date.now()<end)
  throw Error('Condition timed out')
}
const guest=client(),admin=client(),operator=client(),viewer=client()
await guest.call('/overview',undefined,401)
await guest.call('/stream',undefined,401)
await guest.call('/auth/session')
await guest.call('/auth/login',new URLSearchParams({username:'viewer',password:'wrong'}),401)
for(const [name,c] of Object.entries({viewer,operator,admin}))await c.login(name)
const initial=await viewer.call('/overview')
assert(initial.health.demo && initial.open===0 && initial.ack===0,'Use an empty isolated demo instance')
const failures='/operations/failures/'
await viewer.call(failures+'events',undefined,403)
await operator.call('/operations/retries',undefined,403)
await operator.call('/rules',{},403)
await viewer.call('/incidents/1/acknowledge',{},403)
await admin.call('/demo/receiver?enabled=false',{},403,{skipCsrf:true})
await admin.call(failures+'notifications?limit=101',undefined,400)
await admin.call(failures+'nothing',undefined,404)
await viewer.call('/auth/logout',{},204)
await viewer.call('/overview',undefined,401)
console.log('PASS login, rejected bad password, logout, CSRF and role boundaries')
const device={headers:{'X-Device-Key':process.env.OPS_KEY_D1}}
await guest.call('/devices/D2/heartbeat',{},401,device)
await guest.call('/devices/D1/heartbeat',{},200,device)
const sample={eventId:randomUUID(),deviceId:'D1',eventType:'temperature',
  timestamp:new Date().toISOString(),payload:{value:95,unit:'C'}}
await guest.call('/events',{...sample,deviceId:'D2'},401,device)
await guest.call('/events',sample,401,{headers:{'X-Device-Key':'invalid'}})
console.log('PASS per-device credentials for readings and heartbeats')
const signal=async enabled=>admin.call('/demo/receiver?enabled='+enabled,{})
const retry=async (job,queue)=>{
  const path=failures+queue+'/'+job.id+'/retry'
  const command={expectedVersion:job.version,reason:'Verified repair in isolated test'}
  await operator.call(path,command,403)
  await admin.call(path,{...command,reason:' '},400)
  await admin.call(path,{...command,expectedVersion:Number(job.version)+1},409)
  const responses=await Promise.all(Array.from({length:5},()=>admin.call(path,command,null)))
  assert.deepEqual(responses.sort(),[202,409,409,409,409])
  const entries=(await admin.call('/operations/retries')).filter(r=>r.queue===queue && r.jobId===String(job.id))
  assert.equal(entries.length,1)
  assert.equal(entries[0].actor,'admin')
  assert.equal(entries[0].previousAttempts,4)
  assert.equal(entries[0].reason,command.reason)
}
let incident
await signal(false)
try{
  await guest.call('/events',sample,202,device)
  incident=await until(async()=> (await operator.call('/overview')).incidents.find(i=>i.state==='OPEN'&&i.device==='D1'))
  await operator.call('/incidents/'+incident.id+'/acknowledge',{expectedRevision:incident.revision})
  const detail=await operator.call('/incidents/'+incident.id)
  assert.equal(detail.actions[0].actor,'operator')
  if(process.env.RECOVERY_EVENT_ID){
    const id=process.env.RECOVERY_EVENT_ID
    const job=(await admin.call(failures+'events')).find(j=>j.id===id)
    assert(job,'Seed the failed sample in the isolated database')
    await retry(job,'events')
    await until(async()=> (await admin.call('/events/'+id)).sample.status==='COMPLETED')
    assert.equal((await admin.call('/operations')).failed,0)
    console.log('PASS failed sample recovered once with an audit record')
  }
  const failed=await until(async()=> (await admin.call(failures+'notifications')).find(n=>n.id===incident.id),65000)
  assert.equal(failed.attempts,4)
  await admin.call(failures+'notifications/'+incident.id+'/retry',{expectedVersion:failed.version,reason:'Still paused'},409)
  assert.equal((await admin.call('/operations')).notificationsFailed,1)
  await signal(true)
  await retry(failed,'notifications')
  await until(async()=> (await admin.call('/operations')).deliveries.some(job=>job.incident===incident.id && job.status==='DELIVERED'))
  const result=await admin.call('/operations')
  assert.equal(result.notificationsFailed,0)
  assert.equal(result.inbox.filter(r=>r.incident===incident.id).length,1)
  console.log('PASS four automatic attempts, blocked paused retry, five competing requests, one audit and one delivery')
} finally {
  await signal(true)
  if(incident){
    const current=(await operator.call('/incidents/'+incident.id)).incident
    if(current.state==='ACKNOWLEDGED')await operator.call('/incidents/'+incident.id+'/resolve',{expectedRevision:current.revision,note:'Fixture complete'})
  }
}
