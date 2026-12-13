import { HttpError, base64url, fromBase64url, innKeyHex, logFault, sha256 } from "./records.ts";
import { authenticateByHash, bearer, directory, nameAsked, unlessTheDirectoryRunsOlderCode } from "./chat/caller.ts";
import { displayNameWithNothingHiddenInIt } from "./display-names.ts";
import * as files from "./files.ts";
import type { Bytes } from "./records.ts";
import type { ArtifactCopies, ArtifactCopy, ArtifactLeft } from "./directory.ts";

export const A_VIEW_LINK_LASTS_SECONDS = 60;
const NO_ARTIFACTS = "this inn opens no artifacts: a file is read with a key, at its link";
const NO_SUCH_FILE = "no such file";
const NOT_AN_ARTIFACT = "only a file whose name ends in .html opens as an artifact";
const NO_LONGER_OPENS = "this view link no longer opens: open the artifact again from its room";
const ONLY_ARTIFACTS_HERE = "this host name serves only artifacts, at /v/<token>. If it is also the inn's own address, ARTIFACT_ADDRESS is set wrongly: it names a second host name, never the inn's";
const NOT_KEPT_YET = "the inn is between two versions and keeps no record of artifacts just now";
const AN_ADDRESS = /^(https?:\/\/)?[a-z0-9.-]+(:[0-9]{1,5})?$/i;
const NAMES_AN_ARTIFACT = /\.html$/i;
const VIEW_PATH = /^\/v\/([A-Za-z0-9_-]{40,2000})$/;
const DOCTYPE_FIRST = /^﻿?\s*<!doctype[\x20-\x3D\x3F-\x7E]*>/i;
const BYTES_READ_FOR_A_DOCTYPE = 2048;
const UTF8_MARK = [0xef, 0xbb, 0xbf];
const MARKS_OF_ANOTHER_ENCODING: [string, number[]][] = [["UTF-32", [0xff, 0xfe, 0x00, 0x00]], ["UTF-32", [0x00, 0x00, 0xfe, 0xff]], ["UTF-16", [0xff, 0xfe]], ["UTF-16", [0xfe, 0xff]]];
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

const withoutItsLastDot = (hostname: string): string => hostname.toLowerCase().replace(/\.$/, "");

