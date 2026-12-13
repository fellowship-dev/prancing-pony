import { HttpError } from "./records.ts";
import { directory, canSee, sees, roomToChange, hex, ownerOnly } from "./chat.ts";

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_BYTES_A_DAY_A_KEY = 100 * 1024 * 1024;
const SHOWN_IN_THE_PAGE = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "text/plain"];
const FILE_PATH = /^\/files\/([0-9a-f]{32})\/([A-Za-z0-9._-]{1,80})$/;
const megabytes = (bytes: number): number => Math.round(bytes / 1024 / 1024);
const NO_FILES = "this inn keeps no files";
const LOGO_KEY = "inn/logo";
const MAX_LOGO_BYTES = 1024 * 1024;
const LOGO_ADDRESS = "/api/inn/logo";
const LOGO_ASKED = "send the logo as the body of the request: a PNG, JPEG or WebP image, with content-type image/png, image/jpeg or image/webp to match its bytes";
const NO_LOGO = "this inn has no logo";
const LOGO_OF_THIS_VERSION_KEPT = "public, max-age=31536000, immutable";
const LOGO_KEPT_AND_ASKED_AGAIN = "public, no-cache";
const VERSION_LENGTH = 12;

export interface Kept {
  by?: string;
  room?: string;
  room_opened_at?: string;
  version?: string;
}

export interface StoredFile {
  body: ReadableStream | null;
  customMetadata?: Kept;
  httpMetadata?: { contentType?: string };
  uploaded?: Date;
}

export interface FileBucket {
  put(key: string, value: ArrayBuffer, options: { httpMetadata: { contentType: string }; customMetadata: Kept }): Promise<unknown>;
  get(key: string): Promise<StoredFile | null>;
  head(key: string): Promise<StoredFile | null>;
  delete(key: string): Promise<void>;
}

export interface FilesAuth {
  label: string;
  guest?: boolean;
  owner?: boolean;
  [name: string]: any;
}

export interface LeftIn {
  room: string;
  room_opened_at: string;
}

interface Logo {
  logo: string | null;
}

export interface Uploaded {
  url: string;
  name: string;
  type: string;
  bytes: number;
  room: string;
}

export const begins = (bytes: Uint8Array, at: number, marks: number[]): boolean => marks.every((mark: number, offset: number): boolean => bytes[at + offset] === mark);

