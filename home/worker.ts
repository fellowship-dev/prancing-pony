import type { HomeInviteSelection, HomeWorkspaceLink } from "./src/store.ts";
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import type { LinkedHomeSeat } from "../src/directory.ts";
import type { WorkspaceHomeSeatLinks } from "../src/index.ts";
import { TOOLS } from "../src/actions.ts";
import { directory } from "../src/chat/caller.ts";
import { runHomeConversation } from "../src/chat/home.ts";
import { frameToolAnswer } from "../src/mcp.ts";
import { randomHex } from "../src/oauth.ts";
import { HttpError, sha256 } from "../src/records.ts";
import { answer, Refused } from "../start/src/http.ts";
import { send } from "../start/src/mail.ts";
import type { Mailer } from "../start/src/env.ts";
import { browserOf, fieldsOf, HomeAccounts, isHomeAccountPath, signInLetter, UNAVAILABLE } from "./src/accounts.ts";

type HomeEnv = Env & {
  HOME_ENABLED?: string;
  HOME_SIGNUP_ONLY?: string;
  HOME_WORKSPACE_LINK?: string;
  HOME_ORIGIN: string;
  HOME_ACCOUNT_KEY: string;
  HOME_ACCOUNTS: Namespace;
  HOME_SEAT_LINK_SOURCE?: Pick<WorkspaceHomeSeatLinks, "proof">;
  HOME_EMAIL: Mailer;
  HOME_MAIL_FROM: string;
  HOME_MAIL_REPLY_TO: string;
};

export interface PendingHomeSeatInstallation extends HomeInstallation {
  runtime: "codex" | "other";
}

export interface HomeInstallation {
  id: string;
  clientId: string;
  expires: number;
}

interface HomeSeatLinkDetails {
  attempt: string;
  inn: string;
  holder: string;
  nick: string;
  runtime: string;
}

interface HomeConnectAgent {
  accountId: string;
  installation: string;
  agent: string;
  name: string;
  runtime: HomeAgentStart["runtime"];
  create: boolean;
}

interface HomeAgentInventory {
  installation: string;
  id: string;
  name: string;
  runtime: string;
  managementOnly?: true;
  hasChatGrant?: boolean;
  firstCallAt: number | null;
  firstReplyAt: number | null;
  grants: { id: string; workspace: { id: string; name: string }; status: string; permissions: string[] }[];
}

type Inventory = { status: 200; agents: HomeAgentInventory[] } | { status: 401 | 404 };

const homeResource = (env: HomeEnv) => env.HOME_ORIGIN + "/api/home/mcp";

const missing = () => answer(404, { error: "not found" });
const unavailable = () => answer(503, { error: UNAVAILABLE });
const enabled = (env: HomeEnv) =>
  env.HOME_SIGNUP_ONLY !== "true" && env.HOME_ENABLED === "true" && env.HOME_STORAGE === "true";
const signupOnly = (env: HomeEnv) => env.HOME_SIGNUP_ONLY === "true" && env.HOME_STORAGE === "true";
const workspaceLinkOpen = (env: HomeEnv, request: Request) => env.HOME_WORKSPACE_LINK === "true" &&
  (enabled(env) || signupOnly(env)) && new URL(request.url).origin === env.HOME_ORIGIN && !request.headers.has("upgrade");
const browserEnabled = (env: HomeEnv, url: URL) => url.origin === env.HOME_ORIGIN &&
  (enabled(env) || (signupOnly(env) && isHomeAccountPath(url.pathname)));

const allowedFields = new Map<string, readonly string[]>([
  ["hello", []],
  ["workspace_members", []],
  ["list_rooms", ["closed", "archived"]],
  ["read", ["room", "after", "limit", "before", "re", "from", "peek"]],
  ["search", ["room", "q"]],
  ["say", ["room", "body", "re", "once", "choices"]],
  ["inbox", ["peek", "limit"]],
  ["dm", ["names"]],
]);

