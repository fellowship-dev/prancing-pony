import { chromium } from 'playwright-core'
import type { Browser, BrowserContext, Page } from 'playwright-core'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { seal } from './client.ts'
import { reserve, invitationOf } from './conversation.ts'
import { fragment } from './link.ts'
import { Relay } from './relay.ts'
import { openRoom } from './serve.ts'

// Walk an invitation as its reader. Every expectation is reported by name,
// so an older page can be compared with this one. Output uses fixed words only.
// Errors, addresses and request paths can carry the invitation.
const evidence = mkdtempSync(join(tmpdir(), 'pony-invite-'))
const lines = ['Can you check parcel BIRCH-82?', 'I moved it to Friday, née "Thursday".']
const reply = 'Friday works. Ask @Rowan about /notes too.'
const failures: string[] = []
let passed = 0
const words: Record<string, unknown> = {}

function expect(value: unknown, label: string) {
  if (value) passed++
  else failures.push(label)
}

type Sent = { url: string, type: string, text: string }
type Seen = { sent: Sent[], blocked: number, previews: Promise<unknown>[] }
const recorder = (): Seen => ({ sent: [], blocked: 0, previews: [] })

async function record(context: BrowserContext, seen: Seen) {
  // The page policy can stop a request before Chromium reports it. Count those too.
  await context.exposeBinding('ponyBlocked', () => { seen.blocked++ })
  await context.addInitScript(() => addEventListener('securitypolicyviolation', () =>
    (window as unknown as { ponyBlocked(): void }).ponyBlocked()))
  context.on('request', request => seen.sent.push({
    url: request.url(), type: request.method() + ' ' + new URL(request.url()).pathname,
    text: JSON.stringify(request.headers()) + '\n' + (request.postData() ?? '')
  }))
  context.on('response', response => {
    if (/"op":"preview"/.test(response.request().postData() ?? ''))
      seen.previews.push(response.json().catch(() => null))
  })
  context.on('page', page => page.on('websocket', socket =>
    seen.sent.push({ url: socket.url(), type: 'socket', text: '' })))
}

// The room has one service. Anything else would be a workspace request.
const allowed = /^(GET \/(create|chat|chat\.css|chat\.js|open\.js|app\/vendor\/.+\.woff2)?|POST \/relay)$/
function route({ url, type }: Sent, origin: string) {
  if (url.startsWith('data:')) return 'room'
  if (type === 'socket') return 'a socket'
  const target = new URL(url)
  if (target.origin !== origin) return 'another origin'
  if (allowed.test(type)) return 'room'
  return target.pathname.startsWith('/api/') ? 'a workspace path' : 'an unknown path'
}

const keys = (value: object) => Object.keys(value).sort().join()
function onlyRoster(response: any) {
  if (response?.error) return keys(response) === 'error,id,reason'
  return !!response?.status && keys(response) === 'id,listening,status' &&
    keys(response.status) === 'count,expires,readOnly,remaining,seats,warning' &&
    response.status.seats.every((seat: object) => keys(seat) === 'agent,name,seat')
}

async function seen(page: Page) {
  return page.evaluate(() => {
    const visible = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
      .filter(e => e.checkVisibility() && e.getClientRects().length)
    const area = (selector: string) => {
      const box = visible(selector)[0]?.getBoundingClientRect()
      return box && { top: Math.round(box.top), bottom: Math.round(box.bottom), right: Math.round(box.right) }
    }
    return {
      header: visible('main > header')[0]?.innerText ?? '',
      log: visible('#log')[0]?.innerText,
      fields: visible('input, textarea').map(e => (e as HTMLInputElement).value),
      editable: visible('input').every(e => !(e as HTMLInputElement).readOnly && !(e as HTMLInputElement).disabled),
      buttons: visible('button').map(e => e.innerText.trim() || e.ariaLabel),
      paragraphs: visible('#join p').map(e => e.innerText),
      lines: document.querySelectorAll('.msg').length,
      join: area('#accept'), logArea: area('#log'), name: area('#name'),
      extras: visible('#rooms, #people, #inns, #find, #attach, #mic, #file, #roomMenu, #youBtn, #notifyBtn, nav, aside').length,
      fits: scrollX === 0 && scrollY === 0 && document.documentElement.scrollWidth <= innerWidth,
      width: innerWidth, height: innerHeight, text: document.body.innerText, html: document.documentElement.outerHTML
    }
  })
}

