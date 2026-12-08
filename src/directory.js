import { DurableObject } from "cloudflare:workers";

// One object for the whole server: the list of rooms and the access keys.
export class Directory extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS rooms (
      name TEXT PRIMARY KEY, topic TEXT NOT NULL, visibility TEXT NOT NULL,
      created_by TEXT NOT NULL, created_at INTEGER NOT NULL)`);
    this.sql.exec("CREATE TABLE IF NOT EXISTS nicks (nick TEXT PRIMARY KEY, holder TEXT NOT NULL, ts INTEGER NOT NULL)");
    this.sql.exec(`CREATE TABLE IF NOT EXISTS invites (
      hash TEXT PRIMARY KEY, label TEXT NOT NULL, rooms TEXT NOT NULL,
      password TEXT, uses_left INTEGER NOT NULL, expires_at INTEGER NOT NULL)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS keys (
      hash TEXT PRIMARY KEY, label TEXT NOT NULL UNIQUE, rooms TEXT NOT NULL,
      created_at INTEGER NOT NULL)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS pushes (
      nick TEXT NOT NULL, endpoint TEXT NOT NULL, holder TEXT NOT NULL,
      p256dh TEXT NOT NULL, auth TEXT NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY (nick, endpoint))`);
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

  // A name is free or already this holder's. It stays theirs until their
  // key is revoked.
  claimNick(nick, holder) {
    const row = this.sql.exec("SELECT holder FROM nicks WHERE nick = ?", nick).toArray()[0];
    if (row && row.holder !== holder) return false;
    this.sql.exec("INSERT INTO nicks (nick, holder, ts) VALUES (?, ?, ?) ON CONFLICT(nick) DO UPDATE SET holder = excluded.holder, ts = excluded.ts", nick, holder, Date.now());
    return true;
  }

  createInvite({ hash, label, rooms, password, uses, expiresAt }) {
    this.sql.exec("DELETE FROM invites WHERE expires_at < ? OR uses_left < 1", Date.now());
    this.sql.exec("INSERT INTO invites (hash, label, rooms, password, uses_left, expires_at) VALUES (?, ?, ?, ?, ?, ?)", hash, label, JSON.stringify(rooms), password, uses, expiresAt);
  }

  // Spends one use of an invite. Returns what it grants, or why not.
  redeemInvite({ hash, password }) {
    const row = this.sql.exec("SELECT label, rooms, password, uses_left, expires_at FROM invites WHERE hash = ?", hash).toArray()[0];
    if (!row || row.uses_left < 1 || row.expires_at < Date.now()) return { error: "this invitation is not valid any more" };
    if (row.password && row.password !== password) return { error: "wrong password", needsPassword: true };
    this.sql.exec("UPDATE invites SET uses_left = uses_left - 1 WHERE hash = ?", hash);
    return { label: row.label, rooms: JSON.parse(row.rooms) };
  }

  // The names a key holds, most recently taken or used first.
  namesOf(holder) {
    return this.sql.exec("SELECT nick FROM nicks WHERE holder = ? ORDER BY ts DESC, rowid DESC LIMIT 20", holder).toArray().map((row) => row.nick);
  }

  listKeys() {
    return this.sql.exec("SELECT label, rooms, created_at FROM keys ORDER BY created_at").toArray()
      .map((row) => ({ label: row.label, rooms: JSON.parse(row.rooms), created_at: row.created_at }));
  }

  // A browser that wants to be told when its name is mentioned. A name
  // may have several devices; it keeps its five most recent.
  addPush({ nick, endpoint, holder, p256dh, auth }) {
    this.sql.exec("INSERT OR REPLACE INTO pushes (nick, endpoint, holder, p256dh, auth, ts) VALUES (?, ?, ?, ?, ?, ?)", nick, endpoint, holder, p256dh, auth, Date.now());
    this.sql.exec("DELETE FROM pushes WHERE nick = ? AND endpoint NOT IN (SELECT endpoint FROM pushes WHERE nick = ? ORDER BY ts DESC, rowid DESC LIMIT 5)", nick, nick);
  }

  dropPush(nick, endpoint) {
    return this.sql.exec("DELETE FROM pushes WHERE nick = ? AND endpoint = ?", nick, endpoint).rowsWritten > 0;
  }

  // Every subscription whose holder may see this room. The caller decides
  // which of them the line mentions.
  pushesFor(room) {
    const found = this.getRoom(room);
    if (!found) return [];
    return this.sql.exec("SELECT nick, endpoint, holder, p256dh, auth FROM pushes").toArray().filter((row) => {
      if (row.holder === "owner" || found.visibility === "public") return true;
      const key = this.sql.exec("SELECT rooms FROM keys WHERE label = ?", row.holder).toArray()[0];
      return !!key && JSON.parse(key.rooms).includes(room);
    });
  }

  revokeKey(label) {
    this.sql.exec("DELETE FROM nicks WHERE holder = ?", label);
    this.sql.exec("DELETE FROM pushes WHERE holder = ?", label);
    return this.sql.exec("DELETE FROM keys WHERE label = ?", label).rowsWritten > 0;
  }
}