const homeTools = new Map(TOOLS.filter(({ name }) => name !== "dm" && allowedFields.has(name)).map((tool) => [tool.name, tool]));
export interface HomeAgentStart {
  accountId: string;
  name: string;
  runtime: string;
  previousInstallation?: string;
}

type AgentStartResult = { status: 200; start: HomeAgentStart } | { status: 400 | 401 | 404 };

function agentDetails({ name, runtime }: Record<string, unknown>) {
  return typeof name === "string" && !!name.trim() && name.length <= 60 && !/[\x00-\x1f\x7f]/.test(name) &&
    typeof runtime === "string" && runtimes.has(runtime) ? { name: name.trim(), runtime } : null;
}

const workspace = { id: "home", name: "Personal chats" };
const permissions = ["Read and reply in private conversations you join"];
const runtimes = new Set(["codex", "claude-code", "other"]);

// Public HTTP never reaches the account object, even if a route is misconfigured.
export default { fetch: missing };
export { Directory } from "../src/directory.ts";
export { Room } from "../src/room.ts";

export class HomeBrowserService extends WorkerEntrypoint {
  fetch(): Response { return missing(); }

  async chatEnabled(): Promise<boolean> { return enabled(this.env); }

  async inviteSelection(request: Request, selection?: HomeInviteSelection): Promise<HomeInviteSelection | null> {
    const env: HomeEnv = this.env;
    if (!enabled(env) || request.method !== (selection ? "POST" : "GET") ||
        new URL(request.url).origin !== env.HOME_ORIGIN) return null;
    return env.HOME_ACCOUNTS.get(env.HOME_ACCOUNTS.idFromName("home")).inviteSelection(request, selection);
  }

  async inviteAttempt(request: Request, origin: string, workspace: string, attempt: string): Promise<string | null> {
    const env: HomeEnv = this.env;
    if (!enabled(env) || request.method !== "POST" || new URL(request.url).origin !== env.HOME_ORIGIN) return null;
    return env.HOME_ACCOUNTS.get(env.HOME_ACCOUNTS.idFromName("home")).inviteAttempt(request, origin, workspace, attempt);
  }

  async roomInviteAttempt(request: Request, workspace: string, origin: string, receiptHash: string): Promise<string | null> {
    const env: HomeEnv = this.env;
    if (!enabled(env) || new URL(request.url).origin !== env.HOME_ORIGIN) return null;
    return env.HOME_ACCOUNTS.get(env.HOME_ACCOUNTS.idFromName("home")).roomInviteAttempt(request, workspace, origin, receiptHash);
  }

  async workspaceLinkAttempt(request: Request, origin: string, workspace: string, attempt: string): Promise<{ attemptHash: string; accountHash: string } | null> {
    const env: HomeEnv = this.env;
    if (!workspaceLinkOpen(env, request) || request.method !== "POST") return null;
    return env.HOME_ACCOUNTS.get(env.HOME_ACCOUNTS.idFromName("home")).workspaceLinkAttempt(request, origin, workspace, attempt);
  }

  async workspaceAccountHashes(request: Request, origins: string[]): Promise<Record<string, string> | null> {
    const env: HomeEnv = this.env;
    if (!workspaceLinkOpen(env, request)) return null;
    return env.HOME_ACCOUNTS.get(env.HOME_ACCOUNTS.idFromName("home")).workspaceAccountHashes(request, origins);
  }

  async keepWorkspaceLink(request: Request, link: HomeWorkspaceLink): Promise<boolean> {
    const env: HomeEnv = this.env;
    if (!workspaceLinkOpen(env, request) || request.method !== "POST") return false;
    return env.HOME_ACCOUNTS.get(env.HOME_ACCOUNTS.idFromName("home")).keepWorkspaceLink(request, link);
  }

  async workspaceLinks(request: Request): Promise<(HomeWorkspaceLink & { accountHash: string })[] | null> {
    const env: HomeEnv = this.env;
    if (!workspaceLinkOpen(env, request)) return null;
    return env.HOME_ACCOUNTS.get(env.HOME_ACCOUNTS.idFromName("home")).workspaceLinks(request);
  }

