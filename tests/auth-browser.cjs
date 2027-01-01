const {chromium}=require('playwright-core')
const assert=require('node:assert/strict')
const {randomUUID}=require('node:crypto')

const url=process.env.TEST_UI||'http://127.0.0.1:4173/'
assert(/^http:\/\/127\.0\.0\.1:\d+\/$/.test(url),'Use a loopback isolated UI URL ending with /')
for(const k of ['OPS_ADMIN_PASSWORD','OPS_OPERATOR_PASSWORD','OPS_VIEWER_PASSWORD','OPS_KEY_D1']){
  assert(process.env[k],'Missing '+k)
}
const api=url+'api/v1'
const btn=(p,name)=>p.getByRole('button',{name,exact:true})
const navBtn=(p,name)=>p.locator('nav:visible').getByRole('button',{name:new RegExp('^'+name+'(\\s|\\d|$)')}).first()

async function signIn(page,username,password){
  await page.getByRole('heading',{name:'Sign in to Relay'}).waitFor()
  await page.getByLabel('Username').fill(username)
  await page.getByLabel('Password').fill(password)
  await btn(page,'Sign in').click()
}

async function main(){
  const browser=await chromium.launch({
    executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless:true
  })
  try{
    const ctx=await browser.newContext()
    const page=await ctx.newPage()
    page.setDefaultTimeout(20000)
    await page.goto(url)

    // 1. Bad password rejected
    await signIn(page,'viewer','definitely-wrong-password')
    await page.getByText('Invalid username or password.').waitFor()
    console.log('PASS login rejects invalid password')

    // 2. Mobile 390px login page
    await page.setViewportSize({width:390,height:844})
    assert.equal(await page.locator('body').evaluate(b=>b.scrollWidth),390,'login 390px')
    await page.setViewportSize({width:1280,height:900})

    // 3. Viewer is read-only
    await signIn(page,'viewer',process.env.OPS_VIEWER_PASSWORD)
    await page.getByText(/● Connected/).waitFor()
    await page.getByText(/VIEWER/).waitFor()
    await navBtn(page,'Rules').click()
    await page.getByText('Only administrators can change rules.').waitFor()
    assert(await btn(page,'+ New rule').isDisabled())
    await navBtn(page,'Health').click()
    await page.getByText(/Only administrators can inspect failed-job details/).waitFor()
    assert.equal(await page.locator('nav:visible').getByRole('button',{name:/^Admin/}).count(),0)
    await btn(page,'Profile').click()
    await page.getByLabel('Account profile').waitFor()
    await page.getByText(/Protected \(BCrypt \+ CSRF \+ Session\)/).waitFor()
    await btn(page,'Close profile').click()
    await btn(page,'Sign out').click()
    await page.getByRole('heading',{name:'Sign in to Relay'}).waitFor()
    console.log('PASS viewer read-only permissions, profile panel, and sign out')

    // 4. Send high reading with D1 device key, Operator acknowledges
    const eventRes=await fetch(api+'/events',{
      method:'POST',
      headers:{'Content-Type':'application/json','X-Device-Key':process.env.OPS_KEY_D1},
      body:JSON.stringify({eventId:randomUUID(),deviceId:'D1',timestamp:new Date().toISOString(),
        eventType:'temperature',payload:{value:95,unit:'C'}})
    })
    assert.equal(eventRes.status,202)
    await signIn(page,'operator',process.env.OPS_OPERATOR_PASSWORD)
    await page.getByText(/● Connected/).waitFor()
    await page.getByText(/OPERATOR/).waitFor()
    await navBtn(page,'Rules').click()
    assert(await btn(page,'+ New rule').isDisabled())
    await navBtn(page,'Incidents').click()
    await btn(page,'Inspect').first().click()
    await btn(page,'Acknowledge').click()
    await page.getByText(/ACKNOWLEDGED by operator/).waitFor()
    await navBtn(page,'Health').click()
    await page.getByText(/Only administrators can inspect failed-job details/).waitFor()
    assert.equal(await page.locator('nav:visible').getByRole('button',{name:/^Admin/}).count(),0)
    await btn(page,'Sign out').click()
    console.log('PASS operator acknowledge attribution and RBAC boundaries')

    // 5. Admin sees Admin tab (device onboarding + key rotation + recovery), checks mobile width
    await signIn(page,'admin',process.env.OPS_ADMIN_PASSWORD)
    await page.getByText(/● Connected/).waitFor()
    await page.getByText(/ADMIN/).waitFor()
    await navBtn(page,'Admin').click()
    await page.getByRole('heading',{name:'Admin recovery'}).waitFor()
    await page.getByRole('heading',{name:'Device onboarding & key rotation'}).waitFor()
    const newDev='DBRW_'+Math.floor(Math.random()*9000+1000)
    await page.getByLabel('Device ID').fill(newDev)
    await page.getByLabel('Site name').fill('Bengaluru')
    await btn(page,'Register device').click()
    await page.getByText('One-time key for '+newDev+':').waitFor()
    if(process.env.RECOVERY_EVENT_ID){
      const id=process.env.RECOVERY_EVENT_ID
      await page.getByText(id).waitFor()
      await page.getByLabel('Retry reason for event '+id).fill('Browser recovery verified')
      await btn(page,'Retry event').first().click()
      await page.getByText('Requeued events job '+id+'.').waitFor()
      await page.getByText('Browser recovery verified').waitFor()
      console.log('PASS admin browser retry of failed event and audit display')
    }
    // Mobile 390px check across Overview, Health, Admin, Incidents, and Rules
    await page.setViewportSize({width:390,height:844})
    for(const section of ['Overview','Health','Admin','Incidents','Rules']){
      await page.locator('nav:visible').getByRole('button',{name:new RegExp('^'+section)}).first().click()
      await page.waitForTimeout(300)
      assert.equal(await page.locator('body').evaluate(b=>b.scrollWidth),390,section+' 390px')
    }
    console.log('PASS admin tab, device onboarding, profile, and 390px mobile widths')
    await page.setViewportSize({width:1280,height:900})

    // Resolve the test incident cleanly
    await navBtn(page,'Incidents').click()
    await btn(page,'Inspect').first().click()
    await btn(page,'Confirm resolution').click()
    await page.getByText(/RESOLVED by admin/).waitFor()
    await btn(page,'Sign out').click()
    await page.getByRole('heading',{name:'Sign in to Relay'}).waitFor()
    console.log('PASS admin resolution and sign out')
  }finally{
    await browser.close()
  }
}
main().catch(e=>{console.error(e);process.exitCode=1})
