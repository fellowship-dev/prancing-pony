import { chromium } from 'playwright-core'
import type { Browser, Page } from 'playwright-core'
import { createHash } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { seal } from './client.ts'
import { reserve, invitationOf } from './conversation.ts'
import { fragment } from './link.ts'
import { Lookup, message } from './lookup.ts'
import { Relay } from './relay.ts'
import { openRoom } from './serve.ts'
import type { Response } from './protocol.ts'

const root = mkdtempSync(join(tmpdir(), 'slow-room-'))
const profiles = ['A', 'B'] as const
const lookup = { A: new Lookup('A'), B: new Lookup('B') }
const chain: string[] = []
let input = 'INV-204'
for (let step = 1; step <= 13; step++) {
  const task = { step, input }
  input = lookup[profiles[(step - 1) % 2]].answer(task)!
  chain.push(message(task, input))
}
const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex')
const now = () => Math.round(performance.now())
const emit = (record: object) => console.log(JSON.stringify(record))
const rows = '#log .msg'
let stage = 'setup'

function check(ok: unknown, label: string): asserts ok {
  if (!ok) throw Error('check:' + label)
}

function exact(texts: string[], authors: string[], expected = 13) {
  check(texts.length === expected && authors.length === expected &&
    texts.every((text, i) => text === chain[i] && authors[i] === profiles[i % 2]), 'chain')
}

function oracleControls() {
  // Derived from the two source tables independently of Lookup and message().
  check(digest(chain) === '63f8b38e6a6c85a8ff7d52befc03c5f34c5cb4ef4174f556e80ece4227a2632a', 'fixtures')
  const authors = chain.map((_, i) => profiles[i % 2])
  for (const [texts, who] of [
    [chain.slice(0, -1), authors],
    [chain.with(12, chain[10]), authors],
    [chain.with(7, chain[7].slice(0, -1) + 'x'), authors],
    [chain, authors.with(12, 'B')],
    [[...chain, chain[12]], authors]
  ]) {
    let rejected = false
    try { exact(texts, who) } catch { rejected = true }
    check(rejected, 'oracle accepted invalid chain')
  }
  exact(chain, authors)
  emit({ rejectedChains: 5, chainDigest: digest(chain) })
}

async function fixture(count: number) {
  const history = Array.from({ length: count }, (_, i) => ('Row ' + i + ' ').padEnd(8192, 'x'))
  const creator = reserve('Seed')
  const { device, creator: control } = creator
  const invite = invitationOf(creator)
  let offset = -(count + 10) * 1000
  const relay = new Relay(join(root, crypto.randomUUID() + '.sqlite'), () => Date.now() + offset)
  relay.create(invite.admission, 'loopback', control!.bearer)
  relay.join(device.ticket)
  async function add(text: string) {
    relay.post(device.auth, await seal(device, text))
  }
  for (const row of history) {
    await add(row)
    offset += 1000
  }
  offset = 0
  const { origin, server } = await openRoom(relay, 0)
  const link = origin + '/' + await fragment(invite)
  return {
    link, history, add, size: () => relay.inspect(device.auth).count,
    close() { server.close(); server.closeAllConnections(); relay.shutdown() }
  }
}

async function enter(page: Page, link: string, name: string) {
  await page.goto(link)
  await page.locator('#name').fill(name)
  await page.locator('#accept').click()
}