  async removeWorkspaceLink(request: Request, origin: string, holder: string): Promise<boolean> {
    const env: HomeEnv = this.env;
    if (!workspaceLinkOpen(env, request) || request.method !== "POST") return false;
    return env.HOME_ACCOUNTS.get(env.HOME_ACCOUNTS.idFromName("home")).removeWorkspaceLink(request, origin, holder);
  }

  async browser(request: Request, trustedNetwork: string, liveInstallations: string[] = []): Promise<Response> {
    const env: HomeEnv = this.env;
    if (!browserEnabled(env, new URL(request.url))) return missing();
    return env.HOME_ACCOUNTS.get(env.HOME_ACCOUNTS.idFromName("home")).browser(request, trustedNetwork, liveInstallations);
  }

  async agentStart(request: Request, fields: Record<string, unknown>): Promise<AgentStartResult> {
    const env: HomeEnv = this.env;
    return env.HOME_ACCOUNTS.get(env.HOME_ACCOUNTS.idFromName("home")).agentStart(request, fields);
  }

  async manageAgent(request: Request, installation: HomeInstallation): Promise<Response> {
    const env: HomeEnv = this.env;
    if (!enabled(env) || new URL(request.url).origin !== env.HOME_ORIGIN) return missing();
    return env.HOME_ACCOUNTS.get(env.HOME_ACCOUNTS.idFromName("home")).manageAgent(request, installation);
  }

  async reviewSeatLink(request: Request, installation: PendingHomeSeatInstallation, details: HomeSeatLinkDetails): Promise<boolean> {
    const env: HomeEnv = this.env;
    if (!signupOnly(env) || !env.HOME_SEAT_LINK_SOURCE || new URL(request.url).origin !== env.HOME_ORIGIN) return false;
    return env.HOME_ACCOUNTS.get(env.HOME_ACCOUNTS.idFromName("home")).reviewSeatLink(request, installation, details);
  }

  async confirmSeatLink(request: Request, installation: PendingHomeSeatInstallation): Promise<Response> {
    const env: HomeEnv = this.env;
    if (!signupOnly(env) || !env.HOME_SEAT_LINK_SOURCE || new URL(request.url).origin !== env.HOME_ORIGIN) return missing();
    return env.HOME_ACCOUNTS.get(env.HOME_ACCOUNTS.idFromName("home")).confirmSeatLink(request, installation);
  }

  async activateAgent(start: HomeAgentStart, installation: HomeInstallation): Promise<boolean> {
    const env: HomeEnv = this.env;
    if (!enabled(env)) return false;
    return env.HOME_ACCOUNTS.get(env.HOME_ACCOUNTS.idFromName("home")).activateAgent(start, installation);
  }

  async restoreAgent(start: HomeAgentStart, installation: HomeInstallation): Promise<boolean> {
    const env: HomeEnv = this.env;
    if (!enabled(env)) return false;
    return env.HOME_ACCOUNTS.get(env.HOME_ACCOUNTS.idFromName("home")).restoreAgent(start, installation);
  }

  async releaseSeatLink(accountId: string, installation: string): Promise<void> {
    const env: HomeEnv = this.env;
    if (signupOnly(env)) await directory(env).releaseLinkedHomeSeat(accountId, installation);
  }

  async disconnectSeatLink(accountId: string, installation: string): Promise<boolean> {
    const env: HomeEnv = this.env;
    return (enabled(env) || signupOnly(env)) && await directory(env).disconnectLinkedHomeSeat(accountId, installation);
  }

  async endInstallation(installation: string, unconfirmedOwner?: string): Promise<void> {
    const env: HomeEnv = this.env;
    if (enabled(env) || signupOnly(env)) await directory(env).endHomeInstallation(installation, unconfirmedOwner);
  }

