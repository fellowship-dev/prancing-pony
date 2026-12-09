import { HttpError } from "./records.js";
import { directory } from "./chat.js";

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_BYTES_A_DAY_A_KEY = 100 * 1024 * 1024;
const SHOWN_IN_THE_PAGE = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "text/plain"];
const FILE_PATH = /^\/files\/([0-9a-f]{32})\/([A-Za-z0-9._-]{1,80})$/;
const megabytes = (bytes) => Math.round(bytes / 1024 / 1024);

const safeName = (name) => String(name || "").split(/[\\/]/).pop().replace(/[^A-Za-z0-9._-]/g, "-").replace(/^\.+/, "").slice(-80) || "file";
const safeType = (type) => {
  const plain = String(type || "").split(";")[0].trim().toLowerCase();
  return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(plain) ? plain : "application/octet-stream";
};

export async function upload(env, auth, request, origin) {
  if (!env.FILES) throw new HttpError(404, "this inn keeps no files");
  if (auth.guest) throw new HttpError(403, "guests cannot leave files; ask the innkeeper for a key");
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
  const name = safeName(new URL(request.url).searchParams.get("name"));
  const type = safeType(request.headers.get("content-type"));
  try {
    await env.FILES.put(`${id}/${name}`, bytes, { httpMetadata: { contentType: type }, customMetadata: { by: auth.label } });
  } catch (error) {
    await directory(env).uncountUpload({ holder: auth.label, day: today, bytes: bytes.byteLength });
    throw error;
  }
  return { url: `${origin}/files/${id}/${name}`, name, type, bytes: bytes.byteLength };
}

export async function serve(env, path) {
  const found = env.FILES && FILE_PATH.exec(path);
  const stored = found && (await env.FILES.get(`${found[1]}/${found[2]}`));
  if (!stored) return new Response("not found", { status: 404 });
  const type = safeType(stored.httpMetadata && stored.httpMetadata.contentType);
  return new Response(stored.body, {
    headers: {
      "content-type": type,
      "content-disposition": `${SHOWN_IN_THE_PAGE.includes(type) ? "inline" : "attachment"}; filename="${found[2]}"`,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cross-origin-resource-policy": "cross-origin",
      "cache-control": "public, max-age=31536000, immutable",
    },
  });
}

export async function remove(env, auth, { url } = {}) {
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
