import { HttpError } from "./records.ts";
import { directory, innName } from "./chat/caller.ts";

const SCOPE = "inn";
const PROTECTED_RESOURCE = "/.well-known/oauth-protected-resource";
const AUTHORIZATION_SERVER = "/.well-known/oauth-authorization-server";
const MCP_DOOR = "/mcp";

export const SIGN_IN_FIRST = "sign in: add this inn in your app, or send Authorization: Bearer <key>";

export const signInIsOn = (env: Env): boolean => env.OAUTH === "true";
export const wingIsOn = (env: Env): boolean => signInIsOn(env) && env.OAUTH_WING === "true";

export const isADiscoveryPath = (path: string): boolean => path.startsWith("/.well-known/oauth-");

export function discoveryDocument(env: Env, origin: string, path: string): Record<string, unknown> | null {
  if (path === PROTECTED_RESOURCE || path === PROTECTED_RESOURCE + MCP_DOOR) {
    return {
      resource: origin + MCP_DOOR,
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
