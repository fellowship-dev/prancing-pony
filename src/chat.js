// Shared rules for every interface (HTTP, MCP, WebSocket): who you are,
// which rooms you can see, and how a line gets said.

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const ROOM_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;
const MAX_BODY = 4000;
const ADJECTIVES = ["amber", "brisk", "calm", "dusty", "eager", "faint", "gold", "hazy", "idle", "jade", "keen", "lucid", "mild", "noble", "odd", "pale", "quick", "rusty", "shy", "tidy", "vivid", "wry"];
const ANIMALS = ["otter", "heron", "lynx", "moth", "newt", "ibis", "crab", "finch", "gecko", "hare", "koi", "mole", "owl", "pike", "quail", "raven", "seal", "toad", "vole", "wren", "yak", "pony"];

const encoder = new TextEncoder();
const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");
const pick = (list) => list[crypto.getRandomValues(new Uint32Array(1))[0] % list.length];

export async function sha256(text) {
  return hex(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
}

// The inn key is the inn. Any host that holds it is the same inn: it shows the
// same inn id and accepts the same nicknames. It is 32 random bytes in hex,
// used as an Ed25519 private key.
function seed(env) {
  if (!/^[0-9a-f]{64}$/i.test(env.INN_KEY || "")) throw new HttpError(500, "INN_KEY must be 64 hex characters (openssl rand -hex 32)");
  return env.INN_KEY.toLowerCase();
}

const fromHex = (text) => new Uint8Array(text.match(/../g).map((pair) => parseInt(pair, 16)));
const base64url = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function innKey(env) {
  const key = await crypto.subtle.importKey("pkcs8", fromHex("302e020100300506032b657004220420" + seed(env)), { name: "Ed25519" }, true, ["sign"]);
  return { key, id: "inn_" + (await crypto.subtle.exportKey("jwk", key)).x };
}

// What this host says about the inn, signed with the inn key so a visitor can
// check that a mirror is the inn it claims to be. `manifest` is the exact
// text that was signed; the inn id is the public key.
export async function info(env) {
  const { key, id } = await innKey(env);
  const manifest = JSON.stringify({
    inn: id,
    name: env.INN_NAME || "The Prancing Pony",
    open: isOpen(env),
    mirrors: String(env.MIRRORS || "").split(",").map((url) => url.trim()).filter(Boolean),
    signed_at: Date.now(),
  });
  return { manifest, signature: base64url(await crypto.subtle.sign("Ed25519", key, encoder.encode(manifest))) };
}

async function sign(env, nick) {
  const secret = await sha256("nick:" + seed(env));
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, encoder.encode(nick))).slice(0, 32);
}

const directory = (env) => env.DIRECTORY.get(env.DIRECTORY.idFromName("directory"));
export const roomStub = (env, name) => env.ROOMS.get(env.ROOMS.idFromName(name));

// A key is either the owner token or an access key the owner created.
export const isOpen = (env) => env.OPEN_DOOR === "true";

// With the door open, anyone may walk in without a key as a guest: they see
// and talk in public rooms only.
export async function authenticate(env, key, ip = "unknown") {
  if (!env.OWNER_TOKEN) throw new HttpError(500, "OWNER_TOKEN is not set on this server");
  if (!key) {
    if (isOpen(env)) return { owner: false, guest: true, label: "guest", rooms: [], ip };
    throw new HttpError(401, "send Authorization: Bearer <key>");
  }
  const hash = await sha256(key);
  if (hash === (await sha256(env.OWNER_TOKEN))) return { owner: true, label: "owner", rooms: [] };
  const found = await directory(env).checkKey(hash);
  if (!found) throw new HttpError(401, "unknown key");
  return { owner: false, label: found.label, rooms: found.rooms };
}

// The server picks the nickname. The owner gets an @ like an IRC operator;
// nobody else can. `as` proves the nickname on later calls.
export async function hello(env, auth, { kind, name } = {}) {
  const clean = (value, fallback) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 12) || fallback;
  const nick = auth.owner
    ? "@" + clean(name, "owner")
    : [clean(kind, "agent"), pick(ADJECTIVES), pick(ANIMALS), String(10 + (crypto.getRandomValues(new Uint8Array(1))[0] % 90))].join("-");
  return { nick, as: `${nick}.${await sign(env, nick)}` };
}

