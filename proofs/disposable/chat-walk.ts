import { chromium } from 'playwright-core'
import type { Browser, Page } from 'playwright-core'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openRoom } from './serve.ts'
import { fromLink, warning } from './conversation.ts'
import { Relay } from './relay.ts'

const root = mkdtempSync(join(tmpdir(), 'pony-chat-'))
const evidence = mkdtempSync(join(tmpdir(), 'pony-check-'))
const agent = join(root, 'agent.mjs')
const marker = 'BIRCH-82'
const lines = [
  '', 'When will parcel BIRCH-82 arrive?', 'It arrives on Friday.',
  'What time on Friday?', 'Before noon, between 9 and 12.',
  'Can someone else sign for it?', 'Yes. Anyone at the listed address can sign.',
  'Can I leave a note for the driver?', 'Yes. What would you like it to say?',
  'Ring the side bell.', 'I added the side bell note.',
  'Which entrance is that?', 'The green gate on Birch Street.'
]
let stage = 'launch'
function check(value: unknown, label: string): asserts value {
  if (!value) throw Error(label)
}
function next(dir: string) { return mkdtempSync(join(root, dir)) }

async function walk(browser: Browser, width: number, humanFirst: boolean) {
  const label = width + '-' + (humanFirst ? 'person' : 'agent')
  const db = join(root, label + '.sqlite')
  const relay = new Relay(db)
  const { origin, server } = await openRoom(relay, 0)
  const http: Record<string, number> = {}
  const entries: Record<string, number> = {}
  const counters: Record<string, number> = {}
  const watches: number[] = []
  const secrets: string[] = []
  const logs: string[] = []
  const traffic: string[] = []
  const metadata: string[] = []
  const times: Record<string, number> = {}
  const bounds: Record<string, number[]> = {}
  let taps = 0
  let typed = 0
  let commands = 0
  let unsolicited = false
  server.prependListener('request', req => {
    const who = req.headers['user-agent']?.includes('Chrome') ? 'browser' : 'agent'
    metadata.push(JSON.stringify([req.url, req.headers]))
    let data = ''
    req.on('data', chunk => { data += chunk })
    req.on('end', () => {
      if (!data) return
      traffic.push(data)
      const request = JSON.parse(data)
      const key = who + '-' + request.op
      http[key] = (http[key] ?? 0) + 1
      if (request.op === 'read') {
        const count = relay.inspect(request.ticket.auth).count
        entries[who] = (entries[who] ?? 0) + (count - request.after)
      }
      if (request.op === 'watch' && who === 'agent') watches.push(request.ms)
    })
  })
  const bundle = Buffer.from(await (await fetch(origin + '/agent.mjs')).arrayBuffer())
  const digest = createHash('sha256').update(bundle).digest('hex')
  check(await (await fetch(origin + '/agent.mjs.sha256')).text() === digest + '  agent.mjs\n', 'digest')
  if (!readdirSync(root).includes('agent.mjs')) writeFileSync(agent, bundle, { flag: 'wx' })
  check(bundle.equals(readFileSync(agent)), 'same bundle')
  const dir = next('agent-')
  const file = join(dir, 'invite')
  const cli = (cwd: string, args: string[], input = '', fails = false) => {
    commands++
    counters[args[0]] = (counters[args[0]] ?? 0) + 1
    const proc = spawn(process.execPath, [agent, ...args], { cwd })
    let out = '', err = ''
    proc.stdout.on('data', bytes => { out += bytes })
    proc.stderr.on('data', bytes => { err += bytes })
    proc.stdin.end(input)
    return new Promise<any>((resolve, reject) => proc.once('close', code => {
      logs.push(out, err)
      if (fails ? code !== 1 : code !== 0) {
        reject(Error('command failed ' + args[0]))
        return
      }
      resolve(fails ? err : JSON.parse(out))
    }))
  }
  const start = performance.now()
  const mark = (key: string) => { times[key] = Math.round(performance.now() - start) }
  const height = width === 390 ? 844 : 800
  const fresh = async () => {
    const context = await browser.newContext({
      viewport: { width, height }, hasTouch: width === 390, timezoneId: 'America/Santiago',
      permissions: ['clipboard-read', 'clipboard-write']
    })
    const page = await context.newPage()
    page.setDefaultTimeout(6500)
    page.on('console', msg => logs.push(msg.text()))
    page.on('pageerror', () => { unsolicited = true })
    page.on('request', req => {
      const url = new URL(req.url())
      if (url.origin !== origin || !['/', '/chat', '/create', '/chat.css', '/open.js', '/chat.js', '/relay'].includes(url.pathname) &&
          !url.pathname.startsWith('/app/vendor/')) unsolicited = true
    })
    return page
  }
  async function tap(page: Page, selector: string) {
    const control = page.locator(selector)
    await control.waitFor()
    const box = await control.evaluate(el => {
      const { left, top, right, bottom } = el.getBoundingClientRect()
      const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2)
      if (window.scrollY || window.scrollX || left < 0 || top < 0 ||
        right > innerWidth || bottom > innerHeight || !el.contains(hit) ||
        document.documentElement.scrollWidth > innerWidth) return null
      return [left, top, right, bottom].map(Math.round)
    })
    check(box, 'offscreen ' + selector)
    bounds[selector] ??= box
    const x = (box[0] + box[2]) / 2, y = (box[1] + box[3]) / 2
    if (width === 390) await page.touchscreen.tap(x, y)
    else await page.mouse.click(x, y)
    taps++
  }
  async function shot(page: Page, key: string) {
    check(!await page.locator('#fallback').count(), 'private field')
    check(!page.url().includes('#'), 'retained fragment')
    await page.screenshot({ path: join(evidence, label + '-' + key + '.png') })
  }
  const words = (page: Page, text: string) => page.getByText(text, { exact: false }).first().waitFor()
  const page = await fresh()
  const history: string[] = []
  const who = humanFirst ? 'Rowan' : 'Fern'
  stage = label + '-entry'
  let link = ''
  if (humanFirst) {
    await page.goto(origin + '/create')
    await words(page, warning)
    check(!http['browser-create'], 'GET created room')
    await shot(page, 'create')
    await tap(page, '#accept')
    await tap(page, '#copy')
    await words(page, 'Invite copied')
    link = await page.evaluate(() => navigator.clipboard.readText())
    await shot(page, 'copied')
    await cli(dir, ['save', file], link)
    const before = await cli(dir, ['preview', file])
    check(before.remaining === 3 && before.previewTakesNoSeat && before.warning === warning, 'agent preview')
    check((await cli(dir, ['preview', file])).remaining === 3, 'preview took seat')
    await cli(dir, ['join', file, who])
  } else {
    await cli(dir, ['create', origin, who, file])
    link = readFileSync(file, 'utf8').trim()
    const { invite } = await fromLink(link)
    await page.goto(link)
    await words(page, warning)
    check(await page.locator('#name').inputValue() === 'Hazel', 'suggestion collision')
    check(relay.preview(invite.admission).remaining === 3, 'preview took seat')
    await shot(page, 'preview')
    await tap(page, '#accept')
  }
  check((statSync(file).mode & 0o777) === 0o600, 'private invite')
  check((statSync(join(dir, '.pony-seat')).mode & 0o777) === 0o600, 'private seat')
  const { invite } = await fromLink(link)
  secrets.push(invite.key, invite.admission.token, link)
  await page.locator('#text').waitFor()
  mark('joined')
  const checkView = async (page: Page, lines: number) => {
    check(await page.locator('form#composer textarea#text').count() === 1 &&
      await page.locator('textarea').count() === 1, 'duplicate composer')
    check(await page.locator('.msg').count() === lines &&
      await page.locator('#log .msg .body').count() === lines, 'duplicate or missing message')
  }
  await checkView(page, 0)
  const send = async (text: string, dropped = false) => {
    history.push(text)
    await tap(page, '#text')
    await page.keyboard.insertText(text)
    typed++
    await tap(page, '#send')
    if (!dropped) await words(page, text)
  }
  const respond = async (incoming: any, answer: string) => {
    check(incoming.messages.length === 1 && incoming.messages[0].text === history.at(-1), 'wrong delivery')
    history.push(answer)
    check((await cli(dir, ['send'], answer)).sent === history.length, 'ack')
    await words(page, answer)
    await checkView(page, history.length)
  }
  const waiting = async () => words(page, 'agent, listening')
  const paused = async () => words(page, 'agent, paused')
  const idle = cli(dir, ['wait', '1'])
  await waiting()
  const idleStart = performance.now()
  check((await idle).messages.length === 0, 'idle wake')
  await paused()
  times.emptyWaitVisible = Math.round(performance.now() - idleStart)
  const round = async (seq: number) => {
    stage = label + '-round-' + seq
    const pending = cli(dir, ['wait', '8'])
    await waiting()
    const from = performance.now()
    await send(lines[seq])
    const incoming = await pending
    times['receive' + seq] = Math.round(performance.now() - from)
    await respond(incoming, lines[seq + 1])
    times['reply' + seq] = Math.round(performance.now() - from)
  }
  await round(1)
  mark('firstAnswer')
  const actionsToAnswer = { taps, typed, commands }
  await shot(page, 'answer')
  stage = label + '-empty'
  check((await cli(dir, ['wait', '1'])).messages.length === 0, 'idle replay')
  await round(3)
  stage = label + '-pause'
  await paused()
  await send(lines[5])
  await shot(page, 'paused')
  const restart = performance.now()
  await respond(await cli(dir, ['wait', '5']), lines[6])
  times.resume = Math.round(performance.now() - restart)
  stage = label + '-interruption'
  await send(lines[7])
  check((await cli(dir, ['wait', '5'])).messages.length === 1, 'first decision')
  check((await cli(dir, ['wait', '0'], '', true)).includes('decision is pending'), 'silent duplicate')
  const resumed = await cli(dir, ['resume'])
  check(resumed.interrupted, 'resume')
  await respond(resumed, lines[8])
  stage = label + '-lost-post'
  let dropped = 0
  await page.route('**/relay', async route => {
    if (route.request().postDataJSON().op === 'post' && !dropped) {
      dropped++
      await route.fetch()
      return route.abort()
    }
    return route.continue()
  })
  await send(lines[9], true)
  await words(page, 'Connection lost')
  await shot(page, 'retry')
  await tap(page, '#delivery button')
  await words(page, lines[9])
  check(dropped === 1 && relay.preview(invite.admission).count === 9, 'duplicate after retry')
  await respond(await cli(dir, ['wait', '5']), lines[10])
  await round(11)
  await send('Thanks, I see the gate. <img src=x onerror=alert(1)>')
  check(await page.locator('.body img').count() === 0, 'unsafe message')
  check((await cli(dir, ['read'])).messages.length === 13, 'agent transcript')
  await page.context().close()
  stage = label + '-late'
  const later = await fresh()
  await later.goto(link)
  await tap(later, '#accept')
  await words(later, history[12])
  await checkView(later, history.length)
  const rows = await later.locator('#log .msg .body').allTextContents()
  check(JSON.stringify(rows) === JSON.stringify(history), 'late browser history')
  await shot(later, 'late')
  const other = next('late-')
  await cli(other, ['join', file, 'Sky'])
  const late = await cli(other, ['read'])
  check(JSON.stringify(late.messages.map((m: any) => m.text)) === JSON.stringify(history), 'late agent history')
  check((await cli(other, ['close'], '', true)).includes('refused'), 'non-creator close')
  await later.reload()
  await words(later, 'Return to chat')
  await tap(later, '#accept')
  await words(later, history[12])
  check(relay.preview(invite.admission).remaining === 0, 'return at capacity')
  const fifth = await fresh()
  await fifth.goto(link)
  await words(fifth, 'All four seats are taken')
  check(!await fifth.locator('#accept').count(), 'fifth join offered')
  await fifth.context().close()
  if (!humanFirst) {
    await cli(dir, ['close'])
    await words(later, 'closed or expired')
  }
  await later.context().close()
  server.close()
  relay.shutdown()
  check(!unsolicited, 'page error or unexpected request')
  for (const value of secrets) {
    check(!logs.some(line => line.includes(value)), 'secret in logs')
    check(!metadata.some(line => line.includes(value)), 'secret in metadata')
  }
  for (const value of [...history, marker, invite.key])
    check(!traffic.some(line => line.includes(value)), 'plaintext in traffic')
  for (const path of readdirSync(root).filter(p => p.startsWith(label))) {
    const bytes = readFileSync(join(root, path))
    for (const value of [...secrets, marker, ...history]) check(!bytes.includes(value), 'plaintext on relay')
  }
  mark('complete')
  console.log(JSON.stringify({ label, digest, times, bounds, actionsToAnswer, taps, typed, commands,
    http, entries, counters, watches, lateBrowser: rows.length, lateAgent: late.messages.length,
    exposed: 0, replies: 6, manualForwards: 0, modelCalls: 0 }))
}

try {
  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] })
  for (const width of [390, 1280]) for (const personFirst of [true, false])
    await walk(browser, width, personFirst)
  await browser.close()
  console.log('Screens ' + evidence)
} catch (e) {
  const line = e instanceof Error ? e.stack?.match(/chat-walk.ts:(\d+)/)?.[1] : undefined
  console.error('Failed ' + stage + ' line ' + line + ' ' + evidence)
  process.exit(1)
}
