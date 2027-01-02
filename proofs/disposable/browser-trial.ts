import { chromium } from 'playwright-core'
import { parseTransfer, replay } from './client.ts'
import { serve } from './fixture.ts'
import { browserLink } from './link.ts'
import { Lookup } from './lookup.ts'
import type { Packet, Response } from './wire.ts'

const note = 'Correction — INV-204 is a rehearsal. Hold the release.'
const steps = ['preview', 'join', 'read', 'post', 'read']

export class BrowserTrial {
  private raw?: string
  private running = false
  private failed = false
  private completed = false
  private reads = 0
  private step = 0
  private ready = Promise.withResolvers<void>()
  private pending?: { packet: Packet, deliver: (response: Response) => void }

  bootstrap(raw: string) {
    if (this.raw) throw Error('unavailable')
    parseTransfer(raw)
    this.raw = raw
  }

  status() {
    const next = this.failed ? 'failed' : this.completed ? 'complete' :
      this.raw ? steps[this.step] ?? 'checking' : 'bootstrap'
    return { role: 'browser', read: this.reads, next, correctionVerified: this.completed, retryMs: 0 }
  }

  async next() {
    if (!this.raw || this.failed || this.completed) throw Error('unavailable')
    if (!this.running) {
      this.running = true
      void this.walk(this.raw).catch(() => {
        this.failed = true
        this.ready.resolve()
      })
    }
    await this.ready.promise
    if (!this.pending || this.failed) throw Error('unavailable')
    return this.pending.packet
  }

  async accept(response: Response) {
    const pending = this.pending
    if (!pending || response.id !== pending.packet.id || response.error || this.failed)
      throw Error('unexpected response')
    this.ready = Promise.withResolvers<void>()
    this.pending = undefined
    this.step++
    pending.deliver(response)
    if (this.step === steps.length) {
      await this.ready.promise
      if (!this.completed) throw Error('unverified')
    }
  }

  private async exchange(packet: Packet, raw: string) {
    if (this.pending || packet.op !== steps[this.step]) throw Error('unexpected operation')
    const latch = Promise.withResolvers<Response>()
    this.pending = { packet, deliver: latch.resolve }
    this.ready.resolve()
    const response = await latch.promise
    if (packet.op === 'read') {
      const { snapshot, status } = response
      if (!snapshot || !status) throw Error('missing history')
      const { auth } = packet.ticket
      const lines = await replay({ key: parseTransfer(raw).key, ticket: packet.ticket, auth }, snapshot)
      const names = new Map(status.seats.map(s => [s.seat, s.name]))
      const result = new Lookup('reader').inspect(lines.slice(0, 13), snapshot, names, 'reader')
      if (!result.result || lines.length !== (this.reads ? 14 : 13)) throw Error('bad chain')
      if (this.reads && (lines[13] !== note || snapshot.entries[13].seat !== auth.seat))
        throw Error('unverified correction')
      this.reads = lines.length
    }
    return response
  }

  private async walk(raw: string) {
    const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] })
    try {
      const { server, origin } = await serve(packet => this.exchange(packet, raw))
      try {
        const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
        page.setDefaultTimeout(12000)
        await page.goto(await browserLink(origin, raw))
        await page.getByLabel('Your name').fill('Fern')
        await page.getByRole('button', { name: 'Join room' }).click()
        await page.getByText('All 13 loaded', { exact: false }).waitFor()
        const lines = page.locator('.pony-line__text')
        if (await lines.count() !== 13 || !(await lines.first().innerText()).startsWith('1 INV-204 '))
          throw Error('missing chain')
        await page.getByLabel('Message', { exact: true }).fill(note)
        await page.getByRole('button', { name: 'Send' }).click()
        await page.getByText(note, { exact: true }).waitFor()
        if (this.reads !== 14 || await lines.count() !== 14) throw Error('missing correction')
      } finally {
        server.close()
      }
    } finally {
      await browser.close()
    }
    this.completed = true
    this.ready.resolve()
  }
}