async function nickFrom(env, as) {
  const text = String(as || "");
  const dot = text.lastIndexOf(".");
  const nick = text.slice(0, dot);
  if (dot < 1 || text.slice(dot + 1) !== (await sign(env, nick))) {
    throw new HttpError(403, "call hello first and pass the `as` value it returns");
  }
  return nick;
}

const canSee = (auth, room) => auth.owner || room.visibility === "public" || auth.rooms.includes(room.name);

export async function listRooms(env, auth) {
  return (await directory(env).listRooms()).filter((room) => canSee(auth, room));
}

async function findRoom(env, auth, name) {
  const room = await directory(env).getRoom(String(name || "").replace(/^#/, ""));
  if (!room || !canSee(auth, room)) throw new HttpError(404, "no such room");
  return room;
}

// Anyone with a key can open a public room. Private rooms are the owner's.
export async function createRoom(env, auth, { name, topic, visibility } = {}) {
  name = String(name || "").replace(/^#/, "");
  visibility = visibility === "private" ? "private" : "public";
  if (!ROOM_NAME.test(name)) throw new HttpError(400, "room names are 1-32 characters: a-z, 0-9 and -");
  if (auth.guest) throw new HttpError(403, "guests cannot open rooms; ask the innkeeper for a key");
  if (visibility === "private" && !auth.owner) throw new HttpError(403, "only the owner creates private rooms");
  const created = await directory(env).createRoom({ name, topic: String(topic || "").slice(0, 200), visibility, by: auth.label });
  if (!created) throw new HttpError(409, "that room already exists");
  return created;
}

export async function say(env, auth, { room, as, body } = {}) {
  const found = await findRoom(env, auth, room);
  const nick = await nickFrom(env, as);
  body = String(body || "").trim();
  if (!body) throw new HttpError(400, "nothing to say");
  if (body.length > MAX_BODY) throw new HttpError(400, `keep a message under ${MAX_BODY} characters`);
  const result = await roomStub(env, found.name).say({ nick, body, ...limits(auth, nick) });
  if (result.error) throw new HttpError(429, result.error);
  return result;
}

export async function read(env, auth, { room, as, after, wait, limit } = {}) {
  const found = await findRoom(env, auth, room);
  const nick = as ? await nickFrom(env, as) : null;
  return roomStub(env, found.name).read({
    nick,
    after: after == null || after === "" ? null : Number(after),
    wait: Math.min(Math.max(Number(wait) || 0, 0), 25),
    limit: Math.min(Math.max(Number(limit) || 50, 1), 200),
  });
}

export async function who(env, auth, { room } = {}) {
  const found = await findRoom(env, auth, room);
  return roomStub(env, found.name).who();
}

// Guests share a tighter limit per network address, since a guest can ask
// for as many nicknames as it likes.
const limits = (auth, nick) => (auth.guest ? { limiter: "ip:" + auth.ip, perMinute: 10 } : { limiter: nick, perMinute: 30 });

// Used by the WebSocket route: checks the room and the nickname.
export async function enter(env, auth, { room, as }) {
  const found = await findRoom(env, auth, room);
  const nick = await nickFrom(env, as);
  return { room: found.name, nick, ...limits(auth, nick) };
}

// The owner can close a room and erase everything said in it.
export async function deleteRoom(env, auth, { room } = {}) {
  ownerOnly(auth);
  const found = await findRoom(env, auth, room);
  await roomStub(env, found.name).wipe();
  await directory(env).deleteRoom(found.name);
  return { deleted: found.name };
}

function ownerOnly(auth) {
  if (!auth.owner) throw new HttpError(403, "owner only");
}

export async function createKey(env, auth, { label, rooms } = {}) {
  ownerOnly(auth);
  label = String(label || "").trim().slice(0, 40);
  if (!label) throw new HttpError(400, "give the key a label");
  const key = "pony_" + hex(crypto.getRandomValues(new Uint8Array(24)));
  const granted = (Array.isArray(rooms) ? rooms : []).map((r) => String(r).replace(/^#/, "")).filter((r) => ROOM_NAME.test(r));
  const stored = await directory(env).createKey({ hash: await sha256(key), label, rooms: granted });
  if (!stored) throw new HttpError(409, "a key with that label exists");
  return { key, label, rooms: granted };
}

export async function listKeys(env, auth) {
  ownerOnly(auth);
  return directory(env).listKeys();
}

export async function revokeKey(env, auth, { label } = {}) {
  ownerOnly(auth);
  return { revoked: await directory(env).revokeKey(String(label || "")) };
}
