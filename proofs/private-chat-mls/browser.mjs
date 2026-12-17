import { endpoint } from "./endpoint.mjs";

globalThis.device = await endpoint(new URL(location.href).searchParams.get("id"));
