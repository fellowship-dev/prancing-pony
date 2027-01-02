// Run with the paired site already listening. Only the two loopback origins
// are allowed. Never write the clipboard, storage state or passwords to evidence.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

console.log('Surface | access\nlocalhost:3097 site and 127.0.0.1:8787 room | write-allowed-test\nOther hosts | blocked')
process.umask(0o077)
const scratch = mkdtempSync(join(tmpdir(),'pony-web-'))
const out = process.argv[2] || join(scratch,'evidence')
mkdirSync(out, { recursive:true })
const site = 'http://localhost:3097', origin = 'http://127.0.0.1:8787'
const pass = randomUUID(), start = Date.now()
const profile = name => join(scratch, name)
const steps = [], wire = [], secrets = [], problems = [], profiles = new Set()
let clicks = 0, fields = 0, server
async function boot(hours) {
  server = fork(new URL('./web-fixture.mjs', import.meta.url))
  server.send({ file: profile('store.sqlite'), time: start + hours * 3600000, seed: hours ? undefined : pass })
  const ready = await Promise.race([once(server, 'message'), once(server, 'exit').then(() => [])])
  assert.equal(ready[0]?.origin, origin)
}
async function stop() {
  if (!server?.connected) return
  const done = once(server, 'exit')
  server.disconnect()
  assert.equal((await done)[0], 0)
}
async function launch(name) {
  const context = await chromium.launchPersistentContext(profile(name), {
    executablePath:'/usr/bin/chromium', args:['--no-sandbox'], serviceWorkers:'block',
    timezoneId:'America/Santiago', viewport:{width:390,height:844}, permissions:['clipboard-write','clipboard-read']
  })
  profiles.add(context)
  await context.route('**/*', route => {
    const request = route.request(), url = new URL(request.url())
    if (![site,origin].includes(url.origin)) {
      problems.push('blocked external request')
      return route.abort()
    }
    wire.push(request.url(),request.postData() || '',JSON.stringify(request.headers()))
    return route.continue()
  })
  const page = context.pages()[0]
  page.on('pageerror', () => problems.push('page error'))
  page.on('response', r => { if (r.status() >= 400) problems.push('HTTP ' + r.status() + ' ' + new URL(r.url()).pathname) })
  page.setDefaultTimeout(15000)
  return page
}
async function close(page) {
  await page.context().close()
  profiles.delete(page.context())
}
async function closeAll() {
  for (const context of profiles) await context.close()
  profiles.clear()
}
const button = (p,name) => p.getByRole('button',{name, exact:true})
const words = (p,text) => p.getByText(text,{exact:true}).first().waitFor()
async function click(locator) { await locator.click(); clicks++ }
async function fill(locator,text) { await locator.fill(text); fields++ }
async function screen(page,name) {
  const step = { name, clicks, fields, elapsed: Date.now()-start, problems:[...problems], views:[] }
  for (const width of [375,390,1440]) {
    await page.setViewportSize({ width, height: width===375 ? 812 : width===390 ? 844 : 900 })
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    const view = await page.evaluate(() => ({
      width:innerWidth, overflow:document.documentElement.scrollWidth>innerWidth,
      words:document.body.innerText.trim().split(/\s+/).length,
      clipped:Array.from(document.querySelectorAll('button, input, .pony-button')).filter(el =>
        el.offsetWidth && (el.getBoundingClientRect().x < 0 || el.getBoundingClientRect().right > innerWidth)).length
    }))
    assert.ok(!view.overflow && !view.clipped, name + ' at ' + width)
    step.views.push(view)
    await page.screenshot({path:join(out,name+'-'+width+'.jpg'),quality:70,
      mask:[page.locator('#fallback, #handoff-seat, input[type=password]')]})
  }
  await page.setViewportSize({width:390,height:844})
  steps.push(step)
  console.log(name,step.elapsed,'ms',clicks,'clicks',fields,'fields')
}
async function root(p,label) {
  await p.goto(site + '/')
  const link = p.getByRole('link',{name:label,exact:true}).first()
  await link.waitFor()
  if (!steps.length) await screen(p,'home')
  await click(link)
  await p.waitForURL(origin + (label === 'Sign in' ? '/rooms' : '/create'))
}
async function login(p) {
  await fill(p.locator('[name=username]'),'River')
  await fill(p.locator('[name=password]'),pass)
  await click(button(p,'Sign in'))
}
async function send(p,text) {
  await fill(p.locator('#text'),text)
  await click(p.locator('#send'))
  await words(p,text)
}
const stories = [
  ['Hazel','Which trail should we take?', 'The lake path is open.', 'Meet at the gate.', 'Are we still on for Saturday?', 'Yes, see you at nine.'],
  ['Rowan','What should we plant?', 'Basil and mint.', 'I have pots for both.', 'Did the seeds arrive?', 'Yes, they came this morning.']
]
async function run() {
  await boot(0)
  const host = await launch('host')
  for (const [i,[name,question,answer,reply]] of stories.entries()) {
    await root(host,'Create room')
    await host.locator('#accept').waitFor()
    if (!i) await screen(host,'create')
    await click(button(host,'Create room'))
    await click(button(host,'Copy invite'))
    await host.getByText(/Invite copied/).waitFor()
    const link = await host.evaluate(() => navigator.clipboard.readText())
    assert.ok(link.startsWith(origin + '/#'))
    secrets.push(link,new URL(link).hash.split('.')[2],question,answer,reply)
    if (!i) await screen(host,'copied')
    await send(host,question)
    const guest = await launch('guest'+i)
    await guest.goto(link)
    await fill(guest.locator('#name'),name)
    if (!i) await screen(guest,'preview')
    await click(button(guest,'Join room'))
    await words(guest,question)
    await send(guest,answer)
    await words(host,answer)
    if (!i) await screen(host,'answer')
    await send(host,reply)
    await words(guest,reply)
    await button(host,'Claim this room').waitFor()
    await guest.locator('#composer[hidden]').waitFor({state:'attached'})
    assert.equal(await button(guest,'Claim this room').count(),0)
    await close(guest)
    await click(button(host,'Claim this room'))
    if (!i) {
      await click(button(host,'Sign in instead'))
      await login(host)
    }
    await button(host,'Confirm claim').waitFor()
    if (!i) await screen(host,'claim')
    await click(button(host,'Confirm claim'))
    await host.locator('#text').waitFor()
    if (!i) await screen(host,'claimed')
  }
  await click(host.getByRole('link',{name:'My rooms'}))
  await host.locator('li').nth(1).waitFor()
  await click(button(host,'Sign out'))
  await button(host,'Sign in').waitFor()
  await closeAll()
  await stop()
  await boot(26)
  const back = await launch('host')
  await root(back,'Sign in')
  await button(back,'Sign in').waitFor()
  await screen(back,'login')
  // Returning from a password manager must not discard an unfinished form.
  const username = back.locator('[name=username]')
  await username.fill('River')
  const checked = back.waitForResponse(r => r.url() === origin + '/account')
  await back.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await checked
  await back.locator('[name=username]:enabled').waitFor()
  assert.equal(await username.inputValue(), 'River')
  await login(back)
  await words(back,'Plan active')
  assert.equal(await back.locator('li').count(),2)
  await screen(back,'rooms')
  for (const [i,[name,question,answer,reply,next,last]] of stories.entries()) {
    const row = back.locator('li').filter({hasText:name})
    await click(button(row,'Open room'))
    for (const text of [question,answer,reply]) await words(back,text)
    const guest = await launch('guest'+i)
    await root(guest,'Create room')
    await click(button(guest,'Return to chat'))
    await words(guest,reply)
    secrets.push(next,last)
    await send(back,next)
    await words(guest,next)
    await send(guest,last)
    await words(back,last)
    await close(guest)
    await screen(back,'resumed'+i)
    await click(back.getByRole('link',{name:'My rooms'}))
    await words(back,'Plan active')
    await row.getByText(/5 messages/).waitFor()
  }
  const fresh = await launch('fresh')
  await root(fresh,'Sign in')
  await login(fresh)
  await words(fresh,'Key missing')
  assert.equal(await fresh.getByText('Key missing',{exact:true}).count(),2)
  assert.equal(await button(fresh,'Open room').count(),0)
  assert.ok(await fresh.evaluate(() => !Object.keys(localStorage).some(k => k.startsWith('one-time:'))))
  await screen(fresh,'fresh')
  await close(fresh)
  await click(button(back.locator('li').filter({hasText:'Hazel'}),'Open room'))
  await words(back,stories[0][1])
  const other = await back.context().newPage()
  other.on('pageerror', () => problems.push('second tab error'))
  await other.goto(origin+'/rooms')
  const loading = Promise.withResolvers(), resume = Promise.withResolvers()
  await other.route(origin+'/chat', async route => {
    loading.resolve()
    await resume.promise
    await route.continue()
  }, {times:1})
  const opening = button(other.locator('li').filter({hasText:'Hazel'}),'Open room').click()
  await loading.promise
  await click(back.getByText('On a shared computer?',{exact:true}))
  back.once('dialog',d=>d.accept())
  await click(button(back,'Forget this room on this device'))
  await back.waitForURL(origin+'/create')
  resume.resolve()
  await opening
  await button(other,'Back to start').click()
  await other.waitForURL(origin+'/create')
  await other.close()
  await click(back.getByRole('link',{name:'My rooms'}))
  await words(back,'Key missing')
  assert.equal(await button(back,'Open room').count(),1)
  await click(button(back,'Open room'))
  await words(back,stories[1][1])
  await words(back,stories[1][5])
  await closeAll()
  await stop()
  const stores = readdirSync(scratch).filter(f=>f.startsWith('store.sqlite')).map(f=>readFileSync(profile(f)))
  assert.ok(stores.length)
  for (const marker of secrets) {
    assert.ok(marker && !wire.some(part => part.includes(marker)), 'private marker on wire')
    assert.ok(!stores.some(bytes => bytes.includes(marker)), 'private marker in storage')
  }
  assert.deepEqual(problems,[])
  writeFileSync(join(out,'measures.json'),JSON.stringify({steps,problems,markers:secrets.length,simulatedHours:26},null,2))
}
try { await run() }
catch (error) {
  console.error('Stopped after',steps.at(-1)?.name ?? 'setup',error.name,problems,
    error.stack?.split('\n').filter(line=>line.includes('web-return.mjs')).join('\n'))
  process.exitCode=1
} finally { await closeAll(); await stop() }
