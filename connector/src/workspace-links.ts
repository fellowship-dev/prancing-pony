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

async function unlinkAt(workspace: Workspace, { holder, accountHash }: PendingUnlink, homeOrigin: string, keepHandoff = false): Promise<"done" | "not-serving" | "unreached"> {
  try {
    return await workspace.invites!.unlinkAccount(holder, accountHash, homeOrigin, keepHandoff) ? "done" : "not-serving";
  } catch {
    return "unreached";
  }
}

async function deliverPendingUnlinks(env: ConnectorEnv, homeOrigin: string, only?: string): Promise<void> {
  try {
    const routes = workspaces(env);
    const store = pendingStore(env);
    const waiting: PendingUnlink[] = await store.pendingUnlinks(routes.map(({ origin }) => origin));
    const away = new Set<string>();
    for (const one of waiting) {
      const workspace = routes.find(({ origin }) => origin === one.origin);
      if ((only && one.origin !== only) || away.has(one.origin) || !workspace?.invites) continue;
      if (await unlinkAt(workspace, one, homeOrigin) === "done") await store.clearPendingUnlink(one);
      else away.add(one.origin);
    }
  } catch {
    return;
  }
}

async function review(request: Request, env: ConnectorEnv, url: URL, keep: boolean): Promise<Response> {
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
  await deliverPendingUnlinks(env, url.origin, workspaceOrigin);
  const answer = keep
    ? await invites.linkAccount(receipt, bound.attemptHash, bound.accountHash, url.origin, workspaceOrigin)
    : await invites.reviewAccountLink(receipt, bound.attemptHash, bound.accountHash, url.origin, workspaceOrigin);
  if (!answer) return json({ error: UNAVAILABLE }, 503);
  if ("refused" in answer) return json({ error: REFUSED[answer.refused] ?? REFUSED.gone, reason: answer.refused === "used" ? "used" : "gone" }, 409);
  const { member } = answer;
  if (!shown(member?.holder) || !shown(member.name) || !shown(name)) return json({ error: UNAVAILABLE }, 503);
  const atTheWorkspace = { origin: workspaceOrigin, holder: member.holder, accountHash: bound.accountHash };
  if (keep) {
    const link = { workspace: id, title: name, origin: workspaceOrigin, holder: member.holder, name: member.name };
    if (!await home.keepWorkspaceLink(identity, link)) {
      if (answer.created === true) await unlinkAt(selected, atTheWorkspace, url.origin, true);
      return json({ error: SIGN_IN }, 401);
    }
  }
  const onTheAccount = keep || !!(await home.workspaceLinks(identity))?.some((one) => one.origin === workspaceOrigin && one.holder === member.holder);
  if (answer.linked === true && !onTheAccount) await unlinkAt(selected, atTheWorkspace, url.origin, true);
  return json({ workspace: id, name, href: workspaceOrigin + "/", holder: member.holder, as: member.name, linked: answer.linked === true && onTheAccount });
}

async function list(request: Request, env: ConnectorEnv, url: URL): Promise<Response> {
  const links = await workspaceLinkBinding(env)?.workspaceLinks(identityOf(request, url));
  if (!links) return json({ error: SIGN_IN }, 401);
  const routes = workspaces(env);
  await deliverPendingUnlinks(env, url.origin);
  return json({ workspaces: await Promise.all(links.map(async ({ workspace, title, origin, holder, name, accountHash }) => {
    const selected = routes.find((route) => route.origin === origin);
    const row = { workspace, name: selected?.name ?? title, href: selected ? origin + "/" : null, holder };
    if (!selected?.invites) return { ...row, as: name, status: "unavailable" };
    try {
      const answer = await selected.invites.accountLink(holder, accountHash, url.origin);
      if (!answer) return { ...row, as: name, status: "unavailable" };
      return answer.member && shown(answer.member.name) ? { ...row, as: answer.member.name, status: "member" } : { ...row, as: name, status: "left" };
    } catch {
      return { ...row, as: name, status: "unavailable" };
    }
  })) });
}

async function remove(request: Request, env: ConnectorEnv, url: URL): Promise<Response> {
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
  if (selected?.invites) await deliverPendingUnlinks(env, url.origin, link.origin);
  const told = selected?.invites ? await unlinkAt(selected, link, url.origin) : "not-configured";
  if (told === "unreached" && anyway !== true) return json({ error: UNREACHED, reason: "unreached" }, 503);
  if (!await home.removeWorkspaceLink(identity, link.origin, link.holder)) return missing();
  if (told === "unreached" || told === "not-serving") {
    await pendingStore(env).keepPendingUnlink({ origin: link.origin, holder: link.holder, accountHash: link.accountHash });
  }
  return json({ removed: true, ...(told === "unreached" ? { pending: true } : told === "done" ? {} : { reason: "gone" }) });
}

export async function accountWorkspaces(request: Request, env: ConnectorEnv, url: URL): Promise<Response> {
  const action = url.pathname.slice(WORKSPACE_LINKS.length);
  if (url.search || request.headers.has("upgrade")) return missing();
  try {
    if (request.method === "GET" && action === "") return await list(request, env, url);
    if (request.method !== "POST" || !["/review", "/add", "/remove"].includes(action)) return missing();
    if (request.headers.get("origin") !== url.origin || ![null, "same-origin"].includes(request.headers.get("sec-fetch-site"))) {
      return json({ error: "Open The Prancing Pony to continue." }, 403);
    }
    return action === "/remove" ? await remove(request, env, url) : await review(request, env, url, action === "/add");
  } catch (error) {
    if (error instanceof Refused) return json({ error: error.message }, error.status);
    return json({ error: UNAVAILABLE }, 503);
  }
}
