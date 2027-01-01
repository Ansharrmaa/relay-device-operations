import React,{useState,useEffect,useRef} from 'react'
import {createRoot} from 'react-dom/client'
import './style.css'
import './relay.css'
type Row=Record<string,any>
type Snapshot={devices:Row[],incidents:Row[],events:Row[],rules:Row[],health:Row,now:number,recent:number,open:number,ack:number}
const api='/api/v1'
const tz=Intl.DateTimeFormat().resolvedOptions().timeZone||'local'
const time=(n:number)=>n?new Date(n).toLocaleTimeString('en-GB'):'—'
const labels=['Overview','Devices','Events','Rules','Incidents','Health']
const formatValue=(metric:string,value:any)=>{
 if(value==null)return '—'
 if(metric==='smoke_detected')return Number(value)>0?'Smoke':'Clear'
 return value+(metric==='battery'?'%':'°C')
}
const formatAge=(ms:number|null|undefined)=>{
 if(ms==null)return '—'
 if(ms<1000)return Math.round(ms)+'ms'
 return (ms/1000).toFixed(1)+'s'
}
const display=(e:Row)=>formatValue(e.kind,e.reading)
type Session={enabled:boolean,username?:string,role:string,csrf?:string}
let csrf=''
async function request(path:string,body?:Row,method=body?'POST':'GET'){
 const headers:Record<string,string>=body!==undefined?{'Content-Type':'application/json'}:{}
 if(csrf && method!=='GET')headers['X-CSRF-TOKEN']=csrf
 const r=await fetch(api+path,{method,headers,body:body!==undefined?JSON.stringify(body):undefined})
 if(r.status===401 && path!=='/auth/session')window.dispatchEvent(new Event('session-expired'))
 const text=await r.text()
 if(!r.ok){
   let problem:Row={}
   try{problem=JSON.parse(text)}catch{}
   const details=Object.entries(problem.fields||{}).map(([name,value])=>name+' '+value).join(', ')
   throw Error([problem.message||'Request failed ('+r.status+')',details].filter(Boolean).join(' '))
 }
 return text?JSON.parse(text):null
}
function Editor({rule,devices,save,cancel}:{rule:Row,devices:Row[],save:(body:Row)=>void,cancel:()=>void}){
 const [kind,choose]=useState(rule.kind||'THRESHOLD')
 const [metric,measure]=useState(rule.metric||'temperature')
 const [target,setTarget]=useState(rule.device||'')
 const [cmp,setCmp]=useState(rule.comparison||'GT')
 const [limit,setLimit]=useState(String(rule.threshold??80))
 const [duration,setDuration]=useState(String(rule.seconds||30))
 const [recipient,setRecipient]=useState(rule.recipient||'Asha')
 const scope=target||'all compatible devices'
 const unit=metric==='temperature'?'°C':'%'
 const preview=kind==='THRESHOLD'
   ?`Alert ${recipient||'operator'} when ${scope} reports ${metric} ${cmp==='GT'?'above':'below'} ${limit||'?'}${unit}. A reading of exactly ${limit||'?'}${unit} does not match.`
   :kind==='NAMED_EVENT'
   ?`Alert ${recipient||'operator'} when ${scope} reports smoke detected (true).`
   :`Alert ${recipient||'operator'} when ${scope} has no fresh contact for ${duration||'?'} seconds.`
 return <form onSubmit={e=>{
   e.preventDefault()
   const x=Object.fromEntries(new FormData(e.currentTarget))
   save({name:String(x.name||'').trim(),targetDeviceId:target||null,recipient:recipient.trim(),enabled:!!x.enabled,kind,
    expectedVersion:rule.version,eventType:kind==='THRESHOLD'?metric:kind==='NAMED_EVENT'?'smoke_detected':null,
    comparison:kind==='THRESHOLD'?cmp:undefined,limit:kind==='THRESHOLD'?Number(limit):undefined,durationSeconds:kind==='INACTIVITY'?Number(duration):undefined})
 }}>
 <h3>{rule.name?'Edit rule · version '+rule.version:'Create a rule'}</h3>
 <div className="fields">
 <label>Name<input name="name" required maxLength={100} defaultValue={rule.name}/></label>
 <label>Device<select value={target} onChange={e=>setTarget(e.target.value)}><option value="">All devices</option>{devices.map(d=><option key={d.id} value={d.id}>{d.site} · {d.id}</option>)}</select></label>
 <label>Type<select value={kind} onChange={e=>choose(e.target.value)}><option value="THRESHOLD">Threshold</option><option value="NAMED_EVENT">Smoke detected</option><option value="INACTIVITY">No contact</option></select></label>
 {kind==='THRESHOLD'&&<>
 <label>Reading<select value={metric} onChange={e=>measure(e.target.value)}><option value="temperature">Temperature</option><option value="battery">Battery</option></select></label>
 <label>Condition<select value={cmp} onChange={e=>setCmp(e.target.value)}><option value="GT">Above</option><option value="LT">Below</option></select></label>
 <label>Limit ({unit})<input type="number" step=".001" value={limit} onChange={e=>setLimit(e.target.value)} required/></label></>}
 {kind==='INACTIVITY'&&<label>Seconds<input type="number" min="1" max="31536000" value={duration} onChange={e=>setDuration(e.target.value)} required/></label>}
 <label>Inbox recipient<input value={recipient} onChange={e=>setRecipient(e.target.value)} maxLength={120} required/></label></div>
 <label><input type="checkbox" name="enabled" defaultChecked={rule.enabled??true}/> Enabled</label>
 <p><strong>Preview:</strong> {preview}{!target?' Applies fleet-wide to every compatible device.':''}</p>
 <p>Changes apply to future readings. Existing incidents remain active.</p>
 <button>Save rule</button> <button type="button" className="plain" onClick={cancel}>Cancel</button>
 </form>
}
function resolutionWarning(info:Row,now:number){
 const inc=info?.incident
 if(!inc || inc.state!=='ACKNOWLEDGED' || inc.kind==='INACTIVITY')return ''
 const latest=(info.latestReadings||[]).find((r:Row)=>r.kind===inc.metric)
 if(!latest)return 'No latest reading is available for this metric yet — verify recovery before resolving.'
 if(now-latest.captured>60000)return `Latest ${inc.metric} reading (${formatValue(inc.metric,latest.reading)}) is older than 60s — verify repair before resolving.`
 const val=Number(latest.reading)
 const violating=inc.kind==='NAMED_EVENT'
   ? val>0
   : inc.comparison==='GT' ? val>Number(inc.threshold) : val<Number(inc.threshold)
 return violating?`Warning: latest ${inc.metric} reading (${formatValue(inc.metric,latest.reading)}) still violates this rule. Confirm the repair or note why it is being closed.`:''
}
function RecoveryPanel({receiver,live,tick,onChanged}:{receiver:boolean,live:boolean,tick:number,onChanged:()=>void}){
 const [failedEvents,setFailedEvents]=useState<Row[]>([])
 const [failedNotes,setFailedNotes]=useState<Row[]>([])
 const [audit,setAudit]=useState<Row[]>([])
 const [reasons,setReasons]=useState<Record<string,string>>({})
 const [recError,setRecError]=useState(''),[recNotice,setRecNotice]=useState('')
 const [busyKey,setBusyKey]=useState('')
 async function loadAll(){
   try{
     const [ev,no,au]=await Promise.all([
       request('/operations/failures/events?limit=25'),
       request('/operations/failures/notifications?limit=25'),
       request('/operations/retries?limit=25')
     ])
     setFailedEvents(ev);setFailedNotes(no);setAudit(au);setRecError('')
   }catch(e){setRecError((e as Error).message)}
 }
 useEffect(()=>{loadAll()},[tick])
 async function loadOlderAudit(){
   const last=audit.at(-1)
   if(!last)return
   try{
     const more:Row[]=await request('/operations/retries?limit=25&before='+last.id)
     if(more.length)setAudit(prev=>[...prev,...more])
   }catch(e){setRecError((e as Error).message)}
 }
 async function retryJob(queue:'events'|'notifications',job:Row){
   const key=queue+':'+job.id
   const reason=(reasons[key]||'').trim()
   if(!reason){setRecError('Enter a reason before retrying.');return}
   setBusyKey(key);setRecError('');setRecNotice('')
   try{
     await request(`/operations/failures/${queue}/${encodeURIComponent(String(job.id))}/retry`,
       {expectedVersion:job.version,reason})
     setReasons(prev=>({...prev,[key]:''}))
     setRecNotice(`Requeued ${queue} job ${job.id}.`)
   }catch(e){setRecError((e as Error).message)}
   finally{setBusyKey('');await loadAll();onChanged()}
 }
 return <>
 <h3>Admin recovery</h3>
 {recError&&<p role="alert">{recError}</p>}
 {recNotice&&<p role="status">{recNotice}</p>}
 <h3>Failed events ({failedEvents.length})</h3>
 {!failedEvents.length?<p className="muted">No failed events waiting for recovery.</p>:failedEvents.map(job=>{
   const key='events:'+job.id
   return <div className="row" key={key}>
     <b>{job.id}</b>
     <span>{job.device} · {job.attempts} attempts · {job.error||'Processing failed'} · {time(job.created)}</span>
     <div className="retry-box">
       <input aria-label={'Retry reason for event '+job.id} placeholder="Reason for manual retry" maxLength={300}
         value={reasons[key]||''} onChange={e=>setReasons(p=>({...p,[key]:e.target.value}))}/>
       <button disabled={!live||busyKey===key} onClick={()=>retryJob('events',job)}>Retry event</button>
     </div>
   </div>
 })}
 <h3>Failed notifications ({failedNotes.length})</h3>
 {!receiver&&failedNotes.length>0&&<p role="status">Restore the receiver before retrying failed notifications.</p>}
 {!failedNotes.length?<p className="muted">No failed notifications waiting for recovery.</p>:failedNotes.map(job=>{
   const key='notifications:'+job.id
   return <div className="row" key={key}>
     <b>Incident #{job.id}</b>
     <span>{job.device} · {job.attempts} attempts · {job.error||'Delivery failed'} · {time(job.created)}</span>
     <div className="retry-box">
       <input aria-label={'Retry reason for notification '+job.id} placeholder="Reason for manual retry" maxLength={300}
         value={reasons[key]||''} onChange={e=>setReasons(p=>({...p,[key]:e.target.value}))}/>
       <button disabled={!live||!receiver||busyKey===key} onClick={()=>retryJob('notifications',job)}>Retry notification</button>
     </div>
   </div>
 })}
 <h3>Retry audit history</h3>
 {!audit.length?<p className="muted">No manual retries recorded yet.</p>:audit.map(entry=><div className="row" key={entry.id}>
   <b>#{entry.id} · {entry.queue} · {entry.jobId}</b>
   <span>{entry.actor} · {entry.previousAttempts} prior attempts · {entry.reason} · {time(entry.requested)}</span>
 </div>)}
 {audit.length>=25&&<button type="button" className="plain" onClick={loadOlderAudit}>Load older audit entries</button>}
 </>
}
const ROLE_PERMS:Record<string,{label:string,allowed:boolean}[]>={
 VIEWER:[
  {label:'Monitor overview, devices, events, incidents, rules & health',allowed:true},
  {label:'Acknowledge and resolve incidents',allowed:false},
  {label:'Create and edit alerting rules',allowed:false},
  {label:'Recover failed jobs & view retry audit',allowed:false},
  {label:'Register devices & rotate device keys',allowed:false},
  {label:'Access Actuator metrics & diagnostics',allowed:false}
 ],
 OPERATOR:[
  {label:'Monitor overview, devices, events, incidents, rules & health',allowed:true},
  {label:'Acknowledge and resolve incidents',allowed:true},
  {label:'Create and edit alerting rules',allowed:false},
  {label:'Recover failed jobs & view retry audit',allowed:false},
  {label:'Register devices & rotate device keys',allowed:false},
  {label:'Access Actuator metrics & diagnostics',allowed:false}
 ],
 ADMIN:[
  {label:'Monitor overview, devices, events, incidents, rules & health',allowed:true},
  {label:'Acknowledge and resolve incidents',allowed:true},
  {label:'Create and edit alerting rules',allowed:true},
  {label:'Recover failed jobs & view retry audit',allowed:true},
  {label:'Register devices & rotate device keys',allowed:true},
  {label:'Access Actuator metrics & diagnostics',allowed:true}
 ],
 DEMO:[
  {label:'Monitor overview, devices, events, incidents, rules & health',allowed:true},
  {label:'Acknowledge and resolve incidents (actor: Asha)',allowed:true},
  {label:'Create and edit alerting rules',allowed:true},
  {label:'Recover failed jobs & view retry audit (requires protected mode)',allowed:false},
  {label:'Register devices & rotate device keys (requires protected mode)',allowed:false},
  {label:'Access Actuator metrics & diagnostics (requires protected mode)',allowed:false}
 ]
}
function ProfilePanel({session,onClose,onLogout}:{session:Session,onClose:()=>void,onLogout:()=>void}){
 const perms=ROLE_PERMS[session.role]||ROLE_PERMS.VIEWER
 return <section className="profile-card" aria-label="Account profile">
 <div className="row">
  <div><small>ACCOUNT / PROFILE</small><h3>{session.enabled?(session.username||'Signed in'):'Demo operator'}<span className="role-pill">{session.role}</span></h3></div>
  <button type="button" className="plain" onClick={onClose}>Close profile</button>
 </div>
 <p className="muted">Mode: <b>{session.enabled?'Protected (BCrypt + CSRF + Session)':'Demo (local walkthrough)'}</b>{session.enabled&&' · Idle session timeout: 30 min'}</p>
 <ul className="perm-list">{perms.map(p=><li key={p.label} className={p.allowed?'perm-yes':'perm-no'}>{p.allowed?'✓':'✕'} {p.label}</li>)}</ul>
 <p className="muted">Accounts are configured via environment variables in this local prototype. Database-backed users, password updates, and SSO are planned for production.</p>
 {session.enabled&&<button type="button" className="plain" onClick={onLogout}>Sign out</button>}
 </section>
}
function DeviceAdminPanel({devices,live,onChanged}:{devices:Row[],live:boolean,onChanged:()=>void}){
 const [newId,setNewId]=useState(''),[newSite,setNewSite]=useState('')
 const [devError,setDevError]=useState(''),[devNotice,setDevNotice]=useState('')
 const [issuedKey,setIssuedKey]=useState<{deviceId:string,key:string}|null>(null)
 const [busyKey,setBusyKey]=useState('')
 async function register(e:React.FormEvent){
  e.preventDefault()
  setBusyKey('register');setDevError('');setDevNotice('');setIssuedKey(null)
  try{
   const res=await request('/devices',{id:newId.trim(),site:newSite.trim()})
   setIssuedKey({deviceId:res.deviceId,key:res.deviceKey})
   setDevNotice(`Registered device ${res.deviceId} (${res.site}).`)
   setNewId('');setNewSite('');onChanged()
  }catch(err){setDevError((err as Error).message)}
  finally{setBusyKey('')}
 }
 async function rotate(deviceId:string){
  setBusyKey('rotate:'+deviceId);setDevError('');setDevNotice('');setIssuedKey(null)
  try{
   const res=await request(`/devices/${encodeURIComponent(deviceId)}/rotate-key`,{})
   setIssuedKey({deviceId:res.deviceId,key:res.deviceKey})
   setDevNotice(`Rotated device key for ${res.deviceId}. Old key is now rejected.`)
  }catch(err){setDevError((err as Error).message)}
  finally{setBusyKey('')}
 }
 return <section>
  <h3>Device onboarding & key rotation</h3>
  {devError&&<p role="alert">{devError}</p>}
  {devNotice&&<p role="status">{devNotice}</p>}
  {issuedKey&&<div className="key-banner" role="status">
   <b>One-time key for {issuedKey.deviceId}:</b> <code>{issuedKey.key}</code>
   <p className="muted">Shown once — store it securely in the device environment (<code>X-Device-Key</code>). Only a SHA-256 hash is saved in MySQL.</p>
   <button type="button" className="plain" onClick={()=>navigator.clipboard?.writeText(issuedKey.key).catch(()=>{})}>Copy key</button>
  </div>}
  <form onSubmit={register} className="stack">
   <div className="fields">
    <label>Device ID<input placeholder="e.g. D4" pattern="[a-zA-Z0-9_-]{1,40}" maxLength={40} value={newId} onChange={e=>setNewId(e.target.value)} required/></label>
    <label>Site name<input placeholder="e.g. Bengaluru" maxLength={100} value={newSite} onChange={e=>setNewSite(e.target.value)} required/></label>
   </div>
   <button disabled={!live||busyKey==='register'}>Register device</button>
  </form>
  <div className="device-key-list">
   {devices.map(d=><div className="row" key={d.id}>
    <b>{d.site} · {d.id}</b>
    <span className="muted">SHA-256 key stored in DB</span>
    <button type="button" className="plain" disabled={!live||busyKey==='rotate:'+d.id} onClick={()=>rotate(d.id)}>Rotate key</button>
   </div>)}
  </div>
 </section>
}
function SessionGate(){
 const [session,setSession]=useState<Session>()
 const [message,setMessage]=useState(''),[busy,setBusy]=useState(false)
 async function refresh(preserveMessage=false){
   try{
     const result:Session=await request('/auth/session')
     csrf=result.csrf||''
     setSession(result)
   }catch{
     if(!preserveMessage)setMessage('Cannot connect to Relay. Check that the API is running.')
   }
 }
 useEffect(()=>{
   function expired(){setSession(undefined);setMessage('Your session ended. Please sign in again.');refresh(true)}
   window.addEventListener('session-expired',expired)
   refresh()
   return ()=>window.removeEventListener('session-expired',expired)
 },[])
 if(session?.role)return <App session={session} logout={async()=>{
   try{await request('/auth/logout',{});setSession(undefined);setMessage('');await refresh()}
   catch{setMessage('Sign out failed. Check your connection and retry.')}
 }} message={message}/>
 return <main><header><b>◈ &nbsp; RELAY</b></header><section>
 <h1>Sign in to Relay</h1>
 {message&&<p role="alert">{message}</p>}
 {!session?(message?<button onClick={()=>refresh()}>Retry</button>:<p>Connecting…</p>):
 <form onSubmit={async e=>{
   e.preventDefault()
   const fields=new FormData(e.currentTarget)
   setBusy(true);setMessage('')
   try{
     const r=await fetch(api+'/auth/login',{method:'POST',headers:{'X-CSRF-TOKEN':csrf},
       body:new URLSearchParams({username:String(fields.get('username')),password:String(fields.get('password'))})})
     if(!r.ok){
       setMessage(r.status===401?'Invalid username or password.'
         :r.status===429?'Too many failed attempts. Wait 30 seconds and try again.'
         :'Sign in failed. Please retry.')
       await refresh(true)
     }else{
       await refresh()
     }
   }catch{setMessage('Cannot reach the API. Please retry.')}
   finally{setBusy(false)}
 }}>
 <div className="fields"><label>Username<input name="username" autoComplete="username" required/></label>
 <label>Password<input name="password" type="password" autoComplete="current-password" required/></label></div>
 <button disabled={busy}>Sign in</button></form>}
 </section></main>
}
function App({session,logout,message}:{session:Session,logout:()=>void,message:string}){
 const admin=session.role==='ADMIN'||session.role==='DEMO'
 const isStrictAdmin=session.role==='ADMIN'
 const canAct=admin||session.role==='OPERATOR'
 const navLabels=isStrictAdmin?[...labels,'Admin']:labels
 const [data,update]=useState<Snapshot>()
 const [page,go]=useState('Overview'),[device,select]=useState(''),[issue,inspect]=useState<number>()
 const [profileOpen,setProfileOpen]=useState(false)
 const [note,write]=useState(''),[draft,edit]=useState<Row>(),[info,show]=useState<Row>()
 const [error,warn]=useState(''),[busy,lock]=useState(false),[live,online]=useState(false),[sseUp,setSseUp]=useState(false)
 const [trace,traceId]=useState(''),[state,filter]=useState('')
 const [historyTick,bumpHistory]=useState(0)
 const [historyError,setHistoryError]=useState(''),[detailError,setDetailError]=useState('')
 const detailPanel=useRef<HTMLElement>(null)
 const connected=useRef(false),seq=useRef(0)
 async function load(){
  const n=++seq.current
  try{
    const snapshot=await request('/overview')
    if(n===seq.current){update(snapshot);online(true);setSseUp(connected.current)}
  }catch{if(n===seq.current){online(false);setSseUp(false)}}
 }
 useEffect(()=>{
  const s=new EventSource(api+'/stream')
  function refresh(){
    load()
    bumpHistory(t=>t+1)
  }
  s.onopen=()=>{connected.current=true;setSseUp(true);refresh()}
  s.onerror=()=>{
    connected.current=false;setSseUp(false)
    if(session.enabled){
      request('/auth/session').then(res=>{if(!res?.role)window.dispatchEvent(new Event('session-expired'))}).catch(()=>{})
    }
  }
  s.onmessage=e=>{
    try{
      const msg=JSON.parse(e.data)
      if(Array.isArray(msg.changes)&&msg.changes.length)refresh()
    }catch{}
  }
  load()
  const t=setInterval(()=>connected.current?load():refresh(),5000)
  return ()=>{s.close();clearInterval(t)}
 },[session.enabled])
 const history=page==='Events'||page==='Incidents'
 const [cursors,turn]=useState<string[]>([])
 const [result,put]=useState<{items:Row[],nextCursor:string|null}>()
 const cursor=cursors.at(-1)||''
 useEffect(()=>{
   if(!history)return
   let active=true
   const query=new URLSearchParams({deviceId:device,state:page==='Events'?'':state,cursor,limit:'15'})
   request('/history/'+page.toLowerCase()+'?'+query)
     .then(r=>{if(active){put(r);setHistoryError('')}})
     .catch(e=>{if(active)setHistoryError(e.message)})
   return ()=>{active=false}
 },[page,device,state,cursor,cursor===''?historyTick:0])
 function reset(){turn([]);put(undefined);show(undefined);traceId('');inspect(undefined);setHistoryError('');setDetailError('')}
 const list=result?.items||[]
 const selected=page==='Incidents'&&issue!==undefined&&info?.incident?.id===issue?info.incident:undefined
 const selectedId=selected?.id
 useEffect(()=>{
   if(selectedId!==undefined)detailPanel.current?.focus()
 },[selectedId])
 useEffect(()=>{
   let active=true
   const path=page==='Events'&&trace?'/events/'+trace:page==='Incidents'&&issue?'/incidents/'+issue:''
   if(!path){setDetailError('');return}
   request(path).then(x=>{if(active){show(x);setDetailError('')}})
     .catch(e=>{if(active)setDetailError(e.message)})
   return ()=>{active=false}
 },[page,issue,trace,historyTick])
 async function command(path:string,body:Row,method='POST'){
   lock(true);warn('')
   try{await request(path,body,method);edit(undefined);write('');bumpHistory(t=>t+1)}
   catch(e){warn((e as Error).message);bumpHistory(t=>t+1)}
   finally{await load();lock(false)}
 }
 function navigate(p:string){go(p);reset();warn('');filter('')}
 function open(i:Row){
   if(page!=='Incidents')navigate('Incidents')
   if(issue===i.id){detailPanel.current?.focus();return}
   write('');setDetailError('')
   inspect(i.id)
 }
 const overview=page==='Overview'
 const status=(d:Row)=>!d.contact?'Never seen':data!.now-d.contact>=30000?'Offline':'Online'
 const incidents=overview?data?.incidents.filter(i=>(!device||i.device===device)&&i.state!=='RESOLVED')||[]:list
 const onlineCount=data?data.devices.filter(d=>status(d)==='Online').length:0
 const offlineCount=data?data.devices.filter(d=>status(d)==='Offline').length:0
 const neverSeenCount=data?data.devices.filter(d=>status(d)==='Never seen').length:0
 return <main><header><b>◈ &nbsp; RELAY</b><span>{!live?'Reconnecting · read only':sseUp?'● Connected':'● Connected · polling'} · {time(data?.now||0)} ({tz})</span></header>
 <div className="row session-bar"><span>{session.enabled?<>Signed in as <b>{session.username}</b></>:<span>Local walkthrough</span>}<span className="role-pill">{session.role}</span></span><div className="session-actions"><button type="button" className="plain" onClick={()=>setProfileOpen(p=>!p)}>{profileOpen?'Hide profile':'Profile'}</button>{session.enabled&&<button type="button" className="plain" onClick={logout}>Sign out</button>}</div></div>
 {profileOpen&&<ProfilePanel session={session} onClose={()=>setProfileOpen(false)} onLogout={logout}/>}
 {message&&<p role="alert">{message}</p>}
 <nav>{navLabels.map(p=><button key={p} aria-current={p===page?'page':undefined} onClick={()=>navigate(p)}>{p}</button>)}</nav>
 <div className="row title"><div><small>OPERATIONS / {page.toUpperCase()}</small><h1>{overview?'Device operations':page}</h1></div>
 {['Overview','Devices','Events','Incidents'].includes(page)&&<select aria-label="Filter devices" value={device} onChange={e=>{select(e.target.value);reset()}}><option value="">All sites</option>{data?.devices.map(d=><option key={d.id} value={d.id}>{d.site} · {d.id}</option>)}</select>}</div>
 {!live&&<p role="status">{data?'Connection interrupted. Last saved view shown.':'Connecting to the operations API…'} {!data&&<button type="button" className="plain" onClick={load}>Retry</button>}</p>}
 {error&&<p role="alert">{error}</p>}
 {history&&live&&historyError&&<p role="alert">Could not refresh the list. {historyError}</p>}
 {history&&live&&detailError&&<p role="alert">Could not refresh details. {detailError} <button onClick={()=>bumpHistory(t=>t+1)}>Retry</button></p>}
 {data&&<>
 {overview&&<div className="stats">{[['Registered',data.devices.length],['Online',onlineCount+' / '+data.devices.length],['Offline',offlineCount],['Never seen',neverSeenCount],['Open',data.open],['Acknowledged',data.ack],['Events · 5 min',data.recent]].map(([k,v])=><article key={k}><small>{k} · fleet</small><h2>{v}</h2></article>)}</div>}
 {(overview||page==='Devices')&&<section><h3>Device status</h3>
 {data.devices.filter(d=>!device||device===d.id).map(d=><div key={d.id} className="row">
 <b>{d.site} · {d.id}</b><span className={status(d)==='Online'?'good':''}>{status(d)} · {time(d.contact)}</span>
 <b>{d.temperature==null?'—':d.temperature+'°C'}</b><span>Temp {time(d.temperatureAt)}</span>
 {page==='Devices'&&<span>Battery {d.battery==null?'—':d.battery+'%'} ({time(d.batteryAt)}) · Smoke {d.smoke==null?'—':Number(d.smoke)>0?'Yes':'No'} ({time(d.smokeAt)})</span>}
 <button className="plain" onClick={()=>{select(d.id);navigate('Events')}}>History →</button></div>)}</section>}
 {admin&&data.health.demo&&overview&&<section><h3>Test a reading · {device||'D1'}</h3><fieldset disabled={!live||busy}>
 {[75,95,96,72].map(value=><button key={value} onClick={()=>command('/events',{eventId:crypto.randomUUID(),deviceId:device||'D1',timestamp:new Date().toISOString(),eventType:'temperature',payload:{value,unit:'C'}})}>Send {value}°C</button>)}</fieldset></section>}
 {(overview||page==='Incidents')&&<section><div className="row"><h3>{overview?'Needs attention':'Recent incidents'}</h3>
 {!overview&&<select value={state} aria-label="Incident state" onChange={e=>{filter(e.target.value);reset()}}><option value="">All states</option>{['OPEN','ACKNOWLEDGED','RESOLVED'].map(s=><option key={s}>{s}</option>)}</select>}</div>
 {issue!==undefined&&!selected&&!detailError&&<p>Loading incident #{issue}…</p>}
 {selected&&info&&<article ref={detailPanel} tabIndex={-1} aria-label={'Incident #'+selected.id}>
 <div className="row"><b>#{selected.id} · {selected.device} · {selected.name}</b>
 <strong className={selected.state==='OPEN'?'hot':''}>{selected.state}</strong>
 <button className="plain" onClick={()=>{inspect(undefined);show(undefined);write('')}}>Close details</button></div>
 <b>Rule {selected.rule_id} v{selected.opening_version} · opened {time(selected.opened)}</b>
 {info.evidence.map((e:Row)=><p key={e.id}>{time(e.checked)} · {e.reason} · {e.sample?formatValue(e.metric,e.reading)+' · '+e.sample:'Last contact '+time(e.last_contact)}</p>)}
 {info.actions.map((a:Row)=><p key={a.state}>{time(a.acted)} · {a.actor} · {a.state}{a.note?' · '+a.note:''}</p>)}
 {(()=>{const w=resolutionWarning(info,data.now);return w?<p role="status" className="hot">{w}</p>:null})()}
 {canAct&&selected.state!=='RESOLVED'&&<fieldset disabled={busy||!live||!!detailError}><input aria-label="Note" placeholder="Optional note" maxLength={500} value={note} onChange={e=>write(e.target.value)}/>
 <button onClick={()=>command('/incidents/'+selected.id+(selected.state==='OPEN'?'/acknowledge':'/resolve'),{note,expectedRevision:selected.revision})}>{selected.state==='OPEN'?'Acknowledge':'Confirm resolution'}</button></fieldset>}</article>}
 {!incidents.length&&(overview||result)&&<p>No incidents for this view.</p>}
 {incidents.map(i=><div key={i.id} className="row"><b>#{i.id} · {i.device} · {i.name}</b><strong className={i.state==='OPEN'?'hot':''}>{i.state}</strong><span>{i.matches} matches · {i.delivery||'Imported'}</span><button onClick={()=>open(i)}>Inspect</button></div>)}</section>}

 {(overview||page==='Events')&&<section><h3>{overview?'Latest arrivals':'Event history'}</h3>
 {page==='Events'&&result&&!list.length&&<p>No readings for this selection.</p>}
 {page==='Events'&&info?.sample?.id===trace&&<article><b>{trace}</b><p>Captured {time(info.sample.captured)} · Received {time(info.sample.received)} · {info.sample.reason||info.sample.status}</p>
 {info.decisions.map((d:Row)=><p key={d.id}>Rule {d.rule_id} v{d.version} · {d.reason} {d.incident?'· Incident #'+d.incident:''}</p>)}</article>}
 {(overview?data.events.filter(e=>!device||e.device===device).slice(0,6):list).map(e=><div key={e.id} className="row"><span>{new Date(e.received).toLocaleDateString()} · {time(e.received)} {e.replay?'· Replay':''}</span><b>{e.device} · {display(e)}</b><span>{e.reason||e.status}</span><button className="plain" onClick={()=>{if(overview)navigate('Events');traceId(e.id)}}>Trace</button></div>)}</section>}
 {history&&<div className="row"><button disabled={!cursors.length} onClick={()=>{turn(cursors.slice(0,-1));show(undefined);inspect(undefined);traceId('')}}>← Newer</button><span>Page {cursors.length+1}</span><button disabled={!result?.nextCursor} onClick={()=>{turn([...cursors,result!.nextCursor!]);put(undefined);show(undefined);inspect(undefined);traceId('')}}>Older →</button></div>}
 {page==='Rules'&&<section>{!admin&&<p>Only administrators can change rules.</p>}<fieldset disabled={!admin||busy||!live} className="stack">
 {draft?<Editor rule={draft} devices={data.devices} cancel={()=>edit(undefined)} save={body=>command('/rules'+(draft.rule_id?'/'+draft.rule_id:''),body,draft.rule_id?'PATCH':'POST')}/>:<button onClick={()=>edit({})}>+ New rule</button>}
 {data.rules.map(r=><div className="row" key={r.rule_id}><b>{r.name} · v{r.version}</b>
 <span>{r.device||'All devices'} · {r.seconds?r.seconds+'s silent':r.metric+(r.comparison?(r.comparison==='GT'?' > ':' < ')+r.threshold:'')} · {r.recipient}</span>
 <strong>{r.enabled?'Enabled':'Disabled'}</strong><button className="plain" disabled={!!draft} onClick={()=>edit(r)}>Edit</button></div>)}</fieldset></section>}
 {page==='Health'&&<section><h3>Background processing</h3>
 <div className="stats">
   <article><small>Worker</small><h2>{data.health.workerEnabled===false?'Paused':'Active'}</h2></article>
   <article><small>Last run age</small><h2>{formatAge(data.health.lastRunAgeMs)}</h2></article>
   <article><small>Pending events</small><h2>{data.health.waiting}</h2></article>
   <article><small>Oldest pending</small><h2>{formatAge(data.health.oldestPendingMs)}</h2></article>
   <article><small>Failed events</small><h2>{data.health.failed}</h2></article>
   <article><small>Pending / failed alerts</small><h2>{(data.health.notificationsPending??0)+' / '+(data.health.notificationsFailed??0)}</h2></article>
 </div>
 <p>Worker last ran {time(data.health.worker)} · {data.health.waiting} pending · {data.health.failed} failed</p>
 {admin&&data.health.demo&&<button disabled={!live||busy} onClick={()=>command('/demo/receiver?enabled='+!data.health.receiver,{})}>{data.health.receiver?'Pause demo inbox':'Restore demo inbox'}</button>}
 {isStrictAdmin
   ?<p className="muted">Failed-job recovery and device key management are in the <button type="button" className="plain" onClick={()=>navigate('Admin')}>Admin</button> tab.</p>
   :<p className="muted">{session.enabled?'Only administrators can inspect failed-job details or trigger manual retries.':'Failed-job recovery and device key management require protected mode (OPS_AUTH_ENABLED=true) signed in as admin.'}</p>}
 <h3>Recent notifications</h3>{data.health.deliveries.map((n:Row)=><div className="row" key={n.incident}><b>Incident #{n.incident} · {n.recipient}</b><span>{n.status} · {n.attempts} attempts</span>{n.error}</div>)}
 {data.health.demo&&<><h3>Demo inbox</h3>{(!data.health.inbox||!data.health.inbox.length)?<p>No delivered inbox messages yet.</p>:data.health.inbox.map((m:Row)=><div className="row" key={m.incident}><b>Incident #{m.incident} · {m.recipient}</b><span>Delivered {time(m.received)}</span></div>)}</>}</section>}
 {page==='Admin'&&isStrictAdmin&&<>
  <DeviceAdminPanel devices={data.devices} live={live} onChanged={()=>{bumpHistory(t=>t+1);load()}}/>
  <section><RecoveryPanel receiver={!!data.health.receiver} live={live} tick={historyTick} onChanged={()=>{bumpHistory(t=>t+1);load()}}/></section>
 </>}
 </>}
 </main>
}
createRoot(document.getElementById('root')!).render(<SessionGate/>)
