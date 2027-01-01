import { chromium } from 'playwright-core'
import type { Page } from 'playwright-core'
import { spawn } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { seal } from './client.ts'
import { fromLink } from './conversation.ts'
import type { Seat } from './conversation.ts'
import { Relay } from './relay.ts'
import { openRoom } from './serve.ts'

const root = mkdtempSync(join(tmpdir(), 'pony-faults-'))
let stage = 'setup'
const checks: string[] = []
function check(value: unknown): asserts value {
  if (!value) throw Error('check failed')
  checks.push(stage)
}
const words = (page: Page, text: string) => page.getByText(text, { exact: false }).first().waitFor()
const click = (page: Page, text: string) => page.getByRole('button', { name: text, exact: true }).click()
async function send(page: Page, text: string) {
  await page.locator('#text').fill(text)
  await click(page, 'Send')
}

async function main() {
  let now = Date.now()
  const db = join(root, 'relay.db')
  const relay = new Relay(db, () => now)
  const { origin, server } = await openRoom(relay, 0)
  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] })
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const page = await context.newPage()
  context.setDefaultTimeout(5500)
  let drop = 'create'
  let posts = 0
  await page.route('**/relay', async route => {
    const op = route.request().postDataJSON().op
    if (op === 'post') posts++
    if (drop === op) {
      drop = ''
      await route.fetch()
      return route.abort()
    }
    await route.continue()
  })
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: async () => { throw Error('clipboard denied') } }
  }))
  stage = 'malformed'
  await page.goto(origin + '/#short')
  await words(page, 'link is incomplete')
  check(!page.url().includes('#') && !await page.locator('#accept').count())
  await click(page, 'Back to start')
  stage = 'create-lost'
  await click(page, 'Create room')
  await click(page, 'Retry')
  await click(page, 'Copy invite')
  const inspect = new DatabaseSync(db, { readOnly: true })
  check(inspect.prepare('SELECT count(*) AS n FROM rooms').get()?.n === 1)
  inspect.close()
  stage = 'manual-copy'
  const fallback = page.locator('#fallback')
  await fallback.waitFor()
  check(await fallback.evaluate((e: HTMLInputElement) =>
    e.selectionStart === 0 && e.selectionEnd === e.value.length && !!e.value.length))
  const link = await fallback.inputValue()
  const { invite } = await fromLink(link)
  await click(page, 'Select invite')
  stage = 'lost-join'
  const guest = await browser.newPage()
  guest.setDefaultTimeout(5500)
  let first = true
  await guest.route('**/relay', async route => {
    if (first && route.request().postDataJSON().op === 'join' &&
        route.request().postDataJSON().ticket.name === 'Ash') {
      first = false
      await route.fetch()
      return route.abort()
    }
    return route.continue()
  })
  await guest.goto(link)
  await guest.locator('#name').fill('fern')
  await click(guest, 'Join room')
  await words(guest, 'name is taken')
  check(relay.preview(invite.admission).remaining === 3)
  await guest.locator('#name').fill('Ash')
  await click(guest, 'Join room')
  await click(guest, 'Retry')
  await guest.locator('#text').waitFor()
  check(!first && relay.preview(invite.admission).remaining === 2)
  stage = 'second-tab'
  const sibling = await context.newPage()
  await sibling.goto(link)
  await click(sibling, 'Return to chat')
  await sibling.locator('#text').waitFor()
  drop = 'post'
  await send(page, 'one copy')
  await words(page, 'Connection lost')
  await words(sibling, 'one copy')
  await click(page, 'Retry')
  await words(page, 'one copy')
  check(relay.preview(invite.admission).count === 1 && posts <= 2)
  await send(sibling, 'from sibling')
  await words(page, 'from sibling')
  await send(page, 'from original')
  await words(sibling, 'from original')
  check(relay.preview(invite.admission).count === 3)
  stage = 'refuse-invite'
  await send(sibling, link)
  await words(sibling, 'Send invitations privately')
  check(relay.preview(invite.admission).count === 3)
  await sibling.close()
  stage = 'size'
  await send(page, 'a'.repeat(8193))
  await words(page, 'up to 8192 bytes')
  check(relay.preview(invite.admission).count === 3)
  stage = 'agent-client'
  const bundle = join(root, 'agent.mjs')
  writeFileSync(bundle, Buffer.from(await (await fetch(origin + '/agent.mjs')).arrayBuffer()))
  async function cli(args: string[], input = '', mustFail = false) {
    const child = spawn(process.execPath, [bundle, ...args], { cwd: root })
    child.stdin.end(input)
    let out = '', err = ''
    child.stdout.on('data', data => { out += data })
    child.stderr.on('data', data => { err += data })
    const code = await new Promise(resolve => child.once('close', resolve))
    check(code === (mustFail ? 1 : 0))
    for (const value of [invite.key, invite.admission.token, link])
      check(!(out + err).includes(value))
    return mustFail ? err : JSON.parse(out)
  }
  await cli(['save', 'invite'], link)
  await cli(['save', 'invite'], link, true)
  await cli(['join', 'invite', 'Fern'], '', true)
  await cli(['join', 'invite', 'Rowan'])
  await cli(['send'], link, true)
  check((await cli(['read'])).messages.length === 3)
  stage = 'agent-redaction'
  const creator = await page.evaluate(key =>
    JSON.parse(localStorage.getItem(key) as string), 'one-time:' + invite.admission.room) as Seat
  const inject = async (text: string) => relay.post(creator.device.auth, await seal(creator.device, text))
  await inject('Shared secret ' + link)
  check((await cli(['wait', '1'])).messages[0].text.includes('[private invite]'))
  const bad = new DatabaseSync(db)
  const original = bad.prepare('SELECT id,body FROM posts WHERE seq=1').get()!
  const alt = await seal(creator.device, 'valid alternate message')
  const replace = bad.prepare('UPDATE posts SET id=?,body=? WHERE seq=1')
  stage = 'prefix-change'
  replace.run(alt.id, alt.body)
  await cli(['read'], '', true)
  await cli(['resume'], '', true)
  replace.run(original.id, original.body)
  bad.close()
  stage = 'resume-range'
  await inject('another request')
  const resumed = await cli(['resume'])
  check(resumed.interrupted && resumed.messages.length === 1 && resumed.messages[0].seq === 4)
  await cli(['send'], 'reply once')
  const next = await cli(['wait', '1'])
  check(next.messages.length === 1 && next.messages[0].seq === 5)
  await cli(['ack'])
  check(!(await cli(['wait', '0'])).messages.length)
  stage = 'final-post'
  for (let i = 7; i <= 499; i++) {
    now += 600
    await inject('Line ' + i)
  }
  check((await cli(['send'], 'Last post')).sent === 500)
  await words(guest, 'Message limit reached')
  check(!await guest.locator('#text').isVisible())
  check((await cli(['send'], 'Overshoot', true)).includes('Message limit reached'))
  check((await cli(['read'])).messages.length === 500)
  stage = 'close'
  drop = 'close'
  page.once('dialog', d => d.accept())
  await click(page, 'Close room')
  await click(page, 'Retry')
  await words(page, 'closed or expired')
  await words(guest, 'closed or expired')
  check(!await guest.locator('#text').isVisible())
  await guest.context().close()
  await page.goto(origin)
  await click(page, 'Create room')
  await click(page, 'Copy invite')
  const again = await fallback.inputValue()
  stage = 'expiry'
  now += 7200001
  await page.goto(again)
  await words(page, 'closed or expired')
  check(!await page.locator('#accept').count())
  await browser.close()
  server.close()
  relay.shutdown()
  console.log(JSON.stringify({ checks: [...new Set(checks)], assertions: checks.length }))
}

try { await main() }
catch (e) {
  const line = e instanceof Error ? e.stack?.match(/chat-faults.ts:(\d+)/)?.[1] : undefined
  console.error('Failed ' + stage + ' line ' + line)
  process.exit(1)
}
