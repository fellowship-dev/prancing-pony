import { chromium } from 'playwright-core'
import type { Browser, BrowserContext, Page } from 'playwright-core'
import { spawn } from 'node:child_process'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Conversation, errors, fromLink, reserve } from './conversation.ts'
import { Relay } from './relay.ts'
import { openRoom } from './serve.ts'

// Walk what happens after the first visit: coming back, names, who is still
// there and a refused copy. Each stage reports by name and the next still runs,
// so an older page can be compared. Name a stage to walk it alone. Output uses
// fixed words only.
const evidence = mkdtempSync(join(tmpdir(), 'pony-return-'))
const failures: string[] = []
let passed = 0
let offset = 0
const relay = new Relay(join(evidence, 'relay.sqlite'), () => Date.now() + offset)
const { origin, server } = await openRoom(relay, 0)
let browser: Browser

function expect(value: unknown, label: string) {
  if (value) passed++
  else failures.push(label)
}
async function reader() {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true,
    timezoneId: 'America/Santiago', locale: 'en-US' })
  context.setDefaultTimeout(4000)
  // Keep the copied invite in the page, or refuse the copy.
  await context.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: {
    writeText: async (text: string) => {
      if (localStorage.getItem('refuse')) throw Error('denied')
      Object.assign(window, { copied: text })
    }
  } }))
  return context
}
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const shows = (page: Page, text: string | RegExp) =>
  page.getByText(text).first().waitFor().then(() => true, () => false)
const header = (page: Page) => page.locator('#topic').innerText()
const shot = async (page: Page, name: string) => {
  // The invite itself never goes into a picture.
  await page.screenshot({ path: join(evidence, name + '.png'), mask: [page.locator('#fallback')] })
}
async function enter(page: Page, name?: string) {
  await page.locator('#accept').waitFor()
  if (name !== undefined) await page.locator('#name').fill(name)
  await page.locator('#accept').click()
}
async function create(context: BrowserContext, name?: string) {
  const page = await context.newPage()
  await page.goto(origin + '/create')
  await enter(page, name)
  await page.locator('#text').waitFor()
  await button(page, 'Copy invite').click()
  const link = await page.waitForFunction(() =>
    (window as Window & { copied?: string }).copied ?? document.querySelector<HTMLInputElement>('#fallback')?.value)
  return { page, link: await link.jsonValue() as string }
}
async function send(page: Page, text: string) {
  await page.locator('#text').fill(text)
  await page.locator('#send').click()
  await page.locator('.msg .body', { hasText: text }).waitFor()
}
const people = async (link: string) => relay.preview((await fromLink(link)).invite.admission).seats

