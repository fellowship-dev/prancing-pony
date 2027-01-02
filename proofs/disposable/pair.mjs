// Synthetic, private rehearsal only. One room per process. Stop with the CLI.
// See pair.sh for the fixed sequence. Never print the invitation or pass it in argv.
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { openRoom } from './serve.ts'
import { loopback } from './fixture.ts'
import { fromLink } from './conversation.ts'
import { Relay } from './relay.ts'

process.umask(0o077)
const [, , role, creator] = process.argv
const host = role === 'browser'
const first = creator === 'browser'
const dir = mkdtempSync(join(tmpdir(), 'pair-'))
const db = join(dir, 'relay.sqlite')
const origin = 'http://127.0.0.1:8787'
const lines = first
  ? ['Saffron41 count 8 plus 5?', 'Juniper17 total 13.', 'Falcon68 double that?', 'Violet84 total 26.']
  : ['Claret28 count 11 plus 6?', 'Linden56 total 17.', 'Opal96 triple that?', 'Amber62 total 51.']
const markers = lines.map(line => line.split(' ')[0])
const author = i => (i % 2 === 0) === first ? 'Fern' : 'Rowan'
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const summary = { role, creator, actions: 0, outside: 0, requests: 0, negatives: 0 }
function check(ok) { if (!ok) throw Error('check failed') }
function reject(fn) {
  try { fn() } catch { summary.negatives++; return }
  throw Error('negative control accepted')
}
function match(rows, n) {
  check(rows.length === n && rows.every((row, i) => row === lines[i]))
}
function clean(bytes) { check(!markers.some(m => bytes.includes(m))) }
function identical(a, b) { check(digest(a) === b) }
check(['browser','agent'].includes(role) && ['browser','agent'].includes(creator))
reject(() => match([...lines, lines[3]], 4))
reject(() => match([...lines.slice(0,3), lines[1]], 4))
for (let n = 1; n <= 4; n++) reject(() => match(lines.slice(0, n - 1), n))
reject(() => clean(Buffer.from('x' + markers[0] + 'y')))
reject(() => identical('fixtureX', digest('fixture')))
let invite, browser, page, current, dropped = false
let pending = null, run = null, failed = false, idleSince
const served = host ? await openRoom(new Relay(db)) : null
const bundle = host ? Buffer.from(await (await fetch(origin + '/agent.mjs')).arrayBuffer()) :
  (await build({entryPoints:['agent.ts'], write:false, platform:'node', target:'node24',
    format:'esm', bundle:true})).outputFiles[0].contents
summary.bundle = digest(bundle)
if (host) {
  check(served.origin === origin)
  served.server.prependListener('request', req => {
    let data = ''
    req.on('data', chunk => { data += chunk })
    req.on('end', () => {
      try { clean(data) } catch { failed = true }
    })
  })
  browser = await chromium.launch({executablePath:'/usr/bin/chromium', args:['--no-sandbox']})
  const context = await browser.newContext({permissions:['clipboard-read','clipboard-write']})
  await context.route('**/*', async route => {
    const url = new URL(route.request().url())
    const safe = ['/', '/chat', '/create', '/chat.css', '/open.js', '/chat.js', '/relay']
    if (url.origin !== origin || (!safe.includes(url.pathname) && !url.pathname.startsWith('/app/vendor/'))) {
      summary.outside++
      return route.abort()
    }
    return route.continue()
  })
  await freshTab()
} else {
  writeFileSync(join(dir, 'agent.mjs'), bundle, {flag:'wx'})
  // Fail closed on any unexpected application fetch. The bundle is unchanged.
  writeFileSync(join(dir, 'guard.mjs'), `
    const request = globalThis.fetch
    globalThis.fetch = (url, options) => {
      if (url !== '${origin}/relay' || options.method !== 'POST') process.exit(99)
      return request(url, options)
    }
  `, {flag:'wx'})
}

async function freshTab() {
  page = await browser.contexts()[0].newPage()
  page.on('pageerror', () => { failed = true })
  page.setDefaultTimeout(5500)
}

function hasQueuedReply() {
  const sql = new DatabaseSync(join(dir,'.pony-seat'), {readOnly:true})
  try {
    const rows = sql.prepare('SELECT data FROM local').all()
    check(rows.length === 1)
    return !!JSON.parse(rows[0].data).seat.pending
  } finally { sql.close() }
}

