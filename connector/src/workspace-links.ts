import { fieldsOf, UNAVAILABLE } from "../../home/src/accounts.ts";
import { directory } from "../../src/chat/caller.ts";
import { Refused } from "../../start/src/http.ts";
import type { ConnectorDirectory, PendingUnlink } from "./directory.ts";
import { PRIVATE } from "./page.ts";
import { workspaceLinkBinding, workspaces } from "./workspaces.ts";
import type { ConnectorEnv, Workspace } from "./workspaces.ts";

export const WORKSPACE_LINKS = "/api/home/account/workspaces";

const OPAQUE = /^[0-9a-f]{64}$/;
const SIGN_IN = "Sign in to your account.";
const REFUSED = {
  used: "This workspace was already added to another account from that tab.",
  gone: "This workspace can’t be added from that tab any more.",
};
const UNREACHED = "The workspace couldn’t be reached, so nothing was removed.";

const json = (body: object, status = 200): Response => Response.json(body, { status, headers: PRIVATE });
const missing = () => json({ error: "not found" }, 404);

const shown = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 80 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);

function identityOf(request: Request, url: URL): Request {
  const headers = new Headers();
  for (const field of ["cookie", "origin", "sec-fetch-site"]) {
    const value = request.headers.get(field);
    if (value !== null) headers.set(field, value);
  }
  return new Request(url.origin + url.pathname, { method: request.method, headers });
}

const configured = (env: ConnectorEnv, origin: string): Workspace | undefined =>
  workspaces(env).find((workspace) => workspace.origin === origin);

const pendingStore = (env: ConnectorEnv): ConnectorDirectory => directory(env);

type Background = { waitUntil(work: Promise<unknown>): void } | undefined;
type Seat = { origin: string; holder: string; accountHash: string };

const WORKSPACE_ANSWERS_WITHIN_MS = 3000;

async function answeredInTime<Answer>(asked: () => Promise<Answer>): Promise<Answer | "late"> {
  let waiting: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      asked(),
      new Promise<"late">((late) => { waiting = setTimeout(() => late("late"), WORKSPACE_ANSWERS_WITHIN_MS); }),
    ]);
  } finally {
    clearTimeout(waiting);
  }
}

async function unlinkAt(workspace: Workspace, { holder, accountHash }: Seat, homeOrigin: string, keepHandoff = false, linkedNoLaterThan?: number): Promise<"done" | "not-serving" | "unreached"> {
  try {
    const answer = await answeredInTime(() => workspace.invites!.unlinkAccount(holder, accountHash, homeOrigin, keepHandoff, linkedNoLaterThan));
    return answer === "late" ? "unreached" : answer ? "done" : "not-serving";
  } catch {
    return "unreached";
  }
}

function deliverPendingUnlinksLater(background: Background, env: ConnectorEnv, homeOrigin: string, concerned: string[] | (() => Promise<string[]>)): void {
  const delivery = (async () => {
    const origins = typeof concerned === "function" ? await concerned() : concerned;
    const routes = workspaces(env).filter(({ origin, invites }) => origins.includes(origin) && invites);
    if (!routes.length) return;
    const store = pendingStore(env);
    const notes: PendingUnlink[] = await store.pendingUnlinks(routes.map(({ origin }) => origin));
    const away = new Set<string>();
    for (const note of notes) {
      const workspace = routes.find(({ origin }) => origin === note.origin);
      if (!workspace || away.has(note.origin)) continue;
      if (await unlinkAt(workspace, note, homeOrigin, false, note.notedAt) === "done") await store.clearDeliveredUnlink(note);
      else away.add(note.origin);
    }
  })().catch(() => undefined);
  background?.waitUntil(delivery);
}

async function review(request: Request, env: ConnectorEnv, url: URL, keep: boolean, background: Background): Promise<Response> {
  const home = workspaceLinkBinding(env);
  if (!home) return missing();
  const { origin, receipt, attempt } = await fieldsOf(request, 1024);
  if (typeof origin !== "string" || typeof receipt !== "string" || typeof attempt !== "string" ||
      !OPAQUE.test(receipt) || !OPAQUE.test(attempt)) return json({ error: "This request is incomplete." }, 400);
  const selected = configured(env, origin);
  const identity = identityOf(request, url);
  const bound = await home.workspaceLinkAttempt(identity, selected?.origin ?? origin, selected?.id ?? "", attempt);
  if (!bound) return json({ error: SIGN_IN }, 401);
  if (!selected?.invites) return json({ error: "This workspace is unavailable." }, 404);
  const { invites, id, name, origin: workspaceOrigin } = selected;
  const answer = keep
    ? await invites.linkAccount(receipt, bound.attemptHash, bound.accountHash, url.origin, workspaceOrigin)
    : await invites.reviewAccountLink(receipt, bound.attemptHash, url.origin, workspaceOrigin);
  if (!answer) return json({ error: UNAVAILABLE }, 503);
  if ("refused" in answer) return json({ error: REFUSED[answer.refused] ?? REFUSED.gone, reason: answer.refused === "used" ? "used" : "gone" }, 409);
  const { member } = answer;
  if (!shown(member?.holder) || !shown(member.name) || !shown(name)) return json({ error: UNAVAILABLE }, 503);
  const seat = { origin: workspaceOrigin, holder: member.holder, accountHash: bound.accountHash };
  if (keep) {
    const link = { workspace: id, title: name, origin: workspaceOrigin, holder: member.holder, name: member.name };
    if (!await home.keepWorkspaceLink(identity, link)) {
      if (answer.created === true) await unlinkAt(selected, seat, url.origin, true);
      else await pendingStore(env).delayPendingUnlink(seat, Math.max(Date.now(), Number.isSafeInteger(answer.linkedAt) ? answer.linkedAt! : 0));
      return json({ error: SIGN_IN }, 401);
    }
    await pendingStore(env).forgetPendingUnlink(seat);
  }
  const onTheAccount = keep || !!(await home.workspaceLinks(identity))?.some((one) => one.origin === workspaceOrigin && one.holder === member.holder);
  deliverPendingUnlinksLater(background, env, url.origin, [workspaceOrigin]);
  return json({ workspace: id, name, href: workspaceOrigin + "/", holder: member.holder, as: member.name, linked: answer.linked === true && onTheAccount });
}

