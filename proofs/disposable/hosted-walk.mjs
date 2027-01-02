import {
  createCipheriv, createDecipheriv, randomBytes
} from 'node:crypto'
import { fork } from 'node:child_process'
import {
  appendFileSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync,
  writeFileSync
} from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { hash, keys } from './walk-keys.mjs'
import { rehearsalFetch } from './walk-transport.mjs'

const [, , origin, role, keyDir, peer, approval, pinsFile, order, receipt, control = 'normal'] = process.argv
const local = process.env.WALK_REHEARSAL
const mode = local ? 'rehearsal' : 'hosted'
const actor = role === 'person' ? 'Chromium runner' : 'agent runner'
const creator = role === order
const phaseLimit = 65_000
const preload = fileURLToPath(new URL('./walk-agent-capture.mjs', import.meta.url))
const wire = []
let parts, identity, current = 'startup', context, root, agentFile, actions = 0
let copyStarted, guestReady, leaked = false
let box = role

function check(ok, code) {
  if (!ok) throw new WalkError(code)
}
class WalkError extends Error {}
function record(event) {
  appendFileSync(receipt, JSON.stringify({ mode, role, order, control, box, ...event }) + '\n')
}
async function step(phase, operation, who = actor) {
  current = phase
  const start = Date.now()
  actions++
  try {
    const value = await operation()
    record({ phase, actor: who, scripted: true, start, end: Date.now(), result: 'pass' })
    return value
  } catch (error) {
    record({ phase, actor: who, scripted: true, start, end: Date.now(), result: 'fail',
      fault: error instanceof WalkError ? error.message : 'client or transport failure' })
    throw error
  }
}
function capture(entry) {
  const text = JSON.stringify(entry)
  wire.push(text)
  if (parts && ['key', 'checksum', 'full'].some(name => text.includes(parts[name]))) {
    leaked = true
    throw new WalkError('outgoing invite leak')
  }
}
function setInvite(invite) {
  const url = new URL(invite)
  const [room, token, key, checksum, extra] = url.hash.slice(1).split('.')
  check(url.origin === origin && url.pathname === '/' && !url.search &&
    room && token && key && checksum && !extra, 'invite shape')
  parts = { room, token, key, checksum, full: invite }
  check(!wire.some(text => ['key', 'checksum', 'full'].some(name => text.includes(parts[name]))),
    'outgoing invite leak')
  return invite
}

async function net(url, { method = 'GET', headers = [], body, signal } = {}) {
  const dest = new URL(url)
  check(dest.origin === origin && !dest.hash, 'unexpected destination')
  capture({ url, method, headers, body })
  const init = { method, headers, body, signal: signal ?? AbortSignal.timeout(35_000), redirect: 'error' }
  return local ? rehearsalFetch(local, url, init) : fetch(url, init)
}

async function asset(path, pins, request) {
  check(Object.hasOwn(pins, path), 'unexpected client asset')
  const response = await net(origin + path, request)
  check(response.ok, 'client response')
  const bytes = Buffer.from(await response.arrayBuffer())
  if (control === 'altered-bundle' && path === '/agent.mjs') bytes[0] ^= 1
  check(hash(bytes) === pins[path], 'client pin mismatch')
  return { response, bytes }
}

function mailbox(label) {
  const code = identity.derive('pickup:' + label).toString('hex')
  const key = identity.derive('parcel:' + label)
  const url = origin + '/mailbox/' + hash(code)
  return {
    async send(message) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      cipher.setAAD(Buffer.from(label))
      const encrypted = Buffer.concat([cipher.update(message, 'utf8'), cipher.final()])
      const sealed = Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url')
      const body = control === 'skipped-seal' && label === 'creator-to-guest' ? message : sealed
      const response = await net(url, { method: 'POST', headers: { Origin: origin }, body })
      check(response.status === 201, 'mailbox deposit')
    },
    async receive() {
      const deadline = Date.now() + phaseLimit
      while (Date.now() < deadline) {
        const response = await net(url, { headers: { Origin: origin, 'X-Pickup-Code': code } })
        if (response.status === 404) { await delay(200); continue }
        check(response.ok, 'mailbox pickup')
        const bytes = Buffer.from(await response.text(), 'base64url')
        const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
        decipher.setAAD(Buffer.from(label))
        decipher.setAuthTag(bytes.subarray(12, 28))
        return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString()
      }
      throw new WalkError('mailbox timeout')
    }
  }
}

