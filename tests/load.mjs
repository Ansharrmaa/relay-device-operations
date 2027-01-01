import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {performance} from 'node:perf_hooks'
import {setTimeout as sleep} from 'node:timers/promises'

// Bounded load check for isolated local test instances only.
const api=process.env.TEST_API
assert(api && /^http:\/\/127\.0\.0\.1:\d+\/api\/v1$/.test(api),'Set TEST_API to a loopback isolated test URL')
assert.equal(process.env.RELAY_LOAD_TEST,'isolated','Set RELAY_LOAD_TEST=isolated on a clean test instance')
const total=Number(process.env.LOAD_COUNT||300)
const clients=Number(process.env.LOAD_CLIENTS||8)
assert(Number.isInteger(total) && total>=1 && total<=2000,'LOAD_COUNT must be 1-2000')
assert(Number.isInteger(clients) && clients>=1 && clients<=32,'LOAD_CLIENTS must be 1-32')

async function read(path) {
  const res=await fetch(api+path,{signal:AbortSignal.timeout(10000)})
  assert(res.ok,path+' '+res.status)
  return res.json()
}
const before=await read('/overview')
assert(before.health.demo && before.health.waiting===0 && !before.open && !before.ack,'Use a clean isolated demo instance')
assert.equal(before.rules.filter(r=>r.enabled).length,1,'Use only the seed rule')
const run=randomUUID().slice(0,12)
async function batch(n) {
  const ids=[],elapsed=[]
  const start=performance.now()
  let index=0
  await Promise.all(Array.from({length:clients},async()=>{
    while (index<n) {
      const i=index++
      const eventId=run+'_'+n+'_'+i
      const deviceId='D'+(i%3+1)
      const sample={eventId,deviceId,eventType:'temperature',
        timestamp:new Date().toISOString(),payload:{value:65,unit:'C'}}
      const headers={'Content-Type':'application/json'}
      const key=process.env['OPS_KEY_'+deviceId]
      if(key)headers['X-Device-Key']=key
      const t=performance.now()
      const res=await fetch(api+'/events',{method:'POST',headers,
        body:JSON.stringify(sample),signal:AbortSignal.timeout(15000)})
      const result=await res.json()
      assert.equal(res.status,202,JSON.stringify(result))
      assert.equal(result.eventId,eventId)
      ids.push(eventId)
      elapsed.push(performance.now()-t)
    }
  }))
  const elapsedMs=performance.now()-start
  let health=await read('/operations')
  const waitingAtEnd=health.waiting
  while(health.waiting && performance.now()-start<120000) {
    await sleep(200)
    health=await read('/operations')
  }
  const done=performance.now()-start
  assert.equal(health.waiting,0)
  assert.equal(health.failed,0)
  const expected=new Set(ids)
  let cursor=''
  do {
    const page=await read('/history/events?limit=100&cursor='+encodeURIComponent(cursor))
    for(const row of page.items) if(expected.delete(row.id)) assert.equal(row.status,'COMPLETED')
    cursor=page.nextCursor
  } while(expected.size && cursor)
  assert.equal(expected.size,0)
  elapsed.sort((a,b)=>a-b)
  const pct=p=>+elapsed[Math.ceil(n*p)-1].toFixed(1)
  console.log(JSON.stringify({events:n,clients,acceptedPerSec:+(n*1000/elapsedMs).toFixed(1),
    p50Ms:pct(.5),p95Ms:pct(.95),waitingAtEnd,drainedMs:Math.round(done),completed:n,failed:health.failed}))
}
await batch(24)
await batch(total)
if(process.env.LOAD_SECOND_COUNT)await batch(Number(process.env.LOAD_SECOND_COUNT))
