import { HttpError } from "./records.ts";
import { directory, canSee, sees, roomToChange } from "./chat.ts";

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_BYTES_A_DAY_A_KEY = 100 * 1024 * 1024;
const SHOWN_IN_THE_PAGE = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "text/plain"];
const FILE_PATH = /^\/files\/([0-9a-f]{32})\/([A-Za-z0-9._-]{1,80})$/;
const megabytes = (bytes: number): number => Math.round(bytes / 1024 / 1024);

interface Kept {
  by?: string;
  room?: string;
  room_opened_at?: string;
}

interface StoredFile {
  body: ReadableStream | null;
  customMetadata?: Kept;
  httpMetadata?: { contentType?: string };
}

interface FileBucket {
  put(key: string, value: ArrayBuffer, options: { httpMetadata: { contentType: string }; customMetadata: Kept }): Promise<unknown>;
  get(key: string): Promise<StoredFile | null>;
  head(key: string): Promise<StoredFile | null>;
  delete(key: string): Promise<void>;
}

interface FilesEnv {
  FILES?: FileBucket;
  [name: string]: any;
}

interface FilesAuth {
  label: string;
  guest?: boolean;
  owner?: boolean;
  [name: string]: any;
}

interface LeftIn {
  room: string;
  room_opened_at: string;
}

interface Uploaded {
  url: string;
  name: string;
  type: string;
  bytes: number;
  room: string;
}

const safeName = (name: unknown): string => String(name || "").split(/[\\/]/).pop().replace(/[^A-Za-z0-9._-]/g, "-").replace(/^\.+/, "").slice(-80) || "file";
const safeType = (type: unknown): string => {
  const plain = String(type || "").split(";")[0].trim().toLowerCase();
  return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(plain) ? plain : "application/octet-stream";
};

async function roomToLeaveAFileIn(env: FilesEnv, auth: FilesAuth, name: string | null, as: string | null): Promise<LeftIn> {
  if (!name) throw new HttpError(400, "name the room this file is for: POST /api/files?room=<room>&name=<name>");
  const room = await roomToChange(env, auth, name, as);
  if (room.archived) throw new HttpError(409, "this room is archived: it takes no more files until a moderator or the innkeeper brings it back; those left in it can still be read");
  if (room.closed) throw new HttpError(409, "this room has closed: it takes no more files; those left in it can still be read");
  return { room: room.name, room_opened_at: String(await directory(env).roomOpenedAt(room.name)) };
}

const LEFT_BEFORE_FILES_RECORDED_A_ROOM = { name: "", visibility: "public" };

async function mayRead(env: FilesEnv, auth: FilesAuth, kept: Kept, as: string | null): Promise<boolean> {
  if (!kept.room) return canSee(auth, LEFT_BEFORE_FILES_RECORDED_A_ROOM);
  const found = await directory(env).getRoom(kept.room);
  return !!found && (await sees(env, auth, found, as)) && String(await directory(env).roomOpenedAt(kept.room)) === kept.room_opened_at;
}

export async function upload(env: FilesEnv, auth: FilesAuth, request: Request, origin: string): Promise<Uploaded> {
  if (!env.FILES) throw new HttpError(404, "this inn keeps no files");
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
  return { url: `${origin}/files/${id}/${name}`, name, type, bytes: bytes.byteLength, room: leftIn.room };
}

export async function serve(env: FilesEnv, auth: FilesAuth, path: string, as: string | null = null): Promise<Response> {
  const found = env.FILES && FILE_PATH.exec(path);
  const stored = found && (await env.FILES.get(`${found[1]}/${found[2]}`));
  if (!stored || !(await mayRead(env, auth, stored.customMetadata || {}, as))) throw new HttpError(404, "no such file");
  const type = safeType(stored.httpMetadata && stored.httpMetadata.contentType);
  return new Response(stored.body, {
    headers: {
      "content-type": type,
      "content-disposition": `${SHOWN_IN_THE_PAGE.includes(type) ? "inline" : "attachment"}; filename="${found[2]}"`,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cross-origin-resource-policy": "cross-origin",
      "cache-control": "private, no-cache",
      "vary": "authorization",
    },
  });
}

export async function remove(env: FilesEnv, auth: FilesAuth, { url }: { url?: string } = {}): Promise<{ removed: string }> {
  if (!env.FILES) throw new HttpError(404, "this inn keeps no files");
  let path = "";
  try { path = new URL(String(url), "https://inn.invalid").pathname; } catch {}
  const found = FILE_PATH.exec(path);
  const key = found && `${found[1]}/${found[2]}`;
  const stored = key && (await env.FILES.head(key));
  if (!stored) throw new HttpError(404, "no such file");
  const leftBy = stored.customMetadata && stored.customMetadata.by;
  if (!auth.owner && (auth.guest || leftBy !== auth.label)) throw new HttpError(403, "only the key that left a file, or the innkeeper, removes it");
  await env.FILES.delete(key);
  return { removed: `/files/${key}` };
}
