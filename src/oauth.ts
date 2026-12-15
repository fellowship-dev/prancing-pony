import { HttpError, logFault, sha256 } from "./records.ts";
import { ROOM_NAME, directory, hex, holderIn, innName, innNameNow, isPaused, orRefuse, unlessTheDirectoryRunsOlderCode } from "./chat/caller.ts";
import { nameAskedFor, nameTheInnProposes } from "./chat/keys.ts";
import { PAUSED_INN } from "./actions.ts";
import type { AgentUnderAWing } from "./directory.ts";
import { seatLink } from "./seat-link.ts";
import type { SeatLink } from "./seat-link.ts";
import SIGN_IN_PAGE from "../docs/authorize.html";

export const SCOPE = "inn";
const PROTECTED_RESOURCE = "/.well-known/oauth-protected-resource";
const AUTHORIZATION_SERVER = "/.well-known/oauth-authorization-server";
const MCP_DOOR = "/mcp";

export const SIGN_IN_FIRST = "sign in: add this inn in your app, or send Authorization: Bearer <key>";

export const signInIsOn = (env: Env): boolean => env.OAUTH === "true";
export const wingIsOn = (env: Env): boolean => signInIsOn(env) && env.OAUTH_WING === "true";

export const isADiscoveryPath = (path: string): boolean => path.startsWith("/.well-known/oauth-");
export const mcpDoorAt = (origin: string): string => origin + MCP_DOOR;

export function discoveryDocument(env: Env, origin: string, path: string): Record<string, unknown> | null {
  if (path === PROTECTED_RESOURCE || path === PROTECTED_RESOURCE + MCP_DOOR) {
    return {
      resource: mcpDoorAt(origin),
      authorization_servers: [origin],
      bearer_methods_supported: ["header"],
      scopes_supported: [SCOPE],
      resource_name: innName(env),
    };
  }
  if (path !== AUTHORIZATION_SERVER) return null;
  return {
    issuer: origin,
    authorization_endpoint: origin + "/oauth/authorize",
    token_endpoint: origin + "/oauth/token",
    revocation_endpoint: origin + "/oauth/revoke",
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    scopes_supported: [SCOPE],
  };
}

export function signInChallenge(origin: string, theTokenSentWasRefused: boolean): string {
  const whereToSignIn: string = `resource_metadata="${origin}${PROTECTED_RESOURCE}${MCP_DOOR}"`;
  return theTokenSentWasRefused ? `Bearer error="invalid_token", ${whereToSignIn}` : `Bearer ${whereToSignIn}, scope="${SCOPE}"`;
}

export type Client = { clientId: string; name: string; redirectUris: string[] };
type ClientKept = { client: Client | null; mayBeAskedFor: boolean };
type DocumentAsPublished = { client_id?: unknown; client_name?: unknown; redirect_uris?: unknown };
type DocumentRead = { published: DocumentAsPublished; freshForMs: number };

const AN_ADDRESS_IS_AT_MOST = 1024;
const A_DOCUMENT_IS_AT_MOST_BYTES = 8 * 1024;
const A_DOCUMENT_IS_WAITED_FOR_MS = 3000;
const A_DOCUMENT_IS_KEPT_AT_LEAST_MS = 5 * 60 * 1000;
const A_DOCUMENT_IS_KEPT_AT_MOST_MS = 24 * 60 * 60 * 1000;
const A_CLIENT_NAME_IS_AT_MOST = 80;
const ENDINGS_OF_HOSTS_ONLY_ONE_NETWORK_KNOWS: string[] = [".localhost", ".local", ".internal", ".home.arpa", ".ts.net"];
const LOOPBACK_HOSTS: string[] = ["localhost", "127.0.0.1"];
const LOOPBACK_ORIGIN = /^(http:\/\/(?:localhost|127\.0\.0\.1))(?::[0-9]{1,5})?(?=[/?]|$)/;
const MARKS_THAT_ARE_NOT_SHOWN = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

