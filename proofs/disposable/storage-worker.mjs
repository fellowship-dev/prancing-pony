// Private Miniflare binding. Commands come only from the comparison driver.
export default {
  fetch(request, env) {
    const id = env.ROOM.idFromName(new URL(request.url).pathname)
    return env.ROOM.get(id).fetch(request)
  }
}

export class Meter {
  constructor(state) { this.state = state }

  async fetch(request) {
    try {
      const statements = await request.json()
      const results = this.state.storage.transactionSync(() => statements.map(([query, args]) => {
        const cursor = this.state.storage.sql.exec(query, ...args)
        const rows = cursor.toArray()
        return { rows, read: cursor.rowsRead, written: cursor.rowsWritten }
      }))
      await this.state.storage.sync()
      return Response.json({ results, bytes: this.state.storage.sql.databaseSize })
    } catch {
      return new Response(null, { status: 500 })
    }
  }
}
