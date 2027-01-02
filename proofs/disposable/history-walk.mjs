// Exercise both real clients against stale responses. Adjust only what
// travels back after the relay has produced a genuine response.
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, statSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { openRoom } from './serve.ts'
import { Relay } from './relay.ts'
import { Conversation, reserve, invitationOf } from './conversation.ts'
import { fragment } from './link.ts'

const cwd = mkdtempSync(join(tmpdir(), 'pony-tail-'))
const events = []
let stage = 'setup'
let now = Date.now()
let alter = () => {}
let announced = 0
let clipped = 0
let checks = 0
let agentWatching = Promise.withResolvers()
const relay = new Relay(':memory:', () => now)
const { origin, server } = await openRoom(relay, 0)
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] })
const context = await browser.newContext()
context.setDefaultTimeout(7000)
const page = await context.newPage()
const sender = reserve('Operator')
const room = new Conversation(origin)
const invite = invitationOf(sender)
const count = () => relay.preview(invite.admission).count
const seats = () => relay.preview(invite.admission).seats.length
const text = (target, value) => target.getByText(value, { exact: false }).first().waitFor()
const retry = target => target.locator('#delivery button')
const rows = target => target.locator('#log .msg').count()
const accept = target => target.locator('#accept').click()
const check = condition => {
  if (!condition) throw Error('check failed')
  checks++
}
const thin = (op, data) => {
  if (op === 'read' && data.snapshot.entries.length) {
    data.snapshot.entries.pop()
    data.snapshot.count--
    data.status.count--
    clipped++
  }
}
const rejectPreview = (op, data) => {
  if (op === 'preview') data.status.count--
}

server.prependListener('request', (req, res) => {
  let request = ''
  req.on('data', bytes => { request += bytes })
  req.on('end', () => {
    if (!request) return
    const { op, auth } = JSON.parse(request)
    if (op === 'watch' && relay.inspect(auth).seats.some(s => s.seat === auth.seat && s.agent))
      agentWatching.resolve()
    const end = res.end.bind(res)
    res.end = body => {
      const data = JSON.parse(body)
      if (!data.status) return end(body)
      if (op === 'watch') announced = data.status.count
      const gate = alter(op, data)
      if (gate) {
        gate.then(() => end(JSON.stringify(data)))
        return res
      }
      return end(JSON.stringify(data))
    }
  })
})

async function post() {
  now += 1000
  await room.queue(sender, 'Delivery ' + (count() + 1))
  const seq = await room.post(sender)
  delete sender.pending
  return seq
}

async function cli(args, input = '', expected = 0) {
  const child = spawn(process.execPath, ['agent.mjs', ...args], { cwd })
  let body = '', error = ''
  child.stdout.on('data', chunk => { body += chunk })
  child.stderr.on('data', chunk => { error += chunk })
  child.stdin.end(input)
  const code = await new Promise(resolve => child.once('close', resolve))
  check(code === expected)
  if (expected) {
    check(!body && !!error)
    return error
  }
  return JSON.parse(body)
}

async function rejected(target) {
  await retry(target).waitFor()
  check(await rows(target) === 0)
}

