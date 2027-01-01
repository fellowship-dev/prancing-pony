import { chromium } from 'playwright-core'
import type { Browser, Page, Route } from 'playwright-core'
import { mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { device, invitation, replay, seal } from './client.ts'
import { Relay } from './relay.ts'
import { serve } from './fixture.ts'
import { warning } from './conversation.ts'
import { dispatch } from './wire.ts'
import { fragment } from './link.ts'

const question = 'Which platform for Cedar Express?'
const answer = 'Platform 8, beside the clock.'
const correction = 'Correction — the new board says platform 6.'
const evidence = mkdtempSync(join(tmpdir(), 'pony-screens-'))
const data = mkdtempSync(join(tmpdir(), 'pony-synthetic-'))
let stage = 'launch'

function check(ok: unknown, label: string): asserts ok {
  if (!ok) throw new Error(label)
}

async function screen(page: Page, label: string) {
  const metrics = await page.evaluate(() => {
    const root = document.documentElement
    const controls = [...document.querySelectorAll('button,input,textarea')].filter(e => e.getClientRects().length)
    return {
      words: document.body.innerText.trim().split(/\s+/).length,
      controls: controls.length,
      scroll: root.scrollHeight - innerHeight,
      overflow: root.scrollWidth - innerWidth,
      clipped: controls.some(e => e.getBoundingClientRect().right > innerWidth)
    }
  })
  check(!metrics.overflow && !metrics.clipped, 'overflow')
  console.log(label, JSON.stringify(metrics))
  await page.screenshot({ path: join(evidence, label + '.png') })
}

async function walk(browser: Browser, width: number, colorScheme: 'light' | 'dark', humanFirst: boolean) {
  const label = [width, colorScheme, humanFirst ? 'human' : 'agents'].join('-')
  stage = label + ' seed'
  const db = join(data, label)
  let time = Date.now()
  let relay = new Relay(db, () => time)
  const invite = invitation()
  const creator = relay.create(invite.admission, 'local')
  const maple = device(invite, 'Maple')
  const ash = device(invite, 'Ash')
  if (!humanFirst) {
    relay.join(maple.ticket)
    relay.post(maple.auth, await seal(maple, question))
    relay.join(ash.ticket)
    relay.post(ash.auth, await seal(ash, answer))
    relay.shutdown()
    relay = new Relay(db, () => time)
  }
  const { server, origin } = await serve(packet => dispatch(relay, packet, 'local'))
  const link = origin + '/' + await fragment(invite)
  const secrets = [invite.key, link, creator.bearer, maple.auth.bearer, ash.auth.bearer, question, answer, correction]
  const privateValues = [invite.admission.token]
  let count = 0
  let savedBeforeJoin = false
  let fault = ''
  let leak = false
  let dropped = false
  const logs: string[] = []
  const context = await browser.newContext({ timezoneId: 'America/Santiago', viewport: { width, height: width === 390 ? 844 : 800 }, colorScheme })
  const start = performance.now()
  const elapsed = () => Math.round(performance.now() - start)
  const page = await context.newPage()
  page.setDefaultTimeout(4000)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const sees = (text: string) => page.getByText(text, { exact: false }).first().waitFor()
  const send = async (text: string) => {
    await page.getByLabel('Message', { exact: true }).fill(text)
    await button('Send').click()
  }
  const enter = async (name: string) => {
    await page.getByLabel('Your name').fill(name)
    await button('Join room').click()
  }
  const shot = async (what: string) => {
    const visible = await page.locator('body').innerText()
    check(![invite.key, link, ...privateValues].some(s => visible.includes(s)), 'screen secret')
    await screen(page, label + '-' + what)
  }
  const inspect = async (route: Route) => {
    const req = route.request()
    if (new URL(req.url()).origin !== origin) {
      leak = true
      return route.abort()
    }
    const body = req.postData() ?? ''
    const metadata = JSON.stringify([req.url(), req.headers()])
    const action = body ? JSON.parse(body) : null
    const auth = action?.ticket?.auth ?? action?.auth
    if (auth?.bearer) privateValues.push(auth.bearer)
    if (secrets.some(s => metadata.includes(s) || body.includes(s)) ||
      privateValues.some(s => metadata.includes(s))) leak = true
    if (!action) return route.continue()
    if (action.op === 'join' && !savedBeforeJoin) {
      savedBeforeJoin = await page.evaluate(ticket => {
        const saved = JSON.parse(localStorage.getItem('room:' + ticket.admission.room) ?? 'null')
        return saved?.device?.auth?.bearer === ticket.auth.bearer
      }, action.ticket)
    }
    count++
    if (fault === action.op) {
      fault = ''
      if (action.op === 'read') {
        const response = await route.fetch()
        const result = await response.json()
        result.snapshot.entries[0].body = 'bad'
        return route.fulfill({ response, json: result })
      }
      await route.fetch()
      dropped = true
      return route.abort()
    }
    return route.continue()
  }
  try {
    context.on('console', m => logs.push(m.text()))
    context.on('weberror', e => logs.push(String(e.error())))
    await context.route('**/*', inspect)
    stage = label + ' preview'
    await page.goto(link)
    await button('Join room').waitFor()
    const previewMs = elapsed()
    check(page.url() === origin + '/', 'address')
    const free = humanFirst ? 4 : 2
    check(relay.preview(invite.admission).remaining === free, 'preview seat')
    const disclosure = page.locator('#door p')
    check(await disclosure.isVisible() && await disclosure.innerText() === warning, 'disclosure')
    await sees('seats open')
    await shot('preview')
    const joinedAt = elapsed()
    stage = label + ' join'
    await enter('Fern')
    await button('Send').waitFor()
    const joinedMs = elapsed() - joinedAt
    check(savedBeforeJoin, 'unsaved join')
    if (humanFirst) {
      stage = label + ' first question'
      await send(question)
      await sees(question)
      relay.join(ash.ticket)
      const earlier = await replay(ash, relay.history(ash.auth))
      check(earlier.length === 1 && earlier[0] === question, 'late agent')
      relay.post(ash.auth, await seal(ash, answer))
      await button('Refresh').click()
    }
    stage = label + ' read'
    await sees(answer)
    const lines = page.locator('.pony-line__text')
    check(JSON.stringify(await lines.allTextContents()) === JSON.stringify([question, answer]), 'history')
    const names = await page.locator('article b').allTextContents()
    check(names[0] === (humanFirst ? 'Fern' : 'Maple') && names[1] === 'Ash', 'attribution')
    const readMs = elapsed()
    await shot('read')
    stage = label + ' correction'
    const sentAt = elapsed()
    await send(correction)
    await sees(correction)
    const ackMs = elapsed() - sentAt
    const readback = await replay(ash, relay.history(ash.auth))
    check(readback.length === 3 && readback[2] === correction, 'node readback')
    check((await page.locator('article b').last().textContent()) === 'Fern', 'correction author')
    check(count === (humanFirst ? 8 : 5), 'unexpected round trip')
    await shot('sent')
    console.log(label, { previewMs, joinedMs, readMs, ackMs, count })
    stage = label + ' download'
    const pending = page.waitForEvent('download')
    await button('Download text').click()
    const download = readFileSync(await (await pending).path(), 'utf8')
    check(download.endsWith('#3 Fern\n' + correction) && download.includes('#2 Ash\n' + answer), 'transcript')
    stage = label + ' post recovery'
    fault = 'post'
    await send('Please confirm.')
    await button('Retry').waitFor()
    check(dropped && relay.history(ash.auth).count === 4, 'ack loss')
    await page.reload()
    await sees('Please confirm.')
    check(relay.history(ash.auth).count === 4 && await lines.count() === 4, 'duplicate')
    stage = label + ' damaged'
    fault = 'read'
    await button('Refresh').click()
    await sees('Could not verify')
    check(await lines.count() === 0 && !await button('Send').isVisible(), 'partial')
    await button('Retry').click()
    await sees('Please confirm.')
    stage = label + ' disconnect'
    await button('Disconnect').click()
    await button('Reconnect').waitFor()
    relay.history(ash.auth)
    await page.reload()
    await button('Reconnect').click()
    await sees(correction)
    stage = label + ' end'
    if (humanFirst) {
      time += 2 * 3600000 - 1
      relay.history(ash.auth)
      time++
    } else relay.close(creator)
    await button('Refresh').click()
    await sees('closed or expired')
    check(!await button('Send').isVisible(), 'closed send')
    check(!leak, 'request leak')
    const out = logs.join('\n')
    check(![...secrets, ...privateValues].some(s => out.includes(s)), 'log leak')
    console.log(label, 'relay calls', count, 'console events', logs.length)
  } finally {
    await context.close()
    server.close()
    relay.shutdown()
  }
  stage = label + ' storage'
  for (const file of readdirSync(data).filter(f => f.startsWith(label))) {
    const bytes = readFileSync(join(data, file))
    for (const secret of [...secrets, ...privateValues]) {
      check(!bytes.includes(secret) && !bytes.includes(Buffer.from(secret, 'base64url')), 'stored secret')
    }
  }
}


async function boundaries(browser: Browser) {
  stage = 'capacity'
  let now = Date.now()
  const relay = new Relay(join(data, 'capacity'), () => now)
  const invite = invitation()
  const creator = relay.create(invite.admission, 'local')
  const author = device(invite, 'Maple')
  relay.join(author.ticket)
  const other = invitation()
  relay.create(other.admission, 'local')
  const { origin, server } = await serve(packet => dispatch(relay, packet, 'local'))
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  const fresh = await browser.newPage()
  for (const p of [page, fresh]) p.setDefaultTimeout(10000)
  const link = origin + '/' + await fragment(invite)
  const sees = (text: string) => page.getByText(text, { exact: false }).first().waitFor()
  const enter = async (name: string) => {
    await page.getByLabel('Your name').fill(name)
    await page.getByRole('button', { name: 'Join room' }).click()
  }
  try {
    stage = 'private origin'
    for (const [originHeader, op] of [['http://localhost', 'preview'], [origin, 'create'], [origin, 'close']]) {
      const response = await fetch(origin + '/relay', { method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: originHeader },
        body: JSON.stringify({ op, admission: invite.admission })
      })
      check(response.status === 400, 'cross origin or privileged operation')
    }
    stage = 'wrong invitation'
    await page.goto(link + 'x')
    await sees('Cannot open')
    await page.goto(origin + '/' + await fragment({ ...invite, admission: { ...invite.admission, token: other.admission.token } }))
    await sees('refused')
    await page.goto(link)
    await sees('Join room')
    await page.reload()
    await enter('maple')
    await sees('taken. Choose')
    check(relay.preview(invite.admission).remaining === 3, 'duplicate')
    stage = 'lost join'
    await page.route('**/relay', async route => {
      if (route.request().postDataJSON().op !== 'join') return route.continue()
      await route.fetch()
      await route.abort()
    })
    await enter('Fern')
    await sees('No confirmation')
    await page.unroute('**/relay')
    check(relay.preview(invite.admission).remaining === 2, 'lost join')
    relay.join(device(invite, 'Ash').ticket)
    relay.join(device(invite, 'Birch').ticket)
    await page.reload()
    await sees('Joined as Fern')
    await fresh.goto(link)
    await fresh.getByText('Room full', { exact: false }).waitFor()
    check(!await fresh.getByLabel('Your name').isVisible(), 'fifth')
    stage = 'other room'
    await page.goto(origin + '/' + await fragment(other))
    await enter('Fern')
    await sees('Joined as Fern')
    check(relay.preview(other.admission).remaining === 3, 'scoping')
    await page.goto(link)
    await sees('0 of 4')
    const injection = '<button>Injected</button>'.padEnd(8192, 'x')
    await page.getByLabel('Message', { exact: true }).fill(injection)
    await page.getByRole('button', { name: 'Send' }).click()
    await sees('<button>Injected</button>')
    check(await page.locator('article button').count() === 0, 'html interpreted')
    stage = 'maximum history'
    const started = performance.now()
    for (let i = 2; i < 500; i++) {
      now += 500
      const body = String(i).padEnd(8192, 'x')
      relay.post(author.auth, await seal(author, body))
    }
    stage = 'lost final acknowledgment'
    await page.route('**/relay', async route => {
      check(route.request().postDataJSON().op === 'post', 'unexpected final request')
      await route.fetch()
      await route.abort()
    }, { times: 1 })
    await page.getByLabel('Message', { exact: true }).fill('500'.padEnd(8192, 'x'))
    await page.getByRole('button', { name: 'Send' }).click()
    await sees('No confirmation')
    check(relay.history(author.auth).count === 500, 'final commit')
    const network = await page.context().newCDPSession(page)
    await network.send('Network.enable')
    await network.send('Network.emulateNetworkConditions', {
      offline: false, latency: 150, downloadThroughput: 500000, uploadThroughput: 100000
    })
    page.setDefaultTimeout(35000)
    const read = performance.now()
    await page.reload()
    await sees('Loading earlier messages…')
    await sees('All 500 loaded')
    check(!await page.locator('#loading').isVisible(), 'stale load notice')
    const lines = page.locator('.pony-line__text')
    check(await lines.count() === 500 && (await lines.last().textContent()) === '500'.padEnd(8192, 'x'), 'full history')
    check(!await page.getByRole('button', { name: 'Send' }).isVisible(), 'read only')
    check(!await page.getByRole('alert').isVisible() && relay.history(author.auth).count === 500, 'false rejection')
    console.log('500 x 8192 at 4 Mbit/s', { seedMs: Math.round(read - started), loadMs: Math.round(performance.now() - read) })
    relay.close(creator)
  } finally {
    server.close()
    relay.shutdown()
    await page.close()
    await fresh.close()
  }
}