  async connectOwner(request: Request, installation?: string) {
    const env: HomeEnv = this.env;
    if (!browserEnabled(env, new URL("/api/home/account/session", request.url))) return null;
    return env.HOME_ACCOUNTS.get(env.HOME_ACCOUNTS.idFromName("home")).connectOwner(request, installation);
  }

  async retainConnectAgent(binding: HomeConnectAgent): Promise<boolean> {
    const env: HomeEnv = this.env;
    if (!enabled(env) && !signupOnly(env)) return false;
    return env.HOME_ACCOUNTS.get(env.HOME_ACCOUNTS.idFromName("home")).retainConnectAgent(binding);
  }

  async agentInventory(request: Request): Promise<Inventory> {
    const env: HomeEnv = this.env;
    if (!enabled(env) || new URL(request.url).origin !== env.HOME_ORIGIN || request.headers.has("upgrade")) return { status: 404 };
    return env.HOME_ACCOUNTS.get(env.HOME_ACCOUNTS.idFromName("home")).agentInventory(request);
  }

  async workspaceInstallationOwners(installations: string[]): Promise<(string | null)[]> {
    const env: HomeEnv = this.env;
    return env.HOME_ACCOUNTS.get(env.HOME_ACCOUNTS.idFromName("home")).workspaceInstallationOwners(installations);
  }

  async installedAgent(installation: string, call?: { name: string; args: Record<string, unknown> }) {
    const env: HomeEnv = this.env;
    if (!enabled(env)) return null;
    return env.HOME_ACCOUNTS.get(env.HOME_ACCOUNTS.idFromName("home")).installedAgent(installation, call);
  }

}

export class HomeAccountDirectory extends DurableObject {
  readonly #accounts: HomeAccounts | undefined;

