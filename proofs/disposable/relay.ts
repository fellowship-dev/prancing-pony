import { createHash, randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { capacity, decode, maxBytes, maxPosts, validName } from './protocol.ts'
import type { RoomPlans } from './room-plans.ts'
import type { Admission, Auth, Creator, Envelope, Roster, Snapshot, Ticket } from './protocol.ts'

const burst = 10
const refillMs = 500
const bucketMs = burst * refillMs
const second = 1000
const minute = 60 * second
const hour = 60 * minute
// Provisional numbers. One address, across all its rooms.
const createsPerHour = 20
const sourceBurst = 20
const sourceRefillMs = 250
// Ten refusals within a minute of the first block that action, first for 30 seconds.
const patience = 10
const firstBlock = 30 * second
const longestBlock = 15 * minute
const lockWaitMs = 5000
const digest = (token: string) => createHash('sha256').update(decode(token, 32)).digest('hex')
type Room = {
  room: string, admission: string, created: number, last: number,
  closed: number, count: number, credit: number, terms?: ReturnType<RoomPlans['inspect']>
}
type Access = 'preview' | 'join' | 'read' | 'watch'
type Attempt = Access | `invalid-${Access}`
type Action = 'create' | 'post' | Attempt
// A message can reach every seat at the address. A watch can renew on
// delivery and on an agent starting or ending its wait.
const readFanout = capacity
const watchFanout = 3 * capacity
// Request burst and milliseconds for each recovered request.
const access = {
  preview: [16, 1000],
  join: [24, 1000],
  read: [sourceBurst * readFanout, Math.floor(sourceRefillMs / readFanout)],
  watch: [sourceBurst * watchFanout, Math.floor(sourceRefillMs / watchFanout)]
} satisfies Record<Access, [number, number]>
type Throttle = { credit: number, last: number, excess: number, since: number, strikes: number, until: number }

class Wait extends Error {
  status = 429
  retryAfter: number
  constructor(action: Action, ms: number) {
    super(action === 'create' ? 'create limit' : action === 'post' ? 'rate limited' : 'access limit')
    this.retryAfter = Math.ceil(ms / second)
  }
}

const longest = 24 * hour
const idle = 2 * hour
const expiry = (r: Pick<Room, 'created' | 'last'>) => Math.min(r.created + longest, r.last + idle)
// Ended rooms emptied in one pass, so a backlog cannot hold up requests.
const batch = 50

export class Relay {
  private db: DatabaseSync
  private now: () => number
  private source?: string
  private sweep: ReturnType<typeof setInterval>

  private plans?: RoomPlans

  constructor(path: string, now = Date.now, enable?: (db: DatabaseSync) => RoomPlans) {
    this.now = now
    this.db = new DatabaseSync(path, { timeout: lockWaitMs })
    try {
      this.transaction(() => this.initialize(enable))
    } catch (error) {
      this.db.close()
      throw error
    }
    this.forget()
    this.sweep = setInterval(() => this.forget(), minute).unref()
  }

  private initialize(enable?: (db: DatabaseSync) => RoomPlans) {
    // Refuse the wrong server before creating or altering any tables.
    const tables = this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('rooms','plans')")
      .all().map(row => row.name)
    if (enable && tables.includes('rooms') && !tables.includes('plans')) {
      throw Error('use a separate private store')
    }
    if (!enable && tables.includes('plans')) {
      throw Error('billing store requires billing enabled')
    }
    this.db.exec(`
      PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS rooms (
        room TEXT PRIMARY KEY, admission TEXT, source TEXT, created INTEGER,
        last INTEGER, closed INTEGER, count INTEGER, credit INTEGER
      ) STRICT;
      CREATE TABLE IF NOT EXISTS creators (
        room TEXT PRIMARY KEY, bearer TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS seats (
        room TEXT, seat TEXT, bearer TEXT, name TEXT,
        PRIMARY KEY(room,seat), UNIQUE(room,name)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS posts (
        room TEXT, seq INTEGER, seat TEXT, id TEXT, body TEXT,
        PRIMARY KEY(room,seq), UNIQUE(room,id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS throttles (
        source TEXT, action TEXT, credit INTEGER, last INTEGER,
        excess INTEGER, since INTEGER, strikes INTEGER, until INTEGER,
        PRIMARY KEY(source,action)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS creations ON rooms(source,created);
    `)
    for (const [table, col] of [['seats', 'agent'], ['posts', 'ts'], ['seats', 'connected'], ['rooms', 'authors']]) {
      if (!this.db.prepare('SELECT name FROM pragma_table_info(?) WHERE name=?').get(table, col))
        this.db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + col + ' INTEGER')
    }
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS throttle_age ON throttles(last);
      CREATE INDEX IF NOT EXISTS creation_age ON rooms(created) WHERE source>'';
      CREATE INDEX IF NOT EXISTS unemptied ON rooms(last) WHERE admission>'';
    `)
    if (enable) this.plans = enable(this.db)
  }

  timeLeft(expires: number) { return expires - this.now() }

  shutdown() { clearInterval(this.sweep); this.db.close() }

  private transaction<T>(run: (now: number) => T) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = run(this.now())
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  // The same relay with an address allowance for this request.
  from(source: string): Relay {
    return Object.assign(Object.create(this), { source })
  }

  // Commit create and post refusals that count toward a block. Further
  // refusals leave the block's deadline fixed.
  private limited<T>(action: Action, source: string | undefined, run: (now: number, throttle: Throttle) => T | Wait): T {
    const result = this.transaction(now => {
      const throttle = source === undefined ? undefined : this.db.prepare(
        'SELECT credit,last,excess,since,strikes,until FROM throttles WHERE source=? AND action=?'
      ).get(source, action) as Throttle | undefined
      const [burst, cost] = action === 'create' || action === 'post' ? [sourceBurst, sourceRefillMs] : this.accessBudget(action)
      const capacity = burst * cost
      const state = throttle ?? { credit: capacity, last: now, excess: 0, since: now, strikes: 0, until: 0 }
      const blocked = state.until - now
      if (blocked > 0)
        return new Wait(action, action === 'create' ? Math.max(blocked, this.opening(source!, now)) : blocked)
      state.credit = Math.min(capacity, state.credit + now - state.last)
      state.last = now
      let result = run(now, state)
      if (source === undefined) return result
      if (result instanceof Wait) {
        if (action !== 'create' && action !== 'post') return result
        if (!state.excess || now - state.since >= minute) Object.assign(state, { excess: 0, since: now })
        if (++state.excess >= patience) {
          if (now - state.until >= hour) state.strikes = 0
          const block = Math.min(longestBlock, firstBlock * 2 ** state.strikes++)
          Object.assign(state, { excess: 0, since: now, until: now + block })
          if (block > result.retryAfter * second) result = new Wait(action, block)
        }
      } else if (action === 'create') return result
      this.db.prepare('INSERT OR REPLACE INTO throttles VALUES (?,?,?,?,?,?,?,?)').run(source, action,
        state.credit, now, state.excess, state.since, state.strikes, state.until)
      return result
    })
    if (result instanceof Wait) throw result
    return result
  }

  private accessBudget(action: Attempt) {
    return action.startsWith('invalid-') ? [4, second] : access[action as Access]
  }

  private admit(action: Attempt) {
    if (this.source === undefined) return
    this.limited(action, this.source, (_, throttle) => {
      const [, cost] = this.accessBudget(action)
      const wait = cost - throttle.credit
      if (wait > 0) return new Wait(action, wait)
      throttle.credit -= cost
    })
  }

  private qualify(action: Access, credentials: () => void) {
    if (this.source === undefined) return
    try { credentials() }
    catch (error) {
      this.admit(`invalid-${action}`)
      throw error
    }
    this.admit(action)
  }

  // Addresses serve the limits only. They go an hour after a room was made or
  // a limit last counted. This runs every minute, apart from any request. If
  // another process holds the database, the next pass does it.
  private forget() {
    const old = this.now() - hour
    try {
      this.db.exec('PRAGMA busy_timeout=0')
      this.db.prepare("UPDATE rooms SET source='' WHERE source>'' AND created<=?").run(old)
      this.db.prepare('DELETE FROM throttles WHERE last<=?').run(old)
      this.empty()
    } catch { console.error('Cleanup failed. The next pass tries again.') }
    finally { this.db.exec('PRAGMA busy_timeout=' + lockWaitMs) }
  }

  // Is anything left for a later pass to remove?
  needsCleanup() {
    return ["rooms WHERE admission>''", "rooms WHERE source>''", 'throttles']
      .some(rows => this.db.prepare('SELECT 1 FROM ' + rows + ' LIMIT 1').get())
  }

  // Nobody can enter a room again after it ends, so its messages, seats, names
  // and credentials go. The bare row keeps the totals true and stops anyone
  // who had the invite from opening another room under the same ID.
  private empty() {
    this.transaction(now => {
      const ended = this.plans?.ended(now, batch) ?? this.db.prepare(
        "SELECT room FROM rooms WHERE admission>'' AND (closed=1 OR created<=? OR last<=?) LIMIT ?"
      ).all(now - longest, now - idle, batch)
      for (const { room } of ended) {
        this.plans?.forget(String(room))
        this.db.prepare(`UPDATE rooms SET admission='',
          authors=(SELECT count(DISTINCT seat) FROM posts WHERE room=?) WHERE room=?`).run(room, room)
        for (const table of ['posts', 'seats', 'creators'])
          this.db.prepare('DELETE FROM ' + table + ' WHERE room=?').run(room)
      }
    })
  }

  // Until the creation that holds the last slot turns an hour old.
  private opening(source: string, now: number) {
    const holding = this.db.prepare(
      'SELECT created FROM rooms WHERE source=? AND created>? ORDER BY created DESC LIMIT 1 OFFSET ?'
    ).get(source, now - hour, createsPerHour - 1)
    return holding ? Number(holding.created) + hour - now : 0
  }

  create({ room, token }: Admission, source: string, bearer = randomBytes(32).toString('base64url')) {
    decode(room, 16)
    return this.limited('create', source, now => {
      if (this.db.prepare('SELECT 1 FROM rooms WHERE room=?').get(room)) {
        this.invited({ room, token }, now)
        const prior = this.db.prepare('SELECT bearer FROM creators WHERE room=?').get(room)
        if (prior?.bearer !== digest(bearer)) throw Error('denied')
        return { room, bearer }
      }
      const full = this.opening(source, now)
      if (full) return new Wait('create', full)
      this.db.prepare('INSERT INTO rooms (room,admission,source,created,last,closed,count,credit) VALUES (?,?,?,?,?,0,0,?)')
        .run(room, digest(token), source, now, now, bucketMs)
      this.plans?.open(room, expiry({ created: now, last: now }))
      this.db.prepare('INSERT INTO creators VALUES (?,?)').run(room, digest(bearer))
      return { room, bearer }
    })
  }

  private active(room: string, now: number) {
    decode(room, 16)
    const row = this.db.prepare('SELECT * FROM rooms WHERE room=?').get(room) as Room | undefined
    if (!row?.admission || row.closed) throw Error('closed or expired')
    if (this.plans) row.terms = this.plans.inspect(room, row.count, expiry(row), now)
    else if (now >= expiry(row)) throw Error('closed or expired')
    return row
  }

  private invited({ room, token }: Admission, now: number) {
    const row = this.active(room, now)
    if (row.admission !== digest(token)) throw Error('denied')
    return row
  }

  private member({ room, seat, bearer }: Auth, now: number, row = this.active(room, now)) {
    const match = this.db.prepare('SELECT bearer FROM seats WHERE room=? AND seat=?').get(room, seat)
    if (match?.bearer !== digest(bearer)) throw Error('denied')
    return row
  }

  private status(row: Room, connected = true): Roster {
    const fields = connected ? 'seat,name,agent,connected' : 'seat,name,agent'
    const seats = this.db.prepare('SELECT ' + fields + ' FROM seats WHERE room=? ORDER BY rowid')
      .all(row.room) as Roster['seats']
    const roster = seats.map(({ connected, ...seat }) => connected == null ? seat : { ...seat, connected })
    const plan = row.terms?.plan
    const remaining = Math.max(0, (plan?.seatLimit ?? capacity) - roster.length)
    const limit = plan?.postLimit ?? maxPosts
    return {
      seats: roster, remaining, expires: row.terms?.expires ?? expiry(row),
      ...(plan && { plan: { ...plan, claimable: plan.claimable || plan.state === 'free' && !remaining } }),
      count: row.count, warning: row.count >= limit * 0.8, readOnly: !!this.writeRefusal(row)
    }
  }

  private writeRefusal(row: Room) {
    const plan = row.terms?.plan
    if (plan?.state === 'lapsed' || plan?.state === 'blocked') return 'writing paused'
    if (row.count >= (plan?.postLimit ?? maxPosts)) return 'read only'
  }

  preview(admission: Admission) {
    this.qualify('preview', () => this.invited(admission, this.now()))
    return this.transaction(now => this.status(this.invited(admission, now), false))
  }

  inspect(auth: Auth) {
    return this.transaction(now => ({ ...this.status(this.member(auth, now)), now }))
  }

  watch(auth: Auth) {
    this.qualify('watch', () => this.member(auth, this.now()))
    return this.transaction(now => {
      const row = this.member(auth, now)
      this.db.prepare('UPDATE seats SET connected=? WHERE room=? AND seat=? AND (connected IS NULL OR connected<?)')
        .run(now, auth.room, auth.seat, now)
      return { ...this.status(row), now }
    })
  }

  join({ admission, auth, name, agent }: Ticket) {
    this.qualify('join', () => {
      const now = this.now()
      const room = this.invited(admission, now)
      if (auth.room !== room.room) throw Error('wrong room')
      decode(auth.seat, 16)
      digest(auth.bearer)
      const prior = this.db.prepare('SELECT seat FROM seats WHERE room=? AND seat=?').get(room.room, auth.seat)
      if (prior) this.member(auth, now, room)
    })
    return this.transaction(now => {
      const row = this.invited(admission, now)
      const { room, seat, bearer } = auth
      if (room !== row.room) throw Error('wrong room')
      decode(seat, 16)
      if (!validName(name)) throw Error('invalid name')
      const { seats, remaining } = this.status(row)
      const prior = seats.find(s => s.seat === seat)
      if (prior) {
        this.member(auth, now)
        if (prior.name !== name) throw Error('seat occupied')
      } else {
        if (seats.some(s => String(s.name).toLowerCase() === name.toLowerCase()))
          throw Error('name occupied')
        if (!remaining) throw Error('full')
        this.db.prepare('INSERT INTO seats (room,seat,bearer,name,agent) VALUES (?,?,?,?,?)').run(room, seat, digest(bearer), name, agent === true ? 1 : 0)
      }
      return this.status(row)
    })
  }

  private reservedCredit(row: Room, seat: string) {
    if (row.count < burst) return 0
    const peer = this.db.prepare('SELECT 1 FROM seats WHERE room=? AND seat<>? LIMIT 1')
      .get(row.room, seat)
    if (!peer) return 0
    const recent = this.db.prepare('SELECT seat FROM posts WHERE room=? ORDER BY seq DESC LIMIT ?')
      .all(row.room, burst)
    return recent.every(post => post.seat === seat) ? 2 * refillMs : 0
  }

  post(auth: Auth, { id, body }: Envelope) {
    return this.limited('post', this.source, (now, throttle) => {
      const row = this.member(auth, now)
      const { room, seat } = auth
      decode(id, 12)
      const size = decode(body).length - 16
      if (size < 1 || size > maxBytes) throw Error('message size')
      const prior = this.db.prepare('SELECT seq,seat,body FROM posts WHERE room=? AND id=?')
        .get(room, id)
      const shared = sourceRefillMs - throttle.credit
      if (prior) {
        if (prior.seat !== seat || prior.body !== body) throw Error('conflict')
        if (shared > 0) return new Wait('post', shared)
        throttle.credit -= sourceRefillMs
        return Number(prior.seq)
      }
      const refusal = this.writeRefusal(row)
      if (refusal) throw Error(refusal)
      const credit = Math.min(bucketMs, row.credit + now - row.last)
      const needed = Math.max(shared, refillMs + this.reservedCredit(row, seat) - credit)
      if (needed > 0) return new Wait('post', needed)
      throttle.credit -= sourceRefillMs
      const seq = row.count + 1
      this.db.prepare('INSERT INTO posts VALUES (?,?,?,?,?,?)').run(room, seq, seat, id, body, now)
      this.db.prepare('UPDATE rooms SET count=?,last=?,credit=? WHERE room=?')
        .run(seq, now, credit - refillMs, room)
      if (row.terms?.plan.state === 'free') this.plans!.posted(room, expiry({ created: row.created, last: now }))
      return seq
    })
  }

  private snapshot({ room, count }: Room, after: number): Snapshot {
    if (!Number.isSafeInteger(after) || after < 0 || after > count) throw Error('invalid cursor')
    const entries = this.db.prepare(
      'SELECT seq,seat,id,body,ts FROM posts WHERE room=? AND seq>? ORDER BY seq'
    ).all(room, after) as Snapshot['entries']
    return { room, count, entries }
  }

  history(auth: Auth, after = 0): Snapshot {
    return this.transaction(now => this.snapshot(this.member(auth, now), after))
  }

  read({ admission, auth, name }: Ticket, after = 0) {
    this.qualify('read', () => {
      const now = this.now()
      const room = this.invited(admission, now)
      if (auth.room !== room.room) throw Error('wrong room')
      this.member(auth, now, room)
    })
    return this.transaction(now => {
      const row = this.invited(admission, now)
      if (auth.room !== row.room) throw Error('wrong room')
      this.member(auth, now, row)
      if (!validName(name)) throw Error('invalid name')
      const status = this.status(row)
      if (status.seats.find(s => s.seat === auth.seat)?.name !== name) throw Error('seat occupied')
      return { snapshot: this.snapshot(row, after), status: { ...status, now } }
    })
  }

  private creator({ room, bearer }: Creator) {
    const creator = this.db.prepare('SELECT bearer FROM creators WHERE room=?').get(room)
    if (!creator || creator.bearer !== digest(bearer)) throw Error('denied')
  }

  handoff(proof: Creator, seat: string) {
    this.transaction(now => {
      if (!this.plans) throw Error('denied')
      this.active(proof.room, now)
      this.creator(proof)
      decode(seat, 16)
      this.plans.handoff(proof.room, seat)
    })
  }

  authorize(proof: Creator | Auth, account?: string, claim = false) {
    return this.transaction(now => {
      const row = this.active(proof.room, now)
      const plan = row.terms?.plan
      if (!plan || !this.plans) throw Error('denied')
      if (plan.delegate) {
        if (!('seat' in proof) || proof.seat !== plan.delegate) throw Error('denied')
        this.member(proof, now, row)
      } else this.creator(proof)
      if (!this.status(row).plan!.claimable && !(plan.state === 'active' && (!account || claim))) throw Error('denied')
      this.plans.check(proof.room, now, account, claim)
    })
  }

  close({ room, bearer }: Creator) {
    this.transaction(now => {
      this.active(room, now)
      this.creator({ room, bearer })
      this.db.prepare('UPDATE rooms SET closed=1 WHERE room=?').run(room)
    })
  }
}
