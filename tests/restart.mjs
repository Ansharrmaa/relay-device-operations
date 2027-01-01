import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
const base='http://127.0.0.1:8097/api/v1'
if(!process.env.SPRING_DATASOURCE_URL?.includes('127.0.0.1:33842/'))throw Error('Requires isolated test database on 33842')
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function run(enabled,check){
 const proc=spawn(process.env.JAVA_HOME+'/bin/java.exe',['-jar','backend/target/operations-0.1.0.jar','--server.port=8097','--ops.worker='+enabled],{windowsHide:true,stdio:'inherit'})
 try{
 for(let n=0;n<90;n++){
   await sleep(500)
   if(proc.exitCode!==null)throw Error('Test API exited')
   if(await fetch(base+'/operations').then(r=>r.ok).catch(()=>false)){await check();return}
 }
 throw Error('Startup timeout')
 }finally{if(proc.exitCode===null){const done=once(proc,'exit');proc.kill();await done}}
}
const id=randomUUID()
const status=async()=> (await (await fetch(base+'/events/'+id)).json()).sample.status
await run(false,async()=>{
 const res=await fetch(base+'/events',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({eventId:id,deviceId:'D1',timestamp:new Date().toISOString(),eventType:'temperature',payload:{value:75,unit:'C'}})})
 assert.equal(res.status,202)
 assert.equal(await status(),'PENDING')
 console.log('PASS accepted pending reading with worker disabled')
})
await run(true,async()=>{
 for(let i=0;i<20&&await status()!=='COMPLETED';i++)await sleep(500)
 assert.equal(await status(),'COMPLETED')
 console.log('PASS processed same reading after Java restart')
})
