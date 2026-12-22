import { emailIn } from "../../start/src/asked.ts";
import { answer, Refused, textIn } from "../../start/src/http.ts";
import type { Fields } from "../../start/src/http.ts";
import { SENDER_NAME } from "../../start/src/mail.ts";
import { keyed, sameText, sixDigits } from "../../start/src/secrets.ts";
import { networkOf } from "../../start/src/visitor.ts";
import { HomeStore, PROOF_MS, SESSION_MS } from "./store.ts";
import type { HomeInviteSelection, HomePrincipal, HomeProfile, HomeStorage, HomeWorkspaceLink } from "./store.ts";

const COOKIE = "__Host-pony-home";
const PREFIX = "/api/home/account/";
export const isHomeAccountPath = (path: string) => path.startsWith(PREFIX);
const TOKEN = /^[0-9a-f]{64}$/;
const MAX_BODY = 2048;

const MAX_PICTURE_BYTES = 32 * 1024;
const MAX_PICTURE_EDGE = 512;
const MAX_PICTURE_BASE64 = Math.ceil(MAX_PICTURE_BYTES / 3) * 4;
const MAX_PROFILE_BODY = MAX_PICTURE_BASE64 + 256;
const HANDLE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/;

interface SignInCode {
  to: string;
  code: string;
  challengeId: string;
  sentAt: number;
  expiresAt: number;
  recipient: { handle: string } | null;
}

export interface HomeAccountConfig {
  origin: string;
  key: string;
  sendCode(letter: SignInCode): Promise<void>;
}

export const UNAVAILABLE = SENDER_NAME + " is unavailable right now. Try again.";

export function signInLetter({ code, sentAt, expiresAt, recipient }: SignInCode) {
  const greeting = recipient
    ? `Welcome back${recipient.handle ? ", @" + recipient.handle : ""}. Good to see you. Here’s your sign-in code.`
    : "Welcome to The Prancing Pony! Here’s your code to get in.";
  const expiry = expiresAt - sentAt === PROOF_MS
    ? "It works for 10 minutes."
    : "Use it within 10 minutes of your first request.";
  return {
    subject: "Your Prancing Pony sign-in code",
    text: [greeting, code, expiry,
      "If you asked more than once, only the newest code works. If you didn’t ask for it, ignore this email."].join("\n\n"),
  };
}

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

