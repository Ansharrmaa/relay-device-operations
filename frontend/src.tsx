import React,{useState,useEffect,useRef} from 'react'
import {createRoot} from 'react-dom/client'
import './style.css'
import './relay.css'
type Row=Record<string,any>
type Snapshot={devices:Row[],incidents:Row[],events:Row[],rules:Row[],health:Row,now:number,recent:number,open:number,ack:number}
const api='/api/v1'
const time=(n:number)=>n?new Date(n).toLocaleTimeString('en-GB'):'—'
const labels=['Overview','Devices','Events','Rules','Incidents','Health']
const display=(e:Row)=>e.kind==='smoke_detected'?(e.reading?'Smoke':'Clear'):e.reading+(e.kind==='battery'?'%':'°C')
async function request(path:string,body?:Row,method=body?'POST':'GET'){
 const r=await fetch(api+path,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
 const text=await r.text()
 if(!r.ok){
   let problem:Row={}
   try{problem=JSON.parse(text)}catch{}
   const details=Object.entries(problem.fields||{}).map(([name,value])=>name+' '+value).join(', ')
   throw Error([problem.message||'Request failed ('+r.status+')',details].filter(Boolean).join(' '))
 }
 return text?JSON.parse(text):null
}
function Editor({rule,save,cancel}:{rule:Row,save:(body:Row)=>void,cancel:()=>void}){
 const [kind,choose]=useState(rule.kind||'THRESHOLD')
 const [metric,measure]=useState(rule.metric||'temperature')
 return <form onSubmit={e=>{
   e.preventDefault()
   const x=Object.fromEntries(new FormData(e.currentTarget))
   save({name:x.name,targetDeviceId:x.device||null,recipient:x.recipient,enabled:!!x.enabled,kind,
    expectedVersion:rule.version,eventType:kind==='THRESHOLD'?metric:kind==='NAMED_EVENT'?'smoke_detected':null,
    comparison:x.comparison,limit:x.limit!==undefined?Number(x.limit):undefined,durationSeconds:x.duration?Number(x.duration):undefined})
 }}>
 <h3>{rule.name?'Edit rule · version '+rule.version:'Create a rule'}</h3>
 <div className="fields">
 <label>Name<input name="name" required maxLength={100} defaultValue={rule.name}/></label>
 <label>Device<select name="device" defaultValue={rule.device||''}><option value="">All devices</option>{['D1','D2','D3'].map(d=><option key={d}>{d}</option>)}</select></label>
 <label>Type<select value={kind} onChange={e=>choose(e.target.value)}><option value="THRESHOLD">Threshold</option><option value="NAMED_EVENT">Smoke detected</option><option value="INACTIVITY">No contact</option></select></label>
 {kind==='THRESHOLD'&&<>
 <label>Reading<select value={metric} onChange={e=>measure(e.target.value)}><option value="temperature">Temperature</option><option value="battery">Battery</option></select></label>
 <label>Condition<select name="comparison" defaultValue={rule.comparison||'GT'}><option value="GT">Above</option><option value="LT">Below</option></select></label>
 <label>Limit ({metric==='temperature'?'°C':'%'})<input name="limit" type="number" step=".001" defaultValue={rule.threshold??80} required/></label></>}
 {kind==='INACTIVITY'&&<label>Seconds<input name="duration" type="number" min="1" defaultValue={rule.seconds||30} required/></label>}
 <label>Inbox recipient<input name="recipient" defaultValue={rule.recipient||'Asha'} maxLength={120} required/></label></div>
 <label><input type="checkbox" name="enabled" defaultChecked={rule.enabled??true}/> Enabled</label>
 <p>Changes apply to future readings. Existing incidents remain active.</p>
 <button>Save rule</button> <button type="button" className="plain" onClick={cancel}>Cancel</button>
 </form>
}
function App(){
 const [data,update]=useState<Snapshot>()
 const [page,go]=useState('Overview'),[device,select]=useState(''),[issue,inspect]=useState<number>()
 const [note,write]=useState(''),[draft,edit]=useState<Row>(),[info,show]=useState<Row>()
 const [error,warn]=useState(''),[busy,lock]=useState(false),[live,online]=useState(false)
 const [trace,traceId]=useState(''),[state,filter]=useState('')
 const connected=useRef(false),seq=useRef(0)
 async function load(){
  const n=++seq.current
  try{
    const snapshot=await request('/overview')
    if(n===seq.current){update(snapshot);online(connected.current)}
  }catch{online(false)}
 }
 useEffect(()=>{
  const s=new EventSource(api+'/stream')
  s.onopen=()=>{connected.current=true;load()}
  s.onerror=()=>{connected.current=false;online(false)}
  s.onmessage=e=>{if(JSON.parse(e.data).changes.length)load()}
  load()
  const t=setInterval(load,5000)
  return ()=>{s.close();clearInterval(t)}
 },[])
 const history=page==='Events'||page==='Incidents'
 const [cursors,turn]=useState<string[]>([])
 const [result,put]=useState<{items:Row[],nextCursor:string|null}>()
 const cursor=cursors.at(-1)||''
 useEffect(()=>{
   if(!history)return
   let active=true
   const query=new URLSearchParams({deviceId:device,state:page==='Events'?'':state,cursor,limit:'15'})
   request('/history/'+page.toLowerCase()+'?'+query).then(r=>{if(active)put(r)}).catch(e=>{if(active)warn(e.message)})
   return ()=>{active=false}
 },[page,device,state,cursor,data?.now])
 function reset(){turn([]);put(undefined);show(undefined);traceId('');inspect(undefined)}
 const list=result?.items||[]
 const current=list.find(i=>i.id===issue)
 useEffect(()=>{
   let active=true
   const path=page==='Events'&&trace?'/events/'+trace:page==='Incidents'&&issue?'/incidents/'+issue:''
   if(path)request(path).then(x=>{if(active)show(x)}).catch(e=>warn(e.message))
   return ()=>{active=false}
 },[page,issue,trace,current?.revision,data?.events.find(e=>e.id===trace)?.status])
 async function command(path:string,body:Row,method='POST'){
   lock(true);warn('')
   try{await request(path,body,method);edit(undefined);write('')}
   catch(e){warn((e as Error).message)}
   finally{await load();lock(false)}
 }
 function navigate(p:string){go(p);reset();warn('');filter('')}
 function open(i:Row){if(page!=='Incidents')navigate('Incidents');inspect(i.id);write('')}
 const overview=page==='Overview'
 const status=(d:Row)=>!d.contact?'Never seen':data!.now-d.contact>=30000?'Offline':'Online'
 const incidents=overview?data?.incidents.filter(i=>(!device||i.device===device)&&i.state!=='RESOLVED')||[]:list
 return <main><header><b>◈ &nbsp; RELAY</b><span>{live?'● Connected':'Reconnecting · read only'} · {time(data?.now||0)}</span></header>
 <nav>{labels.map(p=><button key={p} aria-current={p===page?'page':undefined} onClick={()=>navigate(p)}>{p}</button>)}</nav>
 <div className="row title"><div><small>OPERATIONS / {page.toUpperCase()}</small><h1>{overview?'Device operations':page}</h1></div>
 {['Overview','Devices','Events','Incidents'].includes(page)&&<select aria-label="Filter devices" value={device} onChange={e=>{select(e.target.value);reset()}}><option value="">All sites</option>{data?.devices.map(d=><option key={d.id} value={d.id}>{d.site} · {d.id}</option>)}</select>}</div>
 {!live&&<p role="status">{data?'Connection interrupted. Last saved view shown.':'Connecting to the operations API…'}</p>}
 {error&&<p role="alert">{error}</p>}
 {data&&<>
 {overview&&<div className="stats">{[['Online',data.devices.filter(d=>status(d)==='Online').length+' / '+data.devices.length],['Open',data.open],['Acknowledged',data.ack],['Events · 5 min',data.recent]].map(([k,v])=><article key={k}><small>{k} · fleet</small><h2>{v}</h2></article>)}</div>}
 {(overview||page==='Devices')&&<section><h3>Device status</h3>
 {data.devices.filter(d=>!device||device===d.id).map(d=><div key={d.id} className="row">
 <b>{d.site} · {d.id}</b><span className={status(d)==='Online'?'good':''}>{status(d)} · {time(d.contact)}</span>
 <b>{d.temperature==null?'—':d.temperature+'°C'}</b><span>Measured {time(d.measured)}</span>
 {page==='Devices'&&<span>Battery {d.battery==null?'—':d.battery+'%'} · Smoke {d.smoke==null?'—':d.smoke?'Yes':'No'}</span>}
 <button className="plain" onClick={()=>{select(d.id);navigate('Events')}}>History →</button></div>)}</section>}
 {data.health.demo&&overview&&<section><h3>Test a reading · {device||'D1'}</h3><fieldset disabled={!live||busy}>
 {[75,95,96,72].map(value=><button key={value} onClick={()=>command('/events',{eventId:crypto.randomUUID(),deviceId:device||'D1',timestamp:new Date().toISOString(),eventType:'temperature',payload:{value,unit:'C'}})}>Send {value}°C</button>)}</fieldset></section>}
 {(overview||page==='Incidents')&&<section><div className="row"><h3>{overview?'Needs attention':'Recent incidents'}</h3>
 {!overview&&<select value={state} aria-label="Incident state" onChange={e=>{filter(e.target.value);reset()}}><option value="">All states</option>{['OPEN','ACKNOWLEDGED','RESOLVED'].map(s=><option key={s}>{s}</option>)}</select>}</div>
 {!incidents.length&&<p>No incidents for this view.</p>}
 {incidents.map(i=><div key={i.id}>
 <div className="row"><b>#{i.id} · {i.device} · {i.name}</b><strong className={i.state==='OPEN'?'hot':''}>{i.state}</strong><span>{i.matches} matches · {i.delivery||'Imported'}</span><button onClick={()=>open(i)}>Inspect</button></div>
 {issue===i.id&&info&&info.incident?.id===i.id&&<article>
 <b>Rule {i.rule_id} v{i.opening_version} · opened {time(i.opened)}</b>
 {info.evidence.map((e:Row)=><p key={e.id}>{time(e.checked)} · {e.reason} · {e.sample?e.reading+' · '+e.sample:'Last contact '+time(e.last_contact)}</p>)}
 {info.actions.map((a:Row)=><p key={a.state}>{time(a.acted)} · {a.actor} · {a.state} · {a.note}</p>)}
 {i.state!=='RESOLVED'&&<fieldset disabled={busy||!live}><input aria-label="Note" placeholder="Optional note" maxLength={500} value={note} onChange={e=>write(e.target.value)}/>
 <button onClick={()=>command('/incidents/'+i.id+(i.state==='OPEN'?'/acknowledge':'/resolve'),{note,expectedRevision:i.revision})}>{i.state==='OPEN'?'Acknowledge':'Confirm resolution'}</button></fieldset>}</article>}</div>)}</section>}

 {(overview||page==='Events')&&<section><h3>{overview?'Latest arrivals':'Event history'}</h3>
 {page==='Events'&&result&&!list.length&&<p>No readings for this selection.</p>}
 {page==='Events'&&info?.sample?.id===trace&&<article><b>{trace}</b><p>Captured {time(info.sample.captured)} · Received {time(info.sample.received)} · {info.sample.reason||info.sample.status}</p>
 {info.decisions.map((d:Row)=><p key={d.id}>Rule {d.rule_id} v{d.version} · {d.reason} {d.incident?'· Incident #'+d.incident:''}</p>)}</article>}
 {(overview?data.events.filter(e=>!device||e.device===device).slice(0,6):list).map(e=><div key={e.id} className="row"><span>{new Date(e.received).toLocaleDateString()} · {time(e.received)} {e.replay?'· Replay':''}</span><b>{e.device} · {display(e)}</b><span>{e.reason||e.status}</span><button className="plain" onClick={()=>{if(overview)navigate('Events');traceId(e.id)}}>Trace</button></div>)}</section>}
 {history&&<div className="row"><button disabled={!cursors.length} onClick={()=>{turn(cursors.slice(0,-1));show(undefined);inspect(undefined);traceId('')}}>← Newer</button><span>Page {cursors.length+1}</span><button disabled={!result?.nextCursor} onClick={()=>{turn([...cursors,result!.nextCursor!]);put(undefined);show(undefined);inspect(undefined);traceId('')}}>Older →</button></div>}
 {page==='Rules'&&<section><fieldset disabled={busy||!live} className="stack">
 {draft?<Editor rule={draft} cancel={()=>edit(undefined)} save={body=>command('/rules'+(draft.rule_id?'/'+draft.rule_id:''),body,draft.rule_id?'PATCH':'POST')}/>:<button onClick={()=>edit({})}>+ New rule</button>}
 {data.rules.map(r=><div className="row" key={r.rule_id}><b>{r.name} · v{r.version}</b>
 <span>{r.device||'All devices'} · {r.seconds?r.seconds+'s silent':r.metric+(r.comparison?(r.comparison==='GT'?' > ':' < ')+r.threshold:'')} · {r.recipient}</span>
 <strong>{r.enabled?'Enabled':'Disabled'}</strong><button className="plain" disabled={!!draft} onClick={()=>edit(r)}>Edit</button></div>)}</fieldset></section>}
 {page==='Health'&&<section><h3>Background processing</h3>
 <p>Worker last ran {time(data.health.worker)} · {data.health.waiting} pending · {data.health.failed} failed</p>
 {data.health.demo&&<button disabled={!live||busy} onClick={()=>command('/demo/receiver?enabled='+!data.health.receiver,{})}>{data.health.receiver?'Pause demo inbox':'Restore demo inbox'}</button>}
 <h3>Recent notifications</h3>{data.health.deliveries.map((n:Row)=><div className="row" key={n.incident}><b>Incident #{n.incident} · {n.recipient}</b><span>{n.status} · {n.attempts} attempts</span>{n.error}</div>)}</section>}
 </>}
 </main>
}
createRoot(document.getElementById('root')!).render(<App/>)

