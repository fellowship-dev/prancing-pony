// One role per process, started by devices.sh. Synthetic, scripted participants.
// A role learns about the others only over the network. Output never holds an invitation or a message.
// Fern and Rowan learn the room's address from the site, never from this file.
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import {
  copyFileSync, cpSync, existsSync, openSync, readdirSync, readFileSync, readSync, renameSync, writeFileSync
} from 'node:fs'
import { createServer as createPlainServer, request } from 'node:http'
import { createServer } from 'node:https'
import { hostname, networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { expectPeer, leave, meetPeer, openCourier, pickUp, unseal } from './courier.mjs'

process.umask(0o077)
const [, , role, order, limit] = process.argv
const seconds = Number(limit)
const site = 'https://pony.internal:3097'
const courierUrl = 'https://courier.internal:8788'
const home = process.env.HOME
const roomOrigin = 'https://room.internal:8787'
const browserFirst = order === 'browser'
const markers = ['Saffron41', 'Juniper17', 'Falcon68', 'Violet84', 'Claret28', 'Linden56']
const total = 6
const say = (event, more = {}) => console.log(JSON.stringify({ order, role, at: Date.now() - Number(process.env.STARTED), event, ...more }))
function check(ok, label) { if (!ok) throw Error('check failed · ' + label) }

// The scripted author computes each answer from the text it received.
function answer(texts) {
  const [a, b] = texts.at(-1).match(/\b\d+\b/g) ?? []
  const last = Number(texts.at(-2)?.match(/total (\d+)/)?.[1])
  return b ? Number(a) + Number(b) : last * Number(a)
}
const questions = ['Saffron41 count 8 plus 5?', 'Falcon68 times 2?', 'Claret28 times 3?']
const replies = [1, 3, 5].map(i => markers[i])
const reply = (texts, i) => replies[i] + ' total ' + answer(texts)
const expected = ['total 13', 'total 26', 'total 78']
function verify(texts) {
  check(texts.length === total, 'six messages')
  texts.forEach((text, i) => check(i % 2 ? text === replies[(i - 1) / 2] + ' ' + expected[(i - 1) / 2] : text === questions[i / 2], 'line ' + (i + 1)))
}

// Proof that this device started empty and shares nothing it can list.
function clean() {
  const processes = readdirSync('/proc').filter(n => /^\d+$/.test(n)).length
  const address = networkInterfaces().eth0?.find(a => a.family === 'IPv4')?.address
  check(readdirSync(home).length === 0 && !existsSync(process.env.CHECKOUT) && processes === 1, 'clean device')
  say('clean', { host: hostname(), address, homeFiles: 0, checkout: false, processes })
}

async function reachable(url) {
  for (let i = 0; i < 1200; i++) {
    const res = await fetch(url).catch(() => undefined)
    if (res?.ok) return res
    await delay(50)
  }
  throw Error('unreachable ' + new URL(url).hostname)
}
const handOver = async (agreed, invite) => {
  await leave(courierUrl, agreed, invite)
  say('handed over')
}
// The recipient first proves that another code gets nothing and afterwards that its own works once.
async function receive({ code, key }) {
  for (let i = 0; i < 1200; i++) {
    const { status } = await pickUp(courierUrl, 'not-the-agreed-code')
    if (status === 403) {
      const res = await pickUp(courierUrl, code)
      check(res.status === 200, 'pickup')
      const invite = unseal(key, await res.text())
      check((await pickUp(courierUrl, code)).status === 404, 'pickup works once')
      say('received', { wrongCode: 403, secondPickup: 404 })
      return invite
    }
    check(status === 404, 'another code gets nothing')
    await delay(50)
  }
  throw Error('no delivery')
}

// Test control only. A Unix socket on the host itself, never a network port. Only the control
// role can open it, and that role has no network. No device has the socket or its folder.
// Each host searches itself and answers with counts. It gets salted digests of the parts to
// look for, so it cannot learn them, and no stored byte or memory leaves the process.
const probe = randomBytes(32).toString('base64url')
const digest = (salt, text) => createHash('sha256').update(salt).update(text).digest('hex')

function* writableMemory() {
  const memory = openSync('/proc/self/mem', 'r')
  const areas = readFileSync('/proc/self/maps', 'utf8').matchAll(/^([0-9a-f]+)-([0-9a-f]+) rw/gm)
  for (const [, from, to] of areas) {
    // Overlap the blocks so that no part is cut in two.
    for (let at = parseInt(from, 16); at < parseInt(to, 16); at += 1 << 20) {
      const block = Buffer.alloc(Math.min((1 << 20) + 4096, parseInt(to, 16) - at))
      try { readSync(memory, block, 0, block.length, at) } catch { continue }
      yield block
    }
  }
}

function find(blocks, { salt, digests }) {
  const wanted = new Map(Object.entries(digests).map(([name, value]) => [value, name]))
  const found = Object.fromEntries(Object.keys(digests).map(name => [name, 0]))
  const seen = new Set()
  let bytes = 0
  const look = run => {
    if (seen.has(run)) return
    seen.add(run)
    for (const size of [22, 43]) for (let i = 0; i + size <= run.length; i++) {
      const name = wanted.get(digest(salt, run.slice(i, i + size)))
      if (name) found[name]++
    }
  }
  for (const block of blocks) {
    bytes += block.length
    const text = block.toString('latin1')
    for (const [run] of text.matchAll(/[\w-]{22,}/g)) look(run)
    for (const [run] of text.matchAll(/(?:[\w-]\0){22,}/g)) look(run.replaceAll('\0', ''))
  }
  return { bytes, ...found }
}

function listening() {
  return ['tcp', 'tcp6'].flatMap(kind => readFileSync('/proc/net/' + kind, 'utf8').trim().split('\n').slice(1)
    .map(line => line.trim().split(/\s+/)).filter(row => row[3] === '0A')
    .map(row => parseInt(row[1].split(':')[1], 16))).sort()
}

function control(answers = {}) {
  const searched = Promise.withResolvers()
  createPlainServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    if (req.url === '/about') return res.end(JSON.stringify({ probe, listening: listening(), ...answers }))
    const task = JSON.parse(body)
    const storage = find(readdirSync(home).map(file => readFileSync(join(home, file))), task)
    res.end(JSON.stringify({ storage, memory: find(writableMemory(), task) }), () => searched.resolve())
  }).listen('/tmp/control/' + role + '/socket')
  return searched.promise
}
const ask = (host, path, task) => new Promise((resolve, reject) => {
  request({ socketPath: '/tmp/control/' + host + '/socket', path, method: 'POST' }, async res => {
    let body = ''
    for await (const chunk of res) body += chunk
    resolve(JSON.parse(body))
  }).on('error', reject).end(JSON.stringify(task ?? {}))
})

