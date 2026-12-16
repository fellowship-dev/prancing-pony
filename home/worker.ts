import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { directory } from "../src/chat/caller.ts";
import { runHomeConversation } from "../src/chat/home.ts";
import { HttpError, sha256 } from "../src/records.ts";
import { answer, Refused } from "../start/src/http.ts";
import { send } from "../start/src/mail.ts";
import type { Mailer } from "../start/src/env.ts";
import { fieldsOf, HomeAccounts } from "./src/accounts.ts";

type HomeEnv = Env & {
  HOME_ENABLED?: string;
  HOME_ORIGIN: string;
  HOME_ACCOUNT_KEY: string;
  HOME_ACCOUNTS: Namespace;
  HOME_EMAIL: Mailer;
  HOME_MAIL_FROM: string;
  HOME_MAIL_REPLY_TO: string;
};

const missing = () => answer(404, { error: "not found" });
const unavailable = () => answer(503, { error: "Home is unavailable." });
const enabled = (env: HomeEnv) => env.HOME_ENABLED === "true" && env.HOME_STORAGE === "true";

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

// Public HTTP never reaches the account object, even if a route is misconfigured.
export default { fetch: missing };
export { Directory } from "../src/directory.ts";
export { Room } from "../src/room.ts";

export class HomeBrowserService extends WorkerEntrypoint {
  fetch(): Response { return missing(); }

  async inviteAttempt(request: Request, origin: string, workspace: string, attempt: string): Promise<string | null> {
    const env: HomeEnv = this.env;
    if (!enabled(env) || request.method !== "POST" || new URL(request.url).origin !== env.HOME_ORIGIN) return null;
    return env.HOME_ACCOUNTS.get(env.HOME_ACCOUNTS.idFromName("home")).inviteAttempt(request, origin, workspace, attempt);
  }

  async browser(request: Request, trustedNetwork: string): Promise<Response> {
    const env: HomeEnv = this.env;
    if (!enabled(env) || new URL(request.url).origin !== env.HOME_ORIGIN) return missing();
    return env.HOME_ACCOUNTS.get(env.HOME_ACCOUNTS.idFromName("home")).browser(request, trustedNetwork);
  }
}

export class HomeAccountDirectory extends DurableObject {
  readonly #accounts: HomeAccounts | undefined;

  constructor(ctx: DurableObject["ctx"], env: HomeEnv) {
    super(ctx, env);
    if (!enabled(env)) return;
    if (!env.HOME_EMAIL || !env.HOME_MAIL_FROM || !env.HOME_MAIL_REPLY_TO) {
      throw new Error("Home requires a configured mail transport.");
    }
    this.#accounts = new HomeAccounts(ctx.storage, {
      origin: env.HOME_ORIGIN,
      key: env.HOME_ACCOUNT_KEY,
      async sendCode({ to, code }) {
        await send({ EMAIL: env.HOME_EMAIL, MAIL_FROM: env.HOME_MAIL_FROM, MAIL_REPLY_TO: env.HOME_MAIL_REPLY_TO }, to, {
          subject: "Your Pony Home sign-in code",
          text: `Your Home code is ${code}. It works for 10 minutes. If you didn't ask for it, ignore this email.`,
        });
      },
    });
  }

  async inviteAttempt(request: Request, origin: string, workspace: string, attempt: string): Promise<string | null> {
    if (!/^[0-9a-f]{64}$/.test(attempt)) return null;
    const session = await this.#accounts?.authenticate(request);
    if (!session) return null;
    return sha256(JSON.stringify(["home-invite-v1", session.accountId, origin, workspace, attempt]));
  }

  async browser(request: Request, trustedNetwork: string): Promise<Response> {
    const env: HomeEnv = this.env;
    const url = new URL(request.url);
    if (!this.#accounts || !enabled(env) || url.origin !== env.HOME_ORIGIN || request.headers.has("upgrade")) return missing();
    if (url.pathname.startsWith("/api/home/account/")) return this.#accounts.handle(request, trustedNetwork);

    const prefix = "/api/home/conversations/";
    if (request.method !== "POST" || !url.pathname.startsWith(prefix) || url.search) return missing();
    const action = url.pathname.slice(prefix.length);
    const allowed = allowedFields.get(action);
    if (!allowed) return missing();

    try {
      const input = await fieldsOf(request, 16 * 1024);
      const session = await this.#accounts.authenticate(request);
      if (!session) return answer(401, { error: "Sign in to Home." });
      if (Object.keys(input).some((name) => !allowed.includes(name))) return answer(400, { error: "Unknown conversation field." });
      const owner = await directory(env).provisionHomeHolder(session.accountId);
      if (!owner) return unavailable();
      const result = await runHomeConversation(env, { resource: env.HOME_ORIGIN + "/mcp" }, {
        account: { id: session.accountId, owner, agents: [] },
        caller: { kind: "browser", keyHash: owner.keyHash },
      }, action, input);
      return Response.json(action === "hello" ? { nick: owner.nick } : result, { headers: { "cache-control": "no-store" } });
    } catch (error) {
      if (error instanceof HttpError || error instanceof Refused) return answer(error.status, { error: error.message });
      return unavailable();
    }
  }
}