function cli(home, args, input = '') {
  return new Promise((resolve, reject) => {
    const child = fork(agentFile, args, {
      cwd: home, execArgv: ['--import', preload], silent: true,
      env: { HOME: home, TMPDIR: home, PATH: process.env.PATH, WALK_ORIGIN: origin, WALK_LOCAL: local ?? '' },
      timeout: 35_000
    })
    let stdout = '', blocked
    child.on('message', entry => {
      try { capture(entry) }
      catch (error) { blocked = error; child.kill() }
    })
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.resume()
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    child.on('error', reject)
    child.on('close', code => {
      try {
        if (blocked) throw blocked
        check(code === 0, 'agent ' + args[0] + ' failed')
        const result = JSON.parse(stdout)
        check(!result.error, 'agent ' + args[0] + ' refused')
        resolve(result)
      } catch (error) { reject(error) }
    })
  })
}

function agent(home) {
  return {
    async create() { await cli(home, ['create', origin, 'Rowan', 'invite']) },
    copy() { return readFileSync(join(home, 'invite'), 'utf8').trim() },
    async preview(link, remaining, messages) {
      check(readdirSync(home).length === 0, 'reused client state')
      await cli(home, ['save', 'invite'], link)
      const result = await cli(home, ['preview', 'invite'])
      check(result.previewTakesNoSeat && result.remaining === remaining && result.messages === messages &&
        !readdirSync(home).includes('.pony-seat'), 'agent preview')
    },
    async join(name = 'Rowan') { check((await cli(home, ['join', 'invite', name])).joined === name, 'agent join') },
    async send(text) { check(Number.isSafeInteger((await cli(home, ['send'], text)).sent), 'agent send') },
    async history(n) {
      const deadline = Date.now() + phaseLimit
      while (Date.now() < deadline) {
        const { messages } = await cli(home, ['read'])
        if (messages.length >= n) {
          check(messages.length === n && messages.every((m, i) => m.seq === i + 1), 'agent history order')
          return { lines: messages.map(m => m.text), timestamps: messages.map(m => m.ts) }
        }
        await delay(150)
      }
      throw new WalkError('agent history timeout')
    }
  }
}

async function browser(home, pins) {
  check(readdirSync(home).length === 0, 'reused client state')
  const { chromium } = await import('playwright-core')
  context = await chromium.launchPersistentContext(join(home, 'profile'), {
    executablePath: '/usr/bin/chromium', args: ['--no-sandbox'],
    permissions: ['clipboard-read', 'clipboard-write'], serviceWorkers: 'block',
    env: { HOME: home, TMPDIR: home, PATH: process.env.PATH }
  })
  const page = context.pages()[0] ?? await context.newPage()
  page.setDefaultTimeout(17_000)
  let failed
  await context.route('**/*', async route => {
    try {
      const req = route.request()
      const dest = new URL(req.url())
      dest.hash = ''
      check(dest.origin === origin, 'unexpected browser destination')
      const input = { method: req.method(), headers: await req.allHeaders(), body: req.postData() ?? undefined }
      if (dest.pathname === '/relay') {
        const response = await net(dest.href, input)
        const headers = Object.fromEntries(response.headers)
        delete headers['content-encoding']
        delete headers['content-length']
        await route.fulfill({ status: response.status, headers, body: Buffer.from(await response.arrayBuffer()) })
      } else {
        const { bytes, response } = await asset(dest.pathname, pins, input)
        const headers = Object.fromEntries(response.headers)
        delete headers['content-encoding']
        delete headers['content-length']
        await route.fulfill({ status: response.status, headers, body: bytes })
      }
    } catch (error) {
      failed ??= error
      await route.abort().catch(() => {})
    }
  })
  const rows = page.locator('#log .msg .body')
  const verifyPage = async () => {
    if (failed) throw failed
    check(await page.evaluate(() => isSecureContext && location.origin) === origin, 'browser secure origin')
  }
  const accept = page.locator('#accept')
  return {
    async create() {
      await page.goto(origin + '/')
      await verifyPage()
      check(await accept.innerText() === 'Create room', 'bare page create action')
      await page.locator('#name').fill('Fern')
      await accept.click()
      await page.locator('#copy').waitFor()
    },
    async copy() {
      await page.locator('#copy').click()
      await page.getByText('Invite copied.', { exact: false }).waitFor()
      return page.evaluate(() => navigator.clipboard.readText())
    },
    async preview(link) {
      await page.goto(link)
      await verifyPage()
      await page.getByText('3 of 4 seats left · 1 message', { exact: false }).waitFor()
      check(await rows.count() === 0 && !page.url().includes('#') &&
        await accept.innerText() === 'Join room', 'browser preview')
    },
    async join() {
      await page.locator('#name').fill('Fern')
      await accept.click()
    },
    async send(text) {
      await page.locator('#text').fill(text)
      await page.locator('#send').click()
      await page.getByText(text, { exact: true }).waitFor()
      if (failed) throw failed
    },
    async history(n) {
      await rows.nth(n - 1).waitFor({ timeout: phaseLimit })
      if (failed) throw failed
      const lines = await rows.allTextContents()
      check(lines.length === n, 'browser history length')
      return { lines }
    }
  }
}

