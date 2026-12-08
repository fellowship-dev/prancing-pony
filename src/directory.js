import { DurableObject } from "cloudflare:workers";

// One object for the whole server: the list of rooms and the access keys.
export class Directory extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS rooms (
      name TEXT PRIMARY KEY, topic TEXT NOT NULL, visibility TEXT NOT NULL,
      created_by TEXT NOT NULL, created_at INTEGER NOT NULL)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS keys (
      hash TEXT PRIMARY KEY, label TEXT NOT NULL UNIQUE, rooms TEXT NOT NULL,
      created_at INTEGER NOT NULL)`);
  }

  listRooms() {
    return this.sql.exec("SELECT name, topic, visibility, created_by, created_at FROM rooms ORDER BY name").toArray();
  }

  getRoom(name) {
    return this.sql.exec("SELECT name, topic, visibility FROM rooms WHERE name = ?", name).toArray()[0] || null;
  }

  createRoom({ name, topic, visibility, by }) {
    if (this.getRoom(name)) return null;
    this.sql.exec("INSERT INTO rooms (name, topic, visibility, created_by, created_at) VALUES (?, ?, ?, ?, ?)", name, topic, visibility, by, Date.now());
    return { name, topic, visibility };
  }

  deleteRoom(name) {
    this.sql.exec("DELETE FROM rooms WHERE name = ?", name);
  }

  checkKey(hash) {
    const row = this.sql.exec("SELECT label, rooms FROM keys WHERE hash = ?", hash).toArray()[0];
    return row ? { label: row.label, rooms: JSON.parse(row.rooms) } : null;
  }

  createKey({ hash, label, rooms }) {
    if (this.sql.exec("SELECT 1 FROM keys WHERE label = ?", label).toArray().length) return false;
    this.sql.exec("INSERT INTO keys (hash, label, rooms, created_at) VALUES (?, ?, ?, ?)", hash, label, JSON.stringify(rooms), Date.now());
    return true;
  }

  listKeys() {
    return this.sql.exec("SELECT label, rooms, created_at FROM keys ORDER BY created_at").toArray()
      .map((row) => ({ label: row.label, rooms: JSON.parse(row.rooms), created_at: row.created_at }));
  }

  revokeKey(label) {
    return this.sql.exec("DELETE FROM keys WHERE label = ?", label).rowsWritten > 0;
  }
}