async function scenarios() {
  await room.join(sender)
  const link = origin + '/' + await fragment(invite)
  writeFileSync(join(cwd, 'agent.mjs'), Buffer.from(await (await fetch(origin + '/agent.mjs')).arrayBuffer()))
  await cli(['save', 'invite'], link)
  await post()
  stage = 'preview'
  await page.goto(link)
  await text(page, 'Preview takes no seat')
  check((await cli(['preview', 'invite'])).messages === 1)
  check(!existsSync(join(cwd, '.pony-seat')))
  check((statSync(join(cwd, '.pony-history')).mode & 0o777) === 0o600)
  alter = rejectPreview
  await page.reload()
  await rejected(page)
  await cli(['preview', 'invite'], '', 1)
  check(seats() === 1)
  events.push(stage)

  stage = 'lost-name-collision'
  alter = () => {}
  await retry(page).click()
  await page.locator('#name').fill('Operator')
  await page.route('**/relay', async route => {
    if (route.request().postDataJSON().op !== 'join') return route.continue()
    const res = await route.fetch()
    check((await res.json()).reason === 'name occupied')
    await route.abort()
  })
  await accept(page)
  await retry(page).waitFor()
  await page.unroute('**/relay')
  await page.reload()
  await text(page, 'could not confirm that you joined')
  await accept(page)
  await text(page, 'name is taken')
  check(await page.locator('#name').isVisible() && seats() === 1)
  await page.locator('#name').fill('Fern')
  events.push(stage)

  stage = 'cold-join'
  alter = thin
  await accept(page)
  await rejected(page)
  check(seats() === 2)
  await page.reload()
  await accept(page)
  await rejected(page)
  alter = () => {}
  await retry(page).click()
  await text(page, 'Delivery 1')
  check(seats() === 2 && await rows(page) === 1)
  events.push(stage)

  stage = 'watch-to-read'
  alter = thin
  await post()
  await rejected(page)
  check(announced === 2)
  check(!await page.locator('#text').isVisible() && !await page.locator('#topic').innerText())
  await retry(page).click()
  await rejected(page)
  await page.reload()
  await accept(page)
  await rejected(page)
  alter = () => {}
  await retry(page).click()
  await text(page, 'Delivery 2')
  check(await rows(page) === 2)
  events.push(stage)

  stage = 'honest-append'
  const held = Promise.withResolvers()
  const release = Promise.withResolvers()
  alter = (op, data) => {
    if (op === 'watch' && data.status.count === 3) {
      held.resolve()
      return release.promise
    }
  }
  await post()
  await held.promise
  await post()
  release.resolve()
  await text(page, 'Delivery 4')
  check(await rows(page) === 4)
  events.push(stage)

  stage = 'overlapping-tabs'
  const late = await context.newPage()
  await late.goto(link)
  await accept(late)
  await text(late, 'Delivery 4')
  const two = Promise.withResolvers()
  const finish = Promise.withResolvers()
  let delayed = false
  alter = (op, data) => {
    if (op === 'watch' && data.status.count === 5 && !delayed) {
      delayed = true
      two.resolve()
      return finish.promise
    }
  }
  await post()
  await two.promise
  const ahead = await Promise.race([page, late].map(async tab => {
    await text(tab, 'Delivery 5')
    return tab
  }))
  const behind = ahead === late ? page : late
  await ahead.locator('#text').fill('Tab reply')
  await ahead.locator('#send').click()
  await text(ahead, 'Tab reply')
  finish.resolve()
  await rejected(behind)
  await retry(behind).click()
  await text(behind, 'Tab reply')
  check(await rows(behind) === 6 && count() === 6 && seats() === 2)
  await late.close()
  events.push(stage)

  stage = 'pending-browser-post'
  alter = thin
  await page.locator('#text').fill('Pending line')
  await page.locator('#send').click()
  await rejected(page)
  await retry(page).click()
  await rejected(page)
  alter = () => {}
  await page.reload()
  await accept(page)
  await text(page, 'Pending line')
  check(count() === 7 && await rows(page) === 7 && seats() === 2)
  await page.close()
  events.push(stage)

  stage = 'wait-timeout'
  await cli(['join', 'invite', 'Agent'])
  check((await cli(['read'])).messages.length === 7)
  alter = (op, data) => {
    if (op === 'read' && data.status.count === 8) {
      thin(op, data)
      return delay(1100)
    }
  }
  // The wait ends before the clipped response arrives. It must not mark
  // the announced message read or forget the watch's lower bound.
  const wait = cli(['wait', '1'])
  await agentWatching.promise
  await post()
  check((await wait).messages.length === 0)
  check(announced === 8)
  alter = thin
  await cli(['wait', '0'], '', 1)
  await cli(['read'], '', 1)
  alter = () => {}
  const delivery = await cli(['wait', '0'])
  check(delivery.messages.length === 1 && delivery.messages[0].seq === 8)
  events.push(stage)

  stage = 'interrupted-range'
  await post()
  check((await cli(['preview', 'invite'])).messages === 9)
  alter = thin
  await cli(['resume'], '', 1)
  alter = () => {}
  const pending = await cli(['resume'])
  check(pending.interrupted && pending.messages.length === 1 && pending.messages[0].seq === 8)
  events.push(stage)

  stage = 'acknowledged-agent-post'
  // The server accepted the send. A clipped follow-up read must not make
  // a retry possible or consume the other participant's message.
  alter = thin
  check((await cli(['send'], 'Exactly one agent response')).sent === 10)
  await cli(['retry'], '', 1)
  alter = () => {}
  await cli(['retry'], '', 1)
  const next = await cli(['wait', '0'])
  check(next.messages.length === 1 && next.messages[0].seq === 9)
  await cli(['ack'])
  check((await cli(['wait', '0'])).messages.length === 0)
  check(count() === 10 && seats() === 3)
  events.push(stage)

  stage = 'room-expiry'
  agentWatching = Promise.withResolvers()
  // Leave time for the server's 30-second watch to report expiry before
  // the agent's own timeout returns an empty result.
  const expired = cli(['wait', '36'], '', 1)
  await agentWatching.promise
  now += 7200001
  check((await expired).includes('expired'))
  events.push(stage)
}

try {
  await Promise.race([scenarios(), new Promise((_, reject) => {
    setTimeout(() => reject(Error('timeout')), 140000).unref()
  })])
  console.log(JSON.stringify({ events, checks, clipped }))
} catch (e) {
  console.error('Failed', stage, e.stack?.match(/history-walk.mjs:(\d+)/)?.[1] ?? 'runtime')
  process.exitCode = 1
} finally {
  await browser.close()
  server.close()
  relay.shutdown()
}
