type Value = string | number;

export interface HomeStorage {
  sql: {
    exec<Row extends Record<string, Value>>(query: string, ...params: Value[]): { toArray(): Row[] };
  };
  transactionSync<T>(step: () => T): T;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
export const PROOF_MS = 10 * MINUTE;
export const SESSION_MS = 12 * HOUR;
const IDLE_MS = HOUR;
const GUESSES = 5;
const SENDS_PER_ADDRESS = 3;
const SENDS_PER_NETWORK = 5;
const SENDS_PER_DAY = 200;

type Proof = {
  challenge_id: string;
  email_hash: string;
  code_hash: string;
  expires_at: number;
  tries: number;
  sent: number;
};

type Session = {
  account_id: string;
  expires_at: number;
  idle_until: number;
};

export interface HomeInviteSelection {
  workspace: string;
  origin: string;
  receiptHash: string;
  attemptHash: string;
  room?: string;
}

export interface HomeWorkspaceLink {
  workspace: string;
  title: string;
  origin: string;
  holder: string;
  name: string;
}

export interface HomePrincipal {
  accountId: string;
}

export interface HomeProfile {
  handle: string;
  hasPicture: boolean;
}

export class HomeStore {
  private readonly storage: HomeStorage;

  constructor(storage: HomeStorage) {
    this.storage = storage;
    this.storage.sql.exec(`CREATE TABLE IF NOT EXISTS home_accounts (
      email_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL UNIQUE
    )`);
    this.storage.sql.exec(`CREATE TABLE IF NOT EXISTS home_attempts (
      browser_hash TEXT PRIMARY KEY, challenge_id TEXT NOT NULL UNIQUE, email_hash TEXT NOT NULL,
      code_hash TEXT NOT NULL, expires_at INTEGER NOT NULL, tries INTEGER NOT NULL, sent INTEGER NOT NULL
    )`);
    this.storage.sql.exec(`CREATE TABLE IF NOT EXISTS home_sessions (
      browser_hash TEXT PRIMARY KEY, attempt_hash TEXT NOT NULL UNIQUE,
      account_id TEXT NOT NULL REFERENCES home_accounts(account_id),
      expires_at INTEGER NOT NULL, idle_until INTEGER NOT NULL
    )`);
    this.storage.sql.exec(`CREATE TABLE IF NOT EXISTS home_invite_selections (
      browser_hash TEXT PRIMARY KEY REFERENCES home_sessions(browser_hash) ON DELETE CASCADE,
      selection TEXT NOT NULL
    )`);
    this.storage.sql.exec(`CREATE TABLE IF NOT EXISTS home_workspace_links (
      account_id TEXT NOT NULL REFERENCES home_accounts(account_id), origin TEXT NOT NULL, holder TEXT NOT NULL,
      workspace TEXT NOT NULL, title TEXT NOT NULL, name TEXT NOT NULL, linked_at INTEGER NOT NULL,
      PRIMARY KEY (account_id, origin, holder)
    )`);
    this.storage.sql.exec(`CREATE TABLE IF NOT EXISTS home_code_sends (
      address_bucket TEXT NOT NULL, network_bucket TEXT NOT NULL, sent_at INTEGER NOT NULL
    )`);
    this.storage.sql.exec(`CREATE TABLE IF NOT EXISTS home_profiles (
      account_id TEXT PRIMARY KEY REFERENCES home_accounts(account_id),
      handle TEXT NOT NULL UNIQUE, picture TEXT NOT NULL DEFAULT ''
    )`);
  }

  private proof(browser: string, now: number): Proof | undefined {
    return this.storage.sql.exec<Proof>(
      "SELECT challenge_id, email_hash, code_hash, expires_at, tries, sent FROM home_attempts WHERE browser_hash = ? AND expires_at > ?",
      browser, now,
    ).toArray()[0];
  }

  private session(browser: string, now: number): Session | undefined {
    return this.storage.sql.exec<Session>(
      `SELECT account_id, expires_at, idle_until FROM home_sessions
       WHERE browser_hash = ? AND expires_at > ? AND idle_until > ?`,
      browser, now, now,
    ).toArray()[0];
  }

