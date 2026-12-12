const encoder = new TextEncoder();
const HEX_KEY = /^[0-9a-f]{64}$/;
const LARGEST_FAIR_DRAW = 4294000000;

const hex = (bytes: ArrayBuffer | Uint8Array): string => [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

const bytesOf = (written: string): Uint8Array<ArrayBuffer> => new Uint8Array((written.match(/../g) || []).map((pair) => parseInt(pair, 16)));

export async function keyed(secret: string, what: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, encoder.encode(what)));
}

export function sixDigits(): string {
  const drawn = new Uint32Array(1);
  do crypto.getRandomValues(drawn);
  while (drawn[0] >= LARGEST_FAIR_DRAW);
  return String(drawn[0] % 1000000).padStart(6, "0");
}

export function sameText(one: string, other: string): boolean {
  if (one.length !== other.length) return false;
  let differs = 0;
  for (let at = 0; at < one.length; at++) differs |= one.charCodeAt(at) ^ other.charCodeAt(at);
  return differs === 0;
}

async function sealingKey(poolKey: string): Promise<CryptoKey> {
  if (!HEX_KEY.test(poolKey)) throw new Error("POOL_KEY must be 64 hex characters");
  return crypto.subtle.importKey("raw", bytesOf(poolKey), "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function seal(poolKey: string, plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await sealingKey(poolKey), encoder.encode(plain));
  return hex(iv) + "." + hex(sealed);
}

export async function unseal(poolKey: string, sealed: string): Promise<string> {
  const [iv, body] = sealed.split(".");
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytesOf(iv || "") }, await sealingKey(poolKey), bytesOf(body || ""));
  return new TextDecoder().decode(plain);
}