const IS_AN_IMAGE_OF_ITS_TYPE: Map<string, (bytes: Uint8Array) => boolean> = new Map([
  ["image/png", (bytes: Uint8Array): boolean => begins(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
  ["image/jpeg", (bytes: Uint8Array): boolean => begins(bytes, 0, [0xff, 0xd8, 0xff])],
  ["image/webp", (bytes: Uint8Array): boolean => begins(bytes, 0, [0x52, 0x49, 0x46, 0x46]) && begins(bytes, 8, [0x57, 0x45, 0x42, 0x50])],
]);

export interface FileNamed {
  id: string;
  name: string;
  key: string;
}

export interface KeptNow {
  uploaded: Uploaded;
  id: string;
  bytes: ArrayBuffer;
  leftIn: LeftIn;
}

export function fileAt(link: unknown): FileNamed | null {
  let path = "";
  try { path = new URL(String(link), "https://inn.invalid").pathname; } catch {}
  const found = FILE_PATH.exec(path);
  return found ? { id: found[1], name: found[2], key: `${found[1]}/${found[2]}` } : null;
}

const safeName = (name: unknown): string => String(name || "").split(/[\\/]/).pop().replace(/[^A-Za-z0-9._-]/g, "-").replace(/^\.+/, "").slice(-80) || "file";
const safeType = (type: unknown): string => {
  const plain = String(type || "").split(";")[0].trim().toLowerCase();
  return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(plain) ? plain : "application/octet-stream";
};

async function roomToLeaveAFileIn(env: Env, auth: FilesAuth, name: string | null, as: string | null): Promise<LeftIn> {
  if (!name) throw new HttpError(400, "name the room this file is for: POST /api/files?room=<room>&name=<name>");
  const room = await roomToChange(env, auth, name, as);
  if (room.archived) throw new HttpError(409, "this room is archived: it takes no more files until a moderator or the innkeeper brings it back; those left in it can still be read");
  if (room.closed) throw new HttpError(409, "this room has closed: it takes no more files; those left in it can still be read");
  return { room: room.name, room_opened_at: String(await directory(env).roomOpenedAt(room.name)) };
}

const LEFT_BEFORE_FILES_RECORDED_A_ROOM = { name: "", visibility: "public" };

export async function mayRead(env: Env, auth: FilesAuth, kept: Kept, as: string | null): Promise<boolean> {
  if (!kept.room) return canSee(auth, LEFT_BEFORE_FILES_RECORDED_A_ROOM);
  const found = await directory(env).getRoom(kept.room);
  return !!found && (await sees(env, auth, found, as)) && String(await directory(env).roomOpenedAt(kept.room)) === kept.room_opened_at;
}

export const linkOf = (origin: string, key: string): string => `${origin}/files/${key}`;

export async function readable(env: Env, auth: FilesAuth, key: string, as: string | null, whole: boolean = true): Promise<StoredFile | null> {
  const stored: StoredFile | null = whole ? await env.FILES.get(key) : await env.FILES.head(key);
  return stored && (await mayRead(env, auth, stored.customMetadata || {}, as)) ? stored : null;
}

export async function keep(env: Env, auth: FilesAuth, request: Request, origin: string): Promise<KeptNow> {
  if (!env.FILES) throw new HttpError(404, NO_FILES);
  if (auth.guest) throw new HttpError(403, "guests cannot leave files; ask the innkeeper for a key");
  const asked = new URL(request.url).searchParams;
  const leftIn = await roomToLeaveAFileIn(env, auth, asked.get("room"), asked.get("as"));
  const tooBig = new HttpError(413, `a file is at most ${megabytes(MAX_FILE_BYTES)} MB`);
  if (Number(request.headers.get("content-length")) > MAX_FILE_BYTES) throw tooBig;
  const bytes = await request.arrayBuffer();
  if (!bytes.byteLength) throw new HttpError(400, "send the file as the body of the request");
  if (bytes.byteLength > MAX_FILE_BYTES) throw tooBig;
  const today = new Date().toISOString().slice(0, 10);
  if (!(await directory(env).countUpload({ holder: auth.label, day: today, bytes: bytes.byteLength, most: MAX_BYTES_A_DAY_A_KEY }))) {
    throw new HttpError(429, `a key may leave ${megabytes(MAX_BYTES_A_DAY_A_KEY)} MB a day`);
  }
  const id = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const name = safeName(asked.get("name"));
  const type = safeType(request.headers.get("content-type"));
  try {
    await env.FILES.put(`${id}/${name}`, bytes, { httpMetadata: { contentType: type }, customMetadata: { by: auth.label, ...leftIn } });
  } catch (error) {
    await directory(env).uncountUpload({ holder: auth.label, day: today, bytes: bytes.byteLength });
    throw error;
  }
  return { uploaded: { url: linkOf(origin, `${id}/${name}`), name, type, bytes: bytes.byteLength, room: leftIn.room }, id, bytes, leftIn };
}

export async function serve(env: Env, auth: FilesAuth, path: string, as: string | null = null): Promise<Response> {
  const found: FileNamed | null = env.FILES ? fileAt(path) : null;
  const stored: StoredFile | null = found && (await readable(env, auth, found.key, as));
  if (!stored) throw new HttpError(404, "no such file");
  const type = safeType(stored.httpMetadata && stored.httpMetadata.contentType);
  return new Response(stored.body, {
    headers: {
      "content-type": type,
      "content-disposition": `${SHOWN_IN_THE_PAGE.includes(type) ? "inline" : "attachment"}; filename="${found.name}"`,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cross-origin-resource-policy": "cross-origin",
      "cache-control": "private, no-cache",
      "vary": "authorization",
    },
  });
}

export async function remove(env: Env, auth: FilesAuth, { url }: { url?: string } = {}): Promise<{ removed: string }> {
  if (!env.FILES) throw new HttpError(404, NO_FILES);
  const key = fileAt(url)?.key;
  const stored = key && (await env.FILES.head(key));
  if (!stored) throw new HttpError(404, "no such file");
  const leftBy = stored.customMetadata && stored.customMetadata.by;
  if (!auth.owner && (auth.guest || leftBy !== auth.label)) throw new HttpError(403, "only the key that left a file, or the innkeeper, removes it");
  await env.FILES.delete(key);
  return { removed: `/files/${key}` };
}

const logoAddress = (origin: string, version: string): string => `${origin}${LOGO_ADDRESS}?v=${version}`;

export async function innLogo(env: Env, origin: string): Promise<string | null> {
  const stored = env.FILES ? await env.FILES.head(LOGO_KEY) : null;
  const version: string | undefined = stored?.customMetadata?.version;
  return version ? logoAddress(origin, version) : null;
}

export async function setLogo(env: Env, auth: Auth, request: Request, origin: string): Promise<Logo> {
  if (!env.FILES) throw new HttpError(404, NO_FILES);
  ownerOnly(auth);
  const tooBig = new HttpError(413, `a logo is at most ${megabytes(MAX_LOGO_BYTES)} MB`);
  if (Number(request.headers.get("content-length")) > MAX_LOGO_BYTES) throw tooBig;
  const body: ArrayBuffer = await request.arrayBuffer();
  if (body.byteLength > MAX_LOGO_BYTES) throw tooBig;
  const type: string = safeType(request.headers.get("content-type"));
  const isOfItsType = IS_AN_IMAGE_OF_ITS_TYPE.get(type);
  if (!isOfItsType || !isOfItsType(new Uint8Array(body))) throw new HttpError(400, LOGO_ASKED);
  const version: string = hex(await crypto.subtle.digest("SHA-256", body)).slice(0, VERSION_LENGTH);
  await env.FILES.put(LOGO_KEY, body, { httpMetadata: { contentType: type }, customMetadata: { by: auth.label, version } });
  return { logo: logoAddress(origin, version) };
}

export async function clearLogo(env: Env, auth: Auth): Promise<Logo> {
  if (!env.FILES) throw new HttpError(404, NO_FILES);
  ownerOnly(auth);
  await env.FILES.delete(LOGO_KEY);
  return { logo: null };
}

export async function serveLogo(env: Env, request: Request): Promise<Response> {
  if (!env.FILES) throw new HttpError(404, NO_FILES);
  const stored = await env.FILES.get(LOGO_KEY);
  const version: string | undefined = stored?.customMetadata?.version;
  if (!stored || !version) throw new HttpError(404, NO_LOGO);
  const etag = `"${version}"`;
  const headers: Record<string, string> = {
    "content-type": safeType(stored.httpMetadata && stored.httpMetadata.contentType),
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
    "cross-origin-resource-policy": "cross-origin",
    "cache-control": new URL(request.url).searchParams.get("v") === version ? LOGO_OF_THIS_VERSION_KEPT : LOGO_KEPT_AND_ASKED_AGAIN,
    "etag": etag,
  };
  if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
  return new Response(stored.body, { headers });
}