  issue(browser: string, fresh: boolean, challenge: string, email: string, code: string, address: string, network: string, now: number): { expiresAt: number } | 401 | 409 | 429 | "full" {
    return this.storage.transactionSync(() => {
      if (this.session(browser, now)) return 409;
      const attempt = this.proof(browser, now);
      if (!fresh && !attempt) return 401;
      const sql = this.storage.sql;
      sql.exec("DELETE FROM home_code_sends WHERE sent_at <= ?", now - DAY);
      sql.exec("DELETE FROM home_attempts WHERE expires_at <= ?", now);
      sql.exec("DELETE FROM home_sessions WHERE expires_at <= ? OR idle_until <= ?", now, now);
      const [usage] = sql.exec<{ total: number; addresses: number; networks: number }>(
        `SELECT COUNT(*) AS total,
          COUNT(CASE WHEN address_bucket = ? AND sent_at > ? THEN 1 END) AS addresses,
          COUNT(CASE WHEN network_bucket = ? AND sent_at > ? THEN 1 END) AS networks
         FROM home_code_sends`,
        address, now - HOUR, network, now - HOUR,
      ).toArray();
      if (usage.addresses >= SENDS_PER_ADDRESS || usage.networks >= SENDS_PER_NETWORK) return 429;
      if (usage.total >= SENDS_PER_DAY) return "full";

      sql.exec("INSERT INTO home_code_sends VALUES (?, ?, ?)", address, network, now);
      const expiresAt = attempt?.expires_at ?? now + PROOF_MS;
      sql.exec("INSERT OR REPLACE INTO home_attempts VALUES (?, ?, ?, ?, ?, 0, 0)", browser, challenge, email, code, expiresAt);
      return { expiresAt };
    });
  }

  markSent(browser: string, challenge: string, now: number): boolean {
    return this.storage.sql.exec<{ challenge_id: string }>(
      "UPDATE home_attempts SET sent = 1 WHERE browser_hash = ? AND challenge_id = ? AND expires_at > ? RETURNING challenge_id",
      browser, challenge, now,
    ).toArray().length === 1;
  }

  redeem(browser: string, challenge: string, newBrowser: string, newAccount: string, now: number, matches: (expected: string) => boolean): HomePrincipal & { created: boolean } | 401 | 429 {
    return this.storage.transactionSync(() => {
      const proof = this.proof(browser, now);
      if (!proof || proof.challenge_id !== challenge || !proof.sent) return 401;
      if (proof.tries >= GUESSES) return 429;
      const sql = this.storage.sql;
      if (!matches(proof.code_hash)) {
        sql.exec("UPDATE home_attempts SET tries = tries + 1 WHERE browser_hash = ?", browser);
        return 401;
      }

      const created = sql.exec<{ account_id: string }>(
        "INSERT INTO home_accounts VALUES (?, ?) ON CONFLICT(email_hash) DO NOTHING RETURNING account_id", proof.email_hash, newAccount,
      ).toArray().length === 1;
      const [{ account_id: accountId }] = sql.exec<{ account_id: string }>(
        "SELECT account_id FROM home_accounts WHERE email_hash = ?", proof.email_hash,
      ).toArray();
      sql.exec("DELETE FROM home_attempts WHERE browser_hash = ?", browser);
      sql.exec("INSERT INTO home_sessions VALUES (?, ?, ?, ?, ?)", newBrowser, browser, accountId, now + SESSION_MS, now + IDLE_MS);
      return { accountId, created };
    });
  }

  authenticate(browser: string, now: number): HomePrincipal | null {
    return this.storage.transactionSync(() => {
      const session = this.session(browser, now);
      if (!session) return null;
      this.storage.sql.exec(
        "UPDATE home_sessions SET idle_until = ? WHERE browser_hash = ?",
        Math.min(now + IDLE_MS, session.expires_at), browser,
      );
      return { accountId: session.account_id };
    });
  }

