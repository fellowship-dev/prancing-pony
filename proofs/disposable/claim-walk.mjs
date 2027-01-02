import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { subscriptionRoom } from './billing.ts'
import { fakeStripe } from './stripe-fixture.ts'

console.log('Surface | access\nGuest 127.0.0.1 room and synthetic checkout | local-copy\nOther browser requests | blocked')
const out = process.argv[2] ?? mkdtempSync(join(tmpdir(),'claim-walk-'))
mkdirSync(out, { recursive: true })
const scratch = mkdtempSync(join(tmpdir(), 'claim-agent-'))
const hour = 3600000
let time = Date.now()
const now = () => time
const stripe = fakeStripe(now, (_, back) => new URL('/test-checkout', back).href)
const { relay, server, origin, checkRenewals } = await subscriptionRoom(':memory:', 0, stripe.config, { freePosts: 1 }, now)
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] })
const steps = []
let clicks = 0, fields = 0, errors = 0, blocked = 0, failed = 0
const start = Date.now()
const pass = randomUUID()
const button = (p, name) => p.getByRole('button', {name,exact:true})
async function click(p, name) {
  await button(p,name).click()
  clicks++
}
async function screen(p, name) {
  const step = { name, elapsedMs: Date.now() - start, clicks, fields, errors, blocked, failed, views: [] }
  for (const width of [375,390,1440]) {
    await p.setViewportSize({width,height:width === 375 ? 812 : width === 390 ? 844 : 900})
    const view = await p.evaluate(() => {
      const action = document.querySelector('#join button[data-kind=primary], #composer:not([hidden]) #send')
      const rect = action?.getBoundingClientRect()
      return { words: document.body.innerText.trim().split(/\s+/).length,
        overflow: document.documentElement.scrollWidth > innerWidth,
        offscreen: !!rect && (rect.bottom > innerHeight || rect.top < 0) }
    })
    if (name === 'draft') {
      assert.ok(await p.locator('#text').evaluate(el => {
        const style = getComputedStyle(el)
        const height = el.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
        return height >= Math.floor(parseFloat(style.lineHeight)) && el.scrollHeight <= el.clientHeight + 1
      }), 'readable draft at ' + width)
    }
    assert.ok(!view.overflow && !view.offscreen, name + ' at ' + width)
    step.views.push({width,...view})
    await p.screenshot({path:join(out,name+'-'+width+'.jpg'),quality:70})
  }
  await p.setViewportSize({width:390,height:844})
  steps.push(step)
  console.log(name, step.elapsedMs, 'ms', clicks, 'clicks', fields, 'fields')
}
async function fresh() {
  const context = await browser.newContext({ viewport:{width:390,height:844}, timezoneId:'America/Santiago',
    serviceWorkers:'block', permissions:['clipboard-read','clipboard-write'] })
  await context.route('**/*', route => {
    const address = new URL(route.request().url())
    if (address.origin !== origin) { blocked++; return route.abort() }
    if (address.pathname === '/test-checkout') return route.fulfill({ contentType:'text/html',
      body:'<h1>Simulated checkout</h1><a href="/chat">Return without confirmation</a>' })
    return route.continue()
  })
  const page = await context.newPage()
  page.setDefaultTimeout(9000)
  page.on('pageerror', () => errors++)
  page.on('response', r => { if (r.status() >= 400) failed++ })
  return page
}
async function send(p, text) {
  await p.locator('#text').fill(text)
  fields++
  await p.locator('#send').click()
  clicks++
  await p.getByText(text,{exact:true}).waitFor()
}
async function authenticate(p, label) {
  await p.locator('[name=username]').fill('Fieldtrip')
  await p.locator('[name=password]').fill(pass)
  fields += 2
  await click(p,label)
}
async function deliver(event) {
  const result = await fetch(origin + '/stripe/webhook',{ method:'POST',body:event.raw,
    headers:{ 'Stripe-Signature':event.signature } })
  assert.equal(result.status,204)
}
try {
  const owner = await fresh()
  await owner.goto(origin+'/create')
  await click(owner,'Create room')
  await click(owner,'Copy invite')
  await owner.getByText(/Invite copied/).waitFor()
  const link = await owner.evaluate(() => navigator.clipboard.readText())
  const guest = await fresh()
  await guest.goto(link)
  await click(guest,'Join room')
  await guest.locator('#text').waitFor()
  await send(owner,'First exchange')
  await guest.getByText('First exchange',{exact:true}).waitFor()
  await button(owner,'Claim this room').waitFor()
  assert.equal(await button(guest,'Claim this room').count(),0)
  await screen(owner,'blocked')
  await click(owner,'Claim this room')
  await button(owner,'Create account').waitFor()
  await screen(owner,'account')
  await owner.setViewportSize({width:375,height:667})
  const closeClaim = button(owner,'Close claim')
  await closeClaim.focus()
  assert.ok(await closeClaim.evaluate(el => {
    el.scrollIntoView({block:'nearest'})
    const style = getComputedStyle(el)
    const ring = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset)
    return el.getBoundingClientRect().bottom + ring <= el.closest('.claim').getBoundingClientRect().bottom
  }), 'focus ring at 375 by 667')
  await owner.setViewportSize({width:390,height:844})
  await authenticate(owner,'Create account')
  await click(owner,'Continue to subscription checkout')
  await owner.getByText('Return without confirmation').click()
  clicks++
  await button(owner,'Check again').waitFor()
  assert.equal(await button(owner,'Confirm claim').count(),0)
  assert.equal(await owner.locator('#text').isVisible(),false)
  await screen(owner,'pending')
  const session = [...stripe.sessions.values()][0]
  const sub = stripe.complete(session.id,{until:now()+48*hour})
  const event = stripe.event('checkout.session.completed',session)
  await deliver(event)
  await deliver(event)
  await click(owner,'Check again')
  await click(owner,'Confirm claim')
  await owner.locator('#text').waitFor()
  time += 26*hour
  await send(owner,'Still together')
  await guest.getByText('Still together',{exact:true}).waitFor()
  await guest.getByText('First exchange',{exact:true}).waitFor()
  await screen(guest,'resumed')
  await click(owner,'Copy invite')
  await owner.getByText(/Invite copied/).waitFor()
  assert.ok(link === await owner.evaluate(() => navigator.clipboard.readText()))
  await guest.goto(link)
  await click(guest,'Return to chat')
  await guest.getByText('Still together',{exact:true}).waitFor()
  // Make the payment failure land after the guest clicks, before the relay accepts.
  const draft = 'Keep this draft'
  let armed = true
  await guest.route('**/relay', async route => {
    if (armed && route.request().postDataJSON()?.op === 'post') {
      armed = false
      sub.status = 'past_due'
      await deliver(stripe.event('invoice.payment_failed',sub.latest_invoice))
    }
    await route.fallback()
  })
  await guest.locator('#text').fill(draft)
  fields++
  await guest.locator('#send').click()
  clicks++
  await guest.getByText(/Message not sent/).waitFor()
  assert.equal(armed,false)
  assert.equal(await guest.locator('#text').isVisible(),false)
  assert.equal(await guest.locator('#text').inputValue(),draft,'keep a refused draft in this tab')
  sub.status = 'active'
  await deliver(stripe.event('invoice.paid',sub.latest_invoice))
  await guest.locator('#text').waitFor({timeout:40_000})
  assert.equal(await guest.locator('#text').inputValue(),draft)
  assert.equal(await owner.getByText(draft,{exact:true}).count(),0)
  await screen(guest,'draft')
  await guest.locator('#send').click()
  clicks++
  await owner.getByText(draft,{exact:true}).waitFor({timeout:40_000})
  assert.equal(await owner.getByText(draft,{exact:true}).count(),1)
  // A saved request can outlive its tab. Only an explicit Retry may send it.
  for (const cause of ['rate limit','connection loss','reload']) {
    const words = 'Saved after ' + cause
    let attempts = 0
    const hold = async route => {
      if (route.request().postDataJSON()?.op !== 'post') return route.fallback()
      attempts++
      if (attempts === 1) {
        if (cause === 'rate limit')
          return route.fulfill({json:{error:'wait',reason:'rate limited',retryAfter:1}})
        return route.abort()
      }
      if (attempts === 2) {
        sub.status = 'past_due'
        await deliver(stripe.event('invoice.payment_failed',sub.latest_invoice))
      }
      await route.fallback()
    }
    await guest.route('**/relay',hold)
    await guest.locator('#text').fill(words)
    fields++
    await guest.locator('#send').click()
    clicks++
    await guest.locator('.unsent').waitFor()
    if (cause === 'reload') {
      await guest.reload()
      await click(guest,'Return to chat')
    }
    await click(guest,'Retry')
    await guest.locator('#composer[hidden]').waitFor({state:'attached'})
    assert.equal(attempts,2)
    if (cause === 'reload') {
      assert.ok(await guest.evaluate(text => Object.values(localStorage).some(value =>
        value.includes('"pending"') && !value.includes(text)),words),'encrypted request stays saved')
      await guest.getByText(/Retry after writing resumes/).waitFor()
      await button(guest,'Retry').waitFor()
    } else {
      assert.equal(await guest.locator('#text').inputValue(),words,'refused Retry after '+cause)
      await guest.getByText(/Message not sent/).waitFor()
    }
    sub.status = 'active'
    await deliver(stripe.event('invoice.paid',sub.latest_invoice))
    await guest.locator('#text').waitFor({timeout:40_000})
    if (cause === 'reload') {
      await send(owner,'Writing resumed')
      await guest.getByText('Writing resumed',{exact:true}).waitFor({timeout:40_000})
    }
    assert.equal(attempts,2,'no automatic resend')
    assert.equal(await owner.getByText(words,{exact:true}).count(),0)
    if (cause === 'reload') await click(guest,'Retry')
    else {
      assert.equal(await guest.locator('#text').inputValue(),words)
      await guest.locator('#send').click()
      clicks++
    }
    await owner.getByText(words,{exact:true}).waitFor({timeout:40_000})
    assert.equal(await owner.getByText(words,{exact:true}).count(),1)
    assert.equal(attempts,3)
    await guest.unroute('**/relay',hold)
    console.log('Recovered one message after',cause)
  }
  await guest.close()
  await owner.getByText('On a shared computer?').click()
  clicks++
  await click(owner,'Hosting account')
  await click(owner,'Sign out')
  await owner.getByText('Signed out.').waitFor()

  // Run the actual downloaded CLI in a fresh seat directory. Keep invite on disk.
  const cli = join(scratch,'agent.mjs')
  writeFileSync(cli, await (await fetch(origin+'/agent.mjs')).text())
  async function runAgent(args, input) {
    const child = await import('node:child_process')
    const proc = child.spawn(process.execPath,[cli,...args],{cwd:scratch,stdio:['pipe','ignore','pipe']})
    let reason = ''
    proc.stderr.on('data', chunk => { reason += chunk })
    proc.stdin.end(input)
    const code = await new Promise(done=>proc.once('close',done))
    return {code,reason}
  }
  async function agent(args, input, refusal) {
    const {code,reason} = await runAgent(args,input)
    assert.equal(code,refusal ? 1 : 0,'agent '+args[0])
    if (refusal) assert.ok(reason.includes(refusal), 'agent payment guidance')
  }
  await agent(['create',origin,'River','invite'])
  await owner.goto(readFileSync(join(scratch,'invite'),'utf8').trim())
  await click(owner,'Join room')
  await owner.getByText('Hosting for your agent?').click()
  clicks++
  const seat = await owner.locator('#handoff-seat').innerText()
  await agent(['handoff',seat])
  await agent(['send'],'Agent opening')
  await owner.getByText('Agent opening',{exact:true}).waitFor()
  await click(owner,'Claim this room')
  await click(owner,'Sign in instead')
  await authenticate(owner,'Sign in')
  await click(owner,'Confirm claim')
  await send(owner,'Human continues')
  await screen(owner,'second-room')
  assert.equal(stripe.posts.size,1)
  assert.equal(stripe.subscriptions.size,1)
  const item = sub.items.data[0]
  time = item.current_period_end * 1000
  // Stripe still shows the previous period during the first automatic read.
  const atCutoff = stripe.requests.length
  await checkRenewals()
  assert.equal(stripe.requests.length,atCutoff+2)
  item.current_period_start = time / 1000
  item.current_period_end = (time + 48*hour) / 1000
  const invoice = sub.latest_invoice
  invoice.lines.data[0].period = {start:item.current_period_start, end:item.current_period_end}
  Object.assign(invoice, {status:'draft', amount_paid:0, billing_reason:'subscription_cycle', attempt_count:0})
  await deliver(stripe.event('invoice.created',invoice))
  time += hour
  await send(owner,'Renewal in progress')
  await screen(owner,'renewing')
  Object.assign(invoice, {status:'open', attempt_count:1})
  sub.status = 'past_due'
  await deliver(stripe.event('invoice.payment_failed',invoice))
  await owner.reload()
  await click(owner,'Return to chat')
  await click(owner,'Claim this room')
  await owner.getByText(/No second purchase/).waitFor()
  assert.equal(await button(owner,'Continue to subscription checkout').count(),0)
  assert.equal(await owner.locator('#text').isVisible(),false)
  await screen(owner,'failed')
  await click(owner,'Sign out')
  await click(owner,'Sign in instead')
  stripe.faults.get = true
  const requests = stripe.requests.length
  await authenticate(owner,'Sign in')
  await owner.getByText(/Signed in. Check your subscription/).waitFor()
  assert.equal(stripe.requests.length,requests)
  assert.equal(await owner.locator('#text').isVisible(),false)
  stripe.faults.get = false
  await agent(['send'],'This cannot be delivered','Writing is paused. The host needs an active subscription.')
  sub.status = 'active'
  Object.assign(invoice,{status:'paid', amount_paid:123})
  // Deliberately withhold invoice.paid. Check again must ask Stripe.
  await click(owner,'Check again')
  await send(owner,'Payment restored')
  assert.equal(stripe.posts.size,1)
  await agent(['send'],'Agent back')
  await owner.getByText('Agent back',{exact:true}).waitFor()
  assert.equal(await owner.getByText('This cannot be delivered',{exact:true}).count(),0)
  await screen(owner,'restored')
  // Fill the real relay bucket with the downloaded agent at a fixed instant.
  time += 120_000
  let saved
  for (let i = 1; i <= 20; i++) {
    const words = 'Agent note ' + i
    const result = await runAgent(['send'],words)
    if (result.code === 0) continue
    assert.ok(result.reason.includes('Your message is saved.'),'agent reached rate limit')
    saved = words
    break
  }
  assert.ok(saved,'rate limit held one agent message')
  time += 120_000
  sub.status = 'past_due'
  await deliver(stripe.event('invoice.payment_failed',invoice))
  await agent(['retry'],undefined,'Writing is paused.')
  await agent(['retry'],undefined,'Your message is saved. Run retry after writing resumes.')
  sub.status = 'active'
  await deliver(stripe.event('invoice.paid',invoice))
  await agent(['read'])
  assert.equal(await owner.getByText(saved,{exact:true}).count(),0)
  await agent(['retry'])
  await owner.getByText(saved,{exact:true}).waitFor({timeout:40_000})
  await agent(['retry'],undefined,'No such outstanding action.')
  assert.equal(await owner.getByText(saved,{exact:true}).count(),1)
  console.log('Agent recovered one saved message after two paused retries')
  sub.status = 'canceled'
  await deliver(stripe.event('customer.subscription.deleted',sub))
  await owner.reload()
  await click(owner,'Return to chat')
  await owner.getByText('Payment restored',{exact:true}).waitFor()
  await owner.getByText(/Writing is paused/).waitFor()
  await button(owner,'Claim this room').waitFor()
  assert.equal(await owner.locator('#text').isVisible(),false)
  await screen(owner,'canceled')
  assert.equal(errors+blocked+failed,0)
  console.log('Preserved link, history and guest reply delivery. Two rooms, one subscription. Canceled read-only.')
  writeFileSync(join(out,'measures.json'),JSON.stringify(steps,null,2))
} catch (error) {
  console.error('Walk stopped after',steps.at(-1)?.name ?? 'opening',error.name,error.message.split('\n')[0].replace(/https?:\S+/g,'[address]'))
  process.exitCode = 1
} finally {
  await browser.close()
  server.close()
  server.closeAllConnections()
  relay.shutdown()
}