const NOT_AN_ADDRESS_THE_INN_READS = "this app names itself by an address the inn will not read: it must be an https address with no port, on a host name the whole internet can reach, with a path";
const ASKED_FOR_JUST_NOW = "the inn asked for this app's description of itself less than a minute ago and has none it can use; try again in a minute";
const COULD_NOT_BE_READ = "the inn could not read this app's description of itself: it must answer within 3 seconds, without sending the inn elsewhere, with at most 8 KB of JSON";
const DESCRIBES_ANOTHER_APP = "the description at the address this app names itself by is of another app";
const LISTS_NOWHERE_TO_GO_BACK_TO = "this app's description of itself lists no address the inn may send you back to: one that is https, or http on localhost or 127.0.0.1, with no fragment";

const refusedClient = (why: string, status: number = 400): HttpError => new HttpError(status, why);

function isAnAddressTheInnReads(clientId: string): boolean {
  if (clientId.length > AN_ADDRESS_IS_AT_MOST || !URL.canParse(clientId)) return false;
  const address: URL = new URL(clientId);
  const host: string = address.hostname.replace(/\.$/, "");
  const isWrittenOneWay: boolean = address.href === clientId && !address.username && !address.password && !address.hash;
  const isAHostName: boolean = host.includes(".") && !host.startsWith("[") && !/^[0-9.]+$/.test(host);
  const isKnownToOneNetworkOnly: boolean = ENDINGS_OF_HOSTS_ONLY_ONE_NETWORK_KNOWS.some((ending: string): boolean => ("." + host).endsWith(ending));
  return address.protocol === "https:" && address.port === "" && isWrittenOneWay && isAHostName && !isKnownToOneNetworkOnly && address.pathname !== "/";
}

function mayBeSentBackTo(redirectUri: unknown): redirectUri is string {
  if (typeof redirectUri !== "string" || redirectUri.length > AN_ADDRESS_IS_AT_MOST || redirectUri.includes("#") || !URL.canParse(redirectUri)) return false;
  const address: URL = new URL(redirectUri);
  if (address.username || address.password) return false;
  return address.protocol === "https:" || (address.protocol === "http:" && LOOPBACK_HOSTS.includes(address.hostname));
}

const withoutItsPort = (redirectUri: string): string => redirectUri.replace(LOOPBACK_ORIGIN, "$1");

export function redirectIsListed(listed: string[], asked: string): boolean {
  if (!mayBeSentBackTo(asked)) return false;
  if (listed.includes(asked)) return true;
  return LOOPBACK_ORIGIN.test(asked) && listed.some((redirectUri: string): boolean => LOOPBACK_ORIGIN.test(redirectUri) && withoutItsPort(redirectUri) === withoutItsPort(asked));
}

async function textOfAtMost(body: ReadableStream<Uint8Array>, most: number): Promise<string> {
  const reader: ReadableStreamDefaultReader<Uint8Array> = body.getReader();
  const decoder: TextDecoder = new TextDecoder();
  let read: number = 0;
  let text: string = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    read += value.byteLength;
    if (read > most) {
      await reader.cancel();
      throw refusedClient(COULD_NOT_BE_READ);
    }
    text += decoder.decode(value, { stream: true });
  }
}

function freshForMs(cacheControl: string | null): number {
  const maxAge: RegExpMatchArray | null = (cacheControl || "").match(/(?:^|[,\s])max-age=([0-9]{1,9})/i);
  const asked: number = maxAge ? Number(maxAge[1]) * 1000 : 0;
  return Math.min(Math.max(asked, A_DOCUMENT_IS_KEPT_AT_LEAST_MS), A_DOCUMENT_IS_KEPT_AT_MOST_MS);
}

