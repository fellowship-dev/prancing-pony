import { generateKeyPairSync, sign } from "node:crypto";
import { createServer } from "node:http";

export function membershipAuthority() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  let current;
  let last;
  let replay;
  let available = true;
  return {
    publicKey: Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url").toString("base64"),
    publish(checkpoint) { current = checkpoint; },
    currentCheckpoint() { return current; },
    lastResponse() { return last; },
    replay(response) { replay = response; },
    setAvailable(value) { available = value; },
    server: createServer((request, response) => {
      const url = new URL(request.url, "http://fixture.invalid");
      const nonce = url.searchParams.get("nonce");
      if (request.method !== "GET" || url.pathname !== "/checkpoint" || !nonce) {
        return response.writeHead(404).end();
      }
      if (!available || !current) return response.writeHead(503).end();
      const payload = JSON.stringify({ version: "pony-mls-checkpoint-v1", nonce, ...current });
      last = replay ?? { payload, signature: sign(null, Buffer.from(payload), privateKey).toString("base64") };
      response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" })
        .end(JSON.stringify(last));
    }),
  };
}
