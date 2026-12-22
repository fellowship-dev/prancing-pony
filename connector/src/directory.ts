import type { HomeAgentStart, PendingHomeSeatInstallation } from "../../home/worker.ts";
import { Directory, sobrietyOf } from "../../src/directory.ts";
import { addressToGoBackTo, challengeOf, mcpDoorAt, randomHex, SCOPE } from "../../src/oauth.ts";
import { sha256 } from "../../src/records.ts";
import { approvalAt, callbackAt, homeBinding, pluginHomeBinding, tokenRequest, toolRequest, workspaceReviewHome, workspaces } from "./workspaces.ts";
import type { ConnectorEnv, Workspace } from "./workspaces.ts";

export const CODEX_CLIENT = "https://chatgpt.com/oauth/codex/client.json";
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const REVOCATION_LIMIT = 10;
// Older connectors must never treat an unfinished recovery as a new agent setup.
const recoveryKey = (id: string) => id + ":recovery";
const workspaceOwnerKey = (id: string) => id + ":workspace-owner";
export const INSTALLATION_SECONDS = 365 * 24 * 60 * 60;

type HomeStart = HomeAgentStart & { installation: string };
type HomeSetupRow = HomeStart & {
  expires: number;
  request: string;
  appName: string;
  phase: "install" | "approval" | "approved" | "denied";
};
type AgentChoice = { accountId: string; session: string; agent: string; name: string; runtime: "codex" | "other"; create: boolean };
type AgentSignIn = {
  browser: string; installation: string; app: string; back: string; decision: string;
  choice: string; approved: number; account: string; expires: number; firstCheckInAt: number | null;
};
type Exchange = Parameters<Directory["exchangeCode"]>[0];

type Browser = { browser: string; installation: string };
type WorkspaceConsent = Browser & { workspace: string; origin: string; verifier: string };
type Pending = WorkspaceConsent & { request: string };
type OwnerPending = WorkspaceConsent & { owner: string };
type OwnerConsentOutcome = { kind: "cancelled" | "linked" | "unavailable" | "revoked" | "pending"; workspace: string; origin: string; id: string; receiptHash?: string };
type Answer = {
  refused?: "session" | "workspace" | "retry" | "unavailable";
  result?: Record<string, unknown>;
  workspace?: string;
  nick?: string;
};

type Link = { workspace: string; origin: string; nick: string; access: string; refresh: string; expires: number };
type QueuedRevocation = { installation: string; workspace: string; origin: string; refresh: string; attempts: number };
type WorkspaceReadback = { id: string; origin: string; name: string; nick: string; rooms: string[] | null };

function tokenPair(data: any) {
  if (data?.scope !== SCOPE || data.token_type !== "Bearer" || !/^pony_at_[a-f0-9]{64}$/.test(data.access_token)
    || !/^pony_rt_[a-f0-9]{64}$/.test(data.refresh_token) || !Number.isInteger(data.expires_in)
    || data.expires_in <= 0 || data.expires_in > 3600) return null;
  return { access: data.access_token as string, refresh: data.refresh_token as string, expires: Date.now() + data.expires_in * 1000 };
}

export interface PendingUnlink {
  origin: string;
  holder: string;
  accountHash: string;
  notedAt: number;
}

type PendingSeat = Omit<PendingUnlink, "notedAt">;

export class ConnectorDirectory extends Directory {
  private tails = new Map<string, Promise<unknown>>();

  keepPendingUnlink({ origin, holder, accountHash, notedAt }: PendingUnlink): void {
    this.sql.exec(
      `INSERT INTO connector_pending_unlinks VALUES (?, ?, ?, ?)
       ON CONFLICT(origin, holder, account_hash) DO UPDATE SET noted_at = MAX(noted_at, excluded.noted_at)`,
      origin, holder, accountHash, notedAt,
    );
  }

  pendingUnlinks(origins: string[]): PendingUnlink[] {
    const rows: { origin: string; holder: string; account_hash: string; noted_at: number }[] =
      this.sql.exec("SELECT origin, holder, account_hash, noted_at FROM connector_pending_unlinks").toArray();
    return rows.filter(({ origin }) => origins.includes(origin))
      .map(({ origin, holder, account_hash: accountHash, noted_at: notedAt }) => ({ origin, holder, accountHash, notedAt }));
  }

  delayPendingUnlink({ origin, holder, accountHash }: PendingSeat, notedAt: number): void {
    this.sql.exec("UPDATE connector_pending_unlinks SET noted_at = MAX(noted_at, ?) WHERE origin = ? AND holder = ? AND account_hash = ?", notedAt, origin, holder, accountHash);
  }

  clearDeliveredUnlink({ origin, holder, accountHash, notedAt }: PendingUnlink): void {
    this.sql.exec("DELETE FROM connector_pending_unlinks WHERE origin = ? AND holder = ? AND account_hash = ? AND noted_at = ?", origin, holder, accountHash, notedAt);
  }

  forgetPendingUnlink({ origin, holder, accountHash }: PendingSeat): void {
    this.sql.exec("DELETE FROM connector_pending_unlinks WHERE origin = ? AND holder = ? AND account_hash = ?", origin, holder, accountHash);
  }

