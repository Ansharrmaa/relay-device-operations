import assert from 'node:assert/strict'
const base=process.env.TEST_API
assert(base)
for(const [path,status] of [['/history/events?limit=101',422],['/history/incidents?cursor=no',400],['/history/events?deviceId=unknown',422],['/rules/1?version=1',200]]){
 const r=await fetch(base+path)
 assert.equal(r.status,status)
 if(status!==200)assert((await r.json()).traceId)
}
const result=await fetch(base+'/events',{method:'POST',headers:{'content-type':'application/json'},body:'x'.repeat(16385)})
assert.equal(result.status,413)
for(const kind of ['events','incidents']){
 let next='',seen=new Set()
 do{
  const r=await fetch(base+'/history/'+kind+'?limit=7&cursor='+encodeURIComponent(next))
  assert.equal(r.status,200)
  const page=await r.json()
  assert(page.items.length<=7)
  for(const row of page.items){assert(!seen.has(row.id));seen.add(row.id)}
  next=page.nextCursor
 }while(next)
 console.log('PASS distinct '+kind,seen.size)
}
console.log('PASS size, version, invalid filters and cursor checks')
