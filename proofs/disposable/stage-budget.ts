import type { Storage } from './durable-sqlite.ts'

// One durable relay serializes reservations across every edge and restart.
// Charge attempts before dispatch so malformed requests and concurrent retries
// cannot increase the number of writes. No state allocated for a rejected source.
export function reserveStage(storage: Storage, source: string, op: string, now: number) {
  const minute = 60000
  const hour = 60 * minute
  const next = (width: number) => now - now % width + width
  const limits: [string, number, number][] = [
    ['all', 600, next(minute)], ['all:' + source, 180, next(minute)]
  ]
  if (op === 'create') limits.push(['create', 12, next(hour)], ['create:' + source, 4, next(hour)])
  if (op === 'post') limits.push(['post', 60, next(minute)], ['post:' + source, 20, next(minute)])
  return storage.transactionSync(() => {
    const sql = storage.sql
    sql.exec('CREATE TABLE IF NOT EXISTS stage_limits (scope TEXT PRIMARY KEY, used INTEGER, until_ms INTEGER) STRICT')
    sql.exec('CREATE INDEX IF NOT EXISTS stage_expiry ON stage_limits(until_ms)')
    sql.exec('DELETE FROM stage_limits WHERE until_ms<=?', now)
    // The free relay deliberately preserves spent IDs forever. Fail closed
    // after 1M reservations (~9.5 years even under sustained saturation).
    sql.exec('CREATE TABLE IF NOT EXISTS stage_total (id INTEGER PRIMARY KEY, used INTEGER) STRICT')
    if (op === 'create' && sql.exec('SELECT 1 FROM stage_total WHERE used >= 1000000').toArray().length)
      return 3600
    let retry = 0
    for (const [scope, cap, end] of limits) {
      if (sql.exec('SELECT 1 FROM stage_limits WHERE scope=? AND until_ms>=? AND used>=?', scope, end, cap).toArray().length)
        retry = Math.max(retry, end - now)
    }
    if (retry) return Math.ceil(retry / 1000)
    for (const [scope, , end] of limits) {
      sql.exec(`INSERT INTO stage_limits VALUES (?,1,?) ON CONFLICT(scope) DO UPDATE SET
        used=CASE WHEN until_ms<excluded.until_ms THEN 1 ELSE used+1 END,
        until_ms=max(until_ms,excluded.until_ms)`, scope, end)
    }
    if (op === 'create') sql.exec('INSERT INTO stage_total VALUES (1,1) ON CONFLICT(id) DO UPDATE SET used=used+1')
    return 0
  })
}
