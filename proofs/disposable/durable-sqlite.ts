// The relay only uses this synchronous subset of DatabaseSync. Each call
// consumes its cursor before returning, as a Node statement does.
type Value = string | number | null
type Row = Record<string, Value>
export interface Storage {
  sql: {
    exec(query: string, ...bindings: Value[]): Iterable<Row> & { toArray(): Row[] }
  }
  transactionSync<T>(run: () => T): T
}

let opening: Storage | undefined
export function withStorage<T>(storage: Storage, construct: () => T): T {
  if (opening) throw Error('Nested relay construction')
  opening = storage
  try { return construct() }
  finally { opening = undefined }
}

export class DatabaseSync {
  private readonly storage: Storage
  private inTransaction = false
  constructor(_path: string) {
    if (!opening) throw Error('Durable Object storage required')
    this.storage = opening
  }

  transaction<T>(run: () => T): T {
    return this.storage.transactionSync(() => {
      this.inTransaction = true
      try { return run() }
      finally { this.inTransaction = false }
    })
  }

  exec(query: string) {
    const statement = query.trim()
    if (['BEGIN IMMEDIATE', 'COMMIT', 'ROLLBACK'].includes(statement)) {
      if (!this.inTransaction) throw Error('Relay transaction outside Durable Object transaction')
      return
    }

    // Cloudflare owns SQLite's writer locking and deletion policy.
    if (/^PRAGMA busy_timeout=(0|5000)$/.test(statement)) return
    this.storage.sql.exec(statement.replace(/^PRAGMA secure_delete=ON;\s*/, '')).toArray()
  }

  prepare(query: string) {
    const rows = (...bindings: Value[]) => {
      if (query === 'SELECT name FROM pragma_table_info(?) WHERE name=?') {
        const [table, column] = bindings
        if (table !== 'seats' && table !== 'posts' && table !== 'rooms') throw Error('Unknown relay table')
        return this.storage.sql.exec('PRAGMA table_info(' + table + ')').toArray()
          .filter(row => row.name === column)
      }
      return this.storage.sql.exec(query, ...bindings).toArray()
    }
    return {
      all: rows,
      get: (...bindings: Value[]) => rows(...bindings)[0],
      run: (...bindings: Value[]) => { rows(...bindings) }
    }
  }

  close() {}
}