async function control(browser: Browser, fault: string) {
  stage = 'control-' + fault
  const cold = fault === 'no-prefix' || fault === 'preview'
  const room = await fixture(fault === 'preview' ? 3 : 1)
  const page = await browser.newPage()
  page.setDefaultTimeout(8000)
  let changed = 0
  let watched = 0
  let waking = false
  const seen: number[] = []
  const hold = Promise.withResolvers<void>()
  try {
    await page.route('**/relay', async route => {
      const req = route.request().postDataJSON()
      if (req.op === 'watch') {
        if (waking) {
          await hold.promise
          return route.abort()
        }
        // Both posts exist before this watch reaches the server.
        await room.add('one')
        await room.add('two')
        const res = await route.fetch()
        watched = (await res.json()).status.count
        waking = true
        return route.fulfill({ response: res })
      }
      if (req.op !== 'read') return route.continue()
      seen.push(req.after)
      if (changed || !cold && !req.after) return route.continue()
      const res = await route.fetch()
      const json = await res.json()
      const snapshot = json.snapshot
      if (fault === 'bad-count') json.status.count++
      if (fault === 'body') snapshot.entries[1].body = snapshot.entries[0].body
      if (fault === 'missing' || fault === 'no-prefix') snapshot.entries.pop()
      if (fault === 'stale' || fault === 'preview') {
        snapshot.entries.pop()
        snapshot.count--
        json.status.count--
      }
      changed++
      return route.fulfill({ response: res, json })
    })
    await enter(page, room.link, 'A')
    await page.waitForFunction(() =>
      document.querySelector('#delivery button') || document.querySelectorAll('#log .msg').length > 1)
    const displayed = await page.locator(rows).count()
    const rejected = await page.locator('#delivery button').isVisible()
    const ok = changed === 1 && rejected && displayed === 0 && seen[0] === 0 &&
      (cold || watched === 3 && seen[1] === 1)
    emit({ fault, watched, cursors: seen, changed, displayed, rejected, ok })
    return ok
  } finally {
    hold.resolve()
    await page.context().close()
    room.close()
  }
}

async function controls(browser: Browser) {
  const results = []
  for (const fault of ['no-prefix', 'bad-count', 'missing', 'body', 'stale', 'preview'])
    results.push(await control(browser, fault))
  check(results.every(Boolean), 'unsafe response displayed')
}

type Transfer = {
  actor: string, op: string, start: number, ms?: number, bytes: number, wire?: number,
  after?: number, seq?: number, count?: number, entries?: number, aborted?: boolean,
  bps?: number, responseMs?: number
}
const rate = 125000

function validate(record: Transfer, result: Response) {
  check(!result.error, 'relay refused')
  if (record.op === 'post') record.seq = result.seq
  if (result.status) record.count = result.status.count
  if (record.op === 'read') {
    const snap = result.snapshot
    check(snap && snap.count === record.count && snap.entries.length + record.after! === snap.count &&
      snap.entries.every((e, i) => e.seq === record.after! + i + 1), 'sequence or count')
    record.entries = snap.entries.length
  } else {
    check(!result.snapshot && record.bytes < 4096, 'unexpected history')
  }
}

async function meter(page: Page, actor: string, log: Transfer[], elapsed: () => number) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Network.enable', { maxTotalBufferSize: 40000000, maxResourceBufferSize: 12000000 })
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false, latency: 150, downloadThroughput: rate, uploadThroughput: rate
  })
  const open = new Map<string, Transfer>()
  const inspections: Promise<boolean>[] = []
  let unexpected = false
  page.on('pageerror', () => { unexpected = true })
  cdp.on('Network.requestWillBeSent', ({ requestId, request }) => {
    if (request.url.startsWith('data:')) return
    const target = new URL(request.url)
    if (target.hostname !== '127.0.0.1') unexpected = true
    const relay = target.pathname === '/relay'
    const data = relay ? JSON.parse(request.postData ?? '{}') : {}
    const record: Transfer = {
      actor, op: relay ? data.op : 'asset', start: elapsed(), bytes: 0,
      after: data.after ?? data.count
    }
    log.push(record)
    open.set(requestId, record)
  })
  cdp.on('Network.responseReceived', ({ requestId, response }) => {
    const row = open.get(requestId)
    if (row) {
      row.responseMs = elapsed() - row.start
      if (response.status !== 200) unexpected = true
    }
  })
  cdp.on('Network.dataReceived', ({ requestId, dataLength }) => {
    const row = open.get(requestId)
    if (row) row.bytes += dataLength
  })
  cdp.on('Network.loadingFailed', ({ requestId }) => {
    const row = open.get(requestId)
    if (!row) return
    row.aborted = true
    row.ms = elapsed() - row.start
    open.delete(requestId)
  })
  cdp.on('Network.loadingFinished', ({ requestId, encodedDataLength }) => {
    const row = open.get(requestId)
    if (!row) return
    row.ms = elapsed() - row.start
    row.wire = encodedDataLength
    open.delete(requestId)
    if (row.op === 'asset') return
    if (row.bytes > 1000000) row.bps = Math.round(1000 * row.bytes / row.ms)
    inspections.push(cdp.send('Network.getResponseBody', { requestId }).then(({ body, base64Encoded }) => {
      check(!base64Encoded && Buffer.byteLength(body) === row.bytes, 'bytes')
      validate(row, JSON.parse(body))
      return true
    }).catch(() => false))
  })
  return async () => {
    check(!unexpected && [...open.values()].every(r => r.op === 'watch' && !r.bytes), 'unsettled')
    check((await Promise.all(inspections)).every(Boolean), 'response inspection')
  }
}

