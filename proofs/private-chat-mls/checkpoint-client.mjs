import { base64ToBytes, bytesToBase64, toBufferSource } from "ts-mls";

const text = new TextEncoder();

export async function checkpointGate({ publicKey, unguardedControl = false }) {
  const key = publicKey
    ? await crypto.subtle.importKey("raw", toBufferSource(base64ToBytes(publicKey)), "Ed25519", false, ["verify"])
    : null;
  let pending;

  return {
    beginSend() {
      if (!key) throw new Error("Checkpoint verification key required");
      const nonce = bytesToBase64(crypto.getRandomValues(new Uint8Array(32)));
      pending = { nonce, deadline: performance.now() + 2000 };
      return nonce;
    },
    async verify(envelope, currentMembership) {
      if (unguardedControl) return;
      if (!key) throw new Error("Checkpoint verification key required");
      const challenge = pending;
      pending = undefined;
      if (!challenge) throw new Error("Checkpoint challenge required");
      if (!envelope) throw new Error("Checkpoint unavailable");
      const { payload, signature } = envelope;
      const valid = await crypto.subtle.verify(
        "Ed25519", key, toBufferSource(base64ToBytes(signature)), text.encode(payload),
      );
      if (!valid) throw new Error("Checkpoint signature invalid");
      if (performance.now() > challenge.deadline) throw new Error("Checkpoint challenge expired");
      const claims = JSON.parse(payload);
      if (claims.version !== "pony-mls-checkpoint-v1" || claims.nonce !== challenge.nonce) {
        throw new Error("Checkpoint challenge mismatch");
      }
      const current = currentMembership();
      if (claims.group !== current.group || claims.epoch !== current.epoch ||
          !Array.isArray(claims.roster) || claims.roster.length !== current.roster.length ||
          !current.roster.every((key, index) => claims.roster[index] === key)) {
        throw new Error("Checkpoint membership mismatch");
      }
    },
  };
}