// Nothing a device can reach may offer the control. The control role checks the ports.
async function unreachable(host, port) {
  check(!existsSync('/tmp/control/' + host), 'no control on a device')
  for (const path of ['/about', '/search', '/storage', '/memory']) for (const method of ['GET', 'POST']) {
    const res = await fetch('https://' + host + '.internal:' + port + path, { method })
    check(!res.ok, 'control reachable at the ' + host)
  }
}

// Rowan leaves digests of the invite parts for the control role. It never leaves the parts.
function requestSearch(link) {
  const [id, token, key, checksum] = link.split('#')[1].split('.')
  const salt = randomBytes(16).toString('hex')
  const digests = Object.fromEntries(Object.entries({ id, token, key, checksum })
    .map(([name, value]) => [name, digest(salt, value)]))
  writeFileSync('/tmp/control/parts/new', JSON.stringify({ salt, digests }))
  renameSync('/tmp/control/parts/new', '/tmp/control/parts/ready')
}

// The relay must know the room ID and check the admission token. It stores the ID and a
// token digest. It must never have the message key or the checksum, so not the link either.
async function controlRole() {
  while (!existsSync('/tmp/control/parts/ready')) await delay(200)
  const { salt, digests } = JSON.parse(readFileSync('/tmp/control/parts/ready', 'utf8'))
  const result = {}
  for (const [host, port] of [['room', 8787], ['courier', 8788]]) {
    const { probe, listening, origin } = await ask(host, '/about')
    // Each host serves its one port and no more.
    check(listening.length === 1 && listening[0] === port, 'only the service is on the network at the ' + host)
    if (host === 'room') check(origin === roomOrigin, 'the running room has the approved address')
    result[host] = { ports: listening,
      ...await ask(host, '/search', { salt, digests: { ...digests, probe: digest(salt, probe) } }) }
  }
  say('searched for invite parts', result)
  const { room, courier } = result
  check(room.storage.id && room.memory.id && room.memory.token && room.memory.probe && courier.memory.probe,
    'search can find')
  for (const part of ['key', 'checksum'])
    check(!room.storage[part] && !room.memory[part], 'invite ' + part + ' at the relay')
  check(!room.storage.token, 'invite token in relay storage')
  for (const part of ['id', 'token', 'key', 'checksum'])
    check(!courier.storage[part] && !courier.memory[part], 'invite ' + part + ' at the courier')
  check(!courier.storage.bytes, 'courier storage empty after pickup')
}