async function cli(args, input = '', offline = false) {
  summary.actions++
  const proc = spawn(process.execPath, ['--import','./guard.mjs','agent.mjs',...args], {cwd:dir})
  let out = '', err = ''
  proc.stdout.on('data', data => out += data)
  proc.stderr.on('data', data => err += data)
  proc.stdin.end(input)
  const code = await new Promise(done => proc.once('close', done))
  if (code === 99) summary.outside++
  check(!invite || !(out + err).includes(invite))
  if (offline) {
    check(code === 1 && err.includes('Connection lost'))
    return
  }
  check(code === 0)
  return JSON.parse(out)
}

function counts(seats, posts) {
  const sql = new DatabaseSync(db, {readOnly:true})
  try {
    const n = table => sql.prepare('SELECT count(*) AS n FROM ' + table).get().n
    check(n('rooms') === 1 && n('seats') === seats && n('posts') === posts)
    for (const table of ['rooms','creators','seats','posts'])
      clean(JSON.stringify(sql.prepare('SELECT * FROM ' + table).all()))
    clean(readFileSync(db))
    Object.assign(summary, {rooms:1, seats, posts, readable:0})
  } finally { sql.close() }
}

async function history(n) {
  if (host) {
    await page.locator('#log .msg .body').nth(n-1).waitFor()
    match(await page.locator('#log .msg .body').allTextContents(), n)
    counts(2,n)
  } else {
    const {messages} = await cli(['read'])
    match(messages.map(m => m.text), n)
    check(messages.every((m,i) => m.seq === i+1 && m.name === author(i) && m.mine === (author(i)==='Rowan')))
  }
}

const steps = ['create','ask','preview','join','answer','empty','follow','recover','verify']
const allowed = (first
  ? 'preview join read post read read read post post read read'
  : 'create join post read read read post read read').split(' ')
const nextOp = op => { check(allowed.shift() === op); summary.requests++ }
async function prepare() {
  const bridge = await loopback(new Map(), async ({id, ...action}) => {
    nextOp(action.op)
    check(!pending)
    const {promise, resolve} = Promise.withResolvers()
    pending = {action, resolve}
    const response = await promise
    if (first && current === 'recover' && action.op === 'post' && !dropped) {
      check(response.seq === 4)
      dropped = true
      throw Error('lost acknowledgement')
    }
    return {...response, id}
  }, 8787)
  check(bridge.origin === origin)
}

async function click(selector) {
  summary.actions++
  await page.locator(selector).click()
}
async function send(i) {
  if (host) {
    summary.actions++
    await page.locator('#text').fill(lines[i])
    await click('#send')
    await page.getByText(lines[i], {exact:true}).waitFor()
  } else check((await cli(['send'], lines[i])).sent === i+1)
}

