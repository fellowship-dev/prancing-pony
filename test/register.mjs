// Lets plain Node load the Worker: maps "cloudflare:workers" to a small stand-in.
import { register } from "node:module";
register("./loader.mjs", import.meta.url);
