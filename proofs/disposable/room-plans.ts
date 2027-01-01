import type { DatabaseSync } from 'node:sqlite'
import { capacity, maxPosts, historyLimit } from './protocol.ts'
import type { Plan } from './protocol.ts'

// Private rehearsal settings. The wire ceiling also bounds a late reader's work.
export const rehearsal = {
  freePosts: maxPosts, paidPosts: 1500, paidSeats: 6,
  claimMs: 60 * 60_000, restoreMs: 24 * 60 * 60_000
}
const retryMs = 15 * 60_000
type Policy = typeof rehearsal
type Access = { active: boolean, until: number }
type Record = { account: string | null, delegate: string | null, until: number, erase: number }

export class RoomPlans {
  private db: DatabaseSync
  private access: (account: string) => Access
  private limits: Policy

  constructor(db: DatabaseSync, access: (account: string) => Access, overrides: Partial<Policy> = {}) {
    this.db = db
    this.access = access
    const p = this.limits = { ...rehearsal, ...overrides }
    if (!Object.values(p).every(n => Number.isSafeInteger(n) && n > 0) ||
        p.freePosts > maxPosts || p.paidPosts <= p.freePosts || p.paidPosts > historyLimit ||
        p.paidSeats <= capacity || p.paidSeats > 16 || Math.max(p.claimMs,p.restoreMs) > 30 * 86400000)
      throw Error('invalid claim policy')
    db.exec(`CREATE TABLE IF NOT EXISTS plans (
      room TEXT PRIMARY KEY, account TEXT, delegate TEXT, until INTEGER NOT NULL, erase INTEGER NOT NULL,
      recheck INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE INDEX IF NOT EXISTS plan_account ON plans(account);
    CREATE INDEX IF NOT EXISTS plan_recheck ON plans(recheck) WHERE recheck>0;
    CREATE INDEX IF NOT EXISTS plan_erase ON plans(erase)`)
    if (db.prepare("SELECT 1 FROM rooms LEFT JOIN plans USING(room) WHERE admission>'' AND erase IS NULL LIMIT 1").get())
      throw Error('missing plan for an existing room')
  }

  open(room: string, expiry: number) {
    this.db.prepare('INSERT INTO plans(room,until,erase) VALUES(?,0,?)').run(room, expiry + this.limits.claimMs)
  }

  posted(room: string, expiry: number) {
    this.db.prepare('UPDATE plans SET erase=? WHERE room=? AND account IS NULL').run(expiry + this.limits.claimMs, room)
  }

  claimedRooms(account: string, now: number) {
    return this.db.prepare(`
      SELECT rooms.room, rooms.count, plans.until > ? AS active
      FROM plans JOIN rooms USING(room)
      WHERE plans.account = ? AND plans.erase > ? AND rooms.closed = 0 AND rooms.admission <> ''
      ORDER BY rooms.last DESC, rooms.room
    `).all(now, account, now).map(row => ({
      room: String(row.room), count: Number(row.count), active: row.active === 1
    }))
  }

  ended(now: number, batch: number) {
    return this.db.prepare('SELECT room FROM plans JOIN rooms USING(room) WHERE closed=1 OR erase<=? LIMIT ?')
      .all(now, batch)
  }

  // One provider read per host even when several rooms reach the same cutoff.
  // Reserving the next attempt never moves the restoration or deletion time.
  renewalsDue(now: number) {
    const hosts = this.db.prepare(`SELECT account FROM plans JOIN rooms USING(room)
      WHERE closed=0 AND recheck>0 AND recheck<=? AND erase>? AND account IS NOT NULL
      GROUP BY account ORDER BY min(recheck), account LIMIT 4`).all(now, now)
    const reserve = this.db.prepare('UPDATE plans SET recheck=? WHERE account=? AND recheck>0 AND recheck<=?')
    for (const {account} of hosts) reserve.run(now + retryMs, account, now)
    return hosts.map(row => String(row.account))
  }

  forget(room: string) {
    this.db.prepare('DELETE FROM plans WHERE room=?').run(room)
  }

  private record(room: string, now: number) {
    const row = this.db.prepare('SELECT * FROM plans WHERE room=? AND erase>?').get(room, now) as Record | undefined
    if (!row) throw Error('closed or expired')
    return row
  }

  inspect(room: string, count: number, expiry: number, now: number) {
    const row = this.record(room, now)
    const { freePosts, paidPosts, paidSeats } = this.limits
    const state = row.account ? now < row.until ? 'active' : 'lapsed' :
      count >= freePosts || now >= expiry ? 'blocked' : 'free'
    const plan: Plan = {
      state, claimable: state === 'blocked' || state === 'lapsed',
      postLimit: row.account ? paidPosts : freePosts, seatLimit: row.account ? paidSeats : capacity,
      ...(row.delegate && { delegate: row.delegate }),
      ...(state !== 'active' && { deleteAt: row.erase })
    }
    const expires = state === 'active' ? row.until : state === 'free' ? expiry : row.erase
    return { plan, expires }
  }

  // A named seat ID must come from the human over a separate trusted channel.
  // A name in a room is unverified. Only the creator may designate a seat, once.
  handoff(room: string, seat: string) {
    const changed = this.db.prepare(`UPDATE plans SET delegate=? WHERE room=? AND account IS NULL
      AND (delegate IS NULL OR delegate=?) AND EXISTS
      (SELECT 1 FROM seats WHERE room=? AND seat=? AND agent=0)`).run(seat,room,seat,room,seat)
    if (!changed.changes) throw Error('denied')
  }

  check(room: string, now: number, account?: string, claim = false) {
    const row = this.record(room, now)
    if (row.account && account && row.account !== account) throw Error('denied')
    if (!claim) return
    if (!account) throw Error('denied')
    const { active, until } = this.access(account)
    if (!active || until <= now) throw Error('denied')
    this.db.prepare('UPDATE plans SET account=?,until=?,erase=?,recheck=? WHERE room=?')
      .run(account, until, until + this.limits.restoreMs, until, room)
  }

  // Called inside the provider ledger transaction. An event must never extend
  // the restoration window of an already lapsed room or revive an ended one.
  changed(account: string, now: number) {
    const { active, until } = this.access(account)
    const through = active ? until : Math.min(now, until || now)
    this.db.prepare(`UPDATE plans SET until=?,erase=?,recheck=? WHERE account=? AND erase>?
      AND (? OR until>?)`).run(through, through + this.limits.restoreMs, active ? until : now + retryMs, account, now, Number(active), now)
  }
}