export function artifactAddress(env: Env): string | null {
  const set: string = String(env.ARTIFACT_ADDRESS || "").trim().replace(/\/+$/, "");
  if (!env.FILES || !AN_ADDRESS.test(set)) return null;
  try {
    const named = new URL(/^https?:\/\//i.test(set) ? set : "https://" + set);
    return `${named.protocol}//${withoutItsLastDot(named.hostname)}${named.port ? ":" + named.port : ""}`;
  } catch {
    return null;
  }
}

export const isAnArtifact = (name: string): boolean => NAMES_AN_ARTIFACT.test(name);

export function isAtTheArtifactAddress(env: Env, request: Request): boolean {
  const address: string | null = artifactAddress(env);
  if (!address) return false;
  const named = new URL(address);
  const asked = new URL(request.url);
  return named.hostname === withoutItsLastDot(asked.hostname) && (!named.port || named.port === asked.port);
}

async function sealingKey(env: Env): Promise<CryptoKey> {
  const secret: ArrayBuffer = await crypto.subtle.digest("SHA-256", encoder.encode("artifact-links:" + innKeyHex(env)));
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

async function orNoneWhenTheRecordFails<Answer>(asks: () => Promise<Answer>, door: string): Promise<Answer | null> {
  try {
    return await unlessTheDirectoryRunsOlderCode(asks, NOT_KEPT_YET);
  } catch (error) {
    logFault(error, "RECORD", door);
    return null;
  }
}

const nameItIsDoneAs = (env: Env, auth: Auth, as: unknown): Promise<string> => unlessItIsAnHttpError((): Promise<string> => nameAsked(env, auth, as), "");

const titleIn = (bytes: ArrayBuffer): string => {
  const read: string = new TextDecoder().decode(new Uint8Array(bytes, 0, Math.min(bytes.byteLength, BYTES_READ_FOR_A_TITLE)));
  const written: string = (TITLE.exec(read)?.[1] ?? "").replace(/&(?:amp|lt|gt|quot|#39);/g, (entity: string): string => WRITTEN_AS_AN_ENTITY[entity]);
  return displayNameWithNothingHiddenInIt(written).slice(0, MOST_A_TITLE_SAYS);
};

const recordThatItWasLeft = (env: Env, left: ArtifactLeft): Promise<true | null> =>
  orNoneWhenTheRecordFails(async (): Promise<true> => {
    await directory(env).artifactWasLeft(left);
    return true;
  }, "/api/files");

const copiesKept = (env: Env, id: string): Promise<ArtifactCopies | null> =>
  orNoneWhenTheRecordFails((): Promise<ArtifactCopies | null> => directory(env).copiesOfTheArtifact(id), "/api/files/versions");

async function copiesOnceItIsRecorded(env: Env, file: files.FileNamed): Promise<ArtifactCopies | null> {
  const kept: ArtifactCopies | null = await copiesKept(env, file.id);
  const stored: files.StoredFile | null = kept ? null : await env.FILES.get(file.key);
  if (!stored) return kept;
  const bytes: ArrayBuffer = await new Response(stored.body).arrayBuffer();
  const leftIn: files.Kept = stored.customMetadata || {};
  const recorded: true | null = await recordThatItWasLeft(env, {
    id: file.id,
    room: leftIn.room || "",
    roomOpenedAt: leftIn.room_opened_at || "",
    name: file.name,
    by: "",
    bytes: bytes.byteLength,
    title: titleIn(bytes),
    ...(stored.uploaded ? { at: stored.uploaded.getTime() } : {}),
  });
  return recorded ? copiesKept(env, file.id) : null;
}

const bytesOf = async (stored: files.StoredFile): Promise<Bytes> => new Uint8Array(await new Response(stored.body).arrayBuffer());

function whyItIsNoPage(artifact: Bytes): string | null {
  const marked = MARKS_OF_ANOTHER_ENCODING.find(([, marks]: [string, number[]]): boolean => files.begins(artifact, 0, marks));
  return marked ? `This page is saved as ${marked[0]}. Save it as UTF-8 and leave it again.` : null;
}

const asGiven = (as: unknown): string | null => (as == null || as === "" ? null : String(as));

export async function leave(env: Env, auth: Auth, request: Request, origin: string): Promise<files.Uploaded> {
  const { uploaded, id, bytes, leftIn }: files.KeptNow = await files.keep(env, auth, request, origin);
  if (!artifactAddress(env) || !isAnArtifact(uploaded.name)) return uploaded;
  const by: string = await nameItIsDoneAs(env, auth, new URL(request.url).searchParams.get("as"));
  await recordThatItWasLeft(env, { id, room: leftIn.room, roomOpenedAt: leftIn.room_opened_at, name: uploaded.name, by, bytes: uploaded.bytes, title: titleIn(bytes) });
  return uploaded;
}

export async function remove(env: Env, auth: Auth, input: Asked): Promise<{ removed: string }> {
  const asked: files.FileNamed | null = files.fileAt(input.url);
  const artifact: files.FileNamed | null = asked && artifactAddress(env) && isAnArtifact(asked.name) ? asked : null;
  if (artifact && (await files.readable(env, auth, artifact.key, asGiven(input.as), false))) await copiesOnceItIsRecorded(env, artifact);
  const answer: { removed: string } = await files.remove(env, auth, { url: input.url == null ? undefined : String(input.url) });
  if (!artifact) return answer;
  const by: string = await nameItIsDoneAs(env, auth, input.as);
  await orNoneWhenTheRecordFails((): Promise<void> => directory(env).artifactWasRemoved({ id: artifact.id, by }), "/api/files/remove");
  return answer;
}

function artifactAsked(env: Env, { url }: Asked): { address: string; file: files.FileNamed } {
  const address: string | null = artifactAddress(env);
  if (!address) throw new HttpError(404, NO_ARTIFACTS);
  const file: files.FileNamed | null = files.fileAt(url);
  if (!file) throw new HttpError(404, NO_SUCH_FILE);
  if (!isAnArtifact(file.name)) throw new HttpError(400, NOT_AN_ARTIFACT);
  return { address, file };
}

export async function viewLink(env: Env, auth: Auth, input: Asked, origin: string, request: Request): Promise<{ view: string; expires_in: number }> {
  const { address, file } = artifactAsked(env, input);
  const as: string | null = asGiven(input.as);
  const stored: files.StoredFile | null = await files.readable(env, auth, file.key, as);
  if (!stored) throw new HttpError(404, NO_SUCH_FILE);
  const noPage: string | null = whyItIsNoPage(await bytesOf(stored));
  if (noPage) throw new HttpError(400, noPage);
  await copiesOnceItIsRecorded(env, file);
  const link: ViewLink = {
    file: file.key,
    key: auth.guest ? "" : await sha256(bearer(request)),
    as,
    asker: whoAsked(request, origin),
    until: Date.now() + A_VIEW_LINK_LASTS_SECONDS * 1000,
  };
  return { view: `${address}/v/${await sealed(env, link)}`, expires_in: A_VIEW_LINK_LASTS_SECONDS };
}

function listed(kept: ArtifactCopies, id: string, origin: string): Versions {
  const all: Version[] = kept.copies.map((copy: ArtifactCopy, before: number): Version => ({
    version: before + 1,
    url: files.linkOf(origin, `${copy.id}/${kept.name}`),
    by: copy.left_by || null,
    at: copy.left_at,
    bytes: copy.bytes,
    title: copy.title || null,
    ...(copy.removed_at == null ? {} : { removed: { by: copy.removed_by || null, at: copy.removed_at } }),
  }));
  return { name: kept.name, room: kept.room, version: kept.copies.findIndex((copy: ArtifactCopy): boolean => copy.id === id) + 1, of: all.length, versions: all.reverse() };
}

export async function versions(env: Env, auth: Auth, input: Asked, origin: string): Promise<Versions> {
  const { file } = artifactAsked(env, input);
  const as: string | null = asGiven(input.as);
  const kept: ArtifactCopies | null = await copiesKept(env, file.id);
  if (kept) {
    if (!(await files.mayRead(env, auth, { room: kept.room, room_opened_at: kept.room_opened_at }, as))) throw new HttpError(404, NO_SUCH_FILE);
    return listed(kept, file.id, origin);
  }
  const stored: files.StoredFile | null = await files.readable(env, auth, file.key, as, false);
  if (!stored) throw new HttpError(404, NO_SUCH_FILE);
  const late: ArtifactCopies | null = await copiesOnceItIsRecorded(env, file);
  if (late) return listed(late, file.id, origin);
  return { name: file.name, room: (stored.customMetadata || {}).room || "", version: 1, of: 1, versions: [{ version: 1, url: files.linkOf(origin, file.key), by: null, at: null, bytes: null, title: null }] };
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
  "child-src 'none'",
  "worker-src 'none'",
  `frame-ancestors ${asker}`,
].join("; ");

const SAID_ON_EVERY_ANSWER: Record<string, string> = {
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "cross-origin-opener-policy": "same-origin",
  "cache-control": "private, no-store, no-transform",
  "x-dns-prefetch-control": "off",
};

const refused = (status: number, said: string): Response => new Response(said, { status, headers: { ...SAID_ON_EVERY_ANSWER, "content-type": "text/plain; charset=utf-8", "content-security-policy": "default-src 'none'; sandbox; frame-ancestors 'none'" } });

const CLOSES_WEBRTC_AND_NESTED_FRAMES = `(()=>{try{const apply=Reflect.apply,page=document;for(const name of Object.getOwnPropertyNames(window))if(/^(webkit|moz)?RTC/.test(name))try{Object.defineProperty(window,name,{value:undefined,writable:false,configurable:false})}catch{delete window[name]}const all=Document.prototype.querySelectorAll,remove=Element.prototype.remove,attach=Element.prototype.attachShadow,observe=MutationObserver.prototype.observe,whole={childList:true,subtree:true};const sweep=()=>{const frames=apply(all,page,["iframe,frame"]);for(let at=0;frames[at];at++)apply(remove,frames[at],[]);if(window[0])apply(remove,apply(all,page,[":root"])[0],[])};const watcher=new MutationObserver(sweep);apply(observe,watcher,[page,whole]);Element.prototype.attachShadow=function(...how){const root=apply(attach,this,how);apply(observe,watcher,[root,whole]);return root}}catch{}})();`;

const tellsTheRoomOfLinksRefusalsAndEscape = (asker: string): string => `(()=>{if(parent===window)return;const room=${JSON.stringify(asker)};const tell=(said)=>{try{parent.postMessage(said,room)}catch{}};addEventListener("click",(tap)=>{const link=tap.target&&tap.target.closest&&tap.target.closest("a[href],area[href]");if(!link)return;const written=link.getAttribute("href")||"";if(written.startsWith("#"))return;tap.preventDefault();try{const to=new URL(written,document.baseURI);if(to.protocol==="http:"||to.protocol==="https:")tell({open:to.href})}catch{}},true);addEventListener("securitypolicyviolation",(refusal)=>{if(/^(https?|wss?):/.test(refusal.blockedURI))tell({blocked:refusal.blockedURI})});addEventListener("keydown",(pressed)=>{if(pressed.key==="Escape")tell({escape:true})},true)})();`;

const ASKS_AGAIN_WHEN_SHOWN_FROM_THE_BROWSERS_KEPT_COPY = `(()=>{try{const apply=Reflect.apply,page=document,place=location,empty=Document.prototype.replaceChildren,persisted=Object.getOwnPropertyDescriptor(PageTransitionEvent.prototype,"persisted").get;addEventListener("pageshow",(shown)=>{if(apply(persisted,shown,[])){apply(empty,page,[]);place.reload()}},true)}catch{}})();`;

const theInnsScript = (asker: string): string => `<script>${ASKS_AGAIN_WHEN_SHOWN_FROM_THE_BROWSERS_KEPT_COPY}${CLOSES_WEBRTC_AND_NESTED_FRAMES}${tellsTheRoomOfLinksRefusalsAndEscape(asker)}</script>`;

function withTheInnsScriptFirst(artifact: Bytes, script: string): Bytes {
  const opening = DOCTYPE_FIRST.exec(new TextDecoder("utf-8", { ignoreBOM: true }).decode(artifact.subarray(0, BYTES_READ_FOR_A_DOCTYPE)));
  const at: number = opening ? encoder.encode(opening[0]).length : files.begins(artifact, 0, UTF8_MARK) ? UTF8_MARK.length : 0;
  const added = encoder.encode(script);
  const whole = new Uint8Array(artifact.length + added.length);
  whole.set(artifact.subarray(0, at), 0);
  whole.set(added, at);
  whole.set(artifact.subarray(at), at + added.length);
  return whole;
}

async function artifactStillOpenTo(env: Env, link: ViewLink, ip: string): Promise<Bytes | null> {
  const stored: files.StoredFile | null = await files.readable(env, await authenticateByHash(env, link.key, ip), link.file, link.as);
  return stored ? bytesOf(stored) : null;
}

// A Worker's own accept-encoding header is rewritten by Cloudflare; what the browser sent is in cf.clientAcceptEncoding.
function takesGzip(request: Request): boolean {
  const asked: unknown = (request as { cf?: { clientAcceptEncoding?: unknown } }).cf?.clientAcceptEncoding;
  const said: string = typeof asked === "string" ? asked : request.headers.get("accept-encoding") || "";
  return said.split(",").some((one: string): boolean => { const [name, ...rest] = one.trim().toLowerCase().split(";"); return name.trim() === "gzip" && !rest.some((q: string): boolean => /^\s*q\s*=\s*0(\.0*)?\s*$/.test(q)); });
}

export async function serveAtTheArtifactAddress(request: Request, env: Env): Promise<Response> {
  try {
    const found = request.method === "GET" ? VIEW_PATH.exec(new URL(request.url).pathname) : null;
    if (!found) return refused(404, ONLY_ARTIFACTS_HERE);
    const link: ViewLink | null = await unsealed(env, found[1]);
    const artifact: Bytes | null = link && link.until > Date.now() ? await unlessItIsAnHttpError((): Promise<Bytes | null> => artifactStillOpenTo(env, link, request.headers.get("cf-connecting-ip") || "unknown"), null) : null;
    if (!link || !artifact) return refused(404, NO_LONGER_OPENS);
    const noPage: string | null = whyItIsNoPage(artifact);
    if (noPage) return refused(400, noPage);
    const page: Bytes = withTheInnsScriptFirst(artifact, theInnsScript(link.asker));
    const headers: Record<string, string> = { ...SAID_ON_EVERY_ANSWER, "content-type": "text/html; charset=utf-8", "content-security-policy": policyFor(link.asker), vary: "accept-encoding" };
    if (!takesGzip(request)) return new Response(page, { headers });
    // no-transform stops Cloudflare compressing the page as well as adding to it, so the inn does it; "manual" says the bytes are already encoded.
    return new Response(new Blob([page]).stream().pipeThrough(new CompressionStream("gzip")), { headers: { ...headers, "content-encoding": "gzip" }, encodeBody: "manual" } as ResponseInit);
  } catch (error) {
    logFault(error, request.method, "/v");
    return refused(500, "server error");
  }
}

export function withTheInnsPageFenced(env: Env, answer: Response): Response {
  const address: string | null = artifactAddress(env);
  if (!address) return answer;
  const kept = new Response(answer.body, answer);
  kept.headers.append("content-security-policy", `frame-ancestors 'none'; frame-src ${address}`);
  return kept;
}