function webpPicture(picture: unknown): string | undefined {
  if (picture === undefined) return;
  if (picture === null) return "";
  const invalid = () => new Refused(400, "Choose a WebP picture up to 512 × 512 pixels and 32 KiB.");
  if (typeof picture !== "string" || picture.length > MAX_PICTURE_BASE64 ||
      picture.length % 4 !== 0 || !/^[a-z0-9+/]+={0,2}$/i.test(picture)) throw invalid();
  const decoded = atob(picture);
  if (decoded.length < 20 || decoded.length > MAX_PICTURE_BYTES ||
      decoded.slice(0, 4) !== "RIFF" || decoded.slice(8, 12) !== "WEBP") throw invalid();
  const bytes = Uint8Array.from(decoded, (character) => character.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  if (view.getUint32(4, true) !== bytes.length - 8) throw invalid();
  const smallImage = (width: number, height: number) =>
    width > 0 && width <= MAX_PICTURE_EDGE && height > 0 && height <= MAX_PICTURE_EDGE;
  let foundImage = false;
  for (let offset = 12; offset < bytes.length;) {
    if (offset + 8 > bytes.length) throw invalid();
    const type = decoded.slice(offset, offset + 4);
    const size = view.getUint32(offset + 4, true);
    const start = offset + 8;
    offset = start + size + (size % 2);
    if (offset > bytes.length) throw invalid();
    if (type === "VP8X") {
      if (size !== 10 || (bytes[start] & 2) ||
          !smallImage(view.getUint32(start + 4, true) % 0x1000000 + 1,
            view.getUint16(start + 7, true) + bytes[start + 9] * 65536 + 1)) throw invalid();
    }
    if (type === "VP8 ") {
      if (foundImage || size < 10 || decoded.slice(start + 3, start + 6) !== "\x9d\x01\x2a" ||
          !smallImage(view.getUint16(start + 6, true) & 0x3fff, view.getUint16(start + 8, true) & 0x3fff)) throw invalid();
      foundImage = true;
    }
    if (type === "VP8L") {
      if (foundImage || size < 5 || bytes[start] !== 0x2f) throw invalid();
      const dimensions = view.getUint32(start + 1, true);
      if (!smallImage((dimensions & 0x3fff) + 1, ((dimensions >>> 14) & 0x3fff) + 1)) throw invalid();
      foundImage = true;
    }
  }
  if (!foundImage) throw invalid();
  return picture;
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

  profile(accountId: string): HomeProfile | null {
    return this.store.profile(accountId);
  }

  private async profileRequest(request: Request, now: () => number): Promise<Response> {
    const writing = request.method === "POST";
    const fields = writing ? await fieldsOf(request, MAX_PROFILE_BODY) : null;
    const principal = await this.authenticate(request, now);
    if (!principal) return answer(401, { error: "Sign in to your account." });
    const { accountId } = principal;
    if (fields) {
      const handle = typeof fields.handle === "string" ? fields.handle.trim() : "";
      if (!HANDLE.test(handle) || Object.keys(fields).some((name) => name !== "handle" && name !== "picture")) {
        throw new Refused(400, "Use 1–32 letters, numbers, dashes or underscores. Start with a letter or number.");
      }
      if (!this.store.keepProfile(accountId, handle.toLowerCase(), webpPicture(fields.picture))) {
        return answer(409, { error: "That username is taken. Try another." });
      }
    }
    return answer(200, { profile: this.profile(accountId) });
  }

  private async avatar(request: Request, now: () => number): Promise<Response> {
    const principal = await this.authenticate(request, now);
    if (!principal) return answer(401, { error: "Sign in to your account." });
    const picture = this.store.picture(principal.accountId);
    if (!picture) return answer(404, { error: "No profile picture." });
    const bytes = Uint8Array.from(atob(picture), (character) => character.charCodeAt(0));
    return new Response(bytes, { headers: {
      "content-type": "image/webp",
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "cross-origin-resource-policy": "same-origin",
    } });
  }

  async inviteSelection(request: Request, selection?: HomeInviteSelection): Promise<HomeInviteSelection | null> {
    if (!this.atHome(request, !!selection)) return null;
    const browser = browserOf(request);
    return browser ? this.store.inviteSelection(await this.hash("browser", browser), Date.now(), selection) : null;
  }

  async roomInviteAttempt(request: Request, workspace: string, origin: string, receiptHash: string): Promise<string | null> {
    const principal = await this.authenticate(request);
    const browser = browserOf(request);
    return principal && browser
      ? this.hash("room-invite", JSON.stringify([browser, principal.accountId, workspace, origin, receiptHash]))
      : null;
  }

  async workspaceLinkOwner(request: Request, origin: string): Promise<{ accountId: string; accountHash: string } | null> {
    const principal = await this.authenticate(request);
    if (!principal) return null;
    return { accountId: principal.accountId, accountHash: await this.hash("workspace-link", origin + ":" + principal.accountId) };
  }

  async workspaceAccountHashes(request: Request, origins: string[]): Promise<Record<string, string> | null> {
    const principal = await this.authenticate(request);
    if (!principal) return null;
    const hashes: Record<string, string> = {};
    for (const origin of origins.slice(0, 50)) hashes[origin] = await this.hash("workspace-link", origin + ":" + principal.accountId);
    return hashes;
  }

  async keepWorkspaceLink(request: Request, link: HomeWorkspaceLink): Promise<boolean> {
    const principal = await this.authenticate(request);
    if (!principal) return false;
    this.store.keepWorkspaceLink(principal.accountId, link, Date.now());
    return true;
  }

  async workspaceLinks(request: Request): Promise<(HomeWorkspaceLink & { accountHash: string })[] | null> {
    const principal = await this.authenticate(request);
    if (!principal) return null;
    return Promise.all(this.store.workspaceLinks(principal.accountId).map(async (link) => ({
      ...link, accountHash: await this.hash("workspace-link", link.origin + ":" + principal.accountId),
    })));
  }

  async removeWorkspaceLink(request: Request, origin: string, holder: string): Promise<boolean> {
    const principal = await this.authenticate(request);
    return !!principal && this.store.removeWorkspaceLink(principal.accountId, origin, holder);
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
      const recipient = this.store.signInRecipient(address);
      await this.config.sendCode({ to: email.typed, code, challengeId, sentAt, expiresAt: issued.expiresAt, recipient });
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
    const { pathname: path, search } = new URL(request.url);
    const method = request.method;
    if (!this.atHome(request, method !== "GET")) return answer(403, { error: "Open this page at its own address and try again." });
    try {
      if ((method === "GET" || method === "POST") && path === PREFIX + "profile" && !search) {
        return await this.profileRequest(request, now);
      }
      if (method === "GET" && path === PREFIX + "avatar" && !search) {
        return await this.avatar(request, now);
      }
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
