// What a person and an agent see when the server answers 429. The page clock
// and the relay clock move by hand, so no block is waited out for real.
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { device, invitation, seal } from './client.ts'
import { fromLink } from './conversation.ts'
import { fragment } from './link.ts'
import { openRoom } from './serve.ts'
import { Relay } from './relay.ts'

let offset = 0
let failures = 0
const passed = []
function check(label, value) {
  if (value) passed.push(label)
  else { failures++; console.log('FAIL ' + label) }
}
const relay = new Relay(':memory:', () => Date.now() + offset)
const { origin, server } = await openRoom(relay, 0)
const office = relay.from('127.0.0.1')
const posts = { page: 0, agent: 0 }
server.prependListener('request', req => {
  let body = ''
  req.on('data', chunk => { body += chunk })
  req.on('end', () => {
    if (body && JSON.parse(body).op === 'post' && req.socket.remoteAddress === '127.0.0.1')
      posts[req.headers['user-agent']?.includes('Chrome') ? 'page' : 'agent']++
  })
})

const cwd = mkdtempSync(join(tmpdir(), 'pony-limit-'))
async function cli(args, input = '', dir = cwd) {
  const child = spawn(process.execPath, ['agent.mjs', ...args], { cwd: dir })
  let out = '', err = ''
  child.stdout.on('data', chunk => { out += chunk })
  child.stderr.on('data', chunk => { err += chunk })
  child.stdin.end(input)
  const [code] = await once(child, 'close')
  return { code, err, out: out ? JSON.parse(out) : undefined }
}

// Refusals from another room on this address, until sending is blocked.
async function block() {
  const invite = invitation()
  relay.create(invite.admission, '127.0.0.9')
  const noisy = device(invite, 'Noisy')
  relay.join(noisy.ticket)
  for (let i = 0; i < 60; i++) {
    try { office.post(noisy.auth, await seal(noisy, 'flood')) }
    catch (e) { if (e.retryAfter >= 30) return e.retryAfter }
  }
  throw Error('no block')
}

async function elsewhere(action) {
  const req = request(origin + '/relay', {
    method: 'POST', localAddress: '127.0.0.2',
    headers: { Origin: origin, 'Content-Type': 'application/json' }
  })
  req.end(JSON.stringify(action))
  const [res] = await once(req, 'response')
  res.resume()
  if (res.statusCode !== 200) throw Error('elsewhere refused')
}

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] })
const context = await browser.newContext({
  viewport: { width: 390, height: 844 }, permissions: ['clipboard-read', 'clipboard-write']
})
context.setDefaultTimeout(5000)
const page = await context.newPage()
await page.clock.install()
const seen = async (text, target = page) =>
  target.getByText(text).first().waitFor().then(() => true, () => false)
const shown = async (text, target = page) => (await target.locator('body').innerText()).includes(text)
const retry = page.locator('#delivery button')
const write = async text => { await page.locator('#text').fill(text); await page.locator('#send').click() }