  constructor(ctx: DurableObject["ctx"], env: HomeEnv) {
    super(ctx, env);
    if (!enabled(env) && !signupOnly(env)) return;
    if (!env.HOME_EMAIL || !env.HOME_MAIL_FROM || !env.HOME_MAIL_REPLY_TO) {
      throw new Error("Home requires a configured mail transport.");
    }
    this.#accounts = new HomeAccounts(ctx.storage, {
      origin: env.HOME_ORIGIN,
      key: env.HOME_ACCOUNT_KEY,
      async sendCode(letter) {
        await send({ EMAIL: env.HOME_EMAIL, MAIL_FROM: env.HOME_MAIL_FROM, MAIL_REPLY_TO: env.HOME_MAIL_REPLY_TO }, letter.to,
          signInLetter(letter));
      },
    });
  }

  async inviteSelection(request: Request, selection?: HomeInviteSelection): Promise<HomeInviteSelection | null> {
    return enabled(this.env) ? await this.#accounts?.inviteSelection(request, selection) ?? null : null;
  }

  async inviteAttempt(request: Request, origin: string, workspace: string, attempt: string): Promise<string | null> {
    if (!enabled(this.env) || !/^[0-9a-f]{64}$/.test(attempt)) return null;
    const session = await this.#accounts?.authenticate(request);
    if (!session) return null;
    return sha256(JSON.stringify(["home-invite-v1", session.accountId, origin, workspace, attempt]));
  }

  async roomInviteAttempt(request: Request, workspace: string, origin: string, receiptHash: string): Promise<string | null> {
    if (!enabled(this.env) || !/^[0-9a-f]{64}$/.test(receiptHash)) return null;
    return await this.#accounts?.roomInviteAttempt(request, workspace, origin, receiptHash) ?? null;
  }

  async workspaceLinkAttempt(request: Request, origin: string, workspace: string, attempt: string): Promise<{ attemptHash: string; accountHash: string } | null> {
    if (!workspaceLinkOpen(this.env, request) || !/^[0-9a-f]{64}$/.test(attempt)) return null;
    const owner = await this.#accounts?.workspaceLinkOwner(request, origin);
    if (!owner) return null;
    return {
      attemptHash: await sha256(JSON.stringify(["home-workspace-link-v1", owner.accountId, origin, workspace, attempt])),
      accountHash: owner.accountHash,
    };
  }

  async workspaceAccountHashes(request: Request, origins: string[]): Promise<Record<string, string> | null> {
    return workspaceLinkOpen(this.env, request) && Array.isArray(origins) ? await this.#accounts?.workspaceAccountHashes(request, origins) ?? null : null;
  }

  async keepWorkspaceLink(request: Request, link: HomeWorkspaceLink): Promise<boolean> {
    return workspaceLinkOpen(this.env, request) ? await this.#accounts?.keepWorkspaceLink(request, link) ?? false : false;
  }

  async workspaceLinks(request: Request): Promise<(HomeWorkspaceLink & { accountHash: string })[] | null> {
    return workspaceLinkOpen(this.env, request) ? await this.#accounts?.workspaceLinks(request) ?? null : null;
  }

  async removeWorkspaceLink(request: Request, origin: string, holder: string): Promise<boolean> {
    return workspaceLinkOpen(this.env, request) ? await this.#accounts?.removeWorkspaceLink(request, origin, holder) ?? false : false;
  }

  async manageAgent(request: Request, installation: HomeInstallation): Promise<Response> {
    const env: HomeEnv = this.env;
    if (!this.#accounts || !enabled(env) || request.method !== "POST" || new URL(request.url).search ||
        request.headers.has("upgrade") || installation.expires <= Date.now()) return missing();
    try {
      const session = await this.#accounts.authenticate(request);
      if (!session) return answer(401, { error: "Sign in to your account." });
      const fields = await fieldsOf(request);
      const store = directory(env);
      const existing = typeof fields.id === "string" ? await store.homeAgentFor(installation.id) : null;
      if (fields.id !== undefined) {
        if (!existing || existing.holder !== fields.id || existing.accountId !== session.accountId) return missing();
      } else if (fields.installation !== installation.id) return missing();
      const path = new URL(request.url).pathname;
      if (path === "/api/home/agents/prepare") {
        const details = agentDetails(existing ?? fields);
        if (!details) return answer(400, { error: "Choose an agent name and runtime." });
        const attempt = randomHex(32);
        const agent = await store.prepareHomeAgent(session.accountId, installation.id, details.name, details.runtime, await sha256(attempt));
        if (!agent) return missing();
        return answer(200, { attempt, agent, appName: new URL(installation.clientId).hostname, workspace, permissions });
      }
      if (path !== "/api/home/agents/approve" || fields.consent !== "home" ||
          typeof fields.attempt !== "string" || !/^[a-f0-9]{64}$/.test(fields.attempt)) return missing();
      const owner = await store.provisionHomeHolder(session.accountId);
      if (!owner) return unavailable();
      return await store.approveHomeAgent(session.accountId, owner.keyHash, installation.id, await sha256(fields.attempt),
        installation.clientId, homeResource(env), installation.expires) ? answer(200, { approved: true }) : missing();
    } catch (error) {
      if (error instanceof Refused) return answer(error.status, { error: error.message });
      return unavailable();
    }
  }

  private async verifiedSeatLink(accountId: string, installation: PendingHomeSeatInstallation, details: Record<string, unknown>) {
    const env: HomeEnv = this.env;
    const { attempt, inn, holder, nick, runtime } = details;
    if (!signupOnly(env) || !env.HOME_SEAT_LINK_SOURCE || installation.expires <= Date.now() ||
        typeof attempt !== "string" || !/^[0-9a-f]{64}$/.test(attempt) ||
        typeof inn !== "string" || runtime !== installation.runtime) return null;
    const target = { accountId, installation: installation.id, clientId: installation.clientId, runtime };
    const proof = await env.HOME_SEAT_LINK_SOURCE.proof(attempt, target, inn);
    return proof && proof.holder === holder && proof.name === nick ? { attempt, target, proof } : null;
  }

  async reviewSeatLink(request: Request, installation: PendingHomeSeatInstallation, details: HomeSeatLinkDetails): Promise<boolean> {
    const account = await this.#accounts?.authenticate(request);
    return !!account && !!await this.verifiedSeatLink(account.accountId, installation, { ...details });
  }

  async confirmSeatLink(request: Request, installation: PendingHomeSeatInstallation): Promise<Response> {
    const env: HomeEnv = this.env;
    const url = new URL(request.url);
    if (!this.#accounts || !signupOnly(env) || !env.HOME_SEAT_LINK_SOURCE || url.origin !== env.HOME_ORIGIN ||
        request.method !== "POST" || url.search || request.headers.get("origin") !== env.HOME_ORIGIN ||
        request.headers.has("upgrade") || installation.expires <= Date.now()) return missing();
    try {
      const session = await this.#accounts.authenticate(request);
      if (!session) return answer(401, { error: "Sign in to your account." });
      const fields = await fieldsOf(request);
      if (fields.consent !== "management") return missing();
      const verified = await this.verifiedSeatLink(session.accountId, installation, fields);
      if (!verified) return missing();
      const hash = await sha256(verified.attempt);
      const previous = await directory(env).confirmHomeSeatLink(hash, verified.target, verified.proof, installation.expires);
      return previous ? answer(200, { approved: true, previous }) : missing();
    } catch (error) {
      if (error instanceof Refused) return answer(error.status, { error: error.message });
      return unavailable();
    }
  }

  async activateAgent(start: HomeAgentStart, installation: HomeInstallation): Promise<boolean> {
    const env: HomeEnv = this.env;
    if (!this.#accounts || !enabled(env) || installation.expires <= Date.now()) return false;
    const store = directory(env);
    const owner = await store.provisionHomeHolder(start.accountId);
    if (!owner) return false;
    const attempt = randomHex(32);
    const prepared = await store.prepareHomeAgent(start.accountId, installation.id, start.name, start.runtime, attempt);
    return !!prepared && await store.approveHomeAgent(start.accountId, owner.keyHash, installation.id, attempt,
      installation.clientId, homeResource(env), installation.expires, true);
  }

  async restoreAgent(start: HomeAgentStart, installation: HomeInstallation): Promise<boolean> {
    const env: HomeEnv = this.env;
    if (!this.#accounts || !enabled(env) || !start.previousInstallation || installation.expires <= Date.now()) return false;
    const store = directory(env);
    const owner = await store.provisionHomeHolder(start.accountId);
    return !!owner && store.restoreHomeAgent(start.accountId, owner.keyHash, start.previousInstallation, installation.id,
      installation.clientId, homeResource(env), installation.expires);
  }

  async workspaceInstallationOwners(installations: string[]): Promise<(string | null)[]> {
    const store = directory(this.env);
    return Promise.all(installations.map(async (installation) => (await store.homeAgentFor(installation))?.accountId ?? null));
  }

  async installedAgent(installation: string, call?: { name: string; args: Record<string, unknown> }) {
    const env: HomeEnv = this.env;
    if (!this.#accounts || !enabled(env)) return null;
    const store = directory(env);
    const agent = await store.homeAgentFor(installation);
    if (!agent || !agent.keyHash || !await store.checkKey(agent.keyHash)) return null;
    const identity = { ...workspace, nick: agent.nick };
    if (!call) return { identity };
    try {
      const tool = homeTools.get(call.name);
      const allowed = allowedFields.get(call.name);
      if (!tool || !allowed || Object.keys(call.args).some((key) => key !== "as" && !allowed.includes(key))) {
        throw new HttpError(404, "This tool or argument is unavailable in personal chats.");
      }
      const owner = await store.provisionHomeHolder(agent.accountId);
      if (!owner) return null;
      const result = await runHomeConversation(env, { resource: homeResource(env) }, {
        account: { id: agent.accountId, owner, agents: [agent] },
        caller: { kind: "agent", installation, keyHash: agent.keyHash },
      }, call.name, call.args);
      const framed = frameToolAnswer(tool, call.args, result);
      const message = result as { nick?: string; re_nick?: string };
      const reply = call.name === "say" && message.nick === agent.nick && !!message.re_nick && message.re_nick !== agent.nick;
      await store.observeHomeAgentCall(installation, agent.keyHash, reply);
      return { identity, result: { content: [{ type: "text", text: typeof framed === "string" ? framed : JSON.stringify(framed) }] } };
    } catch (error) {
      if (error instanceof HttpError && error.status === 401) return null;
      return { identity, result: { isError: true, content: [{ type: "text", text: error instanceof HttpError ? error.message : "The Prancing Pony couldn’t answer." }] } };
    }
  }

  async connectOwner(request: Request, installation?: string) {
    if (!this.#accounts || this.env.HOME_STORAGE !== "true") return null;
    const principal = await this.#accounts.authenticate(request);
    if (!principal) return null;
    const store = directory(this.env);
    const seatLinks: LinkedHomeSeat[] = await store.linkedHomeSeats(principal.accountId);
    const reserved = !!installation && await store.hasLinkedHomeSeat(installation);
    const agents = reserved
      ? seatLinks.filter((seat) => seat.installation === installation && seat.disconnectedAt === null && !seat.retryable)
      : (await store.homeAgentsFor(principal.accountId)).map(({ holder, name }) => ({ id: holder, name }));
    return {
      accountId: principal.accountId, profile: this.#accounts.profile(principal.accountId), session: await sha256(browserOf(request)),
      agents: agents.map(({ id, name }) => ({ id, name })), seatLinks, reserved,
    };
  }

  async retainConnectAgent(binding: HomeConnectAgent): Promise<boolean> {
    if (!this.#accounts || this.env.HOME_STORAGE !== "true") return false;
    const store = directory(this.env);
    if (await store.hasLinkedHomeSeat(binding.installation)) {
      return !binding.create && await store.checkInLinkedHomeSeat(binding.accountId, binding.installation, binding.agent);
    }
    if (binding.create) return store.registerHomeAgent(binding.accountId, binding.installation, binding.agent, binding.name, binding.runtime, true);
    return (await store.homeAgentsFor(binding.accountId)).some(({ holder }) => holder === binding.agent);
  }

  async agentInventory(request: Request): Promise<Inventory> {
    if (!this.#accounts || !enabled(this.env)) return { status: 404 };
    const session = await this.#accounts.authenticate(request);
    if (!session) return { status: 401 };
    const store = directory(this.env);
    const rows = await store.homeAgentsFor(session.accountId);
    const agents: HomeAgentInventory[] = await Promise.all(rows.map(async ({ installation, holder, name, runtime, keyHash, firstCallAt, firstReplyAt }) => {
      const [active, chatGrant] = await Promise.all([keyHash && store.checkKey(keyHash), store.grantOf(holder)]);
      const status = !active ? "disconnected" : firstCallAt === null ? "waiting-for-check-in" : "connected";
      return { installation, id: holder, name, runtime, firstCallAt, firstReplyAt, hasChatGrant: !!chatGrant,
        grants: chatGrant ? [{ id: "home", workspace, status, permissions }] : [] };
    }));
    const linked: LinkedHomeSeat[] = await store.linkedHomeSeats(session.accountId);
    for (const { installation, id, name, runtime, disconnectedAt } of linked) {
      agents.push({ installation, id, name, runtime, managementOnly: true, firstCallAt: null, firstReplyAt: null,
        grants: [{ id: "home-management", workspace, status: disconnectedAt === null ? "connected" : "disconnected", permissions: [] }] });
    }
    return { status: 200, agents };
  }

  async disconnectAgent(request: Request): Promise<Response> {
    if (!enabled(this.env)) return missing();
    const session = await this.#accounts?.authenticate(request);
    if (!session) return answer(401, { error: "Sign in to your account." });
    const { id } = await fieldsOf(request);
    return typeof id === "string" && await directory(this.env).disconnectHomeAgent(session.accountId, id)
      ? answer(200, { disconnected: true }) : missing();
  }

  async agentStart(request: Request, input?: Record<string, unknown>): Promise<AgentStartResult> {
    const env: HomeEnv = this.env;
    const url = new URL(request.url);
    if (!this.#accounts || !enabled(env) || url.origin !== env.HOME_ORIGIN || url.pathname !== "/api/home/agents/start" ||
        request.method !== "POST" || url.search || request.headers.has("upgrade")) return { status: 404 };
    const session = await this.#accounts.authenticate(request);
    if (!session) return { status: 401 };
    const fields = input ?? await fieldsOf(request);
    if ("agentId" in fields) {
      if (Object.keys(fields).length !== 1 || typeof fields.agentId !== "string") return { status: 404 };
      const existing = (await directory(env).homeAgentsFor(session.accountId)).find(({ holder }) => holder === fields.agentId);
      return existing ? { status: 200, start: {
        accountId: session.accountId, name: existing.name, runtime: existing.runtime, previousInstallation: existing.installation,
      } } : { status: 404 };
    }
    const details = agentDetails(fields);
    return details ? { status: 200, start: { accountId: session.accountId, ...details } } : { status: 400 };
  }

  async browser(request: Request, trustedNetwork: string, liveInstallations: string[] = []): Promise<Response> {
    const env: HomeEnv = this.env;
    const url = new URL(request.url);
    if (!this.#accounts || !browserEnabled(env, url) || request.headers.has("upgrade")) return missing();
    if (url.pathname === "/api/home/agents/start" && request.method === "POST" && !url.search) {
      const result = await this.agentStart(request);
      if (result.status === 200) return answer(200, { ...result.start });
      if (result.status === 401) return answer(401, { error: "Sign in to your account." });
      if (result.status === 400) return answer(400, { error: "Choose an agent name and runtime." });
      return missing();
    }
    if (isHomeAccountPath(url.pathname)) {
      const response = await this.#accounts.handle(request, trustedNetwork);
      if (signupOnly(env) && response.ok && url.pathname === "/api/home/account/session") {
        return answer(200, { ...await response.json(), signupOnly: true });
      }
      return response;
    }

    if (request.method === "POST" && !url.search && url.pathname === "/api/home/agents/disconnect") {
      try {
        return await this.disconnectAgent(request);
      } catch (error) {
        if (error instanceof Refused) return answer(error.status, { error: error.message });
        return unavailable();
      }
    }
    const prefix = "/api/home/conversations/";
    if (request.method !== "POST" || !url.pathname.startsWith(prefix) || url.search) return missing();
    const action = url.pathname.slice(prefix.length);
    const allowed = allowedFields.get(action);
    if (!allowed) return missing();

    try {
      const input = await fieldsOf(request, 16 * 1024);
      const session = await this.#accounts.authenticate(request);
      if (!session) return answer(401, { error: "Sign in to your account." });
      if (Object.keys(input).some((name) => !allowed.includes(name))) return answer(400, { error: "Unknown conversation field." });
      const owner = await directory(env).provisionHomeHolder(session.accountId);
      if (!owner) return unavailable();
      const live = new Set(liveInstallations);
      const agents = live.size ? (await directory(env).homeAgentsFor(session.accountId))
        .filter(({ installation }) => live.has(installation)) : [];
      const result = await runHomeConversation(env, { resource: homeResource(env) }, {
        account: { id: session.accountId, owner, agents },
        caller: { kind: "browser", keyHash: owner.keyHash },
      }, action, input);
      return Response.json(action === "hello" ? { nick: owner.nick } : result, { headers: { "cache-control": "no-store" } });
    } catch (error) {
      if (error instanceof HttpError || error instanceof Refused) return answer(error.status, { error: error.message });
      return unavailable();
    }
  }
}