async function readDocumentAt(clientId: string): Promise<DocumentRead> {
  const givesUp: AbortController = new AbortController();
  const waited: ReturnType<typeof setTimeout> = setTimeout((): void => givesUp.abort(), A_DOCUMENT_IS_WAITED_FOR_MS);
  try {
    const answered: Response = await fetch(clientId, { redirect: "manual", signal: givesUp.signal, headers: { accept: "application/json" } });
    if (answered.status !== 200 || !answered.body) throw refusedClient(COULD_NOT_BE_READ);
    const published: DocumentAsPublished | null = JSON.parse(await textOfAtMost(answered.body, A_DOCUMENT_IS_AT_MOST_BYTES));
    if (!published || typeof published !== "object" || Array.isArray(published)) throw refusedClient(COULD_NOT_BE_READ);
    return { published, freshForMs: freshForMs(answered.headers.get("cache-control")) };
  } catch (error) {
    throw error instanceof HttpError ? error : refusedClient(COULD_NOT_BE_READ);
  } finally {
    clearTimeout(waited);
  }
}

export async function clientNamed(env: Env, clientId: string, now: number = Date.now()): Promise<Client> {
  if (!isAnAddressTheInnReads(clientId)) throw refusedClient(NOT_AN_ADDRESS_THE_INN_READS);
  const kept: ClientKept = await directory(env).clientKept({ clientId, now });
  if (kept.client) return kept.client;
  if (!kept.mayBeAskedFor) throw refusedClient(ASKED_FOR_JUST_NOW, 429);
  const { published, freshForMs: freshFor }: DocumentRead = await readDocumentAt(clientId);
  if (published.client_id !== clientId) throw refusedClient(DESCRIBES_ANOTHER_APP);
  const redirectUris: string[] = (Array.isArray(published.redirect_uris) ? published.redirect_uris : []).filter(mayBeSentBackTo);
  if (!redirectUris.length) throw refusedClient(LISTS_NOWHERE_TO_GO_BACK_TO);
  const name: string = typeof published.client_name === "string" ? published.client_name.replace(MARKS_THAT_ARE_NOT_SHOWN, "").trim().slice(0, A_CLIENT_NAME_IS_AT_MOST) : "";
  const client: Client = { clientId, name, redirectUris };
  await directory(env).keepClient({ ...client, freshUntil: now + freshFor, now });
  return client;
}

type Refused = { status: number; said: string };
type Told = Record<string, unknown>;
type ApprovalAsked = { request?: unknown; deny?: unknown; invitation?: unknown; password?: unknown; key?: unknown; name?: unknown; rooms?: unknown; reconnect?: unknown; seatLink?: unknown; previewSeatLink?: unknown };
type BackToTheApp = Refusable & { redirectUri?: string; state?: string };
type TokenRefusal = { oauthError?: string; description?: string };

const AUTHORIZE = "/oauth/authorize";
const APPROVE = "/oauth/approve";
const TOKEN = "/oauth/token";
const REVOKE = "/oauth/revoke";
const TOKENS_A_MINUTE_FOR_ONE_APP_FROM_ONE_ADDRESS = 30;
const AN_ACCESS_TOKEN_LASTS_SECONDS = 60 * 60;
const A_REFRESH_TOKEN_LASTS_UNUSED_MS = 30 * 24 * 60 * 60 * 1000;
const A_FORM_IS_AT_MOST = 8 * 1024;
const A_FORM = /^application\/x-www-form-urlencoded\s*(?:;|$)/i;
const A_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const SIGN_INS_ASKED_A_MINUTE_FROM_ONE_ADDRESS = 60;
const APPROVALS_A_MINUTE_FROM_ONE_ADDRESS = 10;
const WHAT_AN_APP_ASKS_IS_AT_MOST = 8 * 1024;
const A_STATE_IS_AT_MOST = 4096;
const NAMES_PROPOSED_AT_ONCE = 5;
const RETRY_AFTER_SECONDS = "30";
const A_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const A_SIGN_IN_ID = /^[0-9a-f]{64}$/;
const AN_INVITATION_CODE_AT_THE_END = /(?:^|\/)([0-9a-f]{32})\/?$/;
const HOSTS_THE_INN_KNOWS: string[] = ["claude.ai", "chatgpt.com"];
const MARKS_THAT_END_A_SCRIPT_OR_A_LINE = /[<>&\u2028\u2029]/g;