try {
  await page.goto(origin + '/create')
  await page.locator('#accept').click()
  await page.locator('#copy').click()
  await seen('Invite copied')
  const link = await page.evaluate(() => navigator.clipboard.readText())
  const { invite } = await fromLink(link)
  const count = () => relay.preview(invite.admission).count
  const bundle = Buffer.from(await (await fetch(origin + '/agent.mjs')).arrayBuffer())
  writeFileSync(join(cwd, 'agent.mjs'), bundle)
  await cli(['save', 'invite'], link)
  await cli(['join', 'invite', 'Rowan'])
  const elm = device(invite, 'Elm')
  relay.join(elm.ticket)
  await seen(/Rowan/)

  const wait = await block()
  await write('Kept while waiting')
  check('page names the wait', await seen('Try again in ' + wait + ' seconds'))
  check('page does not blame the connection', !await shown('Connection lost'))
  check('page says the message is saved', await shown('Your message is saved'))
  check('retry is off during the wait', await retry.isDisabled().catch(() => false))
  await elsewhere({ op: 'post', auth: elm.auth, envelope: await seal(elm, 'Written from elsewhere') })
  check('messages still arrive during the wait', await seen('Written from elsewhere'))
  check('the wait stays on screen after a new message', await shown('Try again in'))
  await delay(2500)
  check('page sent once and did not retry', posts.page === 1)

  // The agent on the same address.
  const heard = await cli(['wait', '5'])
  check('agent still receives during the wait', heard.out?.messages[0]?.text === 'Written from elsewhere')
  const denied = await cli(['send'], 'Agent answer')
  check('agent names the wait', denied.code === 1 && /Try again in \d+ seconds/.test(denied.err))
  check('agent does not blame the connection', !denied.err.includes('Connection lost'))
  check('agent sent once and did not retry', posts.agent === 1)
  await elsewhere({ op: 'post', auth: elm.auth, envelope: await seal(elm, 'A second line') })
  const next = await cli(['wait', '5'])
  check('agent keeps receiving while its message waits', next.out?.messages[0]?.text === 'A second line')
  const all = await cli(['read'])
  check('agent can export the whole conversation meanwhile',
    all.out?.messages.map(m => m.text).join() === 'Written from elsewhere,A second line')

  await page.reload()
  await page.locator('#accept').click()
  check('history is readable after a reload during the wait', await seen('Written from elsewhere'))
  check('the wait is shown again after a reload', await seen('Try again in'))
  check('opening the room does not send the saved message', posts.page === 1)
  check('retry stays off after a reload', await retry.isDisabled().catch(() => false))

  // A refused refresh must wait and recover without reloading or resending.
  let readRefused = 0
  let readAccepted = 0
  const refusedRead = async route => {
    if (route.request().postDataJSON().op !== 'read') return route.continue()
    if (readRefused) { readAccepted++; return route.continue() }
    readRefused++
    return route.fulfill({ status: 429, headers: { 'Retry-After': '1' }, json: {
      error: 'wait', reason: 'access limit', retryAfter: 1
    } })
  }
  await page.route('**/relay', refusedRead)
  await elsewhere({ op: 'post', auth: elm.auth, envelope: await seal(elm, 'Read after the wait') })
  await page.waitForFunction(() => document.querySelector('#topic'), { timeout: 1000 })
  await delay(350)
  check('read refusal does not spin or enable send retry',
    readRefused === 1 && readAccepted === 0 && await retry.isDisabled().catch(() => false))
  await page.clock.fastForward(1100)
  check('history resumes without reload or resend', await seen('Read after the wait') && posts.page === 1)
  await page.unroute('**/relay', refusedRead)

  offset += wait * 1000
  await page.clock.fastForward(wait * 1000)
  check('page says when it can be sent', await seen('You can retry now'))
  check('retry is on after the wait', await retry.isEnabled().catch(() => false))
  await delay(1500)
  check('nothing was sent without a press', posts.page === 1 && count() === 3)
  await page.reload()
  await page.locator('#accept').click()
  check('opening after the wait shows the saved message as unsent', await seen('Your message is saved but not confirmed'))
  await elsewhere({ op: 'post', auth: elm.auth, envelope: await seal(elm, 'A third line') })
  check('messages still arrive beside an unsent message', await seen('A third line'))
  check('opening after the wait does not send it', posts.page === 1 && count() === 4)
  await retry.click()
  check('the kept message arrives', await seen('Kept while waiting'))
  const sent = await cli(['retry'])
  check('agent retry sends the kept message', sent.out?.sent === 6)
  check('one copy of each kept message', count() === 6)
  const resumed = await cli(['resume'])
  check('agent retry does not drop a line it has not answered', resumed.out?.messages[0]?.text === 'A second line')

  // A real loss keeps its own words.
  await page.route('**/relay', route =>
    route.request().postDataJSON().op === 'post' ? route.abort() : route.continue())
  await write('Lost on the way')
  check('a lost connection still says so', await seen('Connection lost'))
  await page.unroute('**/relay')

  // The hourly room limit, for a person and an agent.
  for (let i = 0; i < 20; i++) try { relay.create(invitation().admission, '127.0.0.1') } catch { break }
  const starter = await context.newPage()
  await starter.goto(origin + '/create')
  await starter.locator('#accept').click()
  check('page names the room limit and its wait', await seen(/Too many rooms.*Try again in \d+ minutes/, starter))
  check('no lost connection for the room limit', !await shown('Connection lost', starter))
  check('no ended screen for the room limit', !await shown('Back to start', starter))
  const again = starter.locator('#delivery button')
  check('creating again is off during the wait', await again.isDisabled().catch(() => false))
  const dir = mkdtempSync(join(tmpdir(), 'pony-limit-'))
  writeFileSync(join(dir, 'agent.mjs'), bundle)
  const start = () => cli(['create', origin, 'Sky', 'invite'], '', dir)
  const refused = await start()
  check('agent names the room limit and its wait', /Too many rooms.*Try again in \d+ minutes/.test(refused.err))
  offset += 3600000
  await starter.clock.fastForward(3600000)
  check('creating again is on after the wait', await again.isEnabled().catch(() => false))
  await again.click().catch(() => {})
  await starter.locator('#text').waitFor().catch(() => {})
  check('the same room opens after the wait', await starter.locator('#text').isVisible())
  check('the same agent command works after the wait', (await start()).code === 0)

  // A full room refuses for good. The question it left open must survive.
  const full = invitation()
  relay.create(full.admission, '127.0.0.9')
  const asker = device(full, 'Asker')
  relay.join(asker.ticket)
  const seat = mkdtempSync(join(tmpdir(), 'pony-limit-'))
  writeFileSync(join(seat, 'agent.mjs'), bundle)
  await cli(['save', 'invite'], origin + '/' + await fragment(full), seat)
  await cli(['join', 'invite', 'Rowan'], '', seat)
  relay.post(asker.auth, await seal(asker, 'Still open?'))
  const asked = await cli(['wait', '5'], '', seat)
  check('agent takes the question', asked.out?.messages[0]?.text === 'Still open?')
  for (let i = 1; i < 500; i++) {
    offset += 2000
    relay.post(asker.auth, await seal(asker, 'filler'))
  }
  const last = await cli(['send'], 'Too late', seat)
  check('a full room refuses the answer', last.err.includes('Message limit reached'))
  const kept = await cli(['resume'], '', seat)
  check('the question stays pending and readable', kept.out?.interrupted && kept.out.messages[0]?.text === 'Still open?')
  check('it can be acknowledged', (await cli(['ack'], '', seat)).out?.acknowledged === true)
} catch (e) {
  failures++
  console.log('FAIL stopped after "' + passed.at(-1) + '" at line ' + e.stack?.match(/limit-walk.mjs:(\d+)/)?.[1])
} finally {
  await browser.close()
  server.closeAllConnections()
  server.close()
  relay.shutdown()
}
console.log(JSON.stringify({ passed: passed.length, failures }))
process.exitCode = failures ? 1 : 0
