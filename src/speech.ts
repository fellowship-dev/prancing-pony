import { HttpError, logFault } from "./records.ts";
import { directory } from "./chat.ts";

const MODEL = "@cf/openai/whisper-large-v3-turbo";
const MAX_CLIP_BYTES = 1024 * 1024;
const MAX_BYTES_A_DAY_A_KEY = 25 * 1024 * 1024;
const TWO_LETTER_LANGUAGE = /^[a-z]{2}$/;
const megabytes = (bytes: number): number => Math.round(bytes / 1024 / 1024);

interface Heard {
  text?: string;
}

interface SpeechEnv {
  AI?: { run(model: string, input: { audio: string; language?: string }): Promise<Heard> };
  [name: string]: any;
}

interface SpeechAuth {
  label: string;
  guest?: boolean;
  [name: string]: any;
}

function base64(bytes: ArrayBuffer): string {
  const view = new Uint8Array(bytes);
  let binary = "";
  for (let at = 0; at < view.length; at += 0x8000) binary += String.fromCharCode(...view.subarray(at, at + 0x8000));
  return btoa(binary);
}

export async function transcribe(env: SpeechEnv, auth: SpeechAuth, request: Request): Promise<{ text: string }> {
  if (!env.AI) throw new HttpError(404, "this inn does not write down speech");
  if (auth.guest) throw new HttpError(403, "guests cannot dictate; ask the innkeeper for a key");
  const tooLong = new HttpError(413, `a recording is at most ${megabytes(MAX_CLIP_BYTES)} MB, about a minute of speech`);
  if (Number(request.headers.get("content-length")) > MAX_CLIP_BYTES) throw tooLong;
  const bytes = await request.arrayBuffer();
  if (!bytes.byteLength) throw new HttpError(400, "send the recording as the body of the request");
  if (bytes.byteLength > MAX_CLIP_BYTES) throw tooLong;
  const language = new URL(request.url).searchParams.get("language");
  if (language && !TWO_LETTER_LANGUAGE.test(language)) throw new HttpError(400, "language is two letters, such as es or en; leave it out to let the inn tell");
  const today = new Date().toISOString().slice(0, 10);
  if (!(await directory(env).countUpload({ holder: "speech:" + auth.label, day: today, bytes: bytes.byteLength, most: MAX_BYTES_A_DAY_A_KEY }))) {
    throw new HttpError(429, `a key may dictate ${megabytes(MAX_BYTES_A_DAY_A_KEY)} MB of recordings a day`);
  }
  let heard: Heard | undefined;
  try {
    heard = await env.AI.run(MODEL, { audio: base64(bytes), ...(language ? { language } : {}) });
  } catch (error) {
    logFault(error, "POST", "/api/speech");
    throw new HttpError(502, "the recording could not be written down; try again or type it");
  }
  return { text: String((heard && heard.text) || "").trim() };
}