async function room() {
  const { DatabaseSync } = await import('node:sqlite')
  const { openRoom } = await import('./serve.ts')
  const { Relay } = await import('./relay.ts')
  const key = readFileSync('/tmp/kit/key.pem'), cert = readFileSync('/tmp/kit/cert.pem')
  const db = join(home, 'relay.sqlite')
  const { server, origin } = await openRoom(new Relay(db),
    { origin: roomOrigin, address: '10.77.0.1', key, cert })
  const searched = control({ origin })
  const sql = new DatabaseSync(db, { readOnly: true })
  const rowsIn = table => sql.prepare('SELECT count(*) AS n FROM ' + table).get().n
  const from = {}
  let readable = 0, seen = ''
  const inspect = bytes => { readable += markers.filter(m => bytes.includes(m)).length }
  server.prependListener('request', (req, res) => {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      if (!body) return
      inspect(body)
      const { op } = JSON.parse(body)
      const peer = req.socket.remoteAddress
      from[peer] ??= {}
      from[peer][op] = (from[peer][op] ?? 0) + 1
      if (['create', 'preview', 'join', 'post'].includes(op)) res.on('finish', () => {
        const state = JSON.stringify({ op, peer, seats: rowsIn('seats'), posts: rowsIn('posts') })
        if (state !== seen) say('database', JSON.parse(state))
        seen = state
      })
    })
  })
  say('ready', { kitPreparationMs: Number(process.env.STARTED) - Number(process.env.PREPARING) })
  while (rowsIn('posts') < total) await delay(200)
  await Promise.all([delay(14000), searched])
  for (const table of ['rooms', 'creators', 'seats', 'posts'])
    inspect(JSON.stringify(sql.prepare('SELECT * FROM ' + table).all()))
  for (const file of readdirSync(home)) inspect(readFileSync(join(home, file)))
  const final = { rooms: rowsIn('rooms'), seats: rowsIn('seats'), posts: rowsIn('posts'), readable, from }
  say('final database', final)
  check(final.rooms === 1 && final.seats === 2 && final.posts === total && !readable, 'final database')
}

async function courier() {
  const key = readFileSync('/tmp/kit/key.pem'), cert = readFileSync('/tmp/kit/cert.pem')
  const { events } = await openCourier({ dir: home, address: '10.77.0.4', port: 8788, key, cert })
  await control()
  say('courier log', { events })
  check(events.filter(e => e.event === 'pickup' && e.status === 200).length === 1, 'one pickup')
}

// The prepared site build, behind https at its own address.
async function siteHost() {
  const key = readFileSync('/tmp/kit/key.pem'), cert = readFileSync('/tmp/kit/cert.pem')
  spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-H', 'localhost', '-p', '3000'],
    { cwd: '/tmp/site', stdio: 'ignore' })
  createServer({ key, cert }, (req, res) => {
    const { method, url: path, headers } = req
    req.pipe(request({ host: 'localhost', port: 3000, method, path, headers }, from => {
      res.writeHead(from.statusCode, from.headers)
      from.pipe(res)
    }).on('error', () => { res.statusCode = 502; res.end() }))
  }).listen(3097, '10.77.0.5')
  await new Promise(() => {})
}

// Run the guide's own commands, in its order, in one shell as it asks.
async function guideShell(blocks, cwd) {
  const { NODE_EXTRA_CA_CERTS, ...env } = process.env
  const child = spawn('bash', ['-ec', blocks.join('\n')], { cwd, env, stdio: ['ignore', 'pipe', 'ignore'] })
  let out = ''
  child.stdout.on('data', chunk => { out += chunk })
  check(await new Promise(done => child.once('close', done)) === 0, 'guide commands')
  return out
}