async function verify(page: Page, history: string[], step: number, full: boolean) {
  const n = history.length + step
  await page.waitForFunction(n => document.querySelectorAll('#log .msg').length >= n ||
    document.querySelector('#delivery button'), n)
  const result = await page.evaluate(async ({ skip, full }) => {
    const entries = Array.from(document.querySelectorAll('#log .msg'))
    const tail = entries.slice(skip)
    const body = (el: Element) => el.querySelector('.body')!.textContent!
    const bytes = full ? new Uint8Array(await crypto.subtle.digest('SHA-256',
      new TextEncoder().encode(JSON.stringify(entries.map(body))))) : []
    return {
      total: entries.length,
      authors: tail.map(el => el.querySelector('.who')?.getAttribute('data-nick') ?? ''),
      texts: tail.map(body),
      digest: Array.from(bytes, b => b.toString(16).padStart(2, '0')).join(''),
      retry: !!document.querySelector('#delivery button')
    }
  }, { skip: history.length, full })
  check(result.total === n && !result.retry, 'wrong length or retry')
  exact(result.texts, result.authors, step)
  if (full) check(result.digest === digest(history.concat(chain.slice(0, step))), 'whole transcript')
  if (n === 500) {
    check(!await page.locator('#send:visible:enabled').count(), 'send at 500')
    check(!await page.locator('#text:visible:enabled').count(), 'editable at 500')
    check(await page.getByText('Message limit reached', { exact: false }).isVisible(), 'read-only notice')
  }
  return result.digest
}

function summarize(log: Transfer[], prior: number, cold: number) {
  const reads = log.filter(r => r.op === 'read')
  const loads = reads.filter(r => r.after === 0 && r.entries === r.count && r.count! >= prior && r.count! > 1)
  const posts = log.filter(r => r.op === 'post')
  const watches = log.filter(r => r.op === 'watch')
  check(log.every(r => r.op === 'watch' || !r.aborted && r.ms !== undefined), 'unexpected abort')
  check(watches.length && watches.every(r => r.bytes < 4096), 'watch transfer')
  check(reads.length === 28 + cold && loads.length === (prior ? 2 + cold : 0), 'read or reload count')
  check(posts.length === 13 && posts.every((r, i) => r.seq === prior + i + 1), 'post count')
  for (const actor of profiles) {
    const own = reads.filter(r => r.actor === actor)
    check(own[0].after === 0 && own[0].entries === prior, 'initial read')
    const actorLoads = loads.filter(r => r.actor === actor).slice(1)
    const which = profiles.findIndex(p => p === actor)
    const expected = Array.from({ length: cold }, (_, i) => i).filter(i => i % 2 === which)
    check(actorLoads.length === expected.length && actorLoads.every((r, i) =>
      r.entries === prior + 2 * (expected[i] + 1)), 'unexpected reload')
    const changes = own.slice(1).filter(r => !loads.includes(r))
    check(changes.length === 13 && changes.every((r, i) =>
      r.after === prior + i && r.entries === 1 && r.count === prior + i + 1), 'delta')
  }
  check(loads.every(r => r.bps && r.bps > rate * 0.7 && r.bps < rate * 1.05), 'rate')
  const bytes = (group: Transfer[]) => group.reduce((sum, r) => sum + r.bytes, 0)
  return {
    relayBytes: bytes(log.filter(r => r.op !== 'asset')), allBytes: bytes(log),
    readBytes: bytes(reads), watchBytes: bytes(watches), watches: watches.length,
    abortedWatches: watches.filter(r => r.aborted).length,
    fullReads: 2 + cold, changes: reads.length - 2 - cold,
    initialEntries: prior, recoveryCount: cold, rates: loads.map(r => r.bps), duplicates: posts.length - 13
  }
}

