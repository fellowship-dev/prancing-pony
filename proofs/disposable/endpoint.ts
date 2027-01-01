import { randomBytes } from 'node:crypto'
import { device, invitation, parseTransfer, replay, seal, transfer } from './client.ts'
import { Lookup, message } from './lookup.ts'
import type { Role, Task } from './lookup.ts'
import type { Packet, Request, Response } from './wire.ts'

type Device = ReturnType<typeof device>
const packet = (req: Request): Packet => ({ ...req, id: randomBytes(16).toString('hex') })

export class Endpoint {
  private role: Role
  private mode: string
  private lookup: Lookup
  private local?: Device
  private pending?: Packet
  private suspended?: Packet
  private task?: Task
  private history: string[] = []
  private acknowledged?: { seq: number, id: string }
  private result?: string
  private copies = 0
  private attempts = 0
  private resumeAt = 0
  private corrections = 0
  private manualPosts = 0

  constructor(role: Role, mode: string) {
    this.role = role
    this.mode = mode
    this.lookup = new Lookup(role, mode === 'missing')
    if (role === 'A') {
      const invite = invitation()
      this.local = device(invite, role)
      this.queue({ op: 'create', admission: invite.admission })
    }
  }

  invite() {
    if (this.role !== 'A' || !this.local || this.copies >= 2) throw Error('unavailable')
    this.copies++
    return transfer({ key: this.local.key, admission: this.local.ticket.admission })
  }

  bootstrap(link: string) {
    if (this.local) throw Error('unavailable')
    this.local = device(parseTransfer(link), this.role)
    this.queue({ op: 'join', ticket: this.local.ticket })
  }

  private queue(req: Request) {
    this.pending = packet(req)
    this.attempts = 0
    this.resumeAt = 0
  }

  status() {
    return {
      role: this.role, mode: this.mode, read: this.history.length,
      next: this.pending?.op ?? (this.result ? 'complete' : this.task ?
        this.lookup.answer(this.task) ? 'manual' : 'missing' : 'bootstrap'),
      manualPosts: this.manualPosts, corrections: this.corrections,
      retryMs: Math.max(0, Math.ceil(this.resumeAt - performance.now()))
    }
  }

  next() {
    if (!this.pending || this.status().retryMs || this.attempts >= 4) throw Error('unavailable')
    this.attempts++
    return this.pending
  }

  reconnect() {
    if (!this.local || !this.pending || this.suspended ||
        !['read', 'post'].includes(this.pending.op) || this.status().retryMs)
      throw Error('unavailable')
    this.suspended = this.pending
    this.queue({ op: 'join', ticket: this.local.ticket })
  }

  async accept(response: Response) {
    const req = this.pending
    if (!this.local || !req || !this.attempts || response.id !== req.id)
      throw Error('unexpected response')
    if (response.error === 'wait' && response.retryAfter && req.op === 'post') {
      this.resumeAt = performance.now() + response.retryAfter * 1000
      return
    }
    if (response.error) throw Error('refused')
    const { ticket } = this.local
    switch (req.op) {
      case 'create':
        this.queue({ op: 'join', ticket })
        break
      case 'join':
        if (this.suspended) {
          this.queue(this.suspended)
          this.suspended = undefined
        } else this.queue({ op: 'read', ticket })
        break
      case 'post':
        if (response.seq !== this.history.length + 1) throw Error('wrong sequence')
        this.acknowledged = { seq: response.seq, id: req.envelope.id }
        this.queue({ op: 'read', ticket })
        break
      case 'read': {
        const { snapshot, status } = response
        if (!snapshot || !status) throw Error('incomplete')
        const lines = await replay(this.local, snapshot)
        const ack = this.acknowledged
        if (ack && snapshot.entries[ack.seq - 1]?.id !== ack.id) throw Error('missing acknowledged post')
        if (this.history.some((line, i) => line !== lines[i])) throw Error('history changed')
        const { task, result } = this.lookup.inspect(lines, snapshot, new Map(status.seats.map(s => [s.seat, s.name])), this.role)
        this.history = lines
        this.result = result
        this.task = task
        this.pending = undefined
        if (!task && !result) this.queue({ op: 'read', ticket })
        if (task && this.mode !== 'manual') {
          const answer = this.lookup.answer(task)
          if (answer) await this.submit(answer)
        }
      }
    }
  }

  private async submit(answer: string) {
    if (!this.local || !this.task || !answer || answer !== this.lookup.answer(this.task))
      throw Error('invalid reply')
    const envelope = await seal(this.local, message(this.task, answer))
    this.task = undefined
    this.queue({ op: 'post', auth: this.local.auth, envelope })
  }

  async operate(action: string, value?: string) {
    if (action === 'task') return { task: this.task, result: this.result, history: this.history }
    if (this.mode !== 'manual' || !this.task || !value) throw Error('unavailable')
    if (action === 'lookup' && value === this.task.input) return this.lookup.answer(this.task)
    if (action !== 'reply') throw Error('unavailable')
    if (value !== this.lookup.answer(this.task)) {
      this.corrections++
      return 'incorrect, retry locally'
    }
    await this.submit(value)
    this.manualPosts++
    return 'queued'
  }
}
