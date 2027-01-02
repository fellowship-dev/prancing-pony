import { Worker } from 'node:worker_threads'
import { createHash } from 'node:crypto'
import { DatabaseSync as FileDatabase } from 'node:sqlite'
import { resolve } from 'node:path'
import { Relay as FileRelay } from './relay.ts'

const endpoint = process.env.RELAY_TEST_WORKER
export const isDurable = Boolean(endpoint)

export function workerUrl(file: string) {
  const key = createHash('sha256').update(resolve(file)).digest('hex')
  return endpoint + '/' + key
}

// Retain the relay's synchronous test API while workerd receives real requests.
const state = new Int32Array(new SharedArrayBuffer(8))
const bytes = new Uint8Array(new SharedArrayBuffer(8 * 1024 * 1024))
let bridge: Worker | undefined
export function workerCall(file: string, body: object) {
  if (!bridge) {
    bridge = new Worker(new URL('./relay-adapter-rpc.mjs', import.meta.url), {
      workerData: { state: state.buffer, output: bytes.buffer }
    })
    bridge.unref()
  }
  Atomics.store(state, 0, 0)
  bridge.postMessage({ url: workerUrl(file), body: JSON.stringify(body) })
  if (Atomics.wait(state, 0, 0, 6_000) === 'timed-out' || Atomics.load(state, 0) !== 1)
    throw Error('test relay transport failed')
  const result = JSON.parse(Buffer.from(bytes.subarray(0, Atomics.load(state, 1))).toString())
  if (result.error) throw Object.assign(Error(result.error), result.details)
  return result.value
}

class DurableRelay {
  private readonly file: string
  private readonly clock: () => number
  constructor(file: string, now = Date.now) {
    this.file = file === ':memory:' ? crypto.randomUUID() : file
    this.clock = now
    this.invoke('start')
  }
  private invoke(method: string, args: unknown[] = [], source?: string) {
    // Preserve optional trailing arguments across JSON so Relay's defaults still apply.
    while (args.length && args.at(-1) === undefined) args.pop()
    return workerCall(this.file, { method, args, source, now: this.clock() })
  }
  create(...args: Parameters<FileRelay['create']>) { return this.invoke('create', args) }
  preview(...args: Parameters<FileRelay['preview']>) { return this.invoke('preview', args) }
  inspect(...args: Parameters<FileRelay['inspect']>) { return this.invoke('inspect', args) }
  join(...args: Parameters<FileRelay['join']>) { return this.invoke('join', args) }
  post(...args: Parameters<FileRelay['post']>) { return this.invoke('post', args) }
  history(...args: Parameters<FileRelay['history']>) { return this.invoke('history', args) }
  close(...args: Parameters<FileRelay['close']>) { return this.invoke('close', args) }
  from(source: string) {
    return {
      preview: (...args: Parameters<FileRelay['preview']>) => this.invoke('preview', args, source),
      join: (...args: Parameters<FileRelay['join']>) => this.invoke('join', args, source),
      read: (...args: Parameters<FileRelay['read']>) => this.invoke('read', args, source),
      watch: (...args: Parameters<FileRelay['watch']>) => this.invoke('watch', args, source),
      post: (...args: Parameters<FileRelay['post']>) => this.invoke('post', args, source)
    }
  }
  timeLeft(expires: number) { return expires - this.clock() }
  shutdown() { this.invoke('stop') }
}

export const Relay = (isDurable ? DurableRelay : FileRelay) as unknown as typeof FileRelay

class DurableDatabase {
  private readonly file: string
  constructor(file: string) { this.file = file }
  prepare(sql: string) {
    const rows = (...args: unknown[]) => workerCall(this.file, { method: 'sql', sql, args })
    return { all: rows, get: (...args: unknown[]) => rows(...args)[0], run: rows }
  }
  exec(sql: string) { return workerCall(this.file, { method: 'sql', sql, args: [] }) }
  close() {}
}
export const DatabaseSync = (isDurable ? DurableDatabase : FileDatabase) as unknown as typeof FileDatabase

export function relayRows(file: string) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    return ['rooms', 'creators', 'seats', 'posts', 'throttles'].flatMap(table =>
      db.prepare('SELECT * FROM ' + table).all())
  } finally { db.close() }
}
