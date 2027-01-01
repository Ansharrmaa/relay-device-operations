import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
const base=process.env.TEST_API
if(!base)throw Error('Set TEST_API to an isolated API, including /api/v1')
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function call(path,body,status=200,method=body?'POST':'GET'){
 const response=await fetch(base+path,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
 const text=await response.text()
 assert.equal(response.status,status,path+' '+text)
 return text?JSON.parse(text):null
}
const read=()=>call('/overview')
async function until(test){
 for(let i=0;i<60;i++){const o=await read();if(test(o))return o;await sleep(300)}
 throw Error('Timeout '+test)
}
const sample=(value,deviceId='D1')=>({deviceId,eventId:randomUUID(),eventType:'temperature',timestamp:new Date().toISOString(),payload:{value,unit:'C'}})
const add=s=>call('/events',s,202)
const create=r=>call('/rules',r,201)
const close=async i=>{
 const path='/incidents/'+i.id
 const action={expectedRevision:i.revision,note:'Test check'}
 await call(path+'/resolve',action,409)
 const ack=await call(path+'/acknowledge',action)
 await call(path+'/acknowledge',action,409)
 await call(path+'/resolve',{expectedRevision:ack.revision,note:'Verified'})
 assert.equal((await call(path)).actions.length,2)
}
assert.equal((await read()).open,0,'Use test data with no open cases')
await call('/events',{},400)
await call('/demo/receiver?enabled=false',{})
const boundary=sample(80)
await add(boundary)
await sleep(10)
const high=sample(95)
await add(high)
assert((await call('/events',high)).duplicate)
await call('/events',{...high,payload:{value:44,unit:'C'}},409)
await add(sample(96))
const o=await until(o=>o.incidents[0]?.matches===2 && o.open===1 && o.health.deliveries[0]?.attempts>=1)
assert.equal((await call('/events/'+boundary.eventId)).sample.reason,'No match')
const i=o.incidents[0]
assert.equal((await call('/incidents/'+i.id+'/evidence')).length,2)
await call('/demo/receiver?enabled=true',{})
await until(o=>o.incidents[0].delivery==='DELIVERED')
await close(i)
console.log('PASS boundary, duplicates, conflict, grouping, retry, evidence, transition history')
const rule={name:'Smoke',kind:'NAMED_EVENT',targetDeviceId:'D2',eventType:'smoke_detected',enabled:true,recipient:'Asha'}
const smoke=await create(rule)
await add({...sample(0,'D2'),eventType:'smoke_detected',payload:{detected:true}})
await add(sample(92,'D2'))
const two=await until(o=>o.open===2)
for(const issue of two.incidents.filter(i=>i.state==='OPEN'))await close(issue)
async function disable(r,id){
 const body={...r,enabled:false,expectedVersion:1}
 await call('/rules/'+id,body,200,'PATCH')
 await call('/rules/'+id,body,409,'PATCH')
}
await disable(rule,smoke.rule_id)
const silence={name:'Silence',kind:'INACTIVITY',targetDeviceId:'D3',durationSeconds:2,enabled:true,recipient:'Ravi'}
await call('/devices/D3/heartbeat',{})
const silent=await create(silence)
const outage=await until(o=>o.open===1)
await close(outage.incidents[0])
await sleep(5200)
assert.equal((await read()).open,0)
await disable(silence,silent.rule_id)
console.log('PASS independent rules, smoke, stale edit, inactivity, outage deduplication')
const burst=Array.from({length:100},()=>sample(65))
for(let n=0;n<100;n+=10)await Promise.all(burst.slice(n,n+10).map(add))
for(const e of burst.slice(0,10))assert((await call('/events',e)).duplicate)
await add({...sample(100),timestamp:new Date(Date.now()-120000).toISOString(),replay:true})
const end=await until(o=>o.health.waiting===0)
assert.equal(end.open,0)
assert.equal(end.devices.find(d=>d.id==='D1').temperature,65)
assert.equal(end.health.failed,0)
console.log('PASS burst, backlog, late replay')