const ASKS_TOO_MUCH = "this app asks the inn to sign in with more than the inn reads; start again from your app";
const NOT_WHERE_THIS_APP_GOES_BACK_TO = "this app asks to be sent back to an address its description of itself does not list, so the inn sends you nowhere; start again from your app";
const SLOW_DOWN = "too many sign-ins from this address in a minute; wait a minute and start again from your app";
const NOT_READY_YET = "the inn is between two versions and cannot sign an app in just yet; start again from your app in a minute";
const NOT_FROM_THE_INNS_OWN_PAGE = "an agent is let in from the inn's own sign-in page and from nowhere else";
const NO_SUCH_SIGN_IN = "this sign-in is over or was never begun; start again from your app";
const NOT_AN_INVITATION = "that is not an invitation link or code";
const ONE_WAY_IN = "say who lets the agent in: an invitation, or a key, and not both";
const RECONNECTS_UNDER_A_WING = "an agent is reconnected only under the wing of the person whose key let it in: sign in with that key";
const NO_WING_HERE = "this inn lets no agent in under a person's own key: its host has not switched that on";
const NO_WING_FOR_THIS_KEY = "this key has no wing: a guest and a key that came with a room let no agent in";
const NOT_A_FORM = "send the request as application/x-www-form-urlencoded, within 8 KB";
const SEND_THE_CODE = "send code, redirect_uri and client_id, each once";
const SEND_THE_VERIFIER = "send code_verifier once: 43 to 128 letters, digits, -, ., _ or ~";
const SEND_THE_REFRESH_TOKEN = "send refresh_token and client_id, each once";
const GRANT_TYPES_TAKEN = "the inn takes grant_type authorization_code or refresh_token";

const SERVED_ONCE_AND_TO_NO_FRAME: Record<string, string> = { "referrer-policy": "no-referrer", "cache-control": "no-store", "x-content-type-options": "nosniff" };

const comeBackShortly = (status: number): Record<string, string> => (status === 503 ? { "retry-after": RETRY_AFTER_SECONDS } : {});

export const isASignInPath = (path: string): boolean => [AUTHORIZE, APPROVE, TOKEN, REVOKE].includes(path);
export const isOpenToPagesElsewhere = (path: string): boolean => isADiscoveryPath(path) || path === TOKEN || path === REVOKE;

export const randomHex = (bytes: number): string => hex(crypto.getRandomValues(new Uint8Array(bytes)));
const base64 = (buffer: ArrayBuffer): string => btoa(String.fromCharCode(...new Uint8Array(buffer)));
const base64url = (buffer: ArrayBuffer): string => base64(buffer).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const hashForThePolicy = async (inline: string): Promise<string> => `'sha256-${base64(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(inline)))}'`;
const inlineOf = (element: string): string => SIGN_IN_PAGE.match(new RegExp(`<${element}>([\\s\\S]*?)</${element}>`))?.[1] ?? "";

let policyOfThePage: Promise<string> | null = null;
const contentSecurityPolicy = (): Promise<string> => (policyOfThePage ??= (async (): Promise<string> =>
  `default-src 'none'; script-src ${await hashForThePolicy(inlineOf("script"))}; style-src ${await hashForThePolicy(inlineOf("style"))}; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`)());

const asDataInAPage = (told: Told): string => JSON.stringify(told).replace(MARKS_THAT_END_A_SCRIPT_OR_A_LINE, (mark: string): string => "\\u" + mark.charCodeAt(0).toString(16).padStart(4, "0"));

