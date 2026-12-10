import { HOOK_LINE, HttpError, innKeyHex, sha256 } from "./records.ts";
import type { Bytes } from "./records.ts";
import { MODERATOR, lineLength, asToken, authenticateByHash, directory, findRoom, hex, holderIn, isADmRoomName, mustHold, orRefuse, rateLimitFor, roomStub, speakerIn } from "./chat/caller.ts";

const KINDS = ["plain", "github", "slack"];
const SECRET = /^[0-9a-f]{48}$/;
const SECRET_SALT = "hook:";
const SIGNING_SALT = "hook-signing:";
const MOST_BYTES_A_POST = 2 * 1024 * 1024;
const TOO_BIG = "a hook takes up to 2 MB a post";
const MOST_WORDS_OF_A_COMMENT = 140;
const NOT_FOUND = "not found";
const A_MENTION_THAT_WAKES_NOBODY = "＠";
const FAILED = ["failure", "timed_out", "startup_failure"];
const PASSED = ["success"];
const encoder = new TextEncoder();

type Said = { words: string; link?: string };
type Hook = { room: string; name: string; kind: string; mentions: boolean; signed: boolean };

export const hooksAreOn = (env: Env): boolean => env.HOOKS === "true";

function hooksMustBeOn(env: Env): void {
  if (!hooksAreOn(env)) throw new HttpError(404, "this inn takes no webhooks; its host turns them on with HOOKS");
}

async function roomItsManagerSees(env: Env, auth: Auth, room: unknown, what: string): Promise<RoomRow> {
  hooksMustBeOn(env);
  const found = await findRoom(env, auth, room);
  if (auth.guest || auth.only) throw new HttpError(403, `${what} takes the moderator tag; the innkeeper grants it`);
  await mustHold(env, auth, [MODERATOR], what);
  return found;
}

async function hmacHex(secret: string, bytes: Bytes): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, bytes));
}

const signingSecretOf = (env: Env, secret: string): Promise<string> => hmacHex(innKeyHex(env), encoder.encode(SIGNING_SALT + secret));

export async function createHook(env: Env, auth: Auth, body: { room?: unknown; name?: unknown; kind?: unknown; mentions?: unknown; signed?: unknown } = {}, origin: string = "") {
  const found = await roomItsManagerSees(env, auth, body.room, "making a webhook");
  if (isADmRoomName(found.name)) throw new HttpError(400, "direct messages take no webhooks");
  const name = String(body.name || "").toLowerCase();
  if (!/^[a-z0-9_-]{1,24}$/.test(name)) throw new HttpError(400, "give the hook the name it speaks under: letters, digits, - and _, up to 24 characters");
  const kind = String(body.kind || "plain");
  if (!KINDS.includes(kind)) throw new HttpError(400, `a hook's kind is ${KINDS.slice(0, -1).join(", ")} or ${KINDS.at(-1)}`);
  const signed = body.signed === true;
  if (signed && kind !== "github") throw new HttpError(400, "only a github hook checks a signature");
  const mentions = body.mentions === true;
  const secret = hex(crypto.getRandomValues(new Uint8Array(24)));
  const label = `hook-${name}-${hex(crypto.getRandomValues(new Uint8Array(3)))}`;
  orRefuse(await directory(env).createHook({ hash: await sha256(SECRET_SALT + secret), label, room: found.name, name, kind, mentions, signed, by: holderIn(auth) }));
  return { room: found.name, name, kind, mentions, signed, url: `${origin}/hook/${secret}`, ...(signed ? { signing_secret: await signingSecretOf(env, secret) } : {}) };
}

export async function listHooks(env: Env, auth: Auth, { room }: { room?: unknown } = {}) {
  const found = await roomItsManagerSees(env, auth, room, "seeing a room's webhooks");
  return { hooks: await directory(env).hooksIn(found.name) };
}

