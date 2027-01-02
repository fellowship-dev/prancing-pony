import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

const COOKIE = "pony_account";
const SESSION_SECONDS = 7 * 24 * 60 * 60;
const WINDOW_MS = 15 * 60 * 1000;
const USER_LIMIT = 8;
const SOURCE_LIMIT = 24;
const MAX_ACTIVE_HASHES = 4;
const RANDOM_VALUE = /^[a-f0-9]{64}$/;
const DUMMY_SALT = randomBytes(16);
const DUMMY_HASH = Buffer.alloc(32);
let activeHashes = 0;

const digest = (value: string) => createHash("sha256").update(value).digest("hex");

function passwordHash(password: string, salt: Uint8Array): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

function sessionDigest(header: string): string | undefined {
  if (header.length > 8192) return undefined;
  const values = header.split(";").map((part) => part.trim())
    .filter((part) => part.startsWith(COOKIE + "="));
  if (values.length !== 1) return undefined;
  const value = values[0].slice(COOKIE.length + 1);
  return RANDOM_VALUE.test(value) ? digest(value) : undefined;
}

function cookie(value: string, seconds: number, secure: boolean): string {
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${seconds}${secure ? "; Secure" : ""}`;
}

/**
 * Private SQLite proof. Schema creation can share the relay startup transaction.
 * authenticate returns an opaque account ID and Set-Cookie value. Use a stable,
 * server-resolved source for throttling and set secure=false only for local HTTP
 * loopback. Validate request size, shape and origin at the HTTP boundary. Map all
 * authentication failures to the same public response without echoing inputs.
 * Usernames are ASCII and case-insensitive. Passwords are exact UTF-8, 12–256
 * bytes. Budgets are per source and per username, shared by signup and login.
 * current and logout take the raw Cookie header (empty string if absent).
 * Sessions have a fixed seven-day lifetime. Authentication replaces the session
 * from previousCookie when supplied. Logout revokes the presented session
 * and returns a clearing Set-Cookie value. Keep proof and hosted stores separate.
 */
export class Accounts {
  private readonly db: DatabaseSync;
  private readonly now: () => number;

  constructor(db: DatabaseSync, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
    db.exec(`
      CREATE TABLE IF NOT EXISTS proof_accounts (
        id TEXT PRIMARY KEY NOT NULL,
        username TEXT UNIQUE NOT NULL,
        salt BLOB NOT NULL,
        verifier BLOB NOT NULL
      );
      CREATE TABLE IF NOT EXISTS proof_account_sessions (
        digest TEXT PRIMARY KEY NOT NULL,
        account_id TEXT NOT NULL REFERENCES proof_accounts(id),
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS proof_account_session_expiry ON proof_account_sessions(expires_at);
      CREATE TABLE IF NOT EXISTS proof_account_attempts (
        bucket TEXT PRIMARY KEY NOT NULL,
        expires_at INTEGER NOT NULL,
        attempts INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS proof_account_attempt_expiry ON proof_account_attempts(expires_at);
    `);
  }

  private allow(windowMs: number, buckets: [string, number][]) {
    const start = this.now();
    let allowed = false;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("DELETE FROM proof_account_attempts WHERE expires_at <= ?").run(start);
      const attempt = this.db.prepare(`
        INSERT INTO proof_account_attempts(bucket, expires_at, attempts) VALUES (?, ?, 1)
        ON CONFLICT(bucket) DO UPDATE SET attempts = attempts + 1 WHERE attempts < ?
      `);
      allowed = buckets.every(([key, limit]) =>
        Boolean(attempt.run(key, start + windowMs, limit).changes));
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }

    return allowed;
  }

  allowBilling(account: string, source: string) {
    return this.allow(60_000, [["billing-host:" + digest(account), 12], ["billing-source:" + digest(source), 48]]);
  }

  async authenticate(
    action: "signup" | "login", username: string, password: string, source: string, secure: boolean,
    previousCookie = "",
  ): Promise<{ account: string; cookie: string }> {
    const refused = () => new Error("Authentication failed");
    if ((action !== "login" && action !== "signup") || typeof username !== "string" ||
        typeof password !== "string" || typeof source !== "string" ||
        username.length > 32 || password.length > 256 || !source.length || source.length > 256) {
      throw refused();
    }
    if (!/^[A-Za-z0-9_]{3,32}$/.test(username)) throw refused();
    const name = username.toLowerCase();
    const bytes = Buffer.byteLength(password);
    if (bytes < 12 || bytes > 256 || !password.isWellFormed()) throw refused();
    if (activeHashes >= MAX_ACTIVE_HASHES) throw refused();

    if (!this.allow(WINDOW_MS, [["source:" + digest(source), SOURCE_LIMIT], ["user:" + digest(name), USER_LIMIT]]))
      throw refused();

    const existing = this.db.prepare("SELECT id, salt, verifier FROM proof_accounts WHERE username = ?")
      .get(name) as { id: string; salt: Uint8Array; verifier: Uint8Array } | undefined;
    const salt = action === "signup" ? randomBytes(16) : existing?.salt ?? DUMMY_SALT;
    let verifier: Buffer;
    activeHashes++;
    try {
      verifier = await passwordHash(password, salt);
    } finally {
      activeHashes--;
    }

    const match = timingSafeEqual(verifier, existing?.verifier ?? DUMMY_HASH);
    if (action === "login" && (!existing || !match)) throw refused();
    if (action === "signup" && existing) throw refused();
    const account = existing?.id ?? randomBytes(32).toString("hex");
    const token = randomBytes(32).toString("hex");
    const issuedAt = this.now();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (action === "signup") {
        const result = this.db.prepare(`
          INSERT INTO proof_accounts(id, username, salt, verifier) VALUES (?, ?, ?, ?)
          ON CONFLICT(username) DO NOTHING
        `).run(account, name, salt, verifier);
        if (!result.changes) throw refused();
      }
      const previous = sessionDigest(previousCookie);
      if (previous) this.db.prepare("DELETE FROM proof_account_sessions WHERE digest = ?").run(previous);
      this.db.prepare("DELETE FROM proof_account_sessions WHERE expires_at <= ?").run(issuedAt);
      this.db.prepare("INSERT INTO proof_account_sessions VALUES (?, ?, ?)")
        .run(digest(token), account, issuedAt + SESSION_SECONDS * 1000);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return { account, cookie: cookie(token, SESSION_SECONDS, secure) };
  }

  current(cookieHeader: string): string | undefined {
    const token = sessionDigest(cookieHeader);
    if (!token) return undefined;
    const session = this.db.prepare("SELECT account_id FROM proof_account_sessions WHERE digest = ? AND expires_at > ?")
      .get(token, this.now());
    return session?.account_id as string | undefined;
  }

  logout(cookieHeader: string, secure: boolean): string {
    const token = sessionDigest(cookieHeader);
    if (token) this.db.prepare("DELETE FROM proof_account_sessions WHERE digest = ?").run(token);
    return cookie("", 0, secure);
  }
}