  constructor(ctx: any, env: ConnectorEnv) {
    super(ctx, env);
    this.sql.exec("CREATE TABLE IF NOT EXISTS connector_installations (installation TEXT PRIMARY KEY, browser TEXT NOT NULL, app TEXT NOT NULL, expires INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS connector_requests (request TEXT PRIMARY KEY, browser TEXT NOT NULL, expires INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS connector_pending (state TEXT PRIMARY KEY, browser TEXT NOT NULL, installation TEXT NOT NULL, workspace TEXT NOT NULL, origin TEXT NOT NULL, request TEXT NOT NULL, verifier TEXT NOT NULL, expires INTEGER NOT NULL)");
    if (workspaceReviewHome(env)) {
      // Preserve the standalone table's positional INSERT on rollback.
      this.sql.exec(`CREATE TABLE IF NOT EXISTS connector_owner_pending (
        state TEXT PRIMARY KEY, browser TEXT NOT NULL, installation TEXT NOT NULL, workspace TEXT NOT NULL,
        origin TEXT NOT NULL, verifier TEXT NOT NULL, expires INTEGER NOT NULL, owner TEXT NOT NULL)`);
      this.sql.exec(`CREATE TABLE IF NOT EXISTS connector_owner_room_returns (
        state TEXT PRIMARY KEY REFERENCES connector_owner_pending(state) ON DELETE CASCADE, receipt_hash TEXT NOT NULL)`);
      this.sql.exec(`CREATE TABLE IF NOT EXISTS connector_agent_revocations (
        installation TEXT NOT NULL, workspace TEXT NOT NULL, origin TEXT NOT NULL, refresh TEXT NOT NULL,
        retry_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (installation, workspace, origin))`);
      this.sql.exec(`CREATE TABLE IF NOT EXISTS connector_agent_revocation_failures (
        installation TEXT NOT NULL, workspace TEXT NOT NULL, origin TEXT NOT NULL,
        attempts INTEGER NOT NULL, last_status TEXT NOT NULL, ended_at INTEGER NOT NULL,
        PRIMARY KEY (installation, workspace, origin))`);
      const retryAt = this.nextRevocationAt();
      if (retryAt !== null) {
        const next = Math.min(retryAt, this.nextSobrietyAt() ?? Infinity);
        this.ctx.blockConcurrencyWhile(() => this.armEarlier(Math.max(Date.now() + 1000, next)));
      }
    }
    this.sql.exec("CREATE TABLE IF NOT EXISTS connector_links (installation TEXT NOT NULL, workspace TEXT NOT NULL, origin TEXT NOT NULL, nick TEXT NOT NULL, access TEXT NOT NULL, refresh TEXT NOT NULL, expires INTEGER NOT NULL, PRIMARY KEY (installation, workspace))");
    this.sql.exec("CREATE TABLE IF NOT EXISTS connector_pending_unlinks (origin TEXT NOT NULL, holder TEXT NOT NULL, account_hash TEXT NOT NULL, noted_at INTEGER NOT NULL, PRIMARY KEY (origin, holder, account_hash))");
    this.sql.exec(`CREATE TABLE IF NOT EXISTS connector_home_starts (
      browser TEXT PRIMARY KEY, installation TEXT NOT NULL UNIQUE, accountId TEXT NOT NULL,
      name TEXT NOT NULL, runtime TEXT NOT NULL, request TEXT NOT NULL, expires INTEGER NOT NULL
    )`);
    try {
      this.sql.exec("SELECT phase FROM connector_home_starts LIMIT 0");
    } catch {
      this.sql.exec("ALTER TABLE connector_home_starts ADD COLUMN phase TEXT NOT NULL DEFAULT 'install'");
    }
    try {
      this.sql.exec("SELECT appName FROM connector_home_starts LIMIT 0");
    } catch {
      this.sql.exec("ALTER TABLE connector_home_starts ADD COLUMN appName TEXT NOT NULL DEFAULT ''");
    }
    this.sql.exec(`CREATE TABLE IF NOT EXISTS connector_agent_signins (
      request TEXT PRIMARY KEY, browser TEXT NOT NULL, installation TEXT NOT NULL UNIQUE,
      app TEXT NOT NULL, back TEXT NOT NULL, expires INTEGER NOT NULL,
      decision TEXT NOT NULL DEFAULT '', account TEXT NOT NULL DEFAULT '', choice TEXT NOT NULL DEFAULT '', approved INTEGER NOT NULL DEFAULT 0,
      firstCheckInAt INTEGER
    )`);
    try {
      this.sql.exec("SELECT firstCheckInAt FROM connector_agent_signins LIMIT 0");
    } catch {
      this.sql.exec("ALTER TABLE connector_agent_signins ADD COLUMN firstCheckInAt INTEGER");
    }
    this.sql.exec(`CREATE TABLE IF NOT EXISTS connector_home_activation (
      installation TEXT PRIMARY KEY, browser TEXT NOT NULL, accountId TEXT NOT NULL, name TEXT NOT NULL, runtime TEXT NOT NULL, expires INTEGER NOT NULL
    )`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS connector_home_recoveries (
      installation TEXT PRIMARY KEY, previousInstallation TEXT NOT NULL
    )`);
  }

  bindBrowser(request: string, browser: string): void {
    this.sql.exec("INSERT INTO connector_requests VALUES (?, ?, ?)", request, browser, Date.now() + 10 * MINUTE);
    this.sql.exec("DELETE FROM connector_requests WHERE expires <= ?", Date.now());
    this.sql.exec("DELETE FROM connector_pending WHERE expires <= ?", Date.now());
  }

  startAgentSignIn(browser: string, request: string, app: string, back: string): void {
    const now = Date.now();
    this.sql.exec("DELETE FROM connector_agent_signins WHERE approved <> 1 AND expires <= ?", now);
    this.sql.exec(`INSERT INTO connector_agent_signins (request, browser, installation, app, back, expires)
      VALUES (?, ?, ?, ?, ?, ?)`, request, browser, "app-" + randomHex(10), app, back, now + 10 * MINUTE);
  }

  agentSignIn(browser: string, request: string) {
    const now = Date.now();
    const waiting = this.signInWaiting(request, now);
    if (!waiting) return;
    const attempt: AgentSignIn | undefined = this.sql.exec(`SELECT browser, installation, app, back, decision, choice, approved, expires, firstCheckInAt FROM connector_agent_signins
      WHERE browser = ? AND request = ? AND expires > ? AND approved = 0`, browser, request, now).toArray()[0];
    const runtime = waiting.client_id === CODEX_CLIENT ? "codex" : "other";
    if (attempt) return { ...attempt, runtime, callbackOrigin: new URL(waiting.redirect_uri).origin } as const;
  }

  noteAgentOwner(browser: string, request: string, account: string): void {
    this.sql.exec(`UPDATE connector_agent_signins SET account = ?
      WHERE browser = ? AND request = ? AND approved = 0 AND account = ''`, account, browser, request);
  }

  managementSetup(browser: string, account: string) {
    const attempt: AgentSignIn | undefined = this.sql.exec(`SELECT * FROM connector_agent_signins
      WHERE browser = ? AND account = ? ORDER BY rowid DESC LIMIT 1`, browser, account).toArray()[0];
    if (!attempt) return null;
    const { installation: id, app, choice, approved, expires, firstCheckInAt } = attempt;
    const name = choice ? (JSON.parse(choice) as AgentChoice).name : "";
    const phase = firstCheckInAt !== null ? "managed" : approved < 0 ? "denied"
      : expires <= Date.now() ? "expired" : approved ? "approved" : "approval";
    return { id, app, name, phase } as const;
  }

  chooseAgent(browser: string, request: string, decision: string, choice: Omit<AgentChoice, "runtime">): boolean {
    return this.ctx.storage.transactionSync(() => {
      const attempt = this.agentSignIn(browser, request);
      if (!attempt) return false;
      this.sql.exec("UPDATE connector_agent_signins SET decision = ?, account = ?, choice = ? WHERE request = ?",
        decision, choice.accountId, JSON.stringify({ ...choice, runtime: attempt.runtime }), request);
      return true;
    });
  }

  clearAgentChoice(browser: string, requestHash: string): void {
    this.sql.exec(`UPDATE connector_agent_signins SET decision = '', account = '', choice = ''
      WHERE browser = ? AND request = ? AND approved = 0`, browser, requestHash);
  }

  reviseAgentChoice(browser: string, request: string, decision: string, accountId: string, session: string) {
    return this.ctx.storage.transactionSync(() => {
      const attempt = this.agentSignIn(browser, request);
      if (!attempt?.choice || !decision || attempt.decision !== decision) return null;
      const choice: AgentChoice = JSON.parse(attempt.choice);
      if (choice.accountId !== accountId || choice.session !== session) return null;
      this.clearAgentChoice(browser, request);
      return { create: choice.create, name: choice.name };
    });
  }

  async finishAgentSignIn(browser: string, requestHash: string, accountId: string, session: string, decision: string, approved: boolean, request: Request) {
    const code = "pony_ac_" + randomHex(32);
    const codeHash = await sha256(code);
    const pending = this.agentSignIn(browser, requestHash);
    if (!pending) return null;
    return this.lock(pending.installation + ":home-consent", async () => {
      const home = pluginHomeBinding(this.env);
      const owner = approved ? await home?.connectOwner(request, pending.installation) : null;
      if (!approved) {
        if (!this.agentSignIn(browser, requestHash)) return null;
        await home?.releaseSeatLink(accountId, pending.installation);
      }
      if (approved && (!owner || owner.accountId !== accountId || owner.session !== session)) return null;
      return this.ctx.storage.transactionSync(() => {
        const now = Date.now();
        const waiting = this.signInWaiting(requestHash, now);
        const attempt = this.agentSignIn(browser, requestHash);
        if (!waiting || !attempt || waiting.resource !== mcpDoorAt(this.env.CONNECTOR_ORIGIN)) return null;
        const back = { redirectUri: waiting.redirect_uri, state: waiting.state };
        if (!approved) {
          this.denySignIn({ requestHash, now });
          this.sql.exec("UPDATE connector_agent_signins SET approved = -1, decision = '', choice = '', account = ? WHERE request = ?", accountId, requestHash);
          return addressToGoBackTo(back, this.env.CONNECTOR_ORIGIN, { error: "access_denied" });
        }
        if (!attempt.choice || !decision || decision !== attempt.decision) return null;
        const choice: AgentChoice = JSON.parse(attempt.choice);
        if (choice.accountId !== accountId || choice.session !== session ||
            (owner?.reserved && (choice.create || !owner.agents.some(({ id }) => id === choice.agent)))) return null;
        if (choice.create && (owner?.agents.some(({ name }) => name.toLowerCase() === choice.name) ||
            this.sql.exec(`SELECT 1 FROM connector_agent_signins WHERE account = ? AND approved = 1
              AND firstCheckInAt IS NULL AND expires > ? AND json_extract(choice, '$.create') = 1
              AND json_extract(choice, '$.name') = ?`, accountId, now, choice.name).toArray().length)) return null;
        this.sentBackWithACode(waiting, attempt.installation, codeHash, now);
        this.sql.exec("UPDATE connector_agent_signins SET approved = 1, decision = '' WHERE request = ?", requestHash);
        this.sql.exec("DELETE FROM connector_requests WHERE request = ?", requestHash);
        return addressToGoBackTo(back, this.env.CONNECTOR_ORIGIN, { code });
      });
    });
  }

  private agentConnection(installation: string): AgentSignIn | undefined {
    return this.sql.exec("SELECT * FROM connector_agent_signins WHERE installation = ? AND approved = 1", installation).toArray()[0];
  }

  isAgentConnection(installation: string): boolean {
    return !!this.agentConnection(installation);
  }

  agentConnections(account: string) {
    const rows: AgentSignIn[] = this.sql.exec(`SELECT attempts.* FROM connector_agent_signins AS attempts
      JOIN connector_installations AS installs ON attempts.installation = installs.installation
      JOIN oauth_grants AS grants ON attempts.installation = grants.label
      WHERE attempts.account = ? AND attempts.approved = 1 AND installs.expires > ?
        AND grants.refresh_expires_at > ? AND grants.refresh_hash <> ''`, account, Date.now(), Date.now()).toArray();
    return rows.map(({ installation, app, choice, firstCheckInAt }) => {
      const { name, agent } = JSON.parse(choice) as AgentChoice;
      return { installation, app, name, agent, firstCheckInAt,
        status: firstCheckInAt === null ? "waiting-for-check-in" : "connected" } as const;
    });
  }

  remoteRevocationCounts(accountId: string): { pending: number; failed: number } {
    const { pending, failed } = this.sql.exec(`SELECT
      (SELECT count(*) FROM connector_agent_revocations AS job JOIN connector_agent_signins AS agent
        ON agent.installation = job.installation WHERE agent.account = ?) AS pending,
      (SELECT count(*) FROM connector_agent_revocation_failures AS job JOIN connector_agent_signins AS agent
        ON agent.installation = job.installation WHERE agent.account = ?) AS failed`, accountId, accountId).one() as { pending: number; failed: number };
    return { pending, failed };
  }

  private nextSobrietyAt(): number | null {
    if (!sobrietyOf(this.env)) return null;
    return this.sql.exec("SELECT at FROM clock WHERE name = 'connector-sobriety-due'").toArray()[0]?.at ?? null;
  }

  private rememberSobrietyAt(at: number) {
    this.sql.exec("INSERT INTO clock (name, at) VALUES ('connector-sobriety-due', ?) ON CONFLICT(name) DO UPDATE SET at = excluded.at", at);
  }

  private nextRevocationAt(): number | null {
    return this.sql.exec("SELECT MIN(retry_at) AS at FROM connector_agent_revocations").one().at as number | null;
  }

  private async armEarlier(at: number): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > at) await this.ctx.storage.setAlarm(at);
  }

  override async keepTheSobrietyClock() {
    if (!workspaceReviewHome(this.env)) return super.keepTheSobrietyClock();
    if (!sobrietyOf(this.env)) return;
    const existing = this.nextSobrietyAt();
    const at = existing ?? Date.now() + HOUR;
    if (existing === null) this.rememberSobrietyAt(at);
    await this.armEarlier(at);
  }

  override async alarm() {
    if (!workspaceReviewHome(this.env)) return super.alarm();
    const now = Date.now();
    const sobriety = sobrietyOf(this.env);
    const sobrietyAt = this.nextSobrietyAt();
    if (sobriety && (sobrietyAt === null || sobrietyAt <= now)) {
      this.soberUp({ now, ...sobriety });
      this.rememberSobrietyAt(now + HOUR);
    }
    const due: QueuedRevocation[] = this.sql.exec(`SELECT installation, workspace, origin, refresh, attempts
      FROM connector_agent_revocations WHERE retry_at <= ? ORDER BY retry_at LIMIT 8`, now).toArray();
    if (due.length) {
      // Keep a recovery wake until the remote calls have been reconciled.
      await this.ctx.storage.setAlarm(Math.min(now + MINUTE, this.nextSobrietyAt() ?? Infinity));
      const routes = this.routes();
      for (const { installation, workspace, origin, refresh, attempts } of due) {
        const route = routes.find((candidate) => candidate.id === workspace && candidate.origin === origin);
        const result = route ? await tokenRequest(route, "/oauth/revoke", { token: refresh }).catch(() => null) : null;
        const status = result?.status;
        const attempted = attempts + Number(!!route);
        const transient = !!route && (status === undefined || status === 429 || (status >= 500 && status <= 599));
        if (transient && attempted < REVOCATION_LIMIT) {
          const delay = MINUTE * 2 ** Math.min(attempts, 4);
          this.sql.exec(`UPDATE connector_agent_revocations SET attempts = ?, retry_at = ?
            WHERE installation = ? AND workspace = ? AND origin = ?`, attempted, Date.now() + delay, installation, workspace, origin);
          continue;
        }
        this.ctx.storage.transactionSync(() => {
          if (!result?.ok) {
            const reason = !route ? "missing-route" : status === undefined ? "network" : String(status);
            this.sql.exec(`INSERT OR REPLACE INTO connector_agent_revocation_failures
              (installation, workspace, origin, attempts, last_status, ended_at) VALUES (?, ?, ?, ?, ?, ?)`,
              installation, workspace, origin, attempted, reason, Date.now());
          }
          this.sql.exec("DELETE FROM connector_agent_revocations WHERE installation = ? AND workspace = ? AND origin = ?",
            installation, workspace, origin);
        });
      }
    }
    const next = Math.min(this.nextSobrietyAt() ?? Infinity, this.nextRevocationAt() ?? Infinity);
    if (Number.isFinite(next)) await this.ctx.storage.setAlarm(Math.max(Date.now() + 1000, next));
    else await this.ctx.storage.deleteAlarm();
  }

  private async armOwnerRevocation(at: number): Promise<void> {
    await this.keepTheSobrietyClock();
    await this.armEarlier(at);
  }

  private recordOwnerRevocation(installation: string, linked: Pick<Link, "workspace" | "origin" | "refresh">, at: number): void {
    this.sql.exec(`INSERT INTO connector_agent_revocations (installation, workspace, origin, refresh, retry_at)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(installation, workspace, origin) DO NOTHING`,
      installation, linked.workspace, linked.origin, linked.refresh, at);
  }

  private async disconnectOwnerWorkspaceAgent(installation: string, token?: Parameters<Directory["signOutByToken"]>[0]): Promise<boolean> {
    const links: Link[] = this.sql.exec("SELECT workspace, origin, nick, access, refresh, expires FROM connector_links WHERE installation = ?",
      installation).toArray();
    const retryAt = Date.now() + 1000;
    if (links.length) await this.armOwnerRevocation(retryAt);
    return this.ctx.storage.transactionSync(() => {
      if (token && (this.grantLabelForToken(token.tokenHash) !== installation || this.grantOf(installation)?.client_id !== token.clientId)) return false;
      for (const link of links) this.recordOwnerRevocation(installation, link, retryAt);
      this.sql.exec("DELETE FROM connector_links WHERE installation = ?", installation);
      this.sql.exec("DELETE FROM connector_owner_pending WHERE installation = ?", installation);
      this.endGrantTokens(installation);
      return true;
    });
  }

  async disconnectAgent(account: string, installation: string, linked = false): Promise<boolean> {
    return this.lock(installation + ":home-consent", async () => {
      const connection = this.agentConnection(installation);
      if (connection && connection.account !== account) return false;
      if (linked && !await pluginHomeBinding(this.env)?.disconnectSeatLink(account, installation)) return false;
      if (!connection && !linked) return false;
      if (connection) {
        if (workspaceReviewHome(this.env)) return this.disconnectOwnerWorkspaceAgent(installation);
        this.sql.exec("DELETE FROM oauth_codes WHERE label = ?", installation);
        this.endGrantTokens(installation);
      }
      return true;
    });
  }

  pendingSeatLinkInstallation(browser: string, requestHash: string): PendingHomeSeatInstallation | null {
    const attempt = this.agentSignIn(browser, requestHash);
    const waiting = attempt && this.signInWaiting(requestHash, Date.now());
    return waiting && waiting.resource === mcpDoorAt(this.env.CONNECTOR_ORIGIN)
      ? { id: attempt.installation, clientId: waiting.client_id, expires: Math.min(waiting.expires_at, attempt.expires), runtime: attempt.runtime } : null;
  }

  async confirmPendingSeatLink(request: Request, browser: string, requestHash: string): Promise<Response | null> {
    const home = pluginHomeBinding(this.env);
    const kept = this.pendingSeatLinkInstallation(browser, requestHash);
    if (!home || !kept) return null;
    return this.lock(kept.id + ":home-consent", async () => {
      const pending = this.pendingSeatLinkInstallation(browser, requestHash);
      if (!pending) return null;
      const response = await home.confirmSeatLink(request, pending);
      if (!response.ok) return response;
      const { previous } = await response.json() as { previous: string[] };
      for (const ended of previous) {
        this.sql.exec("DELETE FROM oauth_codes WHERE label = ?", ended);
        this.endGrantTokens(ended);
      }
      return new Response(null, { status: 204 });
    });
  }

  async checkInAgent(accessHash: string) {
    const caller = this.appFor(accessHash);
    const connection = caller && this.agentConnection(caller.label);
    const home = pluginHomeBinding(this.env);
    if (!connection || !home) return null;
    return this.lock(connection.installation + ":home-consent", async () => {
      if (!this.appFor(accessHash)) return null;
      const { session, ...choice }: AgentChoice = JSON.parse(connection.choice);
      const retained = await home.retainConnectAgent({ ...choice, create: choice.create && connection.firstCheckInAt === null, installation: connection.installation });
      if (!retained || !this.appFor(accessHash)) return null;
      this.sql.exec("UPDATE connector_agent_signins SET firstCheckInAt = ? WHERE installation = ? AND firstCheckInAt IS NULL",
        Date.now(), connection.installation);
      return { installation: connection.installation, owner: choice.accountId, agent: choice.agent, runtime: choice.runtime, rooms: [], actions: [] };
    });
  }

  startHome(browser: string, start: HomeAgentStart, replaceInstallation?: string): HomeSetupRow | null {
    if (start.previousInstallation && this.liveHomeInstallation(start.previousInstallation)) return null;
    return this.ctx.storage.transactionSync(() => {
      const now = Date.now();
      const starts: HomeSetupRow[] = this.sql.exec(
        "SELECT * FROM connector_home_starts LEFT JOIN connector_home_recoveries USING (installation) WHERE browser IN (?, ?) ORDER BY expires DESC", browser, recoveryKey(browser),
      ).toArray();
      const [existing] = starts;
      const resumable = existing && existing.expires > now && !this.grantOf(existing.installation) && (
        existing.phase === "install" ||
        (existing.phase === "approval" && this.signInWaiting(existing.request, now)) ||
        (existing.phase === "approved" && this.homeCodePending(existing.installation, now))
      );
      if (replaceInstallation) {
        if (existing?.installation !== replaceInstallation || !start.previousInstallation ||
            existing.previousInstallation !== start.previousInstallation || existing.accountId !== start.accountId ||
            this.grantOf(replaceInstallation)) return null;
      } else if (existing && resumable && existing.accountId === start.accountId && existing.name === start.name &&
          existing.runtime === start.runtime && (existing.previousInstallation || "") === (start.previousInstallation || "")) return existing;
      for (const prior of replaceInstallation && existing ? [existing] : starts) {
        if (this.liveHomeInstallation(prior.installation)) {
          this.sql.exec("DELETE FROM connector_home_starts WHERE installation = ?", prior.installation);
        } else {
          this.clearHomeStart(prior.installation);
        }
      }
      const expires = now + 10 * MINUTE;
      this.sql.exec("DELETE FROM connector_home_starts WHERE expires <= ?", now - INSTALLATION_SECONDS * 1000);
      this.sql.exec("DELETE FROM connector_home_activation WHERE expires <= ?", now);
      this.sql.exec(`DELETE FROM connector_home_recoveries WHERE installation NOT IN
        (SELECT installation FROM connector_home_starts) AND NOT EXISTS (
          SELECT 1 FROM connector_home_activation WHERE installation = connector_home_recoveries.installation || ':recovery')`);
      const installation = "app-" + randomHex(10);
      this.sql.exec(`INSERT INTO connector_home_starts (browser, installation, accountId, name, runtime, request, expires)
        VALUES (?, ?, ?, ?, ?, '', ?)`, start.previousInstallation ? recoveryKey(browser) : browser, installation, start.accountId, start.name, start.runtime, expires);
      if (start.previousInstallation) this.sql.exec("INSERT INTO connector_home_recoveries VALUES (?, ?)", installation, start.previousInstallation);
      return { ...start, installation, expires, request: "", appName: "", phase: "install" };
    });
  }

  homeSetup(browser: string, accountId: string): HomeSetupRow | undefined {
    if (browser) return this.sql.exec("SELECT * FROM connector_home_starts LEFT JOIN connector_home_recoveries USING (installation) WHERE browser IN (?, ?) AND accountId = ? ORDER BY expires DESC", browser, recoveryKey(browser), accountId).toArray()[0];
  }

  homeCodePending(installation: string, now: number): boolean {
    return this.sql.exec("SELECT 1 FROM oauth_codes WHERE label = ? AND expires_at > ? AND code_challenge <> ''", installation, now).toArray().length > 0;
  }

  bindHomeSignIn(browser: string, request: string, appName: string): HomeStart | undefined {
    return this.ctx.storage.transactionSync(() => {
      const now = Date.now();
      const start: HomeSetupRow | undefined = this.sql.exec(
        "SELECT * FROM connector_home_starts LEFT JOIN connector_home_recoveries USING (installation) WHERE browser IN (?, ?) AND expires > ? AND phase != 'denied' ORDER BY expires DESC", browser, recoveryKey(browser), now,
      ).toArray()[0];
      if (!start || this.grantOf(start.installation)) return;
      if (start.phase === "approved" && this.homeCodePending(start.installation, now)) return;
      this.sql.exec("UPDATE connector_home_starts SET request = ?, appName = ?, phase = 'approval' WHERE installation = ?", request, appName, start.installation);
      return start;
    });
  }

  async finishHome(browser: string, requestHash: string, accountId: string, approved: boolean): Promise<string | null> {
    const code = "pony_ac_" + randomHex(32);
    const codeHash = await sha256(code);
    return this.ctx.storage.transactionSync(() => {
      const now = Date.now();
      const start: HomeStart | undefined = this.sql.exec(
        "SELECT installation, accountId, name, runtime, previousInstallation FROM connector_home_starts LEFT JOIN connector_home_recoveries USING (installation) WHERE browser IN (?, ?) AND request = ? AND accountId = ? AND expires > ? AND phase = 'approval'",
        browser, recoveryKey(browser), requestHash, accountId, now,
      ).toArray()[0];
      const request = start && this.signInWaiting(requestHash, now);
      if (!request || request.resource !== mcpDoorAt(this.env.CONNECTOR_ORIGIN)) return null;
      const issuer = this.env.CONNECTOR_ORIGIN;
      const back = { redirectUri: request.redirect_uri, state: request.state };
      this.sql.exec("DELETE FROM connector_requests WHERE request = ?", requestHash);
      if (!approved) {
        this.denySignIn({ requestHash, now });
        this.sql.exec("UPDATE connector_home_starts SET request = '', phase = 'denied' WHERE installation = ?", start.installation);
        return addressToGoBackTo(back, issuer, { error: "access_denied" });
      }
      const installation = start.installation;
      this.sql.exec("DELETE FROM oauth_codes WHERE label = ?", installation);
      this.sentBackWithACode(request, installation, codeHash, now);
      this.sql.exec("UPDATE connector_home_starts SET request = '', phase = 'approved' WHERE installation = ?", installation);
      this.sql.exec("INSERT OR REPLACE INTO connector_home_activation VALUES (?, ?, ?, ?, ?, ?)", start.previousInstallation ? recoveryKey(installation) : installation,
        browser, accountId, start.name, start.runtime, now + 10 * MINUTE);
      return addressToGoBackTo(back, issuer, { code });
    });
  }

  private clearHomeStart(installation: string): void {
    this.sql.exec("DELETE FROM oauth_codes WHERE label = ?", installation);
    this.sql.exec("DELETE FROM connector_home_activation WHERE installation IN (?, ?)", installation, recoveryKey(installation));
    this.sql.exec("DELETE FROM connector_home_starts WHERE installation = ?", installation);
  }

  private pendingHomeActivation(installation: string, now: number): (HomeAgentStart & { browser: string }) | undefined {
    return this.sql.exec(`SELECT accountId, name, runtime, browser, previousInstallation
      FROM connector_home_activation LEFT JOIN connector_home_recoveries AS recovery ON recovery.installation = ?
      WHERE connector_home_activation.installation IN (?, ?) AND expires > ?`,
      installation, installation, recoveryKey(installation), now).toArray()[0];
  }

  private tradeCode(asked: Exchange) {
    return this.ctx.storage.transactionSync(() => {
      const now = Date.now();
      const refusal = this.exchangeCodeWithAdmission({ ...asked, now }, (installation) => {
        const pending = this.pendingHomeActivation(installation, now);
        const connection = this.agentConnection(installation);
        if (!(pending && homeBinding(this.env)) && !(connection && pluginHomeBinding(this.env))) return;
        if (this.grantOf(installation)) return;
        const admitted = this.admitAnAgentWithItsOwnName({ name: installation, proposed: [], rooms: [] });
        if (!admitted.label || !this.openGrant({ label: installation, clientId: asked.clientId, resource: asked.resource, now })) {
          throw new Error("Could not save the agent connection.");
        }
        const expires = now + INSTALLATION_SECONDS * 1000;
        this.sql.exec("INSERT INTO connector_installations VALUES (?, ?, ?, ?)", installation, pending?.browser ?? connection?.browser,
          new URL(asked.clientId).hostname, expires);
        this.sql.exec("UPDATE connector_home_activation SET expires = ? WHERE installation IN (?, ?)", expires, installation, recoveryKey(installation));
      });
      return refusal;
    });
  }

  private async activateHome(installation: string): Promise<void> {
    const home = homeBinding(this.env);
    if (!home) return;
    await this.lock(installation + ":home-consent", async () => {
      const pending = this.pendingHomeActivation(installation, Date.now());
      if (!pending) return;
      const grant = this.liveHomeInstallation(installation);
      if (!grant) return;
      const { id, clientId, expires } = grant;
      try {
        const activate = async () => {
          if (pending.previousInstallation && this.liveHomeInstallation(pending.previousInstallation)) return;
          if (pending.previousInstallation) {
            // The Home row moves on recovery. Keep the previous workspace connection scoped to the same owner.
            this.sql.exec(`INSERT OR IGNORE INTO connector_home_activation
              SELECT ?, browser, ?, ?, ?, expires FROM connector_installations WHERE installation = ? AND expires > ?`,
              workspaceOwnerKey(pending.previousInstallation), pending.accountId, pending.name, pending.runtime, pending.previousInstallation, Date.now());
          }
          const installationGrant = { id, clientId, expires };
          const activated = pending.previousInstallation
            ? await home.restoreAgent(pending, installationGrant)
            : await home.activateAgent(pending, installationGrant);
          if (activated) {
            this.sql.exec("DELETE FROM connector_home_activation WHERE installation IN (?, ?)", installation, recoveryKey(installation));
          }
        };
        if (pending.previousInstallation) await this.lock(pending.previousInstallation + ":home-consent", activate);
        else await activate();
      } catch {
        // An authenticated request can retry activation using the same installation.
      }
    });
  }

  async installations(browser: string, accountId = ""): Promise<{ installation: string; app: string }[]> {
    if (!browser) return [];
    const rows: { installation: string; app: string }[] = this.sql.exec("SELECT installation, app FROM connector_installations WHERE browser = ? AND expires > ? AND installation NOT IN (SELECT installation FROM connector_agent_signins WHERE approved = 1) ORDER BY expires DESC", browser, Date.now()).toArray();
    const allowed = await this.workspaceAccess(rows.map(({ installation }) => installation), accountId);
    return rows.filter((_, index) => allowed[index]);
  }

  private async workspaceAccess(installations: string[], accountId: string): Promise<boolean[]> {
    if (!installations.length) return [];
    const now = Date.now();
    const retained = installations.map((installation) => this.pendingHomeActivation(installation, now)?.accountId ??
      this.sql.exec("SELECT accountId FROM connector_home_activation WHERE installation = ? AND expires > ?",
        workspaceOwnerKey(installation), now).toArray()[0]?.accountId as string | undefined);
    const home = this.env.HOME_BROWSER;
    const owners = home ? await home.workspaceInstallationOwners(installations) : installations.map(() => null);
    return retained.map((owner, index) => {
      const required = owner ?? owners[index];
      return required === null || required === accountId;
    });
  }

  private async mayManage(browser: string, installation: string, accountId: string): Promise<boolean> {
    return this.owns(browser, installation) && (await this.workspaceAccess([installation], accountId))[0] === true;
  }

  private liveHomeInstallation(installation: string) {
    if (!homeBinding(this.env) || this.isAgentConnection(installation)) return null;
    const now = Date.now();
    const kept: { browser: string; expires: number } | undefined = this.sql.exec(
      "SELECT browser, expires FROM connector_installations WHERE installation = ? AND expires > ?", installation, now,
    ).toArray()[0];
    const grant = kept && this.grantOf(installation);
    return grant?.resource === mcpDoorAt(this.env.CONNECTOR_ORIGIN) && grant.refresh_hash
      && grant.refresh_expires_at > now && this.grantMayBeRenewed(installation)
      ? { id: installation, clientId: grant.client_id, expires: kept.expires, browser: kept.browser } : null;
  }

  homeInstallation(browser: string, installation: string) {
    const kept = this.liveHomeInstallation(installation);
    return browser && kept?.browser === browser
      ? { id: kept.id, clientId: kept.clientId, expires: kept.expires } : null;
  }

  homeInstallationStates(installations: string[], browser: string) {
    return installations.map((installation) => {
      const kept = this.liveHomeInstallation(installation);
      return { live: !!kept, inThisBrowser: !!browser && kept?.browser === browser };
    });
  }

  async manageHomeAgent(request: Request, browser: string, installation: string): Promise<Response | null> {
    return this.lock(installation + ":home-consent", async () => {
      const home = homeBinding(this.env);
      const kept = this.homeInstallation(browser, installation);
      if (!home || !kept || this.pendingHomeActivation(installation, Date.now())) return null;
      const response = await home.manageAgent(request, kept);
      if (this.homeInstallation(browser, installation)) return response;
      await this.clearLinkedHomeInstallation(installation);
      return null;
    });
  }

  override exchangeCode(asked: Parameters<Directory["exchangeCode"]>[0]): ReturnType<Directory["exchangeCode"]> {
    // The shared OAuth code replay path can also terminate the installation.
    const installation = this.unexpiredCode(asked.codeHash, asked.now ?? Date.now())?.label;
    if (!installation) return this.tradeCode(asked);
    return this.lock(installation + ":home-consent", async () => {
      const untraded = this.unexpiredCode(asked.codeHash, asked.now ?? Date.now())?.code_challenge;
      const pending = untraded && this.pendingHomeActivation(installation, Date.now());
      if (pending && !await homeBinding(this.env)?.chatEnabled().catch(() => false)) {
        return { oauthError: "invalid_grant", description: "Agent setup is unavailable." };
      }
      const wasLive = this.liveHomeInstallation(installation) ||
        (this.isAgentConnection(installation) && !!this.grantOf(installation)?.refresh_hash);
      const result = this.tradeCode(asked);
      if (wasLive && !this.grantOf(installation)?.refresh_hash) await this.clearLinkedHomeInstallation(installation);
      return result;
    });
  }

  override signOutByToken(asked: Parameters<Directory["signOutByToken"]>[0]): ReturnType<Directory["signOutByToken"]> {
    const installation = this.grantLabelForToken(asked.tokenHash);
    if (!installation) return super.signOutByToken(asked);
    return this.lock(installation + ":home-consent", async () => {
      const ended = workspaceReviewHome(this.env) && this.isAgentConnection(installation)
        ? await this.disconnectOwnerWorkspaceAgent(installation, asked)
        : await super.signOutByToken(asked);
      if (ended) await this.clearLinkedHomeInstallation(installation);
      return ended;
    });
  }

  private async clearLinkedHomeInstallation(installation: string): Promise<void> {
    this.sql.exec("DELETE FROM connector_home_activation WHERE installation IN (?, ?)", installation, recoveryKey(installation));
    try {
      const plugin = this.agentConnection(installation);
      await (homeBinding(this.env) ?? pluginHomeBinding(this.env))?.endInstallation(
        installation, plugin?.firstCheckInAt === null ? plugin.account : undefined,
      );
    } catch {
      // The connector has already ended the grant. Home status and admission check it on read.
    }
  }

  async linkedHome(accessHash: string) {
    const caller = this.appFor(accessHash);
    const home = homeBinding(this.env);
    if (!caller || !home) return null;
    try {
      await this.activateHome(caller.label);
      if (!this.appFor(accessHash)) return null;
      return (await home.installedAgent(caller.label))?.identity ?? null;
    } catch {
      return null;
    }
  }

  private owns(browser: string, installation: string): boolean {
    return !!browser && !this.isAgentConnection(installation) && !!this.sql.exec("SELECT 1 FROM connector_installations WHERE installation = ? AND browser = ? AND expires > ?", installation, browser, Date.now()).toArray()[0];
  }

  private routes(): Workspace[] {
    return workspaces(this.env);
  }

  private linkOf(installation: string, workspace: Workspace): Link | null {
    return this.sql.exec("SELECT workspace, origin, nick, access, refresh, expires FROM connector_links WHERE installation = ? AND workspace = ? AND origin = ?", installation, workspace.id, workspace.origin).toArray()[0] ?? null;
  }

  private lock<T>(key: string, run: () => Promise<T>): Promise<T> {
    const tail = (this.tails.get(key) ?? Promise.resolve()).then(run, run);
    this.tails.set(key, tail);
    const clear = () => { if (this.tails.get(key) === tail) this.tails.delete(key); };
    tail.then(clear, clear);
    return tail;
  }

  linked(installation: string): { id: string; name: string; nick: string }[] {
    return this.routes().flatMap((route) => {
      const linked = this.linkOf(installation, route);
      return linked ? [{ id: route.id, name: route.name, nick: linked.nick }] : [];
    });
  }

  async manage(browser: string, installation: string, accountId = ""): Promise<{ id: string; name: string; nick: string }[] | null> {
    return await this.mayManage(browser, installation, accountId) ? this.linked(installation) : null;
  }

  private ownedWorkspaceAgent(installation: string, account: string): boolean {
    return !!workspaceReviewHome(this.env) && this.agentConnections(account)
      .some((one) => one.installation === installation && one.status === "connected");
  }

  async startOwnerWorkspaceReview(browser: string, account: string, installation: string, workspace: string, origin: string, receiptHash?: string): Promise<string | null> {
    if (!workspaceReviewHome(this.env) || !browser || !account) return null;
    const state = randomHex(32);
    const stateHash = await sha256(state);
    const verifier = randomHex(32);
    const challenge = await challengeOf(verifier);
    return this.lock(installation + ":home-consent", async () => {
      const route = this.routes().find((one) => one.id === workspace && one.origin === origin);
      if (!route || this.linkOf(installation, route) || !this.ownedWorkspaceAgent(installation, account) ||
          this.sql.exec("SELECT 1 FROM connector_agent_revocations WHERE installation = ? AND workspace = ? AND origin = ?",
            installation, workspace, origin).toArray().length) return null;
      const now = Date.now();
      this.ctx.storage.transactionSync(() => {
        this.sql.exec("DELETE FROM connector_owner_pending WHERE expires <= ? OR (installation = ? AND owner = ?)", now, installation, account);
        this.sql.exec("INSERT INTO connector_owner_pending VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          stateHash, browser, installation, route.id, route.origin, verifier, now + 10 * MINUTE, account);
        if (receiptHash) this.sql.exec("INSERT INTO connector_owner_room_returns VALUES (?, ?)", stateHash, receiptHash);
      });
      return approvalAt(route, this.env.CONNECTOR_ORIGIN, state, challenge);
    });
  }

  private async finishOwnerConsent(waiting: OwnerPending, route: Workspace, stateHash: string, code: string, denied: boolean, account: string):
    Promise<OwnerConsentOutcome | null> {
    const { installation, verifier } = waiting;
    if (!account || waiting.owner !== account) return null;
    return this.lock(installation + ":home-consent", async () => {
      if (!this.ownedWorkspaceAgent(installation, account) || this.linkOf(installation, route)) return null;
      const roomReturn = this.sql.exec("SELECT receipt_hash FROM connector_owner_room_returns WHERE state = ?", stateHash).toArray()[0];
      if (this.sql.exec("DELETE FROM connector_owner_pending WHERE state = ? AND expires > ? RETURNING state", stateHash, Date.now()).toArray().length !== 1) return null;
      const destination = { workspace: route.name, origin: route.origin, id: route.id, receiptHash: roomReturn?.receipt_hash as string | undefined };
      if (denied) return { kind: "cancelled", ...destination };
      const outcome: OwnerConsentOutcome = { kind: "unavailable", ...destination };
      try {
        const saved = await this.exchangeWorkspaceLink(route, code, verifier, (link) => {
          if (!this.ownedWorkspaceAgent(installation, account) || this.linkOf(installation, route)) return null;
          this.keepWorkspaceLink(installation, link);
          return "linked";
        }, async (refresh, revoked) => {
          if (revoked) {
            outcome.kind = "revoked";
          } else {
            const at = Date.now() + 1000;
            await this.armOwnerRevocation(at);
            this.recordOwnerRevocation(installation, { workspace: route.id, origin: route.origin, refresh }, at);
            outcome.kind = "pending";
          }
        });
        if (saved) outcome.kind = "linked";
      } catch {
        // Inn consent can already have created a seat, even when no token reached this connector.
      }
      if (outcome.kind === "unavailable") {
        this.sql.exec(`INSERT OR REPLACE INTO connector_agent_revocation_failures
          (installation, workspace, origin, attempts, last_status, ended_at) VALUES (?, ?, ?, 0, 'unconfirmed', ?)`,
          installation, route.id, route.origin, Date.now());
      }
      return outcome;
    });
  }

  async removeOwnerWorkspace(account: string, installation: string, workspace: string, origin: string): Promise<boolean> {
    if (!workspaceReviewHome(this.env) || !account) return false;
    return this.lock(installation + ":home-consent", async () => {
      const route = this.routes().find((one) => one.id === workspace && one.origin === origin);
      const linked = route && this.linkOf(installation, route);
      if (!linked || !this.ownedWorkspaceAgent(installation, account)) return false;
      const retryAt = Date.now() + 1000;
      await this.armOwnerRevocation(retryAt);
      this.ctx.storage.transactionSync(() => {
        this.recordOwnerRevocation(installation, linked, retryAt);
        this.sql.exec("DELETE FROM connector_links WHERE installation = ? AND workspace = ? AND origin = ?",
          installation, workspace, origin);
      });
      return true;
    });
  }

  async ownerWorkspaceReadback(installation: string, account: string): Promise<WorkspaceReadback[]> {
    if (!workspaceReviewHome(this.env) || !account) return [];
    return this.lock(installation + ":home-consent", async () => {
      if (!this.ownedWorkspaceAgent(installation, account)) return [];
      const inventory: WorkspaceReadback[] = [];
      for (const route of this.routes()) {
        const linked = this.linkOf(installation, route);
        if (!linked) continue;
        let rooms: string[] | null = null;
        try {
          const { result } = await this.callLinkedWorkspace(installation, route, 1, "list_rooms", {});
          const content = result?.content;
          if (!result?.isError && Array.isArray(content) && typeof content[0]?.text === "string") {
            const parsed = JSON.parse(content[0].text.split("\n", 1)[0]);
            if (Array.isArray(parsed?.rooms) && parsed.rooms.every((room: any) => typeof room?.name === "string")) {
              rooms = parsed.rooms.map(({ name }: { name: string }) => name);
            }
          }
        } catch {
          // Retained authorization and freshly verified rooms are separate facts.
        }
        if (this.linkOf(installation, route)) inventory.push({ id: route.id, name: route.name, origin: route.origin, nick: linked.nick, rooms });
      }
      return inventory;
    });
  }

  managedWorkspaceLinks(installation: string): { id: string; name: string; nick: string }[] {
    return workspaceReviewHome(this.env) && this.isAgentConnection(installation) ? this.linked(installation) : [];
  }

  async startLink(browser: string, installation: string, request: string, selected: string, accountId = ""): Promise<string | null> {
    const route = this.routes().find(({ id }) => id === selected);
    if (!browser || !route || !!installation === !!request) return null;
    const now = Date.now();
    const verifier = randomHex(32);
    const state = randomHex(32);
    const challenge = await challengeOf(verifier);
    const stateHash = await sha256(state);
    return this.lock(request || installation + ":" + route.id, async () => {
      if (installation ? !await this.mayManage(browser, installation, accountId) || this.linkOf(installation, route)
        : !this.signInWaiting(request, now) || !this.sql.exec("SELECT 1 FROM connector_requests WHERE request = ? AND browser = ? AND expires > ?", request, browser, now).toArray()[0]) return null;
      const start = request ? this.sql.exec("SELECT installation, accountId FROM connector_home_starts WHERE browser IN (?, ?) AND request = ?", browser, recoveryKey(browser), request).toArray()[0] : null;
      if (start && start.accountId !== accountId) return null;
      if (request) this.sql.exec("DELETE FROM connector_agent_signins WHERE request = ? AND approved = 0", request);
      if (start) this.sql.exec("UPDATE connector_home_starts SET phase = 'denied' WHERE installation = ?", start.installation);
      const target = start?.installation ?? installation;
      this.sql.exec("DELETE FROM connector_pending WHERE expires <= ? OR (installation = ? AND request = ? AND workspace = ?)", now, target, request, route.id);
      this.sql.exec("INSERT INTO connector_pending (state, browser, installation, workspace, origin, request, verifier, expires) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", stateHash, browser, target, route.id, route.origin, request, verifier, now + 10 * MINUTE);
      return approvalAt(route, this.env.CONNECTOR_ORIGIN, state, challenge);
    });
  }

  private ownsWorkspaceStart(waiting: Pending, accountId: string, now: number): boolean {
    return !waiting.installation || !!this.sql.exec(
      "SELECT 1 FROM connector_home_starts WHERE installation = ? AND request = ? AND accountId = ? AND expires > ? AND phase = 'denied'",
      waiting.installation, waiting.request, accountId, now,
    ).toArray()[0];
  }

  async finishLink(browser: string, state: string, issuer: string, code: string, denied: boolean, accountId = "", ownerReturn = false): Promise<string | OwnerConsentOutcome | null> {
    const stateHash = await sha256(state);
    const now = Date.now();
    if (ownerReturn && accountId && workspaceReviewHome(this.env)) {
      const ownerWaiting: OwnerPending | undefined = this.sql.exec(`SELECT * FROM connector_owner_pending
        WHERE state = ? AND browser = ? AND origin = ? AND expires > ? AND owner = ?`,
        stateHash, browser, issuer, now, accountId).toArray()[0];
      if (ownerWaiting) {
        const route = this.routes().find(({ id, origin }) => id === ownerWaiting.workspace && origin === ownerWaiting.origin);
        return route ? this.finishOwnerConsent(ownerWaiting, route, stateHash, code, denied, accountId) : null;
      }
    }
    const waiting: Pending | undefined = this.sql.exec("SELECT * FROM connector_pending WHERE state = ? AND browser = ? AND origin = ? AND expires > ?",
      stateHash, browser, issuer, now).toArray()[0];
    if (!waiting) return null;
    const route = this.routes().find(({ id, origin }) => id === waiting.workspace && origin === waiting.origin);
    if (!route) return null;
    const initial = !!waiting.request;
    const key = initial ? waiting.request : waiting.installation + ":" + route.id;
    return this.lock(key, async () => {
      const now = Date.now();
      if (!this.sql.exec("SELECT state FROM connector_pending WHERE state = ? AND expires > ?", stateHash, now).toArray()[0]) return null;
      if (initial && !this.ownsWorkspaceStart(waiting, accountId, now)) return null;
      const request = initial ? this.signInWaiting(waiting.request, now) : null;
      if (initial ? !request : !await this.mayManage(browser, waiting.installation, accountId) || this.linkOf(waiting.installation, route)) return null;
      this.sql.exec("DELETE FROM connector_pending WHERE state = ?", stateHash);
      if (denied && request) {
        this.denySignIn({ requestHash: waiting.request });
        if (waiting.installation) this.clearHomeStart(waiting.installation);
        return addressToGoBackTo({ redirectUri: request.redirect_uri, state: request.state }, this.env.CONNECTOR_ORIGIN, { error: "access_denied" });
      }
      if (denied) return "/workspaces?installation=" + waiting.installation;
      return this.exchangeWorkspaceLink(route, code, waiting.verifier, async (link) => {
        const installation = initial ? "app-" + randomHex(10) : waiting.installation;
        const connectorCode = initial ? "pony_ac_" + randomHex(32) : "";
        const codeHash = initial ? await sha256(connectorCode) : "";
        const redirect = this.ctx.storage.transactionSync(() => {
          if (request) {
            const now = Date.now();
            if (!this.signInWaiting(waiting.request, now) || !this.ownsWorkspaceStart(waiting, accountId, now)) return null;
            const approved = this.approveSignIn({ requestHash: waiting.request, keyIsTheInnkeepers: true, name: installation, codeHash });
            if (approved.error) return null;
            this.sql.exec("INSERT INTO connector_installations VALUES (?, ?, ?, ?)", installation, browser, new URL(request.client_id).hostname, Date.now() + INSTALLATION_SECONDS * 1000);
            this.sql.exec("DELETE FROM connector_requests WHERE request = ?", waiting.request);
            if (waiting.installation) this.clearHomeStart(waiting.installation);
          } else if (!this.owns(browser, installation) || this.linkOf(installation, route)) return null;
          this.keepWorkspaceLink(installation, link);
          return request
            ? addressToGoBackTo({ redirectUri: request.redirect_uri, state: request.state }, this.env.CONNECTOR_ORIGIN, { code: connectorCode })
            : "/workspaces?installation=" + installation;
        });
        return redirect;
      });
    });
  }

  private keepWorkspaceLink(installation: string, link: Link): void {
    this.sql.exec("INSERT INTO connector_links VALUES (?, ?, ?, ?, ?, ?, ?)",
      installation, link.workspace, link.origin, link.nick, link.access, link.refresh, link.expires);
  }

  private async exchangeWorkspaceLink(route: Workspace, code: string, verifier: string,
    save: (link: Link) => string | null | Promise<string | null>, onAborted?: (refresh: string, revoked: boolean) => Promise<void>): Promise<string | null> {
    const answer = await tokenRequest(route, "/oauth/token", {
      grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: callbackAt(this.env.CONNECTOR_ORIGIN),
    });
    const tokens = answer.ok && tokenPair(await answer.json());
    if (!tokens) return null;
    let saved = false;
    try {
      const hello = await toolRequest(route, tokens.access, 0, "hello", {});
      const identity = hello.ok && await hello.json();
      const nick = identity?.id === 0 && !identity.result?.isError && JSON.parse(identity.result?.content?.[0]?.text ?? "null")?.nick;
      if (typeof nick !== "string" || !/^[a-z0-9_-]{1,24}$/.test(nick)) return null;
      const result = await save({ workspace: route.id, origin: route.origin, nick, access: tokens.access, refresh: tokens.refresh, expires: tokens.expires });
      saved = !!result;
      return result;
    } finally {
      if (!saved) {
        const ended = await tokenRequest(route, "/oauth/revoke", { token: tokens.refresh }).catch(() => null);
        if (onAborted) await onAborted(tokens.refresh, !!ended?.ok);
      }
    }
  }

  async removeLink(browser: string, installation: string, selected: string, accountId = ""): Promise<"ended" | "unavailable" | "missing"> {
    const route = this.routes().find(({ id }) => id === selected);
    if (!route) return "missing";
    return this.lock(installation + ":" + selected, async () => {
      if (!await this.mayManage(browser, installation, accountId)) return "missing";
      this.sql.exec("DELETE FROM connector_pending WHERE installation = ? AND workspace = ?", installation, selected);
      const linked = this.linkOf(installation, route);
      if (!linked) return "missing";
      const ended = await tokenRequest(route, "/oauth/revoke", { token: linked.refresh }).catch(() => null);
      if (!ended?.ok) return "unavailable";
      this.sql.exec("DELETE FROM connector_links WHERE installation = ? AND workspace = ?", installation, selected);
      return "ended";
    });
  }

  private async renew(installation: string, route: Workspace, linked: Link): Promise<Link | null> {
    const refreshed = await tokenRequest(route, "/oauth/token", { grant_type: "refresh_token", refresh_token: linked.refresh });
    const data = await refreshed.json();
    if (refreshed.status === 400 && data.error === "invalid_grant") {
      this.sql.exec("DELETE FROM connector_links WHERE installation = ? AND workspace = ? AND origin = ?", installation, route.id, route.origin);
      return null;
    }
    const tokens = refreshed.ok && tokenPair(data);
    if (!tokens) throw new Error("workspace refresh unavailable");
    this.sql.exec("UPDATE connector_links SET access = ?, refresh = ?, expires = ? WHERE installation = ? AND workspace = ? AND origin = ?", tokens.access, tokens.refresh, tokens.expires, installation, route.id, route.origin);
    return { ...linked, ...tokens };
  }

  appFor(accessHash: string) {
    const caller = this.checkKey(accessHash);
    return caller?.oauth?.resource === mcpDoorAt(this.env.CONNECTOR_ORIGIN)
      && this.sql.exec("SELECT 1 FROM connector_installations WHERE installation = ? AND expires > ?", caller.label, Date.now()).toArray()[0] ? caller : null;
  }

  refreshGrant(asked: Parameters<Directory["refreshGrant"]>[0]): ReturnType<Directory["refreshGrant"]> {
    const active = this.sql.exec("SELECT 1 FROM oauth_grants JOIN connector_installations ON connector_installations.installation = oauth_grants.label WHERE (refresh_hash = ? OR previous_refresh_hash = ?) AND expires > ?", asked.usedHash, asked.usedHash, asked.now ?? Date.now()).toArray()[0];
    return active ? super.refreshGrant(asked) : { oauthError: "invalid_grant", description: "Sign in again to The Prancing Pony." };
  }

  async callWorkspace(accessHash: string, selected: string, id: string | number, name: string, args: object): Promise<Answer> {
    const caller = this.appFor(accessHash);
    if (!caller) return { refused: "session" };
    const ownerAgent = this.isAgentConnection(caller.label);
    if (ownerAgent && !workspaceReviewHome(this.env)) return { refused: "workspace" };
    const home = !ownerAgent && selected === "home" && homeBinding(this.env);
    if (home) {
      return this.lock(caller.label + ":home", async () => {
        if (!this.appFor(accessHash)) return { refused: "session" };
        try {
          await this.activateHome(caller.label);
          if (!this.appFor(accessHash)) return { refused: "session" };
          const answer = await home.installedAgent(caller.label, { name, args: args as Record<string, unknown> });
          return answer?.result
            ? { result: answer.result, workspace: answer.identity.id, nick: answer.identity.nick }
            : { refused: "workspace" };
        } catch {
          return { refused: "unavailable" };
        }
      });
    }
    const route = this.routes().find(({ id: found }) => found === selected);
    if (!route) return { refused: "workspace" };
    const installation: string = caller.label;
    return this.lock(installation + ":" + (ownerAgent ? "home-consent" : route.id), async () => {
      if (!this.appFor(accessHash)) return { refused: "session" };
      return this.callLinkedWorkspace(installation, route, id, name, args);
    });
  }

  private async callLinkedWorkspace(installation: string, route: Workspace, id: string | number, name: string, args: object): Promise<Answer> {
    let linked = this.linkOf(installation, route);
    if (linked && linked.expires <= Date.now() + MINUTE) linked = await this.renew(installation, route, linked);
    if (!linked) return { refused: "workspace" };
    const answer = await toolRequest(route, linked.access, id, name, args);
    if (answer.status === 401) {
      const renewed = await this.renew(installation, route, linked);
      return { refused: renewed ? "retry" : "workspace" };
    }
    if (!answer.ok) return { refused: "unavailable" };
    const data = await answer.json();
    if (data?.jsonrpc !== "2.0" || data.id !== id || !data.result || typeof data.result !== "object") return { refused: "unavailable" };
    return { result: data.result, workspace: route.id, nick: linked.nick };
  }
}