export async function removeHook(env: Env, auth: Auth, { room, name }: { room?: unknown; name?: unknown } = {}) {
  const found = await roomItsManagerSees(env, auth, room, "removing a webhook");
  if (!(await directory(env).removeHook({ room: found.name, name: String(name || "") }))) throw new HttpError(404, "no such hook in this room");
  return { removed: String(name), room: found.name };
}

async function hookBehind(env: Env, secret: unknown): Promise<{ auth: Auth; hook: Hook }> {
  if (!hooksAreOn(env) || !SECRET.test(String(secret || ""))) throw new HttpError(404, NOT_FOUND);
  const auth: Auth | null = await authenticateByHash(env, await sha256(SECRET_SALT + secret)).catch((error) => {
    if (error instanceof HttpError) return null;
    throw error;
  });
  const hook: Hook | null = auth && !auth.owner ? await directory(env).hookOf(auth.label) : null;
  if (!hook) throw new HttpError(404, NOT_FOUND);
  return { auth, hook };
}

async function mustBeSignedBy(env: Env, secret: string, request: Request, bytes: Bytes): Promise<void> {
  const given = String(request.headers.get("x-hub-signature-256") || "");
  const wanted = "sha256=" + (await hmacHex(await signingSecretOf(env, secret), bytes));
  let differs = given.length !== wanted.length ? 1 : 0;
  for (let at = 0; at < wanted.length; at++) differs |= wanted.charCodeAt(at) ^ given.charCodeAt(at);
  if (differs) throw new HttpError(401, "the X-Hub-Signature-256 header does not match the hook's signing secret");
}

function parsedOrNull(text: string): any {
  try { return JSON.parse(text); } catch { return null; }
}

function payloadOf(request: Request, text: string): any {
  const type = String(request.headers.get("content-type") || "");
  const carried = type.includes("application/x-www-form-urlencoded") ? new URLSearchParams(text).get("payload") : text;
  const payload = parsedOrNull(carried ?? "");
  if (!payload || typeof payload !== "object") throw new HttpError(400, "send the payload as JSON");
  return payload;
}

function plainSaid(text: string): Said {
  const given = parsedOrNull(text);
  if (given && typeof given === "object") {
    if (typeof given.text !== "string") throw new HttpError(400, 'send {"text": "..."} or the words as plain text');
    return { words: given.text };
  }
  return { words: typeof given === "string" ? given : text };
}

