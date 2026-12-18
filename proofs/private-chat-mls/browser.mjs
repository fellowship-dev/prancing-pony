import { endpoint } from "./endpoint.mjs";

const params = new URL(location.href).searchParams;
globalThis.device = await endpoint(params.get("id"), params.get("suite"), {
  publicKey: params.get("checkpointKey"),
  unguardedControl: params.get("mode") === "unguarded-control",
});