  signInRecipient(emailHash: string): { handle: string } | null {
    return this.storage.sql.exec<{ handle: string }>(
      `SELECT COALESCE(home_profiles.handle, '') AS handle
       FROM home_accounts LEFT JOIN home_profiles USING (account_id)
       WHERE home_accounts.email_hash = ?`, emailHash,
    ).toArray()[0] ?? null;
  }

  profile(accountId: string): HomeProfile | null {
    const [row] = this.storage.sql.exec<{ handle: string; has_picture: number }>(
      "SELECT handle, picture <> '' AS has_picture FROM home_profiles WHERE account_id = ?", accountId,
    ).toArray();
    return row ? { handle: row.handle, hasPicture: !!row.has_picture } : null;
  }

  picture(accountId: string): string {
    return this.storage.sql.exec<{ picture: string }>(
      "SELECT picture FROM home_profiles WHERE account_id = ?", accountId,
    ).toArray()[0]?.picture ?? "";
  }

  keepProfile(accountId: string, handle: string, picture?: string): boolean {
    return this.storage.transactionSync(() => {
      const sql = this.storage.sql;
      if (sql.exec(
        "SELECT 1 FROM home_profiles WHERE handle = ? AND account_id <> ?", handle, accountId,
      ).toArray().length) return false;
      sql.exec(
        `INSERT INTO home_profiles (account_id, handle, picture) VALUES (?, ?, ?)
         ON CONFLICT(account_id) DO UPDATE SET handle = excluded.handle, picture = excluded.picture`,
        accountId, handle, picture ?? this.picture(accountId),
      );
      return true;
    });
  }

  inviteSelection(browser: string, now: number, selection?: HomeInviteSelection): HomeInviteSelection | null {
    const sql = this.storage.sql;
    const active = "SELECT browser_hash FROM home_sessions WHERE browser_hash = ? AND expires_at > ? AND idle_until > ?";
    const [row] = selection
      ? sql.exec<{ selection: string }>(
        `INSERT INTO home_invite_selections (browser_hash, selection)
         SELECT browser_hash, ? FROM home_sessions WHERE browser_hash IN (${active})
         ON CONFLICT(browser_hash) DO UPDATE SET selection = excluded.selection RETURNING selection`,
        JSON.stringify(selection), browser, now, now,
      ).toArray()
      : sql.exec<{ selection: string }>(
        `SELECT selection FROM home_invite_selections WHERE browser_hash IN (${active})`, browser, now, now,
      ).toArray();
    return row ? JSON.parse(row.selection) : null;
  }

  keepWorkspaceLink(accountId: string, { workspace, title, origin, holder, name }: HomeWorkspaceLink, now: number): void {
    this.storage.sql.exec(
      `INSERT INTO home_workspace_links (account_id, origin, holder, workspace, title, name, linked_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(account_id, origin, holder) DO UPDATE SET workspace = excluded.workspace, title = excluded.title, name = excluded.name`,
      accountId, origin, holder, workspace, title, name, now,
    );
  }

  workspaceLinks(accountId: string): HomeWorkspaceLink[] {
    return this.storage.sql.exec<{ workspace: string; title: string; origin: string; holder: string; name: string }>(
      "SELECT workspace, title, origin, holder, name FROM home_workspace_links WHERE account_id = ? ORDER BY linked_at, origin, holder", accountId,
    ).toArray();
  }

  removeWorkspaceLink(accountId: string, origin: string, holder: string): boolean {
    return this.storage.sql.exec<{ holder: string }>(
      "DELETE FROM home_workspace_links WHERE account_id = ? AND origin = ? AND holder = ? RETURNING holder", accountId, origin, holder,
    ).toArray().length === 1;
  }

  logout(browser: string): void {
    this.storage.transactionSync(() => {
      this.storage.sql.exec("DELETE FROM home_attempts WHERE browser_hash = ?", browser);
      this.storage.sql.exec("DELETE FROM home_sessions WHERE browser_hash = ? OR attempt_hash = ?", browser, browser);
    });
  }
}