const SLACK_EVERYONE: Record<string, string> = { here: "here", channel: "all", everyone: "everyone" };
const fromSlackMarkup = (text: unknown): string => String(text)
  .replace(/<!(here|channel|everyone)(\|[^>]*)?>/g, (whole, who) => "@" + SLACK_EVERYONE[who])
  .replace(/<([#@])[A-Z0-9]+\|[#@]?([^<>]+)>/g, "$1$2")
  .replace(/<!(?:subteam\^|date\^)[^|<>]*\|([^<>]+)>/g, "$1")
  .replace(/<([^|<>]+)\|([^<>]+)>/g, "$2 ($1)")
  .replace(/<([^<>]+)>/g, "$1")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

const listOf = (held: unknown): any[] => (Array.isArray(held) ? held : []);
const isWords = (held: unknown): held is string => typeof held === "string" && held.trim() !== "";

const wordsOfBlocks = (blocks: unknown): unknown[] => listOf(blocks).flatMap((block) => [
  block?.text?.text,
  ...listOf(block?.fields).map((field) => field?.text),
  ...(block?.type === "context" ? listOf(block.elements).map((element) => element?.text) : []),
]);

const wordsOfAttachment = (attachment: any): unknown[] => {
  const title = isWords(attachment?.title) ? (isWords(attachment.title_link) ? `<${attachment.title_link}|${attachment.title}>` : attachment.title) : null;
  const fields = listOf(attachment?.fields).map((field) => (isWords(field?.title) ? `${field.title}: ${field?.value ?? ""}` : field?.value));
  const said = [attachment?.pretext, title, attachment?.text, ...fields, ...wordsOfBlocks(attachment?.blocks)].filter(isWords);
  return said.length ? said : [attachment?.fallback];
};

function slackSaid(payload: any): Said {
  const fromBlocks = wordsOfBlocks(payload.blocks).filter(isWords);
  const said = [...(fromBlocks.length ? fromBlocks : [payload.text]), ...listOf(payload.attachments).flatMap(wordsOfAttachment)].filter(isWords);
  return { words: said.map(fromSlackMarkup).join("\n") };
}

const firstLine = (text: unknown): string => String(text ?? "").split(/\r?\n/)[0].trim();
const counted = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`;
const withTitle = (words: string, title: unknown): string => (firstLine(title) ? `${words}: ${firstLine(title)}` : words);

async function ranSaid(env: Env, label: string, repo: string, actor: string, run: { name: unknown; branch: unknown; conclusion: unknown; title?: unknown; link: unknown }): Promise<Said | null> {
  const failed = FAILED.includes(String(run.conclusion));
  if (!failed && !PASSED.includes(String(run.conclusion))) return null;
  const branch = run.branch ? ` on ${run.branch}` : "";
  const failedBefore: boolean = await directory(env).runConcluded({ label, what: `${run.name}\n${run.branch ?? ""}`, failed });
  if (failed) return { words: withTitle(`❌ ${run.name} failed${branch} in ${repo}, for ${actor}`, run.title), link: String(run.link || "") };
  return failedBefore ? { words: `✅ ${run.name} passes again${branch} in ${repo}`, link: String(run.link || "") } : null;
}

const ISSUE_ACTIONS = ["opened", "closed", "reopened"];
const PULL_REQUEST_ACTIONS = ["opened", "closed", "reopened", "ready_for_review"];

async function githubSaid(env: Env, label: string, event: string, p: any): Promise<Said | null> {
  const repo = String(p.repository?.full_name || "a repository");
  const actor = String(p.sender?.login || p.pusher?.name || "someone");
  if (event === "push") {
    const ref = String(p.ref || "");
    const where = ref.replace(/^refs\/(heads|tags)\//, "");
    if (p.deleted) return { words: `🗑 ${actor} deleted ${where} in ${repo}` };
    if (ref.startsWith("refs/tags/")) return { words: `🏷 ${actor} pushed the tag ${where} to ${repo}`, link: p.compare };
    const commits = listOf(p.commits).length;
    if (!commits) return p.created ? { words: `🌱 ${actor} made ${where} in ${repo}`, link: p.compare } : null;
    return { words: withTitle(`⬆️ ${actor} pushed ${counted(commits, "commit")} to ${where} in ${repo}`, p.head_commit?.message), link: p.compare };
  }
  if (event === "pull_request" && PULL_REQUEST_ACTIONS.includes(p.action)) {
    const pr = p.pull_request || {};
    const did = p.action === "closed" ? (pr.merged ? "merged" : "closed") : p.action === "ready_for_review" ? "made ready for review" : p.action;
    return { words: withTitle(`🔀 ${actor} ${did} pull request #${pr.number} in ${repo}`, pr.title), link: pr.html_url };
  }
  if (event === "issues" && ISSUE_ACTIONS.includes(p.action)) {
    const issue = p.issue || {};
    return { words: withTitle(`📝 ${actor} ${p.action} issue #${issue.number} in ${repo}`, issue.title), link: issue.html_url };
  }
  if (event === "issue_comment" && p.action === "created") {
    const issue = p.issue || {};
    const what = issue.pull_request ? "pull request" : "issue";
    const comment = firstLine(p.comment?.body).slice(0, MOST_WORDS_OF_A_COMMENT);
    return { words: withTitle(`💬 ${actor} commented on ${what} #${issue.number} in ${repo}`, issue.title) + (comment ? ` — ${comment}` : ""), link: p.comment?.html_url };
  }
  if (event === "workflow_run" && p.action === "completed") {
    const run = p.workflow_run || {};
    return ranSaid(env, label, repo, String(run.triggering_actor?.login || run.actor?.login || actor), { name: run.name, branch: run.head_branch, conclusion: run.conclusion, title: run.display_title, link: run.html_url });
  }
  if (event === "check_run" && p.action === "completed") {
    const check = p.check_run || {};
    return ranSaid(env, label, repo, actor, { name: check.name, branch: check.check_suite?.head_branch, conclusion: check.conclusion, link: check.html_url });
  }
  if (event === "release" && p.action === "published") {
    const release = p.release || {};
    const named = release.name && release.name !== release.tag_name ? `${release.tag_name} (${firstLine(release.name)})` : release.tag_name;
    return { words: `🏷 ${actor} released ${named} in ${repo}`, link: release.html_url };
  }
  return null;
}

const A_LINK = /https?:\/\/[^\s()<>]+/g;

function linkACutWouldDrop(words: string, most: number): string {
  const last = words.match(A_LINK)?.at(-1) ?? "";
  return last && !words.slice(0, most - 1).includes(last) ? last : "";
}

export function cutToFit({ words, link = "" }: Said, most: number): string {
  const said = words.trim();
  const tail = link ? " " + link : "";
  const whole = said + tail;
  if (whole.length <= most) return whole;
  const kept = link || linkACutWouldDrop(said, most);
  if (!kept || kept.length + 2 >= most) return said.slice(0, most - 1) + "…";
  return said.slice(0, most - kept.length - 2) + "… " + kept;
}

const wakesNobody = (text: string): string => text.replaceAll("@", A_MENTION_THAT_WAKES_NOBODY);

async function bytesUpToTheLimit(request: Request): Promise<Bytes> {
  if (Number(request.headers.get("content-length")) > MOST_BYTES_A_POST) throw new HttpError(413, TOO_BIG);
  if (!request.body) return new Uint8Array(0);
  const parts: Uint8Array[] = [];
  let count = 0;
  const reader = request.body.getReader();
  for (let read = await reader.read(); !read.done; read = await reader.read()) {
    count += read.value.length;
    if (count > MOST_BYTES_A_POST) {
      await reader.cancel();
      throw new HttpError(413, TOO_BIG);
    }
    parts.push(read.value);
  }
  const bytes = new Uint8Array(count);
  parts.reduce((at, part) => (bytes.set(part, at), at + part.length), 0);
  return bytes;
}

const SLACK_ANSWERS_OK = (): Response => new Response("ok", { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });

export async function postToHook(env: Env, secret: unknown, request: Request) {
  const { auth, hook } = await hookBehind(env, secret);
  const bytes = await bytesUpToTheLimit(request);
  if (hook.signed) await mustBeSignedBy(env, String(secret), request, bytes);
  const text = new TextDecoder().decode(bytes);
  const said: Said | null = hook.kind === "github"
    ? await githubSaid(env, auth.label, String(request.headers.get("x-github-event") || ""), payloadOf(request, text))
    : hook.kind === "slack" ? slackSaid(payloadOf(request, text)) : plainSaid(text);
  if (!said) return { said: false };
  if (!said.words.trim()) throw new HttpError(400, "nothing to say");
  const found = await findRoom(env, auth, hook.room).catch(() => { throw new HttpError(404, NOT_FOUND); });
  const nick = await speakerIn(env, auth, found, await asToken(env, hook.name));
  const line = cutToFit(hook.mentions ? said : { words: wakesNobody(said.words), link: said.link && wakesNobody(said.link) }, lineLength(env));
  const message = orRefuse(await roomStub(env, found.name).say({ room: found.name, nick, body: line, kind: HOOK_LINE, ...rateLimitFor(auth, nick) }));
  return hook.kind === "slack" ? SLACK_ANSWERS_OK() : { said: true, seq: message.seq };
}