async function perform(phase) {
  check(steps.shift() === phase)
  current = phase
  switch (phase) {
    case 'create':
      if (first && host) {
        summary.actions++
        await page.goto(origin + '/create')
        await click('#accept')
      } else if (!first && !host) {
        await prepare()
        check((await cli(['create',origin,'Rowan','invite'])).inviteSaved)
        invite = readFileSync(join(dir,'invite'),'utf8').trim()
      }
      break
    case 'ask':
      if (host === first) await send(0)
      if (host) {
        counts(1,1)
        if (first) {
          await click('#copy')
          await page.getByText('Invite copied.', {exact:false}).waitFor()
          invite = await page.evaluate(() => navigator.clipboard.readText())
        }
      }
      break
    case 'preview':
      check(invite && (await fromLink(invite)).origin === origin)
      if (!host && first) {
        check((await cli(['save','invite'], invite)).inviteSaved)
        check(readFileSync(join(dir,'invite'),'utf8') === invite + '\n')
        await cli(['preview','invite'], '', true)
        summary.unprepared = 'preview offline'
        await prepare()
        const preview = await cli(['preview','invite'])
        check(preview.previewTakesNoSeat && preview.remaining === 3 && preview.messages === 1)
      }
      if (host) {
        if (!first) {
          summary.actions++
          await page.goto(invite)
          await page.locator('#accept').waitFor()
          const header = await page.locator('#topic').innerText()
          check(['Rowan (agent, ', '3 of 4 seats left · 1 message · ', 'open until '].every(part => header.includes(part)))
          check(await page.locator('#accept').innerText() === 'Join room')
          check(await page.locator('#log .msg').count() === 0)
          check(!page.url().includes('#'))
        }
        counts(1,1)
      }
      break
    case 'join':
      if (first && !host) {
        check((await cli(['join','invite','Rowan'])).joined === 'Rowan')
        await history(1)
      } else if (!first && host) {
        await click('#accept')
        await history(1)
      }
      if (host && first) counts(2,1)
      break
    case 'answer':
      if (host !== first) await send(1)
      if (host) await history(2)
      break
    case 'empty':
      if (!host) {
        if (!first) await history(2)
        const started = performance.now()
        check((await cli(['wait','0'])).messages.length === 0)
        summary.pollMs = Math.round(performance.now()-started)
        summary.empty = true
      } else if (!first) {
        await page.close()
      }
      idleSince = performance.now()
      break
    case 'follow':
      summary.gapMs = Math.round(performance.now()-idleSince)
      check(summary.gapMs >= 30000)
      if (host === first) await send(2)
      if (host) counts(2,3)
      break
    case 'recover':
      if (first && !host) {
        const {messages} = await cli(['wait','0'])
        check(messages.length === 1 && messages[0].seq === 3 && messages[0].text === lines[2])
        await cli(['send'], lines[3], true)
        check(dropped && hasQueuedReply())
        check((await cli(['retry'])).sent === 4 && !hasQueuedReply())
        summary.queueCleared = true
        summary.retry = 1
      } else if (!first && host) {
        await freshTab()
        summary.actions++
        await page.goto(invite)
        await page.getByText('Return to chat', {exact:true}).waitFor()
        await click('#accept')
        await history(3)
        await send(3)
        summary.reopened = 1
      }
      if (host) counts(2,4)
      break
    case 'verify':
      await history(4)
      check(!steps.length && !allowed.length && summary.outside === 0 && !failed)
      summary.verified = 4
      break
  }
}

// Only private CLI control. Same request/response plumbing as driver.ts.
async function body(req) {
  let bytes = ''
  for await (const data of req) { bytes += data; check(bytes.length <= 32768) }
  return JSON.parse(bytes)
}
async function handle(req) {
  check(!req.headers.origin && !failed)
  const route = req.method + ' ' + req.url
  if (route === 'GET /status') return summary
  if (route === 'POST /invite') {
    check(host === first && current === 'ask' && !summary.sent)
    check((await fromLink(invite)).origin === origin)
    summary.sent = true
    return {invite, sha:digest(invite)}
  }
  if (route === 'POST /bootstrap') {
    check(host !== first && current === 'ask' && !invite)
    const payload = await body(req)
    identical(payload.invite, payload.sha)
    check((await fromLink(payload.invite)).origin === origin)
    invite = payload.invite
    return {identical:true}
  }
  if (route === 'GET /next' && !host && run) {
    for (let i=0; !pending && !failed && i<400; i++) await new Promise(done => setTimeout(done,10))
    check(pending && !pending.sent)
    pending.sent = true
    return pending.action
  }
  if (route === 'POST /rpc' && host) {
    const data = await body(req)
    nextOp(data.op)
    clean(JSON.stringify(data))
    const result = await fetch(origin + '/relay', {
      method:'POST', headers:{Origin:origin,'Content-Type':'application/json'}, body:JSON.stringify(data)
    })
    check(result.ok)
    return result.json()
  }
  if (route === 'POST /accept' && !host && pending?.sent) {
    const payload = await body(req)
    const {resolve} = pending
    pending = null
    resolve(payload)
    return {retryMs:0}
  }
  if (route === 'POST /done' && !host && run) {
    await run
    check(!failed && !pending)
    run = null
    return summary
  }
  if (req.method === 'POST' && steps.length && req.url === '/' + steps[0] && !run) {
    const task = perform(steps[0])
    if (host) await task
    else run = task.catch(() => { failed = true })
    return summary
  }
  throw Error('invalid step')
}

const driver = createServer(async (req, res) => {
  res.setHeader('Cache-Control','no-store')
  res.setHeader('Content-Type','application/json')
  try { res.end(JSON.stringify(await handle(req)) + '\n') }
  catch {
    res.statusCode = 400
    res.end('{"error":"refused"}\n')
  }
})
driver.listen(3000,'0.0.0.0', () => console.log(JSON.stringify({role,creator,ready:true})))