async function tabs(browser: Browser) {
  stage = 'two tabs'
  let now = Date.now()
  const relay = new Relay(join(data, 'tabs'), () => now)
  const { origin, server } = await serve(packet => dispatch(relay, packet, 'local'))
  const context = await browser.newContext()
  const a = await context.newPage()
  const b = await context.newPage()
  for (const page of [a, b]) page.setDefaultTimeout(8000)
  const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
  const field = (page: Page) => page.getByLabel('Message', { exact: true })
  const send = async (page: Page, text: string) => {
    await field(page).fill(text)
    await button(page, 'Send').click()
  }
  try {
    for (const timing of ['after commit', 'before commit', 'clean']) {
      stage = 'two tabs ' + timing
      now += 5000 // All rounds share one address. Let its allowance refill.
      const invite = invitation()
      relay.create(invite.admission, 'local')
      const link = origin + '/' + await fragment(invite)
      const reader = device(invite, 'Reader')
      relay.join(reader.ticket)
      await a.goto(link)
      await a.getByLabel('Your name').fill('Fern')
      await button(a, 'Join room').click()
      await button(a, 'Send').waitFor()
      await b.goto(link)
      await button(b, 'Send').waitFor()
      const history = () => replay(reader, relay.history(reader.auth))
      check(relay.preview(invite.admission).remaining === 2, 'duplicate seat')
      const interrupt = async (page: Page) => {
        await page.route('**/relay', async route => {
          check(route.request().postDataJSON().op === 'post', 'unexpected action')
          if (timing === 'after commit') await route.fetch()
          await route.abort()
        }, { times: 1 })
      }
      if (timing !== 'clean') await interrupt(a)
      await send(a, 'Original')
      if (timing === 'clean') await a.getByText('Original', { exact: true }).waitFor()
      else await button(a, 'Retry').waitFor()
      check((await history()).length === (timing === 'before commit' ? 0 : 1), 'fault placement')
      await send(b, 'Correction')
      await b.getByText('Original', { exact: true }).waitFor()
      const observed = await history()
      console.log(timing, { original: observed.filter(s => s === 'Original').length,
        correction: observed.filter(s => s === 'Correction').length,
        draftKept: await field(b).inputValue() === 'Correction' })
      check(observed.join('|') === 'Original|Correction', 'lost correction')
      await a.reload()
      await a.getByText('Correction', { exact: true }).waitFor()
      stage = 'refresh while recovering ' + timing
      if (timing !== 'clean') {
        await interrupt(b)
        await send(b, 'Follow-up')
        await button(b, 'Retry').waitFor()
      } else {
        await send(b, 'Follow-up')
        await b.getByText('Follow-up', { exact: true }).waitFor()
      }
      await field(a).fill('Unsent')
      await button(a, 'Refresh').click()
      await a.getByText('Follow-up', { exact: true }).waitFor()
      check(await field(a).inputValue() === 'Unsent' && (await history()).length === 3, 'draft')
      await b.reload()
      await b.getByText('Follow-up', { exact: true }).waitFor()
      stage = 'simultaneous ' + timing
      await Promise.all([send(a, 'Left'), send(b, 'Right')])
      await Promise.all([a.getByText('Left', { exact: true }).waitFor(), b.getByText('Right', { exact: true }).waitFor()])
      const both = await history()
      check(both.length === 5 && both.slice(3).sort().join('|') === 'Left|Right', 'concurrent send')
      if (timing !== 'clean') {
        stage = 'double interruption ' + timing
        await interrupt(a)
        await send(a, 'Original again')
        await button(a, 'Retry').waitFor()
        await interrupt(b)
        await send(b, 'Correction again')
        await button(b, 'Retry').waitFor()
        await b.reload()
        await b.getByText('Correction again', { exact: true }).waitFor()
        const restored = await history()
        check(restored.slice(5).join('|') === 'Original again|Correction again', 'lost retry')
      }
    }
  } finally {
    await context.close()
    server.close()
    relay.shutdown()
  }
}

async function run() {
  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] })
  console.log('Chromium', browser.version(), evidence)
  try {
    await tabs(browser)
    await boundaries(browser)
    for (const width of [390, 1280])
      for (const scheme of ['light', 'dark'] as const)
        for (const first of [false, true]) await walk(browser, width, scheme, first)
    const files = readdirSync(data)
    console.log('closed fixtures', files.length, 'bytes', files.reduce((n, f) => n + statSync(join(data, f)).size, 0))
  } finally {
    await browser.close()
  }
}

run().catch(error => {
  const line = String(error.stack).match(/walk\.ts:(\d+)/)?.[1]
  console.error('Failed at', stage, 'line', line ?? 'unknown')
  process.exitCode = 1
})