const stages: Record<string, () => Promise<void>> = {
  async 'the way back'() {
    const device = await reader()
    const { page, link } = await create(device, 'Ana')
    await send(page, 'The parcel is BIRCH-82.')
    await page.close()
    await new Conversation(origin).join(reserve('Rowan', (await fromLink(link)).invite, true))
    for (const path of ['/', '/create', '/chat']) {
      const later = await device.newPage()
      let asked = 0
      later.on('request', request => { if (request.method() === 'POST') asked++ })
      await later.goto(origin + path)
      expect(await shows(later, /seat as Ana, saved \w{3} \d\d:\d\d/), path + ' says whose seat this device holds and since when')
      await later.waitForTimeout(500)
      expect(!asked && !/Rowan|\d message|seats left/.test(await later.locator('body').innerText()),
        path + ' asks the relay nothing and shows no room details before the choice')
      expect(await shows(later, /Anyone using this browser profile can come back as you/), path + ' warns about a shared computer')
      if (path === '/chat') await shot(later, '1-return')
      expect(!await later.locator('.msg').count(), path + ' shows no message before the return')
      await button(later, 'Return to chat').click().catch(() => {})
      expect(await shows(later, 'The parcel is BIRCH-82.'), path + ' gets back to the conversation')
      if (path === '/chat') await shot(later, '1-returned')
      expect((await people(link)).length === 2, path + ' takes no second seat')
      await later.close()
    }
    const second = await create(device, 'Bea')
    await second.page.close()
    const both = await device.newPage()
    await both.goto(origin + '/chat')
    expect(await shows(both, /seat as Ana/) && await shows(both, /seat as Bea/), 'two saved rooms are told apart')
    expect(await both.locator('.pony-button[data-kind=primary]').count() === 1, 'one action stands out')
    offset += 7200001
    await both.close()
    const ended = await device.newPage()
    await ended.goto(origin + '/create')
    await button(ended, 'Return to chat').first().click()
    expect(await shows(ended, /closed or expired/), 'an ended room says so after the choice')
    await ended.goto(origin + '/create')
    await ended.locator('#accept').waitFor()
    expect(await button(ended, 'Return to chat').count() === 1, 'an ended room is not offered twice')
    await ended.clock.setFixedTime(Date.now() + 86400001)
    await ended.goto(origin + '/chat')
    expect(await shows(ended, /no open room to return to/), 'nothing is offered after a day')
    const stranger = await (await reader()).newPage()
    await stranger.goto(origin + '/chat')
    expect(await shows(stranger, /Open the invite again/), 'a device without a seat is told the invite is needed')
    await shot(stranger, '1-no-seat')
    await stranger.goto(origin + '/create')
    expect(await shows(stranger, /open its invite/) && await button(stranger, 'Create room').isVisible(),
      'the start page says how to join')
  },
  async 'an unconfirmed join'() {
    const { link } = await create(await reader(), 'Ana')
    const device = await reader()
    const page = await device.newPage()
    await page.route('**/relay', route => route.request().postDataJSON().op === 'join' ? route.abort() : route.continue())
    await page.goto(link)
    await enter(page, 'Bea')
    await shows(page, 'Connection lost')
    await page.close()
    const later = await device.newPage()
    await later.goto(origin + '/create')
    await later.locator('#accept').waitFor()
    expect(await shows(later, /Joining as Bea.* was never confirmed/) && !await later.getByText(/seat as Bea/).count() &&
      !await button(later, 'Return to chat').count(), 'is not offered as a seat')
    expect((await people(link)).length === 1, 'takes no seat by looking')
    await shot(later, '2-unconfirmed')
    const again = await device.newPage()
    await again.goto(link)
    await again.locator('#accept').waitFor()
    expect(await button(again, 'Try again').count() && !await button(again, 'Return to chat').count(),
      'is not called a return from the invite either')
    await again.close()
    await button(later, 'Try again').click().catch(() => {})
    await later.locator('#text').waitFor().catch(() => {})
    expect((await people(link)).map(s => s.name).join() === 'Ana,Bea', 'joins once when tried again')
  },
  async 'a shared computer'() {
    const device = await reader()
    const { page, link } = await create(device, 'Ana')
    await send(page, 'The parcel is BIRCH-82.')
    const later = await device.newPage()
    await later.goto(origin + '/create')
    await later.locator('#accept').waitFor()
    await shot(later, '3-shared')
    later.once('dialog', dialog => dialog.dismiss())
    await button(later, 'Forget this room on this device').click().catch(() => {})
    expect(await button(later, 'Return to chat').count() === 1, 'asks before it forgets')
    later.once('dialog', dialog => dialog.accept())
    await button(later, 'Forget this room on this device').click().catch(() => {})
    expect(await shows(later, 'Forgotten on this device.'), 'says the room is forgotten')
    // The first tab still had the room open. It must not save the seat again.
    await page.waitForURL(origin + '/create').catch(() => {})
    await page.waitForTimeout(300)
    const { invite } = await fromLink(link)
    const kept = await later.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]))
    const open = await page.evaluate(() => JSON.stringify(Object.entries(sessionStorage)))
    expect([invite.key, invite.admission.token, invite.admission.room].every(part => !(kept + open).includes(part)),
      'the seat, key and room are gone from the device')
    expect((await people(link)).length === 1, 'the seat stays taken in the room')
    await later.goto(origin + '/chat')
    expect(await shows(later, /no open room to return to/), 'nothing leads back')
  },
  async 'two lists'() {
    // The other tab keeps its list as it was, as a sleeping or slow tab would.
    const deaf = () => addEventListener('storage', e => e.stopImmediatePropagation(), true)
    const forgetIn = async (page: Page) => {
      page.once('dialog', dialog => dialog.accept())
      await button(page, 'Forget this room on this device').click()
      await shows(page, 'Forgotten on this device.')
    }
    for (const [kind, label] of [['told', 'Return to chat'], ['stale', 'Return to chat'], ['stale', 'Try again'], ['reloaded', '']]) {
      const say = (value: unknown, what: string) => expect(value, kind + ' tab, ' + (label || 'chat') + ': ' + what)
      const device = await reader()
      const { page, link } = await create(await reader(), 'Host')
      await send(page, 'The parcel is BIRCH-82.')
      const guest = await device.newPage()
      if (label === 'Try again') await guest.route('**/relay', route =>
        route.request().postDataJSON().op === 'join' ? route.abort() : route.continue())
      await guest.goto(link)
      await enter(guest, 'Bea')
      await shows(guest, label === 'Try again' ? 'Connection lost' : 'The parcel is BIRCH-82.')
      if (kind === 'reloaded') await guest.route('**/chat.js', route => route.abort())
      if (kind === 'reloaded') await guest.reload() // A tab the browser put to sleep.
      else await guest.close()
      const [first, second] = [await device.newPage(), await device.newPage()]
      if (kind === 'stale') await second.addInitScript(deaf)
      for (const tab of [first, second]) {
        await tab.goto(origin + '/create')
        await button(tab, label || 'Return to chat').waitFor()
      }
      const seats = (await people(link)).length
      await forgetIn(first)
      let other = second
      if (kind === 'told') {
        await second.waitForTimeout(300)
        say(!await button(second, label).count(), 'the list drops it')
      } else if (kind === 'stale') await button(second, label).click()
      else {
        other = guest
        await guest.unroute('**/chat.js')
        await guest.reload()
      }
      if (kind !== 'told') say(await shows(other, 'no longer saved on this device'), 'says it is gone')
      const { invite } = await fromLink(link)
      const left = await other.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]))
      say([invite.key, invite.admission.token, invite.admission.room].every(part => !left.includes(part)), 'stores nothing again')
      say(!await other.locator('.msg').count() && (await people(link)).length === seats, 'opens nothing and takes no seat')
      if (kind === 'reloaded') {
        await guest.goto(link)
        say(await button(guest, 'Join room').waitFor().then(() => true, () => false), 'the invite itself still works')
      }
      await device.close()
    }
  },
  async names() {
    const { link } = await create(await reader(), 'José')
    const dir = mkdtempSync(join(evidence, 'agent-'))
    const cli = (args: string[], input = '') => new Promise<{ code: number | null, error: string }>(done => {
      const child = spawn(process.execPath, [resolve('agent.ts'), ...args], { cwd: dir, stdio: ['pipe', 'ignore', 'pipe'] })
      let error = ''
      child.stderr.on('data', data => { error += data })
      child.on('close', code => done({ code, error: error.trim() }))
      child.stdin.end(input)
    })
    await cli(['save', 'invite'], link)
    const guest = await (await reader()).newPage()
    await guest.goto(link)
    await guest.locator('#accept').waitFor()
    for (const [name, label] of [['', 'an empty name'], ['Zoë\u0007', 'a control character'],
      ['Zoë\u202e', 'a direction override'], ['\u0420\u043ewan', 'another alphabet'],
      ['E\u0323\u0301la', 'a separate accent mark'], ['Ａna', 'a styled letter'],
      ['\ufeffAna', 'an invisible character'], ['   ', 'only spaces'],
      ['é'.repeat(41), 'a pasted 41-letter name'], ['e\u0301'.repeat(41), 'a pasted 41-letter name with separate accents']]) {
      await enter(guest, name)
      expect(await shows(guest, /1 to 40 characters.*Latin, plain or with an accent in the same character.*other alphabets do not/) && (await people(link)).length === 1,
        label + ' is refused with the rule')
      const agent = await cli(['join', 'invite', name])
      const page = await guest.locator('#join').innerText()
      expect(agent.code === 1 && agent.error === errors.get('invalid name') && page.includes(agent.error),
        label + ' gets the same sentence from the agent')
    }
    await enter(guest, ' Zoe\u0308 ') // Decomposed, as some keyboards send it.
    await guest.locator('#text').waitFor()
    expect((await cli(['join', 'invite', ' Łukasz '])).code === 0, 'page and agent both drop spaces at the ends')
    expect((await people(link)).map(s => s.name).join() === 'José,Zoë,Łukasz', 'the roster keeps each name as written')
    await shows(guest, /Łukasz/)
    await shot(guest, '2-names')
  },
  async suggestions() {
    const { page, link } = await create(await reader())
    const guest = await (await reader()).newPage()
    await guest.goto(link)
    await guest.locator('#accept').waitFor()
    await shot(guest, '3-suggestion')
    await enter(guest)
    await guest.locator('#text').waitFor()
    const [a, b] = (await people(link)).map(s => s.name)
    expect(a !== b && !b.startsWith(a) && !a.startsWith(b), 'two accepted suggestions are different names')
    await page.close()
  },
  async 'who is there'() {
    const { page, link } = await create(await reader(), 'Ana')
    const { invite } = await fromLink(link)
    const agent = reserve('Rowan', invite, true)
    const client = new Conversation(origin)
    const answer = async (text: string) => {
      await client.queue(agent, text)
      await client.post(agent)
      delete agent.pending
      await shows(page, text)
    }
    await client.join(agent)
    await shows(page, /Rowan \(agent, paused/)
    expect(/Rowan \(agent, paused\)/.test(await header(page)), 'new agent is paused without a fabricated time')
    await answer('I am here.')
    expect(/Rowan \(agent, paused\)/.test(await header(page)), 'a post alone adds no connection time')
    expect(/2 hours after the last message/.test(await header(page)), 'says what the end time follows')
    await send(page, 'Are you there?')
    expect(await shows(page, 'Rowan will see this when it listens again, while the room is open.'), 'a paused agent is named after a send')
    await shot(page, '4-paused')
    await answer('Back now.')
    expect(!await page.getByText('will see this').count(), 'the note goes once the agent answers')
    const { status } = await client.read(agent)
    const stop = new AbortController()
    const wait = client.watch(agent, status, 20000, stop.signal).catch(() => {})
    await shows(page, /Rowan \(agent, listening/)
    await send(page, 'Good.')
    await wait
    expect(!await page.getByText('will see this').count(), 'no note when the agent was listening')
    stop.abort()
  },
  async 'refused copy'() {
    for (const event of ['message', 'join']) {
      const device = await reader()
      await device.addInitScript(() => localStorage.setItem('refuse', '1'))
      const { page, link } = await create(device, 'Ana')
      const invite = page.locator('#fallback')
      expect(await invite.isVisible(), 'the invite can be copied by hand')
      if (event === 'message') await shot(page, '5-refused')
      if (event === 'message') await send(page, 'Can you hear me?')
      else await new Conversation(origin).join(reserve('Rowan', (await fromLink(link)).invite, true))
      await shows(page, event === 'message' ? 'Can you hear me?' : /Rowan \(agent/)
      expect(!await invite.count(), 'the invite hides after the first ' + event)
      if (event === 'message') await shot(page, '5-hidden')
      await button(page, 'Show invite').click().catch(() => {})
      expect(await invite.count() && await invite.inputValue() === link, 'the invite can be shown again after a ' + event)
    }
  },
  async 'late refusal'() {
    for (const event of ['message', 'join']) {
      const context = await reader()
      const { page, link } = await create(context, 'Ana')
      await page.evaluate(() => Object.defineProperty(navigator.clipboard, 'writeText', {
        value: () => new Promise<void>((_, reject) => {
          Object.assign(window, { rejectCopy: () => reject(Error('denied')) })
        })
      }))
      await button(page, 'Copy invite').click()
      await page.waitForFunction(() => 'rejectCopy' in window)
      if (event === 'message') await send(page, 'A message arrived.')
      else {
        await new Conversation(origin).join(reserve('Rowan', (await fromLink(link)).invite, true))
        await shows(page, /Rowan/)
      }
      await page.evaluate(async () => {
        (window as Window & { rejectCopy?: () => void }).rejectCopy?.()
        await new Promise(requestAnimationFrame)
      })
      const hidden = button(page, 'Show invite')
      expect(await hidden.isVisible() && !await page.locator('#fallback').count(),
        'late refusal after a ' + event + ' keeps the invite hidden')
      if (event === 'message') await shot(page, 'gates-late-clipboard')
      if (await hidden.isVisible()) await hidden.click()
      expect(await page.locator('#fallback').isVisible(), 'Show invite reopens after a ' + event)
      await context.close()
    }
  },
  async 'second copy click'() {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
    context.setDefaultTimeout(15_000)
    await context.addInitScript(() => {
      const pending: { resolve: () => void, reject: (error: Error) => void }[] = []
      Object.defineProperty(window, 'ponyCopyPending', { value: pending })
      Object.defineProperty(navigator, 'clipboard', { value: {
        writeText: () => new Promise<void>((resolve, reject) => pending.push({ resolve, reject }))
      } })
    })
    const page = await context.newPage()
    await page.goto(origin + '/create')
    await enter(page, 'Ana')
    await page.locator('#text').waitFor()
    await page.locator('#copy').click()
    await page.locator('#copy').click()
    const complete = (index: number, accepted: boolean) => page.evaluate(({ index, accepted }) => {
      const pending = (window as unknown as { ponyCopyPending: { resolve(): void, reject(error: Error): void }[] }).ponyCopyPending
      if (accepted) pending[index].resolve()
      else pending[index].reject(Error('synthetic clipboard refusal'))
    }, { index, accepted })
    await page.waitForFunction(() => (window as unknown as { ponyCopyPending: unknown[] }).ponyCopyPending.length === 2)
    await complete(0, true)
    expect(!await page.getByText('Invite copied.', { exact: false }).count(), 'the first write cannot complete the second click')
    await complete(1, false)
    await page.locator('#fallback').waitFor()
    expect(await page.locator('#fallback').isVisible(), 'the second click controls the visible result')
    await context.close()
  },
  async 'connection roster'() {
    const context = await reader()
    const { page, link } = await create(context, 'Ana')
    const client = new Conversation(origin)
    const rowan = reserve('Rowan', (await fromLink(link)).invite, true)
    await client.join(rowan)
    const { status } = await client.read(rowan)
    const stop = new AbortController()
    const waiting = client.watch(rowan, status, 20000, stop.signal).catch(() => {})
    await shows(page, /Rowan \(agent, listening/)
    expect(/Rowan \(agent, listening\)/.test(await header(page)), 'listening agent has no connection time')
    expect(/Ana \(you\)/.test(await header(page)), 'your seat has no connection time')
    expect(await page.locator('#topic').evaluate(node => node.scrollWidth <= node.clientWidth),
      'the roster fits its container')
    stop.abort()
    await waiting
    expect(await shows(page, /Rowan \(agent, paused, last connected/), 'paused agent retains its connection time')
    await shot(page, 'gates-roster')
    await context.close()
  },
  async 'here or gone'() {
    const context = await reader()
    const { page, link } = await create(context, 'Ana')
    const client = new Conversation(origin)
    const jose = reserve('José', (await fromLink(link)).invite)
    await client.join(jose)
    let { status } = await client.read(jose)
    const stop = new AbortController()
    const present = (async () => { while (!stop.signal.aborted) status = await client.watch(jose, status, 5000, stop.signal) })().catch(() => {})
    const sees = (reader: Page, text: RegExp, timeout: number) =>
      reader.getByText(text).first().waitFor({ timeout }).then(() => true, () => false)
    expect(await sees(page, /José \(here now\)/, 35_000), 'a person with the page open is here now')
    stop.abort()
    await present
    // Ana leaves first. José stays a little longer, then leaves too.
    await page.close()
    offset += 60_000
    await client.watch(jose, status, 1)
    offset += 10 * 60_000
    const later = await context.newPage()
    await later.goto(origin + '/create')
    await button(later, 'Return to chat').first().click()
    await later.locator('#text').waitFor()
    expect(!/José \(here now\)/.test(await header(later)), 'a person who left is not here on return')
    expect(await sees(later, /José \(last connected/, 35_000), 'a person who left has a last connection')
    expect(!/here now/.test(await header(later)), 'nobody is wrongly here')
    await shot(later, 'gone')
    await context.close()
  },
  async 'leaving a shared computer'() {
    const context = await reader()
    const { link } = await create(context, 'Ana')
    const device = await reader()
    const guest = await device.newPage()
    await guest.goto(link)
    await enter(guest, 'José')
    await guest.locator('#text').waitFor()
    await guest.getByText('On a shared computer?').click()
    await shot(guest, 'shared-computer')
    guest.once('dialog', d => void d.accept())
    await button(guest, 'Forget this room on this device').click()
    await guest.waitForURL('**/create')
    await guest.locator('#accept').waitFor()
    expect(!await button(guest, 'Return to chat').count(), 'the room is not offered after forgetting it in the chat')
    expect(await guest.evaluate(() => !Object.keys(localStorage).some(k => k.startsWith('one-time')) && !sessionStorage.getItem('one-time')),
      'nothing of the room stays on the device')
    await Promise.all([context.close(), device.close()])
  },
  async 'a held message stays in view'() {
    const context = await reader()
    const { page } = await create(context, 'Ana')
    let refuse = true
    await page.route('**/relay', async route => {
      if (refuse && JSON.parse(route.request().postData() ?? '{}').op === 'post')
        return route.fulfill({ status: 429, contentType: 'application/json',
          body: JSON.stringify({ error: 'wait', reason: 'rate limited', retryAfter: 3 }) })
      return route.continue()
    })
    await page.locator('#text').fill('The parcel is OAK-17.')
    await page.locator('#send').click()
    expect(await shows(page, /Not sent yet: “The parcel is OAK-17\.”/), 'a held message is shown as not sent')
    await shot(page, 'held')
    refuse = false
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some(b => b.textContent === 'Retry' && !b.disabled), null, { timeout: 8000 })
    await button(page, 'Retry').click()
    await page.locator('.msg .body', { hasText: 'OAK-17' }).waitFor()
    expect(!await page.getByText(/Not sent yet/).count(), 'the note goes once it is sent')
    await context.close()
  },
  async 'a late answer after forgetting'() {
    const context = await reader()
    const { page, link } = await create(context, 'Ana')
    const other = await context.newPage()
    let late = false, delivered = false, release = () => {}
    const forgotten = new Promise<void>(r => { release = r })
    await other.goto(origin + '/create')
    await button(other, 'Return to chat').click()
    await other.locator('#text').waitFor()
    await other.route('**/create', async route => { await new Promise(r => setTimeout(r, 3000)); await route.continue() })
    await other.route('**/relay', async route => {
      if (route.request().postDataJSON().op !== 'read') return route.continue()
      late = true
      const response = await route.fetch()
      await forgotten
      await route.fulfill({ response })
      delivered = true
    })
    const client = new Conversation(origin)
    const jose = reserve('José', (await fromLink(link)).invite)
    await client.join(jose)
    await client.queue(jose, 'Are you there?')
    await client.post(jose)
    for (let i = 0; i < 40 && !late; i++) await page.waitForTimeout(50)
    expect(late, 'the second tab is waiting for an answer')
    await page.getByText('On a shared computer?').click()
    page.once('dialog', d => void d.accept())
    await button(page, 'Forget this room on this device').click()
    await page.waitForURL('**/create')
    await page.waitForTimeout(300)
    release()
    await page.waitForTimeout(1000)
    expect(delivered, 'the late answer reached the second tab')
    expect(await page.evaluate(() => !Object.keys(localStorage).some(k => k.startsWith('one-time'))),
      'nothing is saved again while the second tab is leaving')
    await other.waitForURL('**/create', { timeout: 8000 })
    await page.waitForTimeout(500)
    expect(await page.evaluate(() => !Object.keys(localStorage).some(k => k.startsWith('one-time'))),
      'an answer that arrives late does not bring the room back')
    await context.close()
  },
  async 'a sent message is not called unsent'() {
    const context = await reader()
    const { page } = await create(context, 'Ana')
    let cut = ''
    await page.route('**/relay', async route => {
      const { op } = route.request().postDataJSON()
      if (cut === 'busy' && op === 'post') return route.fulfill({ status: 429, contentType: 'application/json',
        body: JSON.stringify({ error: 'wait', reason: 'rate limited', retryAfter: 1 }) })
      if (op !== cut && !(cut === 'busy' && op === 'read')) return route.continue()
      if (op === 'post') await route.fetch()
      return route.abort()
    })
    cut = 'read'
    await page.locator('#text').fill('The parcel is FIR-20.')
    await page.locator('#send').click()
    expect(await shows(page, /Connection lost/), 'a lost connection is named')
    expect(!await page.getByText(/Not sent yet|not confirmed/).count(), 'an acknowledged message is not called unsent')
    cut = ''
    await button(page, 'Retry').click()
    await page.locator('.msg .body', { hasText: 'FIR-20' }).waitFor()
    cut = 'post'
    await page.locator('#text').fill('The parcel is YEW-31.')
    await page.locator('#send').click()
    expect(await shows(page, /Delivery not confirmed: “The parcel is YEW-31\.”/), 'a lost reply is called not confirmed')
    cut = 'busy'
    await button(page, 'Retry').click()
    expect(await shows(page, /Connection lost/) && !await page.getByText(/Not sent yet/).count(),
      'a refused retry does not make an unconfirmed message unsent')
    cut = ''
    await button(page, 'Retry').click()
    await page.locator('.msg .body', { hasText: 'YEW-31' }).waitFor()
    expect(await page.locator('.msg .body', { hasText: 'YEW-31' }).count() === 1, 'a retry does not send it twice')
    await context.close()
  },
  async 'a message sent from a second tab'() {
    const context = await reader()
    const { page } = await create(context, 'Ana')
    await page.route('**/relay', async route => route.request().postDataJSON().op === 'post'
      ? route.fulfill({ status: 429, contentType: 'application/json',
        body: JSON.stringify({ error: 'wait', reason: 'rate limited', retryAfter: 1 }) })
      : route.continue())
    await page.locator('#text').fill('The parcel is OAK-55.')
    await page.locator('#send').click()
    expect(await shows(page, /Not sent yet: “The parcel is OAK-55\.”/), 'the first tab holds the message')
    const other = await context.newPage()
    await other.goto(origin + '/create')
    await button(other, 'Return to chat').click()
    await other.waitForFunction(() => [...document.querySelectorAll('button')].some(b => b.textContent === 'Retry' && !b.disabled))
    await button(other, 'Retry').click()
    await other.locator('.msg .body', { hasText: 'OAK-55' }).waitFor()
    await page.locator('.msg .body', { hasText: 'OAK-55' }).waitFor()
    expect(!await page.getByText(/Not sent yet/).count(), 'the first tab stops calling it unsent')
    await context.close()
  },
  async 'gone within a minute'() {
    const context = await reader()
    const { page, link } = await create(context, 'Ana')
    await page.close()
    const client = new Conversation(origin)
    const jose = reserve('José', (await fromLink(link)).invite)
    await client.join(jose)
    const { status } = await client.read(jose)
    await client.watch(jose, status, 1)
    const later = await context.newPage()
    await later.goto(origin + '/create')
    await button(later, 'Return to chat').click()
    expect(await shows(later, /José \(here now\)/), 'a person who was just there is here now')
    const left = Date.now()
    expect(await later.getByText(/José \(last connected/).first().waitFor({ timeout: 65_000 }).then(() => true, () => false),
      'a person who left stops being here now')
    console.log('Shown as here for ' + Math.round((Date.now() - left) / 1000) + ' s after leaving')
    await context.close()
  },
  async 'links, notes, titles and ended rooms'() {
    const context = await reader()
    const { page, link } = await create(context, 'Ana')
    const guest = await (await reader()).newPage()
    await guest.goto(link + '.')
    expect(await guest.locator('#accept').waitFor().then(() => true, () => false), 'a full stop after the link does no harm')
    const damaged = await (await reader()).newPage()
    await damaged.goto(link.slice(0, -1))
    expect(await shows(damaged, /This link is incomplete/), 'a shortened link is still refused')
    expect(await shows(page, /Invite copied\./), 'copying says so')
    const client = new Conversation(origin)
    const jose = reserve('José', (await fromLink(link)).invite)
    await client.join(jose)
    await page.waitForFunction(() => !document.body.innerText.includes('Invite copied.'), null, { timeout: 8000 }).catch(() => {})
    expect(!await page.getByText('Invite copied.', { exact: false }).count(), 'the copied note goes when someone joins')
    await page.evaluate(() => Object.defineProperty(document, 'hidden', { configurable: true, value: true }))
    await client.queue(jose, 'Are you there?')
    await client.post(jose)
    await page.locator('.msg .body', { hasText: 'Are you there?' }).waitFor()
    expect((await page.title()).startsWith('(1) '), 'a hidden page counts the new message in its title')
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: false })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(!(await page.title()).startsWith('('), 'the count goes when the page is seen')
    page.once('dialog', d => void d.accept())
    await button(page, 'Close room').click()
    await button(page, 'Back to start').click()
    await page.locator('#accept').waitFor()
    expect(!await button(page, 'Return to chat').count(), 'an ended room is not offered again')
    await context.close()
  },
  async 'shared browser disclosure'() {
    const context = await reader()
    const { link } = await create(context, 'Ana')
    const guest = await (await reader()).newPage()
    await guest.goto(link)
    await guest.locator('#accept').waitFor()
    expect(await shows(guest, /Anyone using this browser profile can come back as you/),
      'the warning appears before a seat is saved')
    await context.close()
  },
  async 'office exchange'() {
    const clients = await Promise.all([reader(), reader(), reader()])
    for (const client of clients) client.setDefaultTimeout(8000)
    const counts: Record<string, number> = {}
    let refused = 0
    const measure = (req: IncomingMessage, res: ServerResponse) => {
      let body = ''
      req.on('data', chunk => { body += chunk })
      req.on('end', () => {
        if (!body) return
        const { op } = JSON.parse(body)
        counts[op] = (counts[op] ?? 0) + 1
      })
      res.on('finish', () => { if (res.statusCode === 429) refused++ })
    }
    server.prependListener('request', measure)
    try {
      const [one, two] = await Promise.all([create(clients[0], 'Ana'), create(clients[2], 'Fern')])
      const guest = await clients[1].newPage()
      await guest.goto(one.link)
      await enter(guest, 'Elm')
      await guest.locator('#text').waitFor()
      const exchange = async ({ page, link }: typeof one, agent: string, question: string, answer: string) => {
        const cwd = mkdtempSync(join(evidence, 'office-'))
        const run = (args: string[], input = '') => new Promise<boolean>(done => {
          const child = spawn(process.execPath, [resolve('agent.ts'), ...args], { cwd, stdio: ['pipe', 'ignore', 'ignore'] })
          child.on('close', code => done(code === 0))
          child.stdin.end(input)
        })
        if (!await run(['save', 'invite'], link) || !await run(['join', 'invite', agent])) return false
        const waiting = run(['wait', '8'])
        if (!await shows(page, new RegExp(agent + ' \\(agent, listening'))) return false
        await send(page, question)
        return await waiting && await run(['send'], answer) && await shows(page, answer)
      }
      const answers = await Promise.all([
        exchange(one, 'Rowan', 'First question.', 'First answer.'),
        exchange(two, 'Sky', 'Second question.', 'Second answer.')
      ])
      expect(answers.every(Boolean) && await shows(guest, 'First answer.'),
        'two agents and three browser profiles finish their exchanges')
      expect(refused === 0, 'no office client received a 429')
      console.log('Office request totals ' + JSON.stringify(counts))
    } finally {
      server.removeListener('request', measure)
    }
  },
  async 'plain words'() {
    const { link } = await create(await reader(), 'Ana')
    const guest = await (await reader()).newPage()
    await guest.goto(link)
    await guest.locator('#accept').waitFor()
    expect(await shows(guest, /2 hours without a message or 24 hours/), 'the invite says what ends the room')
    await guest.getByText('Who can read this?').click().catch(() => {})
    expect(await guest.getByText(/server cannot read messages/).isVisible() &&
      await guest.getByText(/AI provider/).isVisible(), 'the invite says who can read')
    expect(await guest.locator('#accept').evaluate(e => e.getBoundingClientRect().bottom <= innerHeight &&
      document.documentElement.scrollWidth <= innerWidth), 'Join room stays on screen')
    await shot(guest, '6-readers')
  }
}

process.on('uncaughtException', () => { console.error('Stopped'); process.exit(1) })
for (const [stage, run] of Object.entries(stages)) {
  if (!stage.includes(process.argv[2] ?? '')) continue
  const before = failures.length
  console.log('Stage ' + stage)
  browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] })
  try { await run() } catch (error) {
    const at = error instanceof Error ? error.stack?.match(/return-walk\.ts:\d+/g)?.join(', ') : undefined
    failures.push(at ? 'stopped at ' + at : 'stopped')
  }
  finally { await browser.close() }
  // Each stage is an independent visit. An hour later, one address may open rooms again.
  offset += 3_600_001
  for (let i = before; i < failures.length; i++) failures[i] = stage + ': ' + failures[i]
}
server.close()
relay.shutdown()
console.log(JSON.stringify({ passed, failed: failures.length }))
for (const label of failures) console.log('✖ ' + label)
console.log('Screens ' + evidence)
process.exit(failures.length ? 1 : 0)
