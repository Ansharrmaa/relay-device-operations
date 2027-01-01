import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdtemp, readdir, readFile, rmdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {setTimeout as sleep} from 'node:timers/promises'

const base = process.env.TEST_API
assert(/^http:\/\/127\.0\.0\.1:\d+\/api\/v1$/.test(base), 'Set TEST_API to a disposable loopback API ending in /api/v1')
async function api(path, body, method = body ? 'POST' : 'GET') {
  const res = await fetch(base + path, {
    method, headers: body ? {'Content-Type':'application/json'} : {},
    body: JSON.stringify(body), signal: AbortSignal.timeout(10000)
  })
  assert(res.ok, path + ' failed with ' + res.status)
  return res.json()
}
const overview = await api('/overview')
assert(overview.health.demo && !overview.open && !overview.ack, 'Use an idle demo instance with no active cases')
const dir = await mkdtemp(join(tmpdir(), 'relay-replay-'))
const buffer = join(dir, '.simulator', 'D2')
const src = fileURLToPath(new URL('../simulator/Simulator.java', import.meta.url))
const sim = spawn('java', [src], {
  cwd: dir, windowsHide: true, env: {...process.env, API_URL:base, DEVICES:'D2'}
})
const exited = once(sim, 'exit')
let output = ''
sim.stdout.on('data', chunk => { output += chunk })
sim.stderr.on('data', chunk => process.stderr.write(chunk))
async function waitFor(check) {
  for (let i=0; i<150; i++) {
    if (await check()) return
    assert.equal(sim.exitCode, null, 'Simulator exited early')
    await sleep(200)
  }
  throw Error('Timeout waiting for ' + check + '\n' + output.slice(-300))
}
const rule = {name:'D2 replay check', kind:'INACTIVITY', targetDeviceId:'D2',
  durationSeconds:30, enabled:true, recipient:'Test'}
let created
try {
  await waitFor(() => output.includes('D2 normal buffered=0'))
  created = await api('/rules',rule)
  sim.stdin.write('D2 off\n')
  await waitFor(() => output.includes('D2 off buffered=0'))
  const started = Date.now()
  const contact = async () => (await api('/overview')).devices.find(d => d.id==='D2').contact
  const before = await contact()
  console.log('D2 offline, testing three minutes of real five-second sampling')
  // Sample between five-second ticks so we can snapshot the files before the drain.
  await sleep(181500)
  assert.equal(await contact(),before,'Contact advanced during the outage')
  const files = (await readdir(buffer)).filter(f => f.endsWith('.buffer'))
  const pending = await Promise.all(files.map(async f => JSON.parse(await readFile(join(buffer,f),'utf8'))))
  const ids = new Set(pending.map(e=>e.eventId))
  assert.equal(ids.size, files.length)
  assert(ids.size >= 36 && pending.every(e => e.replay && e.deviceId==='D2'))
  const outage = (await api('/overview')).incidents.filter(i=>i.rule_id===created.rule_id)
  assert.equal(outage.length,1)
  assert.equal(outage[0].matches,1)
  console.log('Offline seconds', Math.floor((Date.now()-started)/1000), 'buffered', ids.size, 'one inactivity incident')
  sim.stdin.write('D2 on\n')
  // The five-second sampler can enqueue another reading mid-drain.
  await waitFor(async () => output.includes('D2 on buffered=') &&
    !(await readdir(buffer)).some(name=>name.endsWith('.buffer')))
  await waitFor(async () => (await api('/overview')).health.waiting === 0)
  assert((await contact()) > before)
  assert(!(await readdir(buffer)).some(name=>name.endsWith('.bad')))
  // Redeliver each original payload and verify all IDs against durable history.
  for (const event of pending) assert.equal((await api('/events',event)).duplicate,true)
  const counts = new Map()
  let cursor = ''
  do {
    const page = await api('/history/events?deviceId=D2&limit=100&cursor='+encodeURIComponent(cursor))
    for (const sample of page.items) {
      if (!ids.has(sample.id)) continue
      assert.equal(sample.status,'COMPLETED')
      assert(sample.replay)
      counts.set(sample.id,(counts.get(sample.id)||0)+1)
    }
    cursor = page.nextCursor
  } while (cursor)
  assert.equal(counts.size, ids.size)
  for (const count of counts.values()) assert.equal(count,1)
  const end = await api('/overview')
  assert.equal(end.health.failed,0)
  assert.equal(end.incidents.filter(i=>i.rule_id===created.rule_id).length,1)
  const path = '/incidents/'+outage[0].id
  const ack = await api(path+'/acknowledge',{expectedRevision:outage[0].revision})
  await api(path+'/resolve',{expectedRevision:ack.revision,note:'Replay verified'})
  console.log('PASS',ids.size,'distinct completed replays, each stored once after duplicate delivery, zero failed jobs')
} finally {
  sim.stdin.end('quit\n')
  const timer = setTimeout(()=>sim.kill(),5000)
  await exited
  clearTimeout(timer)
  if (created) await api('/rules/'+created.rule_id,{...rule,enabled:false,expectedVersion:1},'PATCH')
  // Remove only empty temporary folders. Retain any unconfirmed messages for inspection.
  for (const folder of [buffer,join(dir,'.simulator'),dir]) await rmdir(folder).catch(()=>{})
}