async function walk(browser: Browser, prior: number, cold: number) {
  stage = 'seed'
  const room = await fixture(prior)
  const pages = await Promise.all(profiles.map((_, i) => browser.newPage({
    viewport: i ? { width: 1280, height: 800 } : { width: 390, height: 844 }
  })))
  const log: Transfer[] = []
  let start = 0
  const elapsed = () => now() - start
  const finish = await Promise.all(pages.map((p, i) => {
    p.setDefaultTimeout(100000)
    return meter(p, profiles[i], log, elapsed)
  }))
  const turns: number[] = []
  const reloads: number[] = []
  try {
    stage = 'entry'
    start = now()
    await Promise.all(pages.map(async (p, i) => {
      await enter(p, room.link, profiles[i])
      await p.locator('#text').waitFor()
      await verify(p, room.history, 0, true)
    }))
    const joinedMs = elapsed()
    emit({ prior, cold, joinedMs })
    let final: string[] = []
    for (const [i, text] of chain.entries()) {
      const step = i + 1
      stage = 'turn-' + step
      const sender = pages[i % 2]
      await sender.locator('#text').fill(text)
      await sender.locator('#send').click()
      final = await Promise.all(pages.map(p => verify(p, room.history, step, step === 13)))
      turns.push(elapsed())
      if (step % 2 || step > 2 * cold) continue
      stage = 'reload-' + step
      const returning = pages[reloads.length % 2]
      const began = elapsed()
      await returning.reload()
      await returning.getByRole('button', { name: 'Return to chat' }).click()
      await verify(returning, room.history, step, true)
      reloads.push(elapsed() - began)
      emit({ prior, cold, step, recoveryMs: reloads.at(-1) })
    }
    const totalMs = elapsed()
    stage = 'accounting'
    check(room.size() === prior + 13 && reloads.length === cold && final[0] === final[1], 'final')
    await Promise.all(finish.map(f => f()))
    const summary = summarize(log, prior, cold)
    emit({ prior, cold, joinedMs, firstReplyMs: turns[1], answerMs: turns[11], totalMs, turns, reloads,
      finalCount: room.size(), transcript: final[0], underFiveMinutes: totalMs < 300000, ...summary })
  } finally {
    for (const transfer of log) emit({ transfer })
    await Promise.all(pages.map(p => p.context().close()))
    room.close()
  }
}

async function emptyWait(browser: Browser) {
  stage = 'empty-watch'
  const room = await fixture(3)
  const page = await browser.newPage()
  page.setDefaultTimeout(40000)
  const log: Transfer[] = []
  const start = now()
  const finish = await meter(page, 'A', log, () => now() - start)
  try {
    await enter(page, room.link, 'A')
    await verify(page, room.history, 0, true)
    const next = page.waitForRequest(r =>
      r.method() === 'POST' && r.postDataJSON().op === 'watch' &&
      log.some(t => t.op === 'watch' && t.ms && t.ms >= 24000))
    await next
    await verify(page, room.history, 0, true)
    await finish()
    const watches = log.filter(t => t.op === 'watch')
    const reads = log.filter(t => t.op === 'read')
    check(watches.length === 2 && reads.length === 1 &&
      watches[0].count === 3 && watches[1].after === 3, 'empty read')
    emit({ emptyWaitMs: watches[0].ms, entries: reads[0].entries, reads: reads.length,
      watchBytes: watches[0].bytes, continuedAt: watches[1].after })
  } finally {
    await page.context().close()
    room.close()
  }
}

async function main() {
  const mode = process.argv[2]
  oracleControls()
  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] })
  try {
    if (mode === 'controls') await controls(browser)
    else if (mode === 'idle') await emptyWait(browser)
    else if (mode === 'short') await walk(browser, 0, 0)
    else if (mode === '0' || mode === '1' || mode === '6') await walk(browser, 487, Number(mode))
    else throw Error('check:mode')
  } finally { await browser.close() }
}

main().catch(error => {
  const line = error.stack?.match(/slow-walk.ts:(\d+)/)?.[1]
  emit({ failed: stage, line, check: error.message?.startsWith('check:') ? error.message : 'runtime' })
  process.exit(1)
})
