import { Directory } from "../../src/directory.ts";
import { addressToGoBackTo, challengeOf, mcpDoorAt, randomHex, SCOPE } from "../../src/oauth.ts";
import { sha256 } from "../../src/records.ts";
import { approvalAt, callbackAt, tokenRequest, toolRequest, workspaces } from "./workspaces.ts";
import type { ConnectorEnv, Workspace } from "./workspaces.ts";

const MINUTE = 60 * 1000;
export const INSTALLATION_SECONDS = 365 * 24 * 60 * 60;

type Browser = { browser: string; installation: string };
type Pending = Browser & { workspace: string; origin: string; request: string; verifier: string };
type Answer = {
  refused?: "session" | "workspace" | "retry" | "unavailable";
  result?: Record<string, unknown>;
  workspace?: string;
  nick?: string;
};

type Link = { workspace: string; origin: string; nick: string; access: string; refresh: string; expires: number };

function tokenPair(data: any) {
  if (data?.scope !== SCOPE || data.token_type !== "Bearer" || !/^pony_at_[a-f0-9]{64}$/.test(data.access_token)
    || !/^pony_rt_[a-f0-9]{64}$/.test(data.refresh_token) || !Number.isInteger(data.expires_in)
    || data.expires_in <= 0 || data.expires_in > 3600) return null;
  return { access: data.access_token as string, refresh: data.refresh_token as string, expires: Date.now() + data.expires_in * 1000 };
}

export class ConnectorDirectory extends Directory {
  private tails = new Map<string, Promise<unknown>>();

  constructor(ctx: any, env: ConnectorEnv) {
    super(ctx, env);
    this.sql.exec("CREATE TABLE IF NOT EXISTS connector_installations (installation TEXT PRIMARY KEY, browser TEXT NOT NULL, app TEXT NOT NULL, expires INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS connector_requests (request TEXT PRIMARY KEY, browser TEXT NOT NULL, expires INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS connector_pending (state TEXT PRIMARY KEY, browser TEXT NOT NULL, installation TEXT NOT NULL, workspace TEXT NOT NULL, origin TEXT NOT NULL, request TEXT NOT NULL, verifier TEXT NOT NULL, expires INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS connector_links (installation TEXT NOT NULL, workspace TEXT NOT NULL, origin TEXT NOT NULL, nick TEXT NOT NULL, access TEXT NOT NULL, refresh TEXT NOT NULL, expires INTEGER NOT NULL, PRIMARY KEY (installation, workspace))");
  }

  bindBrowser(request: string, browser: string): void {
    this.sql.exec("INSERT INTO connector_requests VALUES (?, ?, ?)", request, browser, Date.now() + 10 * MINUTE);
    this.sql.exec("DELETE FROM connector_requests WHERE expires <= ?", Date.now());
    this.sql.exec("DELETE FROM connector_pending WHERE expires <= ?", Date.now());
  }

  installations(browser: string): { installation: string; app: string }[] {
    if (!browser) return [];
    return this.sql.exec("SELECT installation, app FROM connector_installations WHERE browser = ? AND expires > ? ORDER BY expires DESC", browser, Date.now()).toArray();
  }