async function rowan() {
  clean()
  const guide = await (await reachable(site + '/agents.md')).text()
  const blocks = [...guide.matchAll(/(?:```bash|~~~sh)\n([\s\S]*?)(?:```|~~~)/g)].map(m => m[1])
  const download = blocks.find(block => block.startsWith('umask 077'))
  const start = blocks.find(block => block.startsWith('node agent.mjs create'))
  const create = start?.split('\n')[0]
  const origin = create?.split(' ')[3]
  check(origin === roomOrigin, 'the guide names the running room')
  const fetched = name => `curl -q --noproxy '*' -fsS ${origin}/${name} -o ${name} &&\n`
  check(download === 'umask 077\nmkdir pony-room && cd pony-room &&\n' + fetched('agent.mjs') +
      fetched('agent.mjs.sha256') + 'shasum -a 256 agent.mjs | cmp - agent.mjs.sha256\n' &&
    create === `node agent.mjs create ${origin} Rowan ./invite`, 'the guide has the expected commands')
  const trust = 'export NODE_EXTRA_CA_CERTS="$HOME/ca.pem" CURL_CA_BUNDLE="$HOME/ca.pem"'
  copyFileSync('/tmp/kit/ca.pem', join(home, 'ca.pem'))
  await guideShell([trust, download], home)
  const folder = join(home, 'pony-room')
  const agreed = await expectPeer('10.77.0.3', 8790, '10.77.0.2')
  say('ready', { fromGuide: site + '/agents.md', room: origin,
    client: createHash('sha256').update(readFileSync(join(folder, 'agent.mjs'))).digest('hex') })
  let commands = 0
  async function cli(args, input = '') {
    commands++
    const child = spawn(process.execPath, ['agent.mjs', ...args], { cwd: folder })
    let out = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stdin.end(input)
    check(await new Promise(done => child.once('close', done)) === 0, 'command ' + args[0])
    return JSON.parse(out)
  }
  const texts = async () => (await cli(['read'])).messages.map(m => m.text)
  const next = async wait => {
    let expired = 0
    while (true) {
      const start = performance.now()
      const { messages } = await cli(['wait', String(wait)])
      const ms = Math.round(performance.now() - start)
      if (messages.length) return { messages, expired }
      expired++
      say('wait ended by itself', { ms, asked: wait })
      check(ms >= wait * 1000, 'natural end')
    }
  }
  if (browserFirst) {
    const link = await receive(agreed)
    const start = Date.now()
    await cli(['save', 'invite'], link)
    const preview = await cli(['preview', 'invite'])
    check(preview.previewTakesNoSeat && preview.remaining === 3 && preview.messages === 1 && !existsSync(join(folder, '.pony-seat')), 'preview')
    say('previewed', { handoffMs: Date.now() - start, seatsLeft: preview.remaining, messages: preview.messages })
    await delay(500)
    await cli(['join', 'invite', 'Rowan'])
    say('joined', { handoffMs: Date.now() - start })
    for (const i of [0, 1]) {
      check((await next(30)).messages.length === 1, 'one question')
      const before = await texts().catch(() => undefined)
      check(before?.length === i * 2 + 1, 'earlier history')
      await cli(['send'], reply(before, i))
      say('answered', { n: i + 1 })
    }
  } else {
    check(JSON.parse(await guideShell([trust, create], folder)).inviteSaved, 'created')
    commands++
    await cli(['send'], questions[0])
    await handOver(agreed, readFileSync(join(folder, 'invite'), 'utf8').trim())
    for (const i of [0, 1]) {
      const { messages } = await next(30)
      check(messages.length === 1 && messages[0].text === replies[i] + ' ' + expected[i], 'answer ' + (i + 1))
      say('received answer', { n: i + 1 })
      if (i === 0) await cli(['send'], questions[1])
      else await cli(['ack'])
    }
  }
  // Repeat an empty wait, as the guide says. No person or model prompts it.
  const { messages, expired } = await next(seconds)
  check(messages.length === 1 && expired === 1, 'one follow-up after one natural end')
  const before = await texts()
  await cli(['send'], reply(before, 2))
  say('answered follow-up', { emptyWaits: expired })
  check((await cli(['wait', '8'])).messages.length === 0, 'nothing more')
  verify(await texts())
  await unreachable('room', 8787)
  await unreachable('courier', 8788)
  requestSearch(readFileSync(join(folder, 'invite'), 'utf8').trim())
  say('verified', { messages: total, commands })
}

