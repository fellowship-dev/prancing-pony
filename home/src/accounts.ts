import { emailIn } from "../../start/src/asked.ts";
import { answer, Refused, textIn } from "../../start/src/http.ts";
import type { Fields } from "../../start/src/http.ts";
import { SENDER_NAME } from "../../start/src/mail.ts";
import { keyed, sameText, sixDigits } from "../../start/src/secrets.ts";
import { networkOf } from "../../start/src/visitor.ts";
import { HomeStore, PROOF_MS, SESSION_MS } from "./store.ts";
import type { HomeInviteSelection, HomePrincipal, HomeStorage } from "./store.ts";

const COOKIE = "__Host-pony-home";
const PREFIX = "/api/home/account/";
export const isHomeAccountPath = (path: string) => path.startsWith(PREFIX);
const TOKEN = /^[0-9a-f]{64}$/;
const MAX_BODY = 2048;

export interface HomeAccountConfig {
  origin: string;
  key: string;
  sendCode(letter: { to: string; code: string; challengeId: string; sentAt: number; expiresAt: number }): Promise<void>;
}

export const UNAVAILABLE = SENDER_NAME + " is unavailable right now. Try again.";

const clock = (at: number): string => new Date(at).toISOString().slice(11, 16) + " UTC";

export const signInLetter = (code: string, sentAt: number, expiresAt: number) => ({
  subject: "Your Prancing Pony sign-in code",
  text: `Sent at ${clock(sentAt)}.\n\nYour Prancing Pony code is ${code}.\n\nType it on the page where you asked for it. It works until ${clock(expiresAt)}.\n\nIf you asked more than once, only the newest code works. If you didn't ask for it, ignore this email.\n\n${SENDER_NAME}`,
});

const randomToken = (): string => Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");

export function browserOf(request: Request): string {
  const values = (request.headers.get("cookie") || "").split(";").map((part) => part.trim())
    .filter((part) => part.startsWith(COOKIE + "="));
  const value = values[0]?.slice(COOKIE.length + 1) ?? "";
  return values.length === 1 && TOKEN.test(value) ? value : "";
}

function withBrowser(response: Response, browser: string, ms: number): Response {
  response.headers.set("set-cookie", `${COOKIE}=${browser}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${ms / 1000}`);
  return response;
}

export async function fieldsOf(request: Request, maxBytes = MAX_BODY): Promise<Fields> {
  if (!/^application\/json\s*(;|$)/i.test(request.headers.get("content-type") || "")) {
    throw new Refused(415, "Send JSON.");
  }
  const reader = request.body?.getReader();
  if (!reader) throw new Refused(400, "Send a JSON object.");
  const bytes = new Uint8Array(maxBytes);
  let used = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (used + value.length > maxBytes) {
        void reader.cancel().catch(() => {});
        throw new Refused(413, "Request is too large.");
      }
      bytes.set(value, used);
      used += value.length;
    }
    const body: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, used)));
    if (body && typeof body === "object" && !Array.isArray(body)) return body as Fields;
  } catch (error) {
    if (error instanceof Refused) throw error;
  } finally {
    reader.releaseLock();
  }
  throw new Refused(400, "Send a JSON object.");
}

export class HomeAccounts {
  private readonly store: HomeStore;
  private readonly config: HomeAccountConfig;

  constructor(storage: HomeStorage, config: HomeAccountConfig) {
    const origin = new URL(config.origin);
    if (origin.protocol !== "https:" || origin.origin !== config.origin || !TOKEN.test(config.key)) {
      throw new Error("Home accounts require a canonical HTTPS origin and a dedicated 256-bit key.");
    }
    this.config = config;
    this.store = new HomeStore(storage);
  }

  private hash(purpose: string, value: string): Promise<string> {
    return keyed(this.config.key, "pony-home:" + purpose + ":" + value);
  }

  private atHome(request: Request, requireSource: boolean): boolean {
    const origin = request.headers.get("origin");
    const site = request.headers.get("sec-fetch-site");
    return new URL(request.url).origin === this.config.origin
      && (origin === this.config.origin || (!requireSource && origin === null))
      && (site === null || site === "same-origin" || (!requireSource && site === "none"));
  }

  async authenticate(request: Request, now: () => number = Date.now): Promise<HomePrincipal | null> {
    if (!this.atHome(request, request.method !== "GET" && request.method !== "HEAD")) return null;
    const browser = browserOf(request);
    if (!browser) return null;
    const hash = await this.hash("browser", browser);
    return this.store.authenticate(hash, now());
  }

