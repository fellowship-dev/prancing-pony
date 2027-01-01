import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { mkdirSync } from 'node:fs'
import { Relay } from './relay.ts'
import { FileLog } from './storage-file.mjs'

export function check(ok, message) {
  if (!ok) throw Error(message)
}

// Observe only the synchronous constructor, then only statements on this connection.
// Relay operations validate before writing. A rejected operation with a write fails
// the experiment instead of replaying its rolled-back statement as a commit.
function capture(path, clock, trace) {
  const exec = DatabaseSync.prototype.exec
  let relay
  DatabaseSync.prototype.exec = function (ddl) {
    for (const part of ddl.split(';').map(s => s.trim()).filter(Boolean))
      trace.push([part, [], []])
    return exec.call(this, ddl)
  }
  try { relay = new Relay(path, clock) }
  finally { DatabaseSync.prototype.exec = exec }
  const db = relay.db
  const prepare = db.prepare.bind(db)
  db.prepare = sql => {
    const statement = prepare(sql)
    for (const method of ['get', 'all', 'run']) {
      const call = statement[method].bind(statement)
      statement[method] = (...args) => {
        const result = call(...args)
        const rows = method === 'run' ? [] : [].concat(result ?? []).map(row => ({ ...row }))
        trace.push([sql, args, rows])
        return result
      }
    }
    return statement
  }
  return relay
}

export function parity(actual, expected) {
  check(isDeepStrictEqual(actual, expected), 'SQL result differs from relay')
}

export function restore(db, records) {
  for (const data of records)
    check(db.applyChangeset(data), 'changeset rejected')
}

export class Store {
  constructor(kind, dir, mf, clock, inspect = () => {}) {
    this.kind = kind
    this.dir = dir
    this.mf = mf
    this.clock = clock
    this.inspect = inspect
    this.busy = true
    this.dispatchMs = 0
    this.trace = []
    this.cost = {}
    this.timings = {}
    this.bytes = {}
    if (kind === 'file') {
      mkdirSync(dir + '/segments')
      this.log = new FileLog(dir + '/segments')
    }
  }

  async sql(phase, trace) {
    const start = performance.now()
    const response = await this.mf.dispatchFetch('http://meter.invalid/' + this.dir.split('/').at(-1), {
      method: 'POST', body: JSON.stringify(trace.map(([sql, args]) => [sql, args]))
    })
    check(response.ok, 'worker rejected ' + phase)
    const { results, bytes } = await response.json()
    this.dispatchMs += performance.now() - start
    check(results.length === trace.length, 'missing SQL result')
    this.bytes[phase] = bytes
    const cost = this.cost[phase] ??= { statements: 0, read: 0, written: 0 }
    for (const [i, { rows, read, written }] of results.entries()) {
      if (trace[i][2]) parity(rows, trace[i][2])
      check(Number.isInteger(read) && Number.isInteger(written), 'missing cursor counts')
      cost.statements++
      cost.read += read
      cost.written += written
    }
    return results.at(-1).rows
  }

  async open(phase) {
    const start = performance.now()
    this.busy = true
    this.trace.length = 0
    this.relay?.shutdown()
    const actual = this.kind === 'relay'
    this.relay = capture(actual ? this.dir + '/oracle.db' : ':memory:', this.clock, this.trace)
    const ddl = this.trace.splice(0)
    if (actual) await this.sql(phase, ddl)
    else {
      let records
      if (this.log) records = await this.log.load()
      else {
        await this.sql(phase, [['CREATE TABLE IF NOT EXISTS frames (n INTEGER PRIMARY KEY, data TEXT)', []]])
        const rows = await this.sql(phase + 'Read', [['SELECT n,data FROM frames ORDER BY n', []]])
        records = rows.map(({ n, data }, i) => {
          check(n === i + 1, 'journal gap')
          return Buffer.from(data, 'base64')
        })
      }
      for (const record of records) this.inspect(record)
      restore(this.relay.db, records)
    }
    this.busy = false
    this.timings[phase] = performance.now() - start
  }

  async commit(phase, run, { reject = false, fault } = {}) {
    const start = performance.now()
    // Never expose provisional state on a failed flush or lost response.
    check(!this.busy, 'writer unavailable')
    this.busy = true
    const session = this.kind === 'relay' ? null : this.relay.db.createSession()
    let result, delta
    try {
      result = run(this.relay)
      if (session) delta = Buffer.from(session.changeset())
    } finally { session?.close() }
    const trace = this.trace.splice(0)
    const changes = trace.filter(([sql]) => !/^SELECT/i.test(sql)).length
    if (reject) check(!changes, 'rejection wrote state')
    if (!session) await this.sql(phase, trace)
    else {
      check(Boolean(changes) === Boolean(delta.length), 'untracked change')
      if (delta.length) {
        this.inspect(delta)
        if (this.log) await this.log.append(delta, fault)
        else await this.sql(phase, [['INSERT INTO frames(data) VALUES (?)', [delta.toString('base64')]]])
      }
    }
    this.timings[phase] = (this.timings[phase] ?? 0) + performance.now() - start
    this.busy = Boolean(fault)
    return fault ? undefined : result
  }

  async cleanup() {
    if (this.log) return this.log.stop()
    const tables = this.kind === 'relay' ? ['posts', 'seats', 'creators', 'rooms'] : ['frames']
    await this.sql('cleanup', tables.flatMap(name => [
      ['DELETE FROM ' + name + ' WHERE rowid > 0', []],
      ['SELECT count(*) AS n FROM ' + name, [], [{ n: 0 }]]
    ]))
  }
}