async function signInPage(told: Told, status: number = 200): Promise<Response> {
  const page: string = SIGN_IN_PAGE.replace("{{told}}", (): string => asDataInAPage(told));
  return new Response(page, { status, headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": await contentSecurityPolicy(), ...SERVED_ONCE_AND_TO_NO_FRAME, ...comeBackShortly(status) } });
}

function whatTheCallerMayKnow(error: unknown, method: string, door: string): Refused {
  logFault(error, method, door);
  return error instanceof HttpError ? { status: error.status, said: error.message } : { status: 500, said: "server error" };
}

const fromTheDirectory = <Answer>(ask: () => Promise<Answer>): Promise<Answer> => unlessTheDirectoryRunsOlderCode(ask, NOT_READY_YET);

async function mustBeWithinTheLimit(env: Env, what: string, who: string, most: number): Promise<void> {
  const isOver: boolean = await fromTheDirectory((): Promise<boolean> => directory(env).isOverTheSignInLimit({ what, who, most }));
  if (isOver) throw new HttpError(429, SLOW_DOWN);
}

export function addressToGoBackTo({ redirectUri, state }: BackToTheApp, issuer: string, answer: Record<string, string>): string {
  const back: URL = new URL(redirectUri);
  for (const [field, value] of Object.entries(answer)) back.searchParams.set(field, value);
  if (state) back.searchParams.set("state", state);
  back.searchParams.set("iss", issuer);
  return back.href;
}

const isOnThisComputer = (redirectUri: string): boolean => LOOPBACK_ORIGIN.test(redirectUri);

export function saidOnceIn(asked: URLSearchParams, field: string): string {
  const said: string[] = asked.getAll(field);
  return said.length === 1 ? said[0] : "";
}

export async function askToSignIn(env: Env, url: URL, ip: string, show: (told: Told) => Promise<Response> = signInPage): Promise<Response> {
  if (url.search.length > WHAT_AN_APP_ASKS_IS_AT_MOST) throw new HttpError(400, ASKS_TOO_MUCH);
  const saidOnce = (field: string): string => saidOnceIn(url.searchParams, field);
  await mustBeWithinTheLimit(env, AUTHORIZE, ip, SIGN_INS_ASKED_A_MINUTE_FROM_ONE_ADDRESS);
  const client: Client = await fromTheDirectory((): Promise<Client> => clientNamed(env, saidOnce("client_id")));
  const redirectUri: string = saidOnce("redirect_uri");
  if (!redirectIsListed(client.redirectUris, redirectUri)) throw new HttpError(400, NOT_WHERE_THIS_APP_GOES_BACK_TO);
  const state: string = saidOnce("state");
  const stateSentBack: string = state.length > A_STATE_IS_AT_MOST ? "" : state;
  const refusedToTheApp = (error: string, why: string): Response => new Response(null, { status: 302, headers: { location: addressToGoBackTo({ redirectUri, state: stateSentBack }, url.origin, { error, error_description: why }), ...SERVED_ONCE_AND_TO_NO_FRAME } });
  if (state !== stateSentBack) return refusedToTheApp("invalid_request", `state is at most ${A_STATE_IS_AT_MOST} characters`);
  if (saidOnce("response_type") !== "code") return refusedToTheApp("unsupported_response_type", "the inn answers response_type=code and no other");
  if (!A_CHALLENGE.test(saidOnce("code_challenge")) || saidOnce("code_challenge_method") !== "S256") return refusedToTheApp("invalid_request", "send code_challenge, the base64url SHA-256 of your verifier, and code_challenge_method=S256");
  const resource: string = mcpDoorAt(url.origin);
  if (url.searchParams.getAll("resource").some((asked: string): boolean => asked !== resource)) return refusedToTheApp("invalid_target", `the inn signs an app in to ${resource} and to nothing else`);
  const request: string = randomHex(32);
  const requestHash: string = await sha256(request);
  orRefuse(await fromTheDirectory((): Promise<Refusable> => directory(env).openSignIn({ requestHash, clientId: client.clientId, redirectUri, state, codeChallenge: saidOnce("code_challenge"), resource })));
  const appHost: string = new URL(client.clientId).host;
  const backHost: string = new URL(redirectUri).host;
  const backOnThisComputer: boolean = isOnThisComputer(redirectUri);
  const link = seatLink(env);
  return show({
    request,
    inn: await innNameNow(env),
    app: { name: client.name, host: appHost },
    back: { host: backHost, on_this_computer: backOnThisComputer },
    hosts_not_known: [...new Set([appHost, ...(backOnThisComputer ? [] : [backHost])])].filter((host: string): boolean => !HOSTS_THE_INN_KNOWS.includes(host)),
    ...(wingIsOn(env) ? { wing: true } : {}),
    ...(link && link.client === client.clientId && link.redirect === redirectUri ? { canLinkSeat: true } : {}),
  });
}

function invitationCodeIn(pasted: unknown): string {
  const found: RegExpMatchArray | null = String(pasted ?? "").trim().match(AN_INVITATION_CODE_AT_THE_END);
  if (!found) throw new HttpError(400, NOT_AN_INVITATION);
  return found[1];
}

const sentBack = (address: string): Response => Response.json({ redirect: address }, { headers: SERVED_ONCE_AND_TO_NO_FRAME });

const seatConsent = (requestHash: string, binding: string, ownerHash: string): Promise<string> =>
  sha256(JSON.stringify([requestHash, binding, ownerHash]));

async function approve(request: Request, env: Env, url: URL, ip: string): Promise<Response> {
  if (request.headers.get("origin") !== url.origin) throw new HttpError(403, NOT_FROM_THE_INNS_OWN_PAGE);
  await mustBeWithinTheLimit(env, APPROVE, ip, APPROVALS_A_MINUTE_FROM_ONE_ADDRESS);
  const sent: unknown = await request.json().catch((): null => null);
  const asked: ApprovalAsked = sent && typeof sent === "object" ? (sent as ApprovalAsked) : {};
  if (typeof asked.request !== "string" || !A_SIGN_IN_ID.test(asked.request)) throw new HttpError(404, NO_SUCH_SIGN_IN);
  const requestHash: string = await sha256(asked.request);
  if (asked.deny === true) {
    const denied: BackToTheApp = orRefuse(await fromTheDirectory((): Promise<BackToTheApp> => directory(env).denySignIn({ requestHash })));
    return sentBack(addressToGoBackTo(denied, url.origin, { error: "access_denied" }));
  }
  const key: string = typeof asked.key === "string" ? asked.key.trim() : "";
  const byInvitation: boolean = asked.invitation != null && asked.invitation !== "";
  if (byInvitation === !!key) throw new HttpError(400, ONE_WAY_IN);
  const keyHash: string = key ? await sha256(key) : "";
  const keyIsTheInnkeepers: boolean = !!key && !!env.OWNER_TOKEN && keyHash === (await sha256(env.OWNER_TOKEN));
  if (!keyIsTheInnkeepers && (await isPaused(env))) throw new HttpError(402, PAUSED_INN);
  if (asked.previewSeatLink === true || asked.seatLink !== undefined) {
    if (!keyIsTheInnkeepers) throw new HttpError(403, "only the innkeeper approves a link to an existing seat");
    const { link } = orRefuse(await fromTheDirectory<Refusable & { link: SeatLink }>(() => directory(env).previewSeatLink(requestHash)));
    const { recipient, room, sender, binding } = link;
    const consent = await seatConsent(requestHash, binding, keyHash);
    if (asked.previewSeatLink === true) {
      return Response.json({ seat: { recipient, room, sender }, consent }, { headers: SERVED_ONCE_AND_TO_NO_FRAME });
    }
    if (asked.seatLink !== consent) {
      throw new HttpError(403, "check the seat and its scope before approving the link");
    }
    const code = "pony_ac_" + randomHex(32);
    const codeHash = await sha256(code);
    const approved: BackToTheApp = orRefuse(await fromTheDirectory(() => directory(env).approveSeatLink({ requestHash, binding: link.binding, codeHash })));
    return sentBack(addressToGoBackTo(approved, url.origin, { code }));
  }
  const underAWing: boolean = !!key && !keyIsTheInnkeepers && wingIsOn(env);
  const reconnect: string = typeof asked.reconnect === "string" ? asked.reconnect.trim() : "";
  if (reconnect && !underAWing) throw new HttpError(400, RECONNECTS_UNDER_A_WING);
  const invitation: string = byInvitation ? invitationCodeIn(asked.invitation) : "";
  const code: string = "pony_ac_" + randomHex(32);
  const name: string = reconnect ? "" : nameAskedFor(asked.name);
  const proposed: string[] = Array.from({ length: NAMES_PROPOSED_AT_ONCE }, nameTheInnProposes);
  const rooms: string[] = (Array.isArray(asked.rooms) ? asked.rooms : []).map((room: unknown): string => String(room).replace(/^#/, "")).filter((room: string): boolean => ROOM_NAME.test(room));
  const codeHash: string = await sha256(code);
  const approved: BackToTheApp = orRefuse(await fromTheDirectory(async (): Promise<BackToTheApp> => (underAWing
    ? directory(env).approveSignInUnderAWing({ requestHash, keyHash, name, proposed, rooms, reconnect, codeHash })
    : directory(env).approveSignIn({
      requestHash,
      invitationHash: invitation ? await sha256(invitation) : "",
      passwordHash: invitation && asked.password ? await sha256(invitation + ":" + String(asked.password)) : null,
      keyHash,
      keyIsTheInnkeepers,
      name,
      proposed,
      rooms,
      codeHash,
    }))));
  return sentBack(addressToGoBackTo(approved, url.origin, { code }));
}

function mustHaveAWing(env: Env, auth: Auth): void {
  if (!wingIsOn(env)) throw new HttpError(404, NO_WING_HERE);
  if (auth.guest || auth.only) throw new HttpError(403, NO_WING_FOR_THIS_KEY);
}

export async function agentsUnderYourWing(env: Env, auth: Auth): Promise<{ agents: AgentUnderAWing[] }> {
  mustHaveAWing(env, auth);
  return { agents: await fromTheDirectory((): Promise<AgentUnderAWing[]> => directory(env).agentsUnderTheWingOf(holderIn(auth))) };
}

export async function endAnAgentUnderYourWing(env: Env, auth: Auth, { label }: { label?: unknown } = {}): Promise<Refusable> {
  mustHaveAWing(env, auth);
  const asked: string = typeof label === "string" ? label.trim() : "";
  return orRefuse(await fromTheDirectory((): Promise<Refusable> => directory(env).endAnAgentUnderTheWingOf({ holder: holderIn(auth), label: asked })));
}

type TokensMade = { access: string; refresh: string; hashes: { accessHash: string; refreshHash: string; accessExpiresAt: number; refreshExpiresAt: number } };

const tokenRefused = (error: string, description: string, status: number = 400): Response =>
  Response.json({ error, error_description: description }, { status, headers: { ...SERVED_ONCE_AND_TO_NO_FRAME, ...comeBackShortly(status) } });

export async function formOf(request: Request): Promise<URLSearchParams | null> {
  if (!A_FORM.test(request.headers.get("content-type") || "")) return null;
  const text: string = await request.text();
  return text.length > A_FORM_IS_AT_MOST ? null : new URLSearchParams(text);
}

async function newTokens(now: number = Date.now()): Promise<TokensMade> {
  const access: string = "pony_at_" + randomHex(32);
  const refresh: string = "pony_rt_" + randomHex(32);
  return { access, refresh, hashes: { accessHash: await sha256(access), refreshHash: await sha256(refresh), accessExpiresAt: now + AN_ACCESS_TOKEN_LASTS_SECONDS * 1000, refreshExpiresAt: now + A_REFRESH_TOKEN_LASTS_UNUSED_MS } };
}

export const challengeOf = async (verifier: string): Promise<string> => base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));

async function giveTokens(request: Request, env: Env, url: URL, ip: string): Promise<Response> {
  const form: URLSearchParams | null = await formOf(request);
  if (!form) return tokenRefused("invalid_request", NOT_A_FORM);
  const clientId: string = saidOnceIn(form, "client_id");
  await mustBeWithinTheLimit(env, TOKEN, `${clientId} ${ip}`, TOKENS_A_MINUTE_FOR_ONE_APP_FROM_ONE_ADDRESS);
  const grantType: string = saidOnceIn(form, "grant_type");
  if (grantType !== "authorization_code" && grantType !== "refresh_token") return tokenRefused("unsupported_grant_type", GRANT_TYPES_TAKEN);
  const resource: string = mcpDoorAt(url.origin);
  if (form.getAll("resource").some((asked: string): boolean => asked !== resource)) return tokenRefused("invalid_target", `the inn issues tokens for ${resource} and for nothing else`);
  const made: TokensMade = await newTokens();
  let refused: TokenRefusal;
  if (grantType === "authorization_code") {
    const code: string = saidOnceIn(form, "code");
    const redirectUri: string = saidOnceIn(form, "redirect_uri");
    const verifier: string = saidOnceIn(form, "code_verifier");
    if (!code || !redirectUri || !clientId) return tokenRefused("invalid_request", SEND_THE_CODE);
    if (!A_VERIFIER.test(verifier)) return tokenRefused("invalid_request", SEND_THE_VERIFIER);
    const asked = { codeHash: await sha256(code), clientId, redirectUri, resource, codeChallenge: await challengeOf(verifier), ...made.hashes };
    refused = await fromTheDirectory((): Promise<TokenRefusal> => directory(env).exchangeCode(asked));
  } else {
    const refreshToken: string = saidOnceIn(form, "refresh_token");
    if (!refreshToken || !clientId) return tokenRefused("invalid_request", SEND_THE_REFRESH_TOKEN);
    const asked = { usedHash: await sha256(refreshToken), clientId, resource, ...made.hashes };
    refused = await fromTheDirectory((): Promise<TokenRefusal> => directory(env).refreshGrant(asked));
  }
  if (refused.oauthError) return tokenRefused(refused.oauthError, refused.description || "");
  return Response.json({ access_token: made.access, token_type: "Bearer", expires_in: AN_ACCESS_TOKEN_LASTS_SECONDS, refresh_token: made.refresh, scope: SCOPE }, { headers: SERVED_ONCE_AND_TO_NO_FRAME });
}

async function signOut(request: Request, env: Env): Promise<Response> {
  const form: URLSearchParams | null = await formOf(request);
  const token: string = form ? saidOnceIn(form, "token") : "";
  if (token) {
    const asked = { tokenHash: await sha256(token), clientId: saidOnceIn(form, "client_id") };
    await fromTheDirectory((): Promise<boolean> => directory(env).signOutByToken(asked));
  }
  return new Response(null, { status: 200, headers: SERVED_ONCE_AND_TO_NO_FRAME });
}

export async function endSeatLink(env: Env, auth: Auth, input: { label?: unknown } = {}): Promise<Refusable> {
  if (!auth.owner) throw new HttpError(403, "only the innkeeper ends a link to an existing seat");
  const label = String(input.label ?? "");
  return orRefuse(await fromTheDirectory(() => directory(env).endSeatLink(label)));
}

export async function signInDoor(request: Request, env: Env, path: string, ip: string): Promise<Response | null> {
  const url: URL = new URL(request.url);
  const door: string = `${request.method} ${path}`;
  try {
    if (door === `GET ${AUTHORIZE}`) return await askToSignIn(env, url, ip);
    if (door === `POST ${APPROVE}`) return await approve(request, env, url, ip);
    if (door === `POST ${TOKEN}`) return await giveTokens(request, env, url, ip);
    if (door === `POST ${REVOKE}`) return await signOut(request, env);
    return null;
  } catch (error) {
    const { status, said }: Refused = whatTheCallerMayKnow(error, request.method, path);
    if (path === AUTHORIZE) return signInPage({ refused: said, inn: innName(env) }, status);
    if (path === TOKEN || path === REVOKE) return tokenRefused(status === 429 || status >= 500 ? "temporarily_unavailable" : "invalid_request", said, status);
    return Response.json({ error: said }, { status, headers: { ...SERVED_ONCE_AND_TO_NO_FRAME, ...comeBackShortly(status) } });
  }
}
