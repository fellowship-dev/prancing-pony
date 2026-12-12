import { HttpError, base64url, fromBase64url, innKeyHex, logFault, sha256 } from "./records.ts";
import { authenticateByHash, bearer, directory, nameAsked, unlessTheDirectoryRunsOlderCode } from "./chat/caller.ts";
import { displayNameWithNothingHiddenInIt } from "./display-names.ts";
import * as files from "./files.ts";
import type { Bytes } from "./records.ts";
import type { PageCopies, PageCopy } from "./directory.ts";

export const A_VIEW_LINK_LASTS_SECONDS = 60;
const NO_PAGES = "this inn opens no pages: a file is read with a key, at its link";
const NO_SUCH_FILE = "no such file";
const NOT_A_PAGE = "only a file whose name ends in .html opens as a page";
const NO_LONGER_OPENS = "this page link no longer opens: open the page again from its room";
const NOT_KEPT_YET = "the inn is between two versions and keeps no record of pages just now";
const AN_ADDRESS = /^(https?:\/\/)?[a-z0-9.-]+(:[0-9]{1,5})?$/i;
const NAMES_A_PAGE = /\.html$/i;
const VIEW_PATH = /^\/v\/([A-Za-z0-9_-]{40,2000})$/;
const DOCTYPE_FIRST = /^﻿?\s*<!doctype[\x20-\x3D\x3F-\x7E]*>/i;
const BYTES_READ_FOR_A_DOCTYPE = 2048;
const BYTES_READ_FOR_A_TITLE = 64 * 1024;
const TITLE = /<title[^>]*>([^<]*)<\/title/i;
const MOST_A_TITLE_SAYS = 120;
const WRITTEN_AS_AN_ENTITY: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": "\"", "&#39;": "'" };

const encoder = new TextEncoder();

interface ViewLink {
  file: string;
  key: string;
  as: string | null;
  asker: string;
  until: number;
}

interface Asked {
  url?: unknown;
  as?: unknown;
}

interface Version {
  version: number;
  url: string;
  by: string | null;
  at: number | null;
  bytes: number | null;
  title: string | null;
  removed?: { by: string | null; at: number };
}

interface Versions {
  name: string;
  room: string;
  version: number;
  of: number;
  versions: Version[];
}

export function pageAddress(env: Env): string | null {
  const set: string = String(env.PAGE_ADDRESS || "").trim().replace(/\/+$/, "");
  if (!env.FILES || !AN_ADDRESS.test(set)) return null;
  try {
    return new URL(/^https?:\/\//i.test(set) ? set : "https://" + set).origin;
  } catch {
    return null;
  }
}

export const isAPage = (name: string): boolean => NAMES_A_PAGE.test(name);

export function isAtThePageAddress(env: Env, request: Request): boolean {
  const address: string | null = pageAddress(env);
  return !!address && new URL(address).host === new URL(request.url).host;
}

async function sealingKey(env: Env): Promise<CryptoKey> {
  const secret: ArrayBuffer = await crypto.subtle.digest("SHA-256", encoder.encode("page-links:" + innKeyHex(env)));
  return crypto.subtle.importKey("raw", secret, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

async function sealed(env: Env, link: ViewLink): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const hidden = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await sealingKey(env), encoder.encode(JSON.stringify(link))));
  const whole = new Uint8Array(iv.length + hidden.length);
  whole.set(iv, 0);
  whole.set(hidden, iv.length);
  return base64url(whole);
}

async function unsealed(env: Env, token: string): Promise<ViewLink | null> {
  try {
    const whole = fromBase64url(token);
    const shown: ArrayBuffer = await crypto.subtle.decrypt({ name: "AES-GCM", iv: whole.slice(0, 12) }, await sealingKey(env), whole.slice(12));
    const link: ViewLink = JSON.parse(new TextDecoder().decode(shown));
    return typeof link.file === "string" && typeof link.key === "string" && typeof link.asker === "string" && Number.isFinite(link.until) ? link : null;
  } catch {
    return null;
  }
}

function whoAsked(request: Request, innsOwnAddress: string): string {
  try {
    const asker = new URL(request.headers.get("origin") || "");
    return /^https?:$/.test(asker.protocol) ? asker.origin : innsOwnAddress;
  } catch {
    return innsOwnAddress;
  }
}

async function unlessItIsAnHttpError<Answer>(asks: () => Promise<Answer>, otherwise: Answer): Promise<Answer> {
  try {
    return await asks();
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    return otherwise;
  }
}

const nameItIsDoneAs = (env: Env, auth: Auth, as: unknown): Promise<string> => unlessItIsAnHttpError((): Promise<string> => nameAsked(env, auth, as), "");