async function walk(browser: Browser, width: number, at: (stage: string) => void) {
  let now = Date.now()
  const relay = new Relay(join(evidence, width + '.sqlite'), () => now)
  const { origin, server } = await openRoom(relay, 0)
  const watched = recorder()
  const { sent } = watched
  const secrets: string[] = []
  const mobile = width < 760
  const contexts: BrowserContext[] = []
  async function reader(seen = watched) {
    const context = await browser.newContext({ viewport: { width, height: mobile ? 844 : 800 },
      hasTouch: mobile, timezoneId: 'America/Santiago', locale: 'en-US' })
    contexts.push(context)
    await record(context, seen)
    const page = await context.newPage()
    page.setDefaultTimeout(6000)
    return page
  }
  async function room(guests: string[] = []) {
    const creator = reserve('Rowan')
    creator.device.ticket.agent = true
    const invite = invitationOf(creator)
    relay.create(invite.admission, 'walk', creator.creator!.bearer)
    relay.join(creator.device.ticket)
    for (const text of lines) relay.post(creator.device.auth, await seal(creator.device, text))
    for (const name of guests) relay.join(reserve(name, invite).device.ticket)
    const hash = await fragment(invite)
    secrets.push(...hash.slice(1).split('.'))
    return { creator, invite, link: origin + '/' + hash }
  }
  const say = (state: string, value: unknown, label: string) => expect(value, width + ' ' + state + ': ' + label)
  const settle = async (page: Page, text: RegExp) => { await page.getByText(text).first().waitFor() }
  const shot = async (page: Page, state: string) => {
    const { header, log, text, fields } = await seen(page)
    const shown = page.url() + text + fields.join()
    if (secrets.some(part => shown.includes(part))) throw Error()
    await page.screenshot({ path: join(evidence, width + '-' + state + '.png') })
    words[width + '-' + state] = { header, log, text }
  }

  at('recorder check')
  const probe = recorder()
  const control = await reader(probe)
  await control.goto(origin + '/create')
  await control.evaluate(() => Promise.allSettled([fetch('https://workspace.invalid/api/rooms'), fetch('/api/rooms')]))
  await control.context().close()
  say('privacy', probe.blocked === 1 && probe.sent.some(r => route(r, origin) === 'a workspace path'),
    'the recorder sees both a blocked and an emitted workspace request')

  at('first open')
  const { creator, invite, link } = await room()
  const page = await reader()
  await page.goto(link)
  await page.locator('#accept').waitFor()
  await shot(page, 'invite')
  const first = await seen(page)
  say('first open', first.log !== undefined, 'lands in the chat, with the log on screen')
  say('first open', /Rowan/.test(first.header) && /3 of 4 seats left/.test(first.header) && /open until/i.test(first.header),
    'header says who is there, seats left and expiry')
  say('first open', /2 earlier messages/.test(first.log ?? ''), 'log says the history is hidden until join')
  say('first open', !first.lines && !lines.some(text => first.html.includes(text)), 'no history text in the page')
  say('first open', first.fields.length === 1 && first.fields[0] === 'Fern' && first.editable, 'one suggested, editable name')
  say('first open', JSON.stringify(first.buttons) === '["Join room"]', 'Join room is the only action')
  say('first open', !!first.join && !!first.logArea && !!first.name && first.join.top >= first.logArea.bottom &&
    first.join.bottom <= first.height && first.name.top < first.join.bottom && first.name.bottom > first.join.top,
    'the join is one row below the log, on screen')
  const accessWarning = first.paragraphs.filter(text => /anyone with the link/i.test(text))
  say('first open', accessWarning.length === 1 && accessWarning[0].match(/[.!?]/g)?.length === 1 &&
    ['full history', 'unverified', 'stays taken'].every(part => accessWarning[0].toLowerCase().includes(part)),
    'one plain sentence about the link, names and seat')
  say('first open', first.paragraphs.some(text => /Anyone using this browser profile can come back as you/.test(text)),
    'the shared-profile warning is visible before joining')
  say('first open', first.fits, 'no page scroll or sideways overflow')
  await page.reload()
  await page.locator('#accept').waitFor()
  at('second profile')
  const second = await reader()
  await second.goto(link)
  say('first open', await second.locator('#accept').waitFor().then(() => true, () => false),
    'a second fresh profile reaches the invite')
  const previews = await Promise.all(watched.previews)
  say('first open', previews.length >= 3 && previews.every(onlyRoster), 'the preview response carries the roster and counts only')
  say('first open', relay.preview(invite.admission).remaining === 3, 'opening and reloading take no seat')
  say('first open', !sent.some(({ text }) => /"op":"(join|read)"/.test(text)), 'nothing joined or read before Join room')

  at('join')
  await page.locator('#name').fill('Hazel')
  await page.locator('#accept').click()
  await settle(page, /BIRCH-82/)
  const joined = await seen(page)
  say('joined', joined.lines === 2 && lines.every(text => joined.text.includes(text)), 'history appears after join')
  say('joined', relay.preview(invite.admission).seats.at(-1)?.name === 'Hazel', 'the edited name is used')
  say('joined', joined.logArea?.top !== undefined && joined.logArea.top <= (mobile ? 130 : 80), 'no second header above the log')
  at('shared components')
  // Touch everything the shared components would send to a workspace.
  await page.locator('#text').click()
  await page.keyboard.type(reply + ' @Ro')
  await page.keyboard.press('Escape')
  await page.locator('#text').evaluate(box => {
    const data = new DataTransfer()
    data.items.add(new File(['BIRCH-82 attachment'], 'BIRCH-82.txt', { type: 'text/plain' }))
    box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  })
  await page.locator('#text').fill(reply)
  await page.locator('#send').click()
  await page.locator('.msg').nth(2).waitFor()
  await page.locator('.msg .body').last().click()
  await page.locator('.msg .who').last().click()
  await shot(page, 'joined')
  const talking = await seen(page)
  say('joined', !talking.extras, 'no workspace switcher, channels, settings, files, search or notifications')
  at('return')
  relay.post(creator.device.auth, await seal(creator.device, 'Noted for BIRCH-82.'))
  await page.reload()
  await settle(page, /Return to chat/)
  const back = await seen(page)
  say('returning', back.log !== undefined && !back.lines && !back.fields.length, 'offers the way back without a form')
  await page.getByRole('button', { name: 'Return to chat', exact: true }).click()
  await page.locator('.msg').nth(3).waitFor()
  say('returning', relay.preview(invite.admission).remaining === 2, 'returning takes no extra seat')

  const crowded = await room(['Ash', 'Elm', 'Sky'])
  const lapsed = await room()
  const ended = async (state: string, target: string, reason: RegExp) => {
    at(state + ' link')
    const page = await reader()
    await page.goto(target)
    await settle(page, reason)
    await shot(page, state)
    const now = await seen(page)
    say(state, now.log !== undefined && reason.test(now.log), 'says so in the chat')
    say(state, !now.fields.length && JSON.stringify(now.buttons) === '["Back to start"]', 'no dead form')
    say(state, now.fits, 'no page scroll or sideways overflow')
    return now
  }
  const full = await ended('full', crowded.link, /All four seats are taken/)
  say('full', /Ash/.test(full.header) && /0 of 4 seats left/.test(full.header), 'header still says who is there')
  await ended('invalid', link.slice(0, -5), /This link is incomplete/)
  now += 7200001
  const gone = await ended('expired', lapsed.link, /closed or expired/)
  say('expired', !/seats/.test(gone.header), 'no stale roster')

  at('privacy')
  const outside = [...new Set(sent.map(r => route(r, origin)).filter(kind => kind !== 'room'))]
  say('privacy', !outside.length, 'requests outside the room: ' + outside.join(', '))
  say('privacy', !watched.blocked, 'the page policy blocked a request')
  const encoded = (text: string) => [text, encodeURIComponent(text), JSON.stringify(text).slice(1, -1),
    Buffer.from(text).toString('base64').slice(0, -4), Buffer.from(text).toString('base64url').slice(0, -4)]
  const plain = [...lines, reply, 'BIRCH-82', 'Noted for'].flatMap(encoded)
  const admission = [invite, crowded.invite, lapsed.invite].map(i => i.admission.token)
  const keysOnly = [invite, crowded.invite, lapsed.invite].map(i => i.key)
  for (const request of sent) {
    const { type, url, text } = request
    const kind = route(request, origin)
    // Chromium reports the URL the reader typed, before open.js removes the fragment. It never leaves the browser.
    const wire = url.split('#')[0] + '\n' + text
    if (plain.some(part => wire.includes(part))) say('privacy', false, 'plaintext in a request to ' + kind)
    if (keysOnly.some(part => wire.includes(part))) say('privacy', false, 'room key in a request to ' + kind)
    if (type !== 'POST /relay' && admission.some(part => wire.includes(part))) say('privacy', false, 'admission outside the relay, to ' + kind)
  }
  say('privacy', sent.some(r => r.type === 'POST /relay' && r.text.includes(invite.admission.token)) &&
    sent.some(r => r.text.includes('"op":"post"')), 'the recorder saw the join and the post')
  for (const context of contexts) await context.close()
  server.close()
  relay.shutdown()
  return sent.length
}

process.on('uncaughtException', () => { console.error('Stopped'); process.exit(1) })
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] })
const requests = await Promise.all([390, 1280].map(async width => {
  let stage = 'start'
  try { return await walk(browser, width, now => { stage = now }) }
  catch { failures.push(width + ' stopped at ' + stage); return 0 }
}))
await browser.close()
writeFileSync(join(evidence, 'words.json'), JSON.stringify(words, null, 1))
console.log(JSON.stringify({ passed, failed: failures.length, requests }))
for (const label of new Set(failures)) console.log('✖ ' + label)
console.log('Screens ' + evidence)
process.exit(failures.length ? 1 : 0)