async function list(request: Request, env: ConnectorEnv, url: URL, background: Background): Promise<Response> {
  const links = await workspaceLinkBinding(env)?.workspaceLinks(identityOf(request, url));
  if (!links) return json({ error: SIGN_IN }, 401);
  const routes = workspaces(env);
  const listed = await Promise.all(links.map(async ({ workspace, title, origin, holder, name, accountHash }) => {
    const selected = routes.find((route) => route.origin === origin);
    const row = { workspace, name: selected?.name ?? title, href: selected ? origin + "/" : null, holder };
    if (!selected?.invites) return { ...row, as: name, status: "unavailable" };
    try {
      const answer = await answeredInTime(() => selected.invites!.accountLink(holder, accountHash, url.origin));
      if (!answer || answer === "late") return { ...row, as: name, status: "unavailable" };
      if (answer.member && shown(answer.member.name)) return { ...row, as: answer.member.name, status: "member" };
      return { ...row, as: name, status: answer.unlinked === true ? "unlinked" : "left" };
    } catch {
      return { ...row, as: name, status: "unavailable" };
    }
  }));
  const identity = identityOf(request, url);
  deliverPendingUnlinksLater(background, env, url.origin, async () => {
    const listedOrigins = links.map(({ origin }) => origin);
    const owed: PendingUnlink[] = await pendingStore(env).pendingUnlinks(routes.map(({ origin }) => origin));
    if (!owed.length) return listedOrigins;
    const mine = await workspaceLinkBinding(env)?.workspaceAccountHashes(identity, [...new Set(owed.map(({ origin }) => origin))]);
    return [...listedOrigins, ...owed.filter(({ origin, accountHash }) => mine?.[origin] === accountHash).map(({ origin }) => origin)];
  });
  return json({ workspaces: listed });
}

async function remove(request: Request, env: ConnectorEnv, url: URL, background: Background): Promise<Response> {
  const home = workspaceLinkBinding(env);
  if (!home) return missing();
  const { workspace, holder, anyway } = await fieldsOf(request, 1024);
  if (typeof workspace !== "string" || typeof holder !== "string" || (anyway !== undefined && anyway !== true)) {
    return json({ error: "This request is incomplete." }, 400);
  }
  const identity = identityOf(request, url);
  const links = await home.workspaceLinks(identity);
  if (!links) return json({ error: SIGN_IN }, 401);
  const link = links.find((one) => one.workspace === workspace && one.holder === holder);
  if (!link) return missing();
  const selected = configured(env, link.origin);
  const told = selected?.invites ? await unlinkAt(selected, link, url.origin) : "not-configured";
  if (told === "unreached" && anyway !== true) return json({ error: UNREACHED, reason: "unreached" }, 503);
  const seat = { origin: link.origin, holder: link.holder, accountHash: link.accountHash };
  const note = { ...seat, notedAt: Date.now() };
  if (told !== "done") await pendingStore(env).keepPendingUnlink(note);
  if (!await home.removeWorkspaceLink(identity, link.origin, link.holder)) {
    if (told !== "done") await pendingStore(env).clearDeliveredUnlink(note);
    return missing();
  }
  deliverPendingUnlinksLater(background, env, url.origin, [link.origin]);
  return json({ removed: true, ...(told === "unreached" ? { pending: true } : told === "done" ? {} : { reason: "gone" }) });
}

export async function accountWorkspaces(request: Request, env: ConnectorEnv, url: URL, background?: Background): Promise<Response> {
  const action = url.pathname.slice(WORKSPACE_LINKS.length);
  if (url.search || request.headers.has("upgrade")) return missing();
  try {
    if (request.method === "GET" && action === "") return await list(request, env, url, background);
    if (request.method !== "POST" || !["/review", "/add", "/remove"].includes(action)) return missing();
    if (request.headers.get("origin") !== url.origin || ![null, "same-origin"].includes(request.headers.get("sec-fetch-site"))) {
      return json({ error: "Open The Prancing Pony to continue." }, 403);
    }
    return action === "/remove" ? await remove(request, env, url, background) : await review(request, env, url, action === "/add", background);
  } catch (error) {
    if (error instanceof Refused) return json({ error: error.message }, error.status);
    return json({ error: UNAVAILABLE }, 503);
  }
}