const titleIn = (bytes: ArrayBuffer): string => {
  const read: string = new TextDecoder().decode(new Uint8Array(bytes, 0, Math.min(bytes.byteLength, BYTES_READ_FOR_A_TITLE)));
  const written: string = (TITLE.exec(read)?.[1] ?? "").replace(/&(?:amp|lt|gt|quot|#39);/g, (entity: string): string => WRITTEN_AS_AN_ENTITY[entity]);
  return displayNameWithNothingHiddenInIt(written).slice(0, MOST_A_TITLE_SAYS);
};

export async function leave(env: Env, auth: Auth, request: Request, origin: string): Promise<files.Uploaded> {
  const { uploaded, id, bytes, leftIn }: files.KeptNow = await files.keep(env, auth, request, origin);
  if (!pageAddress(env) || !isAPage(uploaded.name)) return uploaded;
  const by: string = await nameItIsDoneAs(env, auth, new URL(request.url).searchParams.get("as"));
  await unlessItIsAnHttpError(
    (): Promise<void> => unlessTheDirectoryRunsOlderCode((): Promise<void> => directory(env).pageWasLeft({ id, room: leftIn.room, roomOpenedAt: leftIn.room_opened_at, name: uploaded.name, by, bytes: uploaded.bytes, title: titleIn(bytes) }), NOT_KEPT_YET),
    undefined,
  );
  return uploaded;
}

export async function remove(env: Env, auth: Auth, input: Asked): Promise<{ removed: string }> {
  const answer: { removed: string } = await files.remove(env, auth, { url: input.url == null ? undefined : String(input.url) });
  const file: files.FileNamed | null = files.fileAt(answer.removed);
  if (!file || !pageAddress(env) || !isAPage(file.name)) return answer;
  const by: string = await nameItIsDoneAs(env, auth, input.as);
  await unlessItIsAnHttpError((): Promise<void> => unlessTheDirectoryRunsOlderCode((): Promise<void> => directory(env).pageWasRemoved({ id: file.id, by }), NOT_KEPT_YET), undefined);
  return answer;
}

function pageAsked(env: Env, { url }: Asked): { address: string; file: files.FileNamed } {
  const address: string | null = pageAddress(env);
  if (!address) throw new HttpError(404, NO_PAGES);
  const file: files.FileNamed | null = files.fileAt(url);
  if (!file) throw new HttpError(404, NO_SUCH_FILE);
  if (!isAPage(file.name)) throw new HttpError(400, NOT_A_PAGE);
  return { address, file };
}

const asGiven = (as: unknown): string | null => (as == null || as === "" ? null : String(as));

export async function viewLink(env: Env, auth: Auth, input: Asked, origin: string, request: Request): Promise<{ view: string; expires_in: number }> {
  const { address, file } = pageAsked(env, input);
  const as: string | null = asGiven(input.as);
  const stored: files.StoredFile | null = await env.FILES.head(file.key);
  if (!stored || !(await files.mayRead(env, auth, stored.customMetadata || {}, as))) throw new HttpError(404, NO_SUCH_FILE);
  const link: ViewLink = {
    file: file.key,
    key: auth.guest ? "" : await sha256(bearer(request)),
    as,
    asker: whoAsked(request, origin),
    until: Date.now() + A_VIEW_LINK_LASTS_SECONDS * 1000,
  };
  return { view: `${address}/v/${await sealed(env, link)}`, expires_in: A_VIEW_LINK_LASTS_SECONDS };
}

const copiesKept = (env: Env, id: string): Promise<PageCopies | null> =>
  unlessItIsAnHttpError((): Promise<PageCopies | null> => unlessTheDirectoryRunsOlderCode((): Promise<PageCopies | null> => directory(env).copiesOfThePage(id), NOT_KEPT_YET), null);

const linkTo = (origin: string, id: string, name: string): string => `${origin}/files/${id}/${name}`;

export async function versions(env: Env, auth: Auth, input: Asked, origin: string): Promise<Versions> {
  const { file } = pageAsked(env, input);
  const as: string | null = asGiven(input.as);
  const kept: PageCopies | null = await copiesKept(env, file.id);
  if (kept) {
    if (!(await files.mayRead(env, auth, { room: kept.room, room_opened_at: kept.room_opened_at }, as))) throw new HttpError(404, NO_SUCH_FILE);
    const all: Version[] = kept.copies.map((copy: PageCopy, before: number): Version => ({
      version: before + 1,
      url: linkTo(origin, copy.id, kept.name),
      by: copy.left_by || null,
      at: copy.left_at,
      bytes: copy.bytes,
      title: copy.title || null,
      ...(copy.removed_at == null ? {} : { removed: { by: copy.removed_by || null, at: copy.removed_at } }),
    }));
    return { name: kept.name, room: kept.room, version: kept.copies.findIndex((copy: PageCopy): boolean => copy.id === file.id) + 1, of: all.length, versions: all.reverse() };
  }
  const stored: files.StoredFile | null = await env.FILES.head(file.key);
  const left: files.Kept = stored?.customMetadata || {};
  if (!stored || !(await files.mayRead(env, auth, left, as))) throw new HttpError(404, NO_SUCH_FILE);
  return { name: file.name, room: left.room || "", version: 1, of: 1, versions: [{ version: 1, url: linkTo(origin, file.id, file.name), by: null, at: null, bytes: null, title: null }] };
}

const policyFor = (asker: string): string => [
  "sandbox allow-scripts allow-forms",
  "default-src 'none'",
  "script-src 'unsafe-inline' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net",
  "style-src 'unsafe-inline' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com data:",
  "img-src data: blob:",
  "media-src data: blob:",
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-src 'none'",
  `frame-ancestors ${asker}`,
].join("; ");

const SAID_ON_EVERY_ANSWER: Record<string, string> = {
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "cross-origin-opener-policy": "same-origin",
  "cache-control": "private, no-store",
};

const refused = (status: number, said: string): Response => new Response(said, { status, headers: { ...SAID_ON_EVERY_ANSWER, "content-type": "text/plain; charset=utf-8", "content-security-policy": "default-src 'none'; sandbox; frame-ancestors 'none'" } });

const tellsTheRoomOfLinksAndRefusals = (asker: string): string => `<script>(()=>{if(parent===window)return;const room=${JSON.stringify(asker)};const tell=(said)=>{try{parent.postMessage(said,room)}catch{}};addEventListener("click",(tap)=>{const link=tap.target&&tap.target.closest&&tap.target.closest("a[href],area[href]");if(!link)return;const written=link.getAttribute("href")||"";if(written.startsWith("#"))return;tap.preventDefault();try{const to=new URL(written,document.baseURI);if(to.protocol==="http:"||to.protocol==="https:")tell({open:to.href})}catch{}},true);addEventListener("securitypolicyviolation",(refusal)=>{if(/^(https?|wss?):/.test(refusal.blockedURI))tell({blocked:refusal.blockedURI})})})()</script>`;

function withTheInnsScriptFirst(page: Bytes, script: string): Bytes {
  const opening = DOCTYPE_FIRST.exec(new TextDecoder("utf-8", { ignoreBOM: true }).decode(page.subarray(0, BYTES_READ_FOR_A_DOCTYPE)));
  const at: number = opening ? encoder.encode(opening[0]).length : 0;
  const added = encoder.encode(script);
  const whole = new Uint8Array(page.length + added.length);
  whole.set(page.subarray(0, at), 0);
  whole.set(added, at);
  whole.set(page.subarray(at), at + added.length);
  return whole;
}

async function pageStillOpenTo(env: Env, link: ViewLink, ip: string): Promise<Bytes | null> {
  const auth: Auth = await authenticateByHash(env, link.key, ip);
  const stored: files.StoredFile | null = await env.FILES.get(link.file);
  if (!stored || !(await files.mayRead(env, auth, stored.customMetadata || {}, link.as))) return null;
  return new Uint8Array(await new Response(stored.body).arrayBuffer());
}

export async function serveAtThePageAddress(request: Request, env: Env): Promise<Response> {
  try {
    const found = request.method === "GET" ? VIEW_PATH.exec(new URL(request.url).pathname) : null;
    const link: ViewLink | null = found ? await unsealed(env, found[1]) : null;
    if (!link) return refused(404, "not found");
    const page: Bytes | null = link.until > Date.now() ? await unlessItIsAnHttpError((): Promise<Bytes | null> => pageStillOpenTo(env, link, request.headers.get("cf-connecting-ip") || "unknown"), null) : null;
    if (!page) return refused(404, NO_LONGER_OPENS);
    return new Response(withTheInnsScriptFirst(page, tellsTheRoomOfLinksAndRefusals(link.asker)), {
      headers: { ...SAID_ON_EVERY_ANSWER, "content-type": "text/html; charset=utf-8", "content-security-policy": policyFor(link.asker) },
    });
  } catch (error) {
    logFault(error, request.method, "/v");
    return refused(500, "server error");
  }
}

export function withThePageNeverFramed(env: Env, answer: Response): Response {
  if (!pageAddress(env)) return answer;
  const kept = new Response(answer.body, answer);
  kept.headers.append("content-security-policy", "frame-ancestors 'none'");
  return kept;
}