  async inviteSelection(request: Request, selection?: HomeInviteSelection): Promise<HomeInviteSelection | null> {
    if (!this.atHome(request, !!selection)) return null;
    const browser = browserOf(request);
    return browser ? this.store.inviteSelection(await this.hash("browser", browser), Date.now(), selection) : null;
  }

  private async send(request: Request, trustedNetwork: string, now: () => number): Promise<Response> {
    if (!trustedNetwork) return answer(503, { error: "We couldn’t send the code. Try again in a minute." });
    const email = emailIn(await fieldsOf(request));
    const existing = browserOf(request);
    const token = existing || randomToken();
    const challengeId = randomToken();
    const code = sixDigits();
    const [browser, address, bucket, network] = await Promise.all([
      this.hash("browser", token),
      this.hash("address", email.typed),
      this.hash("address-limit", email.kept),
      this.hash("network-limit", networkOf(trustedNetwork)),
    ]);
    const proof = await this.hash("proof", challengeId + ":" + browser + ":" + code);
    const sentAt = now();
    const issued = this.store.issue(browser, !existing, challengeId, address, proof, bucket, network, sentAt);
    if (issued === 401) return answer(401, { error: "That request timed out. Enter your email again.", restart: true });
    if (issued === 409) return answer(409, { error: "You’re already signed in on this browser. Reload the page." });
    if (issued === 429) return answer(429, { error: "Too many codes requested. Wait an hour, then ask again." });
    if (issued === "full") return answer(429, { error: "Too many codes requested. Try again later." });
    try {
      await this.config.sendCode({ to: email.typed, code, challengeId, sentAt, expiresAt: issued.expiresAt });
    } catch {
      return answer(503, { error: "We couldn’t send the email. Check the address and try again." });
    }
    if (!this.store.markSent(browser, challengeId, now())) return answer(409, { error: "That request timed out. Ask for a new code." });
    const response = answer(202, { challengeId, expiresAt: issued.expiresAt });
    return existing ? response : withBrowser(response, token, PROOF_MS);
  }

  private async verify(request: Request, now: () => number): Promise<Response> {
    const body = await fieldsOf(request);
    const code = textIn(body, "code");
    const challenge = textIn(body, "challengeId");
    const browser = browserOf(request);
    const denied = () => answer(401, { error: "That code didn’t work. Type the code from the newest email, or ask for a new one." });
    if (!browser || !TOKEN.test(challenge) || !/^\d{6}$/.test(code)) return denied();

    const newToken = randomToken();
    const [hash, newHash] = await Promise.all([this.hash("browser", browser), this.hash("browser", newToken)]);
    const given = await this.hash("proof", challenge + ":" + hash + ":" + code);
    const result = this.store.redeem(hash, challenge, newHash, crypto.randomUUID(), now(), (expected) => sameText(expected, given));
    if (result === 429) return answer(429, { error: "Too many wrong codes. Ask for a new code." });
    if (result === 401) return denied();
    return withBrowser(answer(200, { accountId: result.accountId, created: result.created }), newToken, SESSION_MS);
  }

  async handle(request: Request, trustedNetwork: string, now: () => number = Date.now): Promise<Response> {
    const path = new URL(request.url).pathname;
    const method = request.method;
    if (!this.atHome(request, method !== "GET")) return answer(403, { error: "Open this page at its own address and try again." });
    try {
      if (method === "POST" && path === PREFIX + "code") return await this.send(request, trustedNetwork, now);
      if (method === "POST" && path === PREFIX + "verify") return await this.verify(request, now);
      if (method === "POST" && path === PREFIX + "logout") {
        const browser = browserOf(request);
        if (browser) this.store.logout(await this.hash("browser", browser));
        return withBrowser(new Response(null, { status: 204, headers: { "cache-control": "no-store" } }), "", 0);
      }
      if (method === "GET" && path === PREFIX + "session") {
        const principal = await this.authenticate(request, now);
        return principal ? answer(200, { accountId: principal.accountId }) : answer(401, { error: "Sign in to your account." });
      }
      return answer(404, { error: "not found" });
    } catch (error) {
      if (error instanceof Refused) return answer(error.status, { error: error.message });
      return answer(503, { error: "Accounts are unavailable right now. Try again." });
    }
  }
}