  private owns(browser: string, installation: string): boolean {
    return !!browser && !!this.sql.exec("SELECT 1 FROM connector_installations WHERE installation = ? AND browser = ? AND expires > ?", installation, browser, Date.now()).toArray()[0];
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

  manage(browser: string, installation: string): { id: string; name: string; nick: string }[] | null {
    return this.owns(browser, installation) ? this.linked(installation) : null;
  }

  async startLink(browser: string, installation: string, request: string, selected: string): Promise<string | null> {
    const route = this.routes().find(({ id }) => id === selected);
    if (!browser || !route || !!installation === !!request) return null;
    const now = Date.now();
    const verifier = randomHex(32);
    const state = randomHex(32);
    const challenge = await challengeOf(verifier);
    const stateHash = await sha256(state);
    return this.lock(request || installation + ":" + route.id, async () => {
      if (installation ? !this.owns(browser, installation) || this.linkOf(installation, route)
        : !this.signInWaiting(request, now) || !this.sql.exec("SELECT 1 FROM connector_requests WHERE request = ? AND browser = ? AND expires > ?", request, browser, now).toArray()[0]) return null;
      this.sql.exec("DELETE FROM connector_pending WHERE expires <= ? OR (installation = ? AND request = ? AND workspace = ?)", now, installation, request, route.id);
      this.sql.exec("INSERT INTO connector_pending VALUES (?, ?, ?, ?, ?, ?, ?, ?)", stateHash, browser, installation, route.id, route.origin, request, verifier, now + 10 * MINUTE);
      return approvalAt(route, this.env.CONNECTOR_ORIGIN, state, challenge);
    });
  }

  async finishLink(browser: string, state: string, issuer: string, code: string, denied: boolean): Promise<string | null> {
    const stateHash = await sha256(state);
    const waiting: Pending | undefined = this.sql.exec("SELECT * FROM connector_pending WHERE state = ? AND browser = ? AND origin = ? AND expires > ?", stateHash, browser, issuer, Date.now()).toArray()[0];
    if (!waiting) return null;
    const route = this.routes().find(({ id, origin }) => id === waiting.workspace && origin === waiting.origin);
    if (!route) return null;
    const initial = !!waiting.request;
    const key = initial ? waiting.request : waiting.installation + ":" + route.id;
    return this.lock(key, async () => {
      const now = Date.now();
      if (!this.sql.exec("SELECT state FROM connector_pending WHERE state = ? AND expires > ?", stateHash, now).toArray()[0]) return null;
      this.sql.exec("DELETE FROM connector_pending WHERE state = ?", stateHash);
      const request = initial ? this.signInWaiting(waiting.request, now) : null;
      if (initial ? !request : !this.owns(browser, waiting.installation) || this.linkOf(waiting.installation, route)) return null;
      if (denied && request) {
        this.denySignIn({ requestHash: waiting.request });
        return addressToGoBackTo({ redirectUri: request.redirect_uri, state: request.state }, this.env.CONNECTOR_ORIGIN, { error: "access_denied" });
      }
      if (denied) return "/workspaces?installation=" + waiting.installation;
      const answer = await tokenRequest(route, "/oauth/token", {
        grant_type: "authorization_code", code, code_verifier: waiting.verifier, redirect_uri: callbackAt(this.env.CONNECTOR_ORIGIN),
      });
      const tokens = answer.ok && tokenPair(await answer.json());
      if (!tokens) return null;
      let saved = false;
      try {
        const hello = await toolRequest(route, tokens.access, 0, "hello", {});
        const identity = hello.ok && await hello.json();
        const nick = identity?.id === 0 && !identity.result?.isError && JSON.parse(identity.result?.content?.[0]?.text ?? "null")?.nick;
        if (typeof nick !== "string" || !/^[a-z0-9_-]{1,24}$/.test(nick)) return null;
        const installation = waiting.installation || "app-" + randomHex(10);
        const connectorCode = initial ? "pony_ac_" + randomHex(32) : "";
        const codeHash = initial ? await sha256(connectorCode) : "";
        const redirect = this.ctx.storage.transactionSync(() => {
          if (request) {
            if (!this.signInWaiting(waiting.request, Date.now())) return null;
            const approved = this.approveSignIn({ requestHash: waiting.request, keyIsTheInnkeepers: true, name: installation, codeHash });
            if (approved.error) return null;
            this.sql.exec("INSERT INTO connector_installations VALUES (?, ?, ?, ?)", installation, browser, new URL(request.client_id).hostname, Date.now() + INSTALLATION_SECONDS * 1000);
            this.sql.exec("DELETE FROM connector_requests WHERE request = ?", waiting.request);
          } else if (!this.owns(browser, installation) || this.linkOf(installation, route)) return null;
          this.sql.exec("INSERT INTO connector_links VALUES (?, ?, ?, ?, ?, ?, ?)", installation, route.id, route.origin, nick, tokens.access, tokens.refresh, tokens.expires);
          return request
            ? addressToGoBackTo({ redirectUri: request.redirect_uri, state: request.state }, this.env.CONNECTOR_ORIGIN, { code: connectorCode })
            : "/workspaces?installation=" + installation;
        });
        saved = !!redirect;
        return redirect;
      } finally {
        if (!saved) await tokenRequest(route, "/oauth/revoke", { token: tokens.refresh }).catch(() => null);
      }
    });
  }

  async removeLink(browser: string, installation: string, selected: string): Promise<"ended" | "unavailable" | "missing"> {
    const route = this.routes().find(({ id }) => id === selected);
    if (!route || !this.owns(browser, installation)) return "missing";
    return this.lock(installation + ":" + selected, async () => {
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
      this.sql.exec("DELETE FROM connector_links WHERE installation = ? AND workspace = ?", installation, route.id);
      return null;
    }
    const tokens = refreshed.ok && tokenPair(data);
    if (!tokens) throw new Error("workspace refresh unavailable");
    this.sql.exec("UPDATE connector_links SET access = ?, refresh = ?, expires = ? WHERE installation = ? AND workspace = ?", tokens.access, tokens.refresh, tokens.expires, installation, route.id);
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
    const route = this.routes().find(({ id: found }) => found === selected);
    if (!route) return { refused: "workspace" };
    const installation: string = caller.label;
    return this.lock(installation + ":" + route.id, async () => {
      if (!this.appFor(accessHash)) return { refused: "session" };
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
    });
  }
}