function questionParts(question) {
  const match = /^Question ([a-f0-9]{24}) ([a-f0-9]{24})$/.exec(question)
  check(match, 'earlier question required')
  return match
}
function answerOne(question) {
  const [, first] = questionParts(question)
  return 'First reply ' + hash(first).slice(0, 24)
}
function answerTwo(question, firstReply) {
  const [, , second] = questionParts(question)
  check(firstReply === answerOne(question), 'first reply mismatch')
  return 'Second reply ' + hash(second + ':' + firstReply).slice(0, 24)
}
function fresh(name) {
  const dir = join(root, name)
  mkdirSync(dir, { mode: 0o700 })
  return dir
}

async function run() {
  await step('setup verification', () => {
    check(['person', 'agent'].includes(role) && ['person', 'agent'].includes(order), 'role or order')
    check(/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/.test(origin) &&
      new URL(origin).origin === origin, 'origin refused')
    const rehearsalOrigin = origin === 'https://rehearsal.example.workers.dev'
    if (local) {
      check(rehearsalOrigin && /^\/dev\/shm\/pr-[a-zA-Z0-9]+\/[pa]\/transport.sock$/.test(local),
        'rehearsal origin refused')
      const interfaces = readFileSync('/proc/net/dev', 'utf8').split('\n').slice(2)
        .map(line => line.split(':')[0].trim()).filter(Boolean)
      check(interfaces.join() === 'lo', 'rehearsal network isolation missing')
    }
    else check(!rehearsalOrigin && !['NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
      'CURL_CA_BUNDLE', 'NODE_TLS_REJECT_UNAUTHORIZED', 'NODE_OPTIONS', 'HTTPS_PROXY',
      'HTTP_PROXY', 'ALL_PROXY', 'NODE_USE_ENV_PROXY'].some(name => process.env[name]), 'hosted transport refused')
    identity = keys(keyDir, peer, approval, origin, order)
    check(identity.own.role === role, 'local role mismatch')
    box = identity.own.box
    root = mkdtempSync(local ? join(process.env.HOME, 'w-') : '/dev/shm/pony-walk-')
  })
  const pins = JSON.parse(readFileSync(pinsFile, 'utf8'))
  await step('pinned client download', async () => {
    for (const [path, digest] of Object.entries(pins)) {
      check(/^\/[a-zA-Z0-9./_-]*$/.test(path) && /^[a-f0-9]{64}$/.test(digest), 'pin manifest invalid')
      const { bytes } = await asset(path, pins)
      if (path === '/agent.mjs') {
        agentFile = join(root, 'agent.mjs')
        writeFileSync(agentFile, bytes, { flag: 'wx', mode: 0o600 })
      }
    }
    check(agentFile && ['/', '/open.js', '/chat.js', '/chat.css'].every(path => Object.hasOwn(pins, path)),
      'incomplete pin manifest')
  })
  const home = fresh('primary')
  const client = role === 'person' ? await step('launch fresh Chromium', () => browser(home, pins)) : agent(home)
  const share = mailbox('creator-to-guest')
  const ready = mailbox('guest-ready-to-creator')
  let invite
  if (creator) {
    await step('create room', () => client.create())
    const q = 'Question ' + randomBytes(12).toString('hex') + ' ' + randomBytes(12).toString('hex')
    await step('post earlier question', () => client.send(q))
    copyStarted = Date.now()
    invite = await step('copy invite', async () => setInvite(await client.copy()))
    await step('seal and deposit', () => share.send(invite))
    const readiness = await step('guest readiness received', () => ready.receive())
    check(readiness === 'ready', 'guest readiness')
    guestReady = Date.now()
    const { lines } = await step('observe first reply', () => client.history(2))
    check(lines[0] === q && lines[1] === answerOne(q), 'unexpected first reply')
    record({ phase: 'first reply timings', actor, scripted: true, start: copyStarted, end: Date.now(), result: 'pass',
      fromCopyMs: Date.now() - copyStarted, fromReadyObservedMs: Date.now() - guestReady })
    await step('send second contextual reply', () => client.send(answerTwo(...lines)))
    const expected = (await step('read complete primary history', () => client.history(3))).lines
    const lateHome = control === 'reused-profile' ? home : fresh('late')
    const late = agent(lateHome)
    await step('local invite handover and late preview at two seats', () => late.preview(invite, 2, 3), 'fresh agent runner')
    await step('late explicit join', () => late.join('Late reader'), 'fresh agent runner')
    const lateHistory = await step('late history check', () => late.history(3), 'fresh agent runner')
    check(JSON.stringify(lateHistory.lines) === JSON.stringify(expected), 'late history differs')
    const observerHome = fresh('observer')
    await step('verify third seat by independent preview', () => agent(observerHome).preview(invite, 1, 3))
    record({ phase: 'late result', actor, scripted: true, start: Date.now(), end: Date.now(), result: 'pass',
      seatsBefore: 2, seatsAfter: 3, messages: 3, emptyLateHome: true,
      orderedRelayTimestamps: lateHistory.timestamps, historyDigest: hash(JSON.stringify(expected)) })
  } else {
    invite = await step('pickup and open sealed parcel', async () => setInvite(await share.receive()))
    await step('preview at one seat and one earlier message', () => client.preview(invite, 3, 1))
    await step('explicit join', () => client.join())
    const shown = (await step('read earlier question', () => client.history(1))).lines
    await step('send guest readiness', () => ready.send('ready'))
    const question = control === 'hidden-question' ? undefined : shown[0]
    await step('compute and send first reply', () => client.send(answerOne(question)))
    const { lines } = await step('verify second contextual reply', () => client.history(3))
    check(lines[2] === answerTwo(lines[0], lines[1]), 'unexpected second reply')
    record({ phase: 'guest history result', actor, scripted: true, start: Date.now(), end: Date.now(),
      result: 'pass', messages: 3, historyDigest: hash(JSON.stringify(lines)) })
  }
  await step('search outgoing capture', () => {
    const counts = Object.fromEntries(Object.entries(parts).map(([name, needle]) =>
      [name, wire.filter(record => record.includes(needle)).length]))
    check(counts.room > 0 && counts.token > 0 && !counts.key && !counts.checksum && !counts.full, 'capture verdict')
    const marker = randomBytes(24).toString('hex')
    capture({ url: origin + '/mailbox/control', body: marker })
    check(wire.filter(record => record.includes(marker)).length === 1, 'capture missed planted control')
    wire.pop()
    record({ phase: 'capture counts', actor, scripted: true, start: Date.now(), end: Date.now(),
      result: 'pass', counts, inspected: wire.length, plantedMarkerMatches: 1 })
  })
}

const started = Date.now()
let receiptOpen = false
try {
  writeFileSync(receipt, '', { flag: 'wx', mode: 0o600 })
  receiptOpen = true
  await run()
  record({ phase: 'attempt', actor, scripted: true, start: started, end: Date.now(), result: 'pass', actions })
} catch (error) {
  const fault = error instanceof WalkError ? error.message :
    error.message === 'fingerprint mismatch' ? 'fingerprint mismatch' : 'client or transport failure'
  try { if (receiptOpen) record({ phase: 'attempt', actor, scripted: true, start: started, end: Date.now(), result: 'fail',
    actions, failedPhase: current, fault, leaked }) } catch {}
  console.error('Walk failed in ' + current + ': ' + fault)
  process.exitCode = 1
} finally {
  await context?.close().catch(() => {})
  if (root) rmSync(root, { recursive: true, force: true })
}