async function fern() {
  clean()
  const { chromium } = await import('playwright-core')
  cpSync('/tmp/kit/nssdb', join(home, '.pki/nssdb'), { recursive: true })
  await reachable(site)
  const agreed = await meetPeer('http://10.77.0.3:8790')
  const context = await chromium.launchPersistentContext(join(home, 'profile'), {
    executablePath: '/usr/bin/chromium', args: ['--no-sandbox'], permissions: ['clipboard-read', 'clipboard-write']
  })
  const page = context.pages()[0] ?? await context.newPage()
  page.setDefaultTimeout(20000)
  let origin, outside = 0, failed = 0, actions = 0
  page.on('request', req => { if (![site, origin].includes(new URL(req.url()).origin)) outside++ })
  page.on('pageerror', () => { failed++ })
  const rows = page.locator('#log .msg .body')
  const click = selector => { actions++; return page.locator(selector).click() }
  const send = async text => {
    actions++
    await page.locator('#text').fill(text)
    await click('#send')
    await page.getByText(text, { exact: true }).waitFor()
  }
  const line = n => rows.nth(n - 1).waitFor({ timeout: 60000 })
  // Follow the home page's own action to the room.
  actions++
  await page.goto(site)
  const action = page.getByRole('link', { name: 'Create room', exact: true }).first()
  const offered = await action.getAttribute('href')
  origin = roomOrigin
  check(offered === origin + '/create', 'the home page offers the running room')
  actions++
  await action.click()
  await page.waitForURL(origin + '/create')
  await page.locator('#accept').waitFor()
  say('ready', { fromHomePage: site, room: origin })
  await unreachable('room', 8787)
  if (browserFirst) {
    check(await page.evaluate(() => isSecureContext && location.origin) === origin, 'secure page')
    await click('#accept')
    await send(questions[0])
    await click('#copy')
    await page.getByText('Invite copied.', { exact: false }).waitFor()
    await handOver(agreed, await page.evaluate(() => navigator.clipboard.readText()))
    await line(2)
    await send(questions[1])
    await line(4)
    say('received answer', { n: 2 })
  } else {
    const link = await receive(agreed)
    const start = Date.now()
    check(new URL(link).origin === origin, 'the invite names the same room')
    actions++
    await page.goto(link)
    await page.getByText('3 of 4 seats left · 1 message', { exact: false }).waitFor()
    check(await rows.count() === 0 && !page.url().includes('#'), 'preview hides history')
    say('previewed', { handoffMs: Date.now() - start })
    await delay(500)
    await click('#accept')
    await line(1)
    say('joined', { handoffMs: Date.now() - start })
    for (const i of [0, 1]) {
      await line(i * 2 + 1)
      await send(reply(await rows.allTextContents(), i))
      say('answered', { n: i + 1 })
    }
  }
  // Outlast the agent's wait. Its command must end by itself first.
  const quietMs = seconds * 1000 + Math.min(8000, seconds * 500)
  await delay(quietMs)
  await send(questions[2])
  say('sent follow-up', { quietMs })
  await line(6)
  await delay(10000)
  verify(await rows.allTextContents())
  check(!outside && !failed, 'no outside request or page error')
  say('verified', { messages: total, actions, outside })
  await context.close()
}

const timer = setTimeout(() => { say('timed out'); process.exit(1) }, seconds * 1000 + 150000)
try { await { room, courier, site: siteHost, rowan, fern, control: controlRole }[role](); clearTimeout(timer); process.exit(0) }
catch (error) {
  // A browser error can quote the page address. Print the label or the line only.
  const text = error instanceof Error ? error.message : ''
  say('failed', { why: text.startsWith('check failed') || !/#|http/.test(text) ? text.slice(0, 200) : 'withheld',
    line: error?.stack?.match(/devices\.mjs:(\d+)/)?.[1] })
  process.exit(1)
}
