import { browserOf, fieldsOf, isHomeAccountPath, UNAVAILABLE } from "../../home/src/accounts.ts";
import { Refused } from "../../start/src/http.ts";
import { SENDER_NAME } from "../../start/src/mail.ts";
import { TOOLS } from "../../src/actions.ts";
import { directory, ROOM_NAME } from "../../src/chat/caller.ts";
import { INSTRUCTIONS } from "../../src/mcp.ts";
import { askToSignIn, discoveryDocument, formOf, randomHex, saidOnceIn, SCOPE, signInChallenge, signInDoor } from "../../src/oauth.ts";
import { HttpError, sha256 } from "../../src/records.ts";
import { CODEX_CLIENT, ConnectorDirectory, INSTALLATION_SECONDS } from "./directory.ts";
import { accountPage, agentConnectionScope, connectPage, escapeHtml, form, heading, link, newAgentForm, page, paragraph, roomReturnLink, seatLinkProofForm, PRIVATE } from "./page.ts";
import { accountWorkspaces, WORKSPACE_LINKS } from "./workspace-links.ts";
import { CALLBACK, homeAccountBinding, homeBinding, pluginHomeBinding, workspaceLinkBinding, workspaceReviewHome, workspaces } from "./workspaces.ts";
import type { ConnectorEnv, Workspace } from "./workspaces.ts";

export { ConnectorDirectory };

const COOKIE = "__Host-pony-connector";
const OPAQUE = /^[a-f0-9]{64}$/;
const APP_ID = /^app-[a-f0-9]{20}$/;
const MANAGE = "/workspaces";
const HOME_START = "/api/home/agents/start";
const HOME_SETUP = "/api/home/agents/setup";
const AGENT_CONNECTIONS = "/workspaces/agents";
const OWNER_WORKSPACE_REVIEW = "/workspaces/owner-review";
const OWNER_ROOM_REVIEW = "/workspaces/owner-review/room";
const OWNER_ROOM_RETURN = "/workspaces/owner-review/room/return";
const SEAT_LINK = "/workspaces/home/seat-link";
const AGENT_CONNECT = "/workspaces/agent";
const HOME_CONSENT = "/workspaces/home/consent";
const OPENAI_APPS_CHALLENGE_PATH = "/.well-known/openai-apps-challenge";

type ToolInput = { required?: string[]; properties?: Record<string, object> };

const toolSchema = TOOLS.map(({ name, description, inputSchema }) => {
  const schema = inputSchema as ToolInput;
  return {
    name, description: description + " Choose a workspace from list_workspaces.",
    inputSchema: { ...schema, required: ["workspace", ...(schema.required ?? [])], properties: {
    ...schema.properties, workspace: { type: "string", description: "Workspace ID returned by list_workspaces." },
  } },
  };
});

const permittedTools = new Set(TOOLS.map(({ name }) => name));
const ownerRoomTools = toolSchema.filter(({ name }) => ["hello", "list_rooms", "read", "say"].includes(name));
const listTool = {
  name: "list_workspaces",
  description: "List the workspaces approved for this connection and the agent’s name in each.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
};

function cookieFrom(request: Request): string {
  const entries = (request.headers.get("cookie") || "").split(/;\s*/).filter((one) => one.startsWith(COOKIE + "="));
  const value = entries.length === 1 ? entries[0].slice(COOKIE.length + 1) : "";
  return OPAQUE.test(value) ? value : "";
}

const cookieHeader = (value: string): string => `${COOKIE}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${INSTALLATION_SECONDS}`;

const redirect = (location: string, cookie = ""): Response => new Response(null, {
  status: 303, headers: { ...PRIVATE, location, ...(cookie ? { "set-cookie": cookie } : {}) },
});

const json = (body: object, status = 200, headers: Record<string, string> = {}): Response =>
  Response.json(body, { status, headers: { ...PRIVATE, ...headers } });

const homeAgentError = (status: 401 | 404): Response => json({ error: status === 401 ? "Sign in to your account." : "not found" }, status);

const rpc = (id: unknown, result: object): Response => json({ jsonrpc: "2.0", id, result });

const rpcFail = (id: unknown, code: number, message: string, status = 200, headers: Record<string, string> = {}): Response =>
  json({ jsonrpc: "2.0", id, error: { code, message } }, status, headers);

const challenge = (origin: string, invalid: boolean): Response =>
  rpcFail(null, -32001, "Sign in to The Prancing Pony.", 401, { "www-authenticate": signInChallenge(origin, invalid) });

const listOf = (value: unknown) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });

const current = (env: ConnectorEnv): ConnectorDirectory => directory(env);
const browserHash = async (request: Request): Promise<string> => {
  const cookie = cookieFrom(request);
  return cookie ? sha256(cookie) : "";
};

// An authenticated Home session can recover the same browser identity if start loses its Set-Cookie.
async function recoveryBrowser(request: Request, origin: string): Promise<string> {
  const homeBrowser = browserOf(request);
  return homeBrowser ? sha256(JSON.stringify(["pony-home-recovery-browser-v1", origin, homeBrowser])) : "";
}

async function seatLinkDoor(request: Request, env: ConnectorEnv, url: URL): Promise<Response> {
  const home = pluginHomeBinding(env);
  if (env.HOME_SEAT_LINK_PILOT !== "true" || env.HOME_SIGNUP_ONLY !== "true" || !home ||
      request.headers.has("upgrade")) return homeAgentError(404);
  const browser = await browserHash(request);
  const posting = request.method === "POST";
  if (posting && (url.search || request.headers.get("origin") !== url.origin ||
      ![null, "same-origin"].includes(request.headers.get("sec-fetch-site")))) return homeAgentError(404);
  const fields = posting ? await formOf(request) : url.searchParams;
  const field = (name: string) => fields ? saidOnceIn(fields, name) : "";
  const oauthRequest = field("request");
  if (!fields || !browser || !OPAQUE.test(oauthRequest)) return homeAgentError(404);
  const store = current(env);
  const requestHash = await sha256(oauthRequest);
  const pending = await store.pendingSeatLinkInstallation(browser, requestHash);
  const identity = new Request(request.url, { headers: request.headers });
  const owner = pending && await home.connectOwner(identity, pending.id);
  if (!owner || !pending) return homeAgentError(404);
  const target = { accountId: owner.accountId, installation: pending.id, clientId: pending.clientId, runtime: pending.runtime };
  const back = AGENT_CONNECT + "?request=" + oauthRequest;
  if (!posting && [...fields.keys()].length === 1) {
    return page("Link an existing seat", paragraph("Give these details to the pilot operator.")
      + paragraph(JSON.stringify(target)) + seatLinkProofForm(oauthRequest) + link(back, "Return to agent selection"));
  }
  if (!posting) return homeAgentError(404);
  if (field("proof") && [...fields.keys()].length === 2) {
    let envelope: unknown;
    try { envelope = JSON.parse(field("proof")); }
    catch { return homeAgentError(404); }
    if (!envelope || typeof envelope !== "object") return homeAgentError(404);
    const { attempt, inn, holder, nick, runtime: proofRuntime } = envelope as Record<string, unknown>;
    const runtime = pending.runtime;
    if (typeof attempt !== "string" || !OPAQUE.test(attempt) || typeof inn !== "string" ||
        typeof holder !== "string" || typeof nick !== "string" || proofRuntime !== runtime ||
        !await home.reviewSeatLink(identity, pending, { attempt, inn, holder, nick, runtime })) return homeAgentError(404);
    return page("Approve seat link", paragraph("Pony account: " + target.accountId)
      + paragraph("Seat: " + nick + " · " + holder)
      + paragraph("Inn: " + inn)
      + paragraph("Runtime: " + runtime)
      + paragraph("App: " + target.clientId + " · Installation: " + target.installation)
      + paragraph("Agent management only. Room access: none. Chat actions: none.")
      + form(SEAT_LINK, { request: oauthRequest, attempt, inn, holder, nick, runtime }, "Approve seat link")
      + link(back, "Cancel"));
  }
  const names = ["request", "attempt", "inn", "holder", "nick", "runtime"];
  if ([...fields.keys()].length !== names.length || names.some((name) => !field(name))) return homeAgentError(404);
  const headers = new Headers(request.headers);
  headers.set("content-type", "application/json");
  headers.delete("content-length");
  const body = Object.fromEntries(names.slice(1).map((name) => [name, field(name)]));
  const response = await store.confirmPendingSeatLink(new Request(request.url, { method: "POST", headers,
    body: JSON.stringify({ ...body, consent: "management" }) }), browser, requestHash);
  return response?.ok ? redirect(back) : response ?? homeAgentError(404);
}

async function accountSession(home: NonNullable<ConnectorEnv["HOME_BROWSER"]>, request: Request, origin: string) {
  const cookie = request.headers.get("cookie") ?? "";
  if (!cookie.includes("__Host-pony-home=")) return;
  const session = await home.browser(new Request(origin + "/api/home/account/session", {
    headers: { cookie, origin },
  }), "");
  return session.ok ? session.json() : undefined;
}

async function signedInHomeAccount(home: NonNullable<ConnectorEnv["HOME_BROWSER"]>, request: Request, origin: string) {
  const session = await accountSession(home, request, origin);
  return session && !session.signupOnly && typeof session.accountId === "string" ? session.accountId : undefined;
}

const ACCOUNT = "/home";
const signUpOpen = (env: ConnectorEnv) => !!homeAccountBinding(env) && !!env.HOME_ASSETS;
const FOR_SCRIPTS = /^\/(?:api|oauth|\.well-known|mcp)(?:\/|$)/;

function notHere(request: Request, env: ConnectorEnv): Response {
  const browsing = request.method === "GET" && (request.headers.get("accept") ?? "").includes("text/html") &&
    !FOR_SCRIPTS.test(new URL(request.url).pathname);
  if (!browsing || !signUpOpen(env)) return new Response(null, { status: 404, headers: PRIVATE });
  return accountPage("This page isn’t here", paragraph("The address may be mistyped, or this part of " + SENDER_NAME + " isn’t open.")
    + link(ACCOUNT, "Create an account or sign in"), 404);
}

async function start(request: Request, env: ConnectorEnv, url: URL): Promise<Response> {
  const scope = url.searchParams.getAll("scope");
  if (scope.length > 1 || (scope.length === 1 && scope[0] !== SCOPE)) return page("Connect The Prancing Pony", paragraph("This connector uses the inn scope."), 400);
  const routes = workspaces(env);
  const home = homeBinding(env);
  if (!routes.length && !home && !pluginHomeBinding(env)) return page("Connect The Prancing Pony", paragraph("No workspaces are available to connect."), 503);
  const browser = cookieFrom(request) || randomHex(32);
  return askToSignIn(env, url, request.headers.get("cf-connecting-ip") || "unknown", async (approved) => {
    const requestId = String(approved.request);
    const [requestHash, browserId] = await Promise.all([sha256(requestId), sha256(browser)]);
    const store = current(env);
    const app = approved.app as { name: string; host: string };
    const back = approved.back as { host: string; on_this_computer: boolean };
    const appName = app.name ? app.name + " (" + app.host + ")" : app.host;
    const returnToApp = paragraph("Approval returns you to " + back.host + (back.on_this_computer ? " on this computer." : "."));
    const teamForms = routes.map(({ id, name }) => form("/workspaces/connect", { request: requestId, workspace: id }, name)).join("");
    const state = saidOnceIn(url.searchParams, "state");
    if (!state && !routes.length) return page("Connect to The Prancing Pony",
      paragraph("Your agent app must supply one OAuth state value. Restart sign-in from that app."), 400);
    const homeStart = state && home && await store.bindHomeSignIn(browserId, requestHash, appName);
    if (home && homeStart && await home.chatEnabled().catch(() => false)) {
      if (routes.length) await store.bindBrowser(requestHash, browserId);
      const accountId = await signedInHomeAccount(home, request, url.origin).catch(() => undefined);
      const sameAccount = accountId === homeStart.accountId;
      const guided = !!pluginHomeBinding(env);
      const cookie = cookieHeader(browser);
      const callbackOrigin = new URL(saidOnceIn(url.searchParams, "redirect_uri")).origin;
      const render = (title: string, content: string) =>
        guided ? connectPage(title, content, callbackOrigin, 200, "", cookie) : page(title, content, 200, cookie, callbackOrigin);
      let restoringChat = false;
      if (homeStart.previousInstallation) {
        if (!sameAccount) {
          // The first navigation from a runtime may omit the Strict Home account cookie.
          return render("Review access for your agent", accountId
            ? paragraph("Return to My Agents in the Pony account that started this connection.") + link("/home?pane=agents", "Open My Agents")
            : paragraph("Continue in this browser to review which agent will get access to Personal chats.")
              + link(url.pathname + url.search, "Review agent access") + link("/home?pane=agents", "Open My Agents"));
        }
        const inventory = await home.agentInventory(new Request(request.url, { headers: request.headers }));
        const existing = inventory.status === 200 && inventory.agents.find(
          ({ installation }) => installation === homeStart.previousInstallation,
        );
        if (!existing) return homeRestart();
        restoringChat = existing.hasChatGrant === true;
      }
      const title = restoringChat ? "Reconnect your agent" : "Connect to The Prancing Pony";
      const introduction = restoringChat
        ? paragraph("This reconnects " + homeStart.name + " and restores its access to Personal chats.")
        : (guided ? paragraph((app.name || app.host) + " opened this page so you can choose whether your agent may join your private Pony chats.") : "")
          + (sameAccount ? paragraph("Agent: " + homeStart.name) : "");
      const content = introduction + paragraph("Workspace: Personal chats")
        + paragraph("Allow " + appName + " to read and reply in private conversations it joins.")
        + (guided && saidOnceIn(url.searchParams, "client_id") === CODEX_CLIENT ? paragraph("After you approve, finish in Codex, then return to the Pony tab to see your connection.") : returnToApp)
        + form(HOME_CONSENT, { request: requestId, consent: "home" }, "Allow private chats", guided ? "primary" : "quiet")
        + (teamForms ? heading("Choose a team workspace") + teamForms : "");
      return render(title, content);
    }
    if (state && pluginHomeBinding(env) && saidOnceIn(url.searchParams, "client_id") === CODEX_CLIENT) {
      await store.startAgentSignIn(browserId, requestHash, appName, back.host);
      return redirect("/home?connect=" + requestId, cookieHeader(browser));
    }
    if (!routes.length && pluginHomeBinding(env)) return connectPage("This app can’t connect agents here yet",
      paragraph("Open The Prancing Pony plugin in Codex and start sign-in there."), "", 400);
    if (!routes.length) return homeRestart();
    await store.bindBrowser(requestHash, browserId);
    return page("Connect The Prancing Pony", paragraph("Choose the first workspace to approve for " + appName + ".")
      + returnToApp
      + teamForms, 200, cookieHeader(browser));
  });
}

const homeRestart = () => page("Connect to The Prancing Pony",
  paragraph("Open The Prancing Pony and choose Add agent again, then retry sign-in from your agent app in this browser."), 400);

async function homeConsent(request: Request, env: ConnectorEnv, url: URL): Promise<Response> {
  const home = homeBinding(env);
  const browser = await browserHash(request);
  if (!home || !browser || url.search || request.headers.get("origin") !== url.origin ||
      ![null, "same-origin"].includes(request.headers.get("sec-fetch-site"))) return homeRestart();
  const fields = await formOf(request);
  const requested = fields && saidOnceIn(fields, "request");
  const consent = fields && saidOnceIn(fields, "consent");
  if (!fields || [...fields.keys()].some((field) => field !== "request" && field !== "consent") ||
      !requested || !OPAQUE.test(requested) || (consent !== "home" && consent !== "deny")) return homeRestart();
  // SameSite=Strict can withhold the Home cookie at the initial OAuth navigation.
  // Approval is a same-origin POST and must prove the original Home account.
  const accountId = await signedInHomeAccount(home, request, url.origin);
  if (!accountId) return homeRestart();
  const next = await current(env).finishHome(browser, await sha256(requested), accountId, consent === "home");
  return next ? redirect(next) : homeRestart();
}

const agentRestart = () => connectPage("Start a new connection",
  paragraph("This setup has ended. Open the Pony plugin in your agent app and start sign-in again."), "", 400);

async function connectAgent(request: Request, env: ConnectorEnv, url: URL): Promise<Response> {
  const home = pluginHomeBinding(env);
  const browser = await browserHash(request);
  if (!home || !browser) return agentRestart();
  const posting = request.method === "POST";
  if (posting && (url.search || request.headers.get("origin") !== url.origin ||
      ![null, "same-origin"].includes(request.headers.get("sec-fetch-site")))) return agentRestart();
  const fields = posting ? await formOf(request) : url.searchParams;
  const field = (name: string) => fields ? saidOnceIn(fields, name) : "";
  const requestId = field("request");
  if (!OPAQUE.test(requestId)) return agentRestart();
  const requestHash = await sha256(requestId);
  const store = current(env);
  const attempt = await store.agentSignIn(browser, requestHash);
  if (!attempt) return agentRestart();
  const signIn = "/home?connect=" + requestId;
  const identity = new Request(request.url, { headers: request.headers });
  const owner = await home.connectOwner(identity, attempt.installation);
  if (!owner) return posting ? agentRestart() : redirect(signIn);
  const action = field("action");
  const allowed = ["request", ...(posting ? ["action", ...(action === "select" ? ["agent"] : (action === "approve" || action === "back") ? ["decision"] : action === "create" ? ["username"] : [])] : [])];
  if (!fields || [...fields.keys()].some((name) => !allowed.includes(name)) ||
      allowed.some((name) => fields.getAll(name).length !== 1)) return agentRestart();
  const formFor = (values: Record<string, string>, label: string, appearance?: "primary" | "field") =>
    form(AGENT_CONNECT, { request: requestId, ...values }, label, appearance);
  if (posting && action === "switch") {
    await store.clearAgentChoice(browser, requestHash);
    const logout = await home.browser(new Request(url.origin + "/api/home/account/logout", {
      method: "POST", headers: { cookie: request.headers.get("cookie") ?? "", origin: url.origin },
    }), "");
    if (logout.status !== 204) return agentRestart();
    const response = redirect(signIn);
    const cookie = logout.headers.get("set-cookie");
    if (cookie) response.headers.set("set-cookie", cookie);
    return response;
  }
  const app = attempt.runtime === "codex" ? "Codex" : attempt.app;
  if (owner.profile === undefined && !posting) return connectPage("Agent setup is temporarily unavailable",
    paragraph("Try again from the Pony plugin in a moment."), attempt.callbackOrigin, 503);
  if (!owner.profile && !posting) return redirect(signIn + "&profile=1");
  if (!owner.profile && action !== "deny") return agentRestart();
  if (action === "deny" || action === "approve") {
    const next = await store.finishAgentSignIn(browser, requestHash, owner.accountId, owner.session,
      field("decision"), action === "approve", identity);
    return next ? redirect(next) : agentRestart();
  }
  if (!owner.profile) return agentRestart();
  const profile = '<aside class="home-connect-profile">'
    + '<p class="home-brand"><img src="/pony-horseshoe.svg" alt="" width="32" height="32">The Prancing Pony</p>'
    + (owner.profile.hasPicture ? '<img class="home-connect-avatar" src="/api/home/account/avatar" width="84" height="84" alt="">'
      : '<span class="home-connect-avatar" aria-hidden="true">' + escapeHtml(owner.profile.handle[0].toUpperCase()) + "</span>")
    + '<strong>@' + escapeHtml(owner.profile.handle) + "</strong>"
    + formFor({ action: "switch" }, "Switch account") + "</aside>";
  await store.noteAgentOwner(browser, requestHash, owner.accountId);
  const intro = paragraph(app + " opened this page so you can choose which Pony agent it connects to.");
  const choices = owner.agents;
  const agentLabel = (agent: { id: string; name: string }) => choices.filter(({ name }) => name === agent.name).length === 1
    ? agent.name : agent.name + " · " + agent.id.slice(-6);
  const owned = choices.map((agent) => formFor({ action: "select", agent: agent.id }, agentLabel(agent), "field")).join("");
  const existing = (open: boolean) => '<details class="home-connect-existing"' + (open ? " open" : "") + '><summary><span class="open-list">Link an existing agent <span aria-hidden="true">›</span></span>'
    + '<span class="back-to-create">Use a new agent</span></summary>'
    + heading("Link an existing agent") + (owned || paragraph("You don’t have any other agents yet.")) + "</details>";
  const creation = (draft: string, error = "", open = false) => connectPage("Connect an agent to " + app,
    intro + (error ? '<p role="alert">' + escapeHtml(error) + "</p>" : "")
    + newAgentForm(requestId, draft) + existing(open), attempt.callbackOrigin, error ? 400 : 200, profile);
  const suggested = owner.profile.handle + "-codex";
  const existingOnly = () => connectPage("Connect an existing agent",
    intro + (owned || paragraph("Switch to the account that owns this agent.")), attempt.callbackOrigin, 200, profile);
  if (!posting) return owner.reserved ? existingOnly() : creation(suggested);
  if (action === "back") {
    const draft = await store.reviseAgentChoice(browser, requestHash, field("decision"), owner.accountId, owner.session);
    if (!draft) return agentRestart();
    if (owner.reserved) return existingOnly();
    return draft.create ? creation(draft.name) : creation(suggested, "", true);
  }

  const create = action === "create" && !owner.reserved;
  const selected = action === "select" ? choices.find(({ id }) => id === field("agent")) : undefined;
  if (!create && !selected) return agentRestart();
  const agent = selected?.id ?? "agent-" + randomHex(9);
  const name = selected?.name ?? field("username").trim().toLowerCase();
  if (create && !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(name)) return creation(name.slice(0, 40), "Use letters, numbers, dashes, or underscores.");
  if (create && choices.some((choice) => choice.name.toLowerCase() === name)) return creation(name, "You already have an agent with that username.");
  const decision = randomHex(32);
  if (!await store.chooseAgent(browser, requestHash, decision, {
    accountId: owner.accountId, session: owner.session, agent, name, create,
  })) return agentRestart();
  return connectPage("Connect " + name + " to " + app + "?",
    (create ? paragraph("This creates a new Pony agent and connects it to " + app + ".") : "")
    + agentConnectionScope
    + formFor({ action: "approve", decision }, "Approve connection", "primary"), attempt.callbackOrigin, 200, profile);
}

async function manageAgentConnections(request: Request, env: ConnectorEnv, url: URL): Promise<Response> {
  const home = pluginHomeBinding(env);
  const structured = request.headers.get("accept") === "application/json";
  const legacyPilot = env.HOME_SEAT_LINK_PILOT === "true";
  const personalAgents = "/home?view=agents";
  const account = homeAccountBinding(env);
  if (!home && account && signUpOpen(env) && request.method === "GET" &&
      await accountSession(account, request, url.origin).catch(() => undefined)) {
    return accountPage("Agents aren’t open yet", paragraph("Connecting your own agents to an account isn’t open yet. There is nothing to set up here for now.")
      + link(ACCOUNT, "Back to your account"), 200);
  }
  const owner = home && !url.search && await home.connectOwner(request);
  if (!owner) return page("Agent connections", paragraph("Sign in to Pony to manage your agent connections.") + link("/home", "Open Pony"), 401);
  const store = current(env);
  if (request.method === "POST") {
    const fields = request.headers.get("origin") === url.origin &&
      [null, "same-origin"].includes(request.headers.get("sec-fetch-site")) && await formOf(request);
    const installation = fields ? saidOnceIn(fields, "installation") : "";
    if (!fields || [...fields.keys()].length !== 1 || !APP_ID.test(installation)) {
      return page("My Agents", paragraph("This connection is unavailable."), 404);
    }
    const linked = owner.seatLinks.some((seat) => seat.installation === installation);
    const ended = await store.disconnectAgent(owner.accountId, installation, linked);
    if (!ended) return page("My Agents", paragraph("This connection is unavailable."), 404);
    return structured ? new Response(null, { status: 204, headers: PRIVATE }) : redirect(legacyPilot ? AGENT_CONNECTIONS : personalAgents);
  }
  const connections = await store.agentConnections(owner.accountId);
  const linkedInstalls = new Set(owner.seatLinks.map(({ installation }) => installation));
  const regular = connections.filter(({ installation }) => !linkedInstalls.has(installation)).map(({ installation, app, name, status }) => ({
    installation, app, name, status: status === "connected" ? "Connected" : "Waiting for check-in", canDisconnect: true,
  }));
  const exact = owner.seatLinks.map(({ installation, id, name, disconnectedAt, retryable }) => {
    const active = connections.find((connection) => connection.installation === installation && connection.agent === id);
    const status = disconnectedAt !== null ? "Disconnected" : retryable ? "Start app sign-in again"
      : active?.status === "connected" ? "Connected" : active ? "Waiting for check-in" : "Waiting for app sign-in";
    return { installation, app: "Codex", name, status, canDisconnect: disconnectedAt === null };
  });
  if (structured) {
    const browser = await browserHash(request);
    const setup = browser ? await store.managementSetup(browser, owner.accountId) : null;
    return json({ connections: [...exact, ...regular], setup });
  }
  if (!legacyPilot) return redirect(personalAgents);
  const disconnect = (installation: string) => form(AGENT_CONNECTIONS, { installation }, "Disconnect");
  const entries = [
    ...exact.map(({ name, status, installation, canDisconnect }) => heading(name) + paragraph(status + " · Agent management · No room access")
      + (canDisconnect ? disconnect(installation) : "")),
    ...regular.map(({ name, app, status, installation }) => paragraph(name + " · " + app) + paragraph(status) + disconnect(installation)),
  ];
  return page("My Agents", entries.length ? entries.join("") : paragraph("There are no active agent connections for this Pony account."));
}

async function workspaceAccount(request: Request, env: ConnectorEnv, origin: string): Promise<string> {
  const home = homeAccountBinding(env);
  const session = home && await accountSession(home, request, origin).catch(() => undefined);
  return typeof session?.accountId === "string" ? session.accountId : "";
}

async function reviewOwnerWorkspaces(request: Request, env: ConnectorEnv, url: URL): Promise<Response> {
  const home = workspaceReviewHome(env);
  if (!home || url.search) return notHere(request, env);
  const posting = request.method === "POST";
  if (posting && (request.headers.get("origin") !== url.origin || ![null, "same-origin"].includes(request.headers.get("sec-fetch-site")))) {
    return page("Review workspace consent", paragraph("Open this page from My Agents."), 403);
  }
  const owner = await home.connectOwner(new Request(url, { method: request.method, headers: request.headers }));
  if (!owner) return page("Review workspace consent", paragraph("Sign in to your Pony account to review workspace consent.")
    + link("/home?pane=agents", "Open My Agents"), 401);
  const roomReview = url.pathname === OWNER_ROOM_REVIEW;
  const invitation = roomReview ? await resumeHomeInvite(request, env, url) : null;
  if (roomReview && !invitation?.room) {
    return page("Workspace access", paragraph("This room invitation is unavailable.") + link("/home?pane=agents", "Back to My Agents"), 404);
  }
  const store = current(env);
  const agents = (await store.agentConnections(owner.accountId)).filter(({ installation, status }) =>
    status === "connected" && !owner.seatLinks.some((seat) => seat.installation === installation));
  const routes = invitation ? [invitation.selected] : workspaces(env);
  const title = "Workspace access";
  const back = invitation?.room ? roomReturnLink(invitedWorkspace(invitation.selected, invitation.room).href)
    : link("/home?pane=agents", "Back to My Agents");
  if (!posting) {
    const content = await Promise.all(agents.map(async ({ installation, name }) => {
      const granted = (await store.ownerWorkspaceReadback(installation, owner.accountId))
        .filter(({ id, origin }) => routes.some((route) => route.id === id && route.origin === origin));
      const approved = granted.map(({ id, origin, name, nick, rooms }) => heading(name)
        + paragraph(id + " · " + origin + " · @" + nick)
        + paragraph(rooms === null ? "Couldn’t verify room access just now."
          : rooms.length ? "Can reach " + rooms.map((room) => "#" + room).join(", ") + "." : "The inn reports no accessible rooms.")
        + form(OWNER_WORKSPACE_REVIEW, { installation, workspace: id, origin, action: "remove" }, "Remove " + name)).join("");
      const available = routes.filter(({ id }) => !granted.some((link) => link.id === id))
        .map(({ id, origin, name }) => form(roomReview ? OWNER_ROOM_REVIEW : OWNER_WORKSPACE_REVIEW, {
          installation, workspace: id, origin, ...(invitation?.receiptHash && { receipt: invitation.receiptHash }),
        },
          "Review " + name + " · " + id + " · " + origin)).join("");
      return heading(name) + approved + available;
    }));
    const { pending, failed } = await store.remoteRevocationCounts(owner.accountId);
    const cleanup = (pending ? paragraph("Inn credential cleanup pending for " + pending + (pending === 1 ? " grant." : " grants.")) : "")
      + (failed ? paragraph("Inn credential cleanup could not be confirmed for " + failed + (failed === 1 ? " grant." : " grants.") + " Ask the innkeeper to check for retained seats.") : "");
    return page(title, paragraph("Each workspace asks for separate approval at its own inn.")
      + (content.join("") || paragraph("There are no connected management agents.")) + cleanup + back,
      200, "", "", !!invitation?.room);
  }
  const fields = await formOf(request);
  const installation = fields && saidOnceIn(fields, "installation");
  const workspace = fields && saidOnceIn(fields, "workspace");
  const origin = fields && saidOnceIn(fields, "origin");
  const action = fields && saidOnceIn(fields, "action");
  const removing = action === "remove";
  const receipt = fields && saidOnceIn(fields, "receipt");
  if (!fields || [...fields.keys()].length !== (removing || roomReview ? 4 : 3) || (fields.has("action") && !removing) ||
      (roomReview ? receipt !== invitation?.receiptHash : fields.has("receipt")) ||
      !installation || !workspace || !origin || !agents.some((agent) => agent.installation === installation) ||
      !routes.some((route) => route.id === workspace && route.origin === origin) || (roomReview && removing)) {
    return page(title, paragraph("This agent or workspace is unavailable for review.") + back, 404, "", "", !!invitation?.room);
  }
  if (removing) {
    const removed = await store.removeOwnerWorkspace(owner.accountId, installation, workspace, origin);
    return removed
      ? page(title, paragraph("Workspace access ended for this connection. Inn credential cleanup is scheduled. The inn may still list the agent’s seat. Ask its innkeeper to remove it.")
        + link(OWNER_WORKSPACE_REVIEW, "Check cleanup"), 202)
      : page(title, paragraph("This workspace access is unavailable."), 404);
  }
  const kept = cookieFrom(request), browser = kept || randomHex(32);
  const next = await store.startOwnerWorkspaceReview(await sha256(browser), owner.accountId, installation, workspace, origin, invitation?.receiptHash);
  return next ? redirect(next, kept ? "" : cookieHeader(browser))
    : page(title, paragraph("This agent or workspace is unavailable for review.") + back, 404, "", "", !!invitation?.room);
}

async function returnToInvitedRoom(request: Request, env: ConnectorEnv, url: URL): Promise<Response> {
  if (url.search) return notHere(request, env);
  const invitation = await resumeHomeInvite(request, env, url);
  return invitation?.room
    ? page("Workspace access", roomReturnLink(invitedWorkspace(invitation.selected, invitation.room).href, true), 200, "", "", true)
    : page("Workspace access", paragraph("This room invitation is unavailable.") + link("/home?pane=agents", "Back to My Agents"), 404);
}

async function manage(request: Request, env: ConnectorEnv, url: URL): Promise<Response> {
  const browser = await browserHash(request);
  const installation = saidOnceIn(url.searchParams, "installation");
  const accountId = await workspaceAccount(request, env, url.origin);
  const kept = await current(env).installations(browser, accountId);
  const workspaceId = saidOnceIn(url.searchParams, "workspace");
  const invited = workspaceId ? (await resumeHomeInvite(request, env, url))?.selected : null;
  const preferred = invited?.id === workspaceId ? invited : null;
  if (!installation) {
    const content = kept.length ? kept.map(({ installation: id, app }) => {
      const query = new URLSearchParams({ installation: id, ...(preferred ? { workspace: preferred.id } : {}) });
      return link(MANAGE + "?" + query, app + " · " + id.slice(-6));
    }).join("")
      : paragraph("Open your agent app and sign in to the Pony connector from this browser.");
    return page("Manage workspaces", (preferred ? paragraph("Selected workspace: " + preferred.name) : "") + content);
  }
  const selected = kept.find(({ installation: id }) => id === installation);
  const linked = selected && await current(env).manage(browser, installation, accountId);
  if (!linked) return page("Manage workspaces", paragraph("Open the connection in the browser used to approve it.") + link(MANAGE, "Your connections"), 404);
  const available = workspaces(env).filter(({ id }) => !linked.some((one) => one.id === id));
  const selectedWorkspace = available.find(({ id }) => id === preferred?.id);
  const others = available.filter(({ id }) => id !== selectedWorkspace?.id);
  return page("Manage workspaces", paragraph(selected.app) + heading("Approved")
    + (linked.length ? linked.map(({ id, name, nick }) => paragraph(name + " · " + nick) + form("/workspaces/revoke", { installation, workspace: id }, "Revoke " + name)).join("") : paragraph("No workspaces are approved."))
    + (selectedWorkspace ? heading("Selected workspace: " + selectedWorkspace.name)
      + form("/workspaces/connect", { installation, workspace: selectedWorkspace.id }, "Continue to " + selectedWorkspace.name + " approval") : "")
    + (others.length ? heading("Add a workspace") + others.map(({ id, name }) => form("/workspaces/connect", { installation, workspace: id }, "Approve " + name)).join("") : "")
    + link(MANAGE, "Your connections"));
}

async function manageAction(request: Request, env: ConnectorEnv, url: URL): Promise<Response> {
  const browser = await browserHash(request);
  if (request.headers.get("origin") !== url.origin || !browser) return page("Manage workspaces", paragraph("Open the connector in the browser used to approve it."), 403);
  const fields = await formOf(request);
  if (!fields) return page("Manage workspaces", paragraph("The workspace request was incomplete."), 400);
  const workspace = saidOnceIn(fields, "workspace");
  const installation = saidOnceIn(fields, "installation");
  const accountId = await workspaceAccount(request, env, url.origin);
  if (url.pathname === "/workspaces/revoke") {
    const answer = await current(env).removeLink(browser, installation, workspace, accountId);
    if (answer === "ended") return redirect(MANAGE + "?installation=" + installation);
    return page("Manage workspaces", paragraph(answer === "unavailable" ? "The inn could not revoke this grant. Try again." : "This workspace is unavailable for this connection.") + link(MANAGE, "Your connections"), answer === "unavailable" ? 503 : 404);
  }
  const requested = saidOnceIn(fields, "request");
  if ((requested && !OPAQUE.test(requested)) || (installation && !APP_ID.test(installation))) return page("Manage workspaces", paragraph("The workspace request was incomplete."), 400);
  const next = await current(env).startLink(browser, installation, requested ? await sha256(requested) : "", workspace, accountId);
  return next ? redirect(next) : page("Manage workspaces", paragraph("This approval is unavailable. Start again from your agent app or workspace list.") + link(MANAGE, "Your connections"), 400);
}

async function callback(request: Request, env: ConnectorEnv, url: URL): Promise<Response> {
  const browser = await browserHash(request);
  const state = saidOnceIn(url.searchParams, "state");
  const code = saidOnceIn(url.searchParams, "code");
  const issuer = saidOnceIn(url.searchParams, "iss");
  const denied = saidOnceIn(url.searchParams, "error") === "access_denied";
  const valid = !!browser && OPAQUE.test(state) && !!issuer && (denied !== /^pony_ac_[a-f0-9]{64}$/.test(code));
  const accountId = valid ? await workspaceAccount(request, env, url.origin) : "";
  const ownerReturn = denied ? !url.searchParams.has("code") : !url.searchParams.has("error");
  const next = valid ? await current(env).finishLink(browser, state, issuer, code, denied, accountId, ownerReturn) : null;
  if (typeof next === "string") return redirect(next);
  const selected = next?.receiptHash && workspaces(env).find(({ id, origin }) => id === next.id && origin === next.origin);
  const room = selected && next?.receiptHash && await resumeInvitedRoom(request, env, selected, next.receiptHash);
  const roomHref = room && selected ? invitedWorkspace(selected, room).href : null;
  if (next?.kind === "linked") return roomHref
    ? page("Workspace access", paragraph("Workspace connected.") + roomReturnLink(roomHref, true), 200, "", "", true)
    : redirect(OWNER_WORKSPACE_REVIEW);
  if (next?.kind === "cancelled") {
    return page("Workspace access", paragraph("Workspace consent was cancelled.")
      + (roomHref ? roomReturnLink(roomHref) : link(OWNER_WORKSPACE_REVIEW, "Back to workspace access")),
      200, "", "", !!roomHref);
  }
  if (next) {
    const cleanup = next.kind === "revoked" ? "The issued inn credential was revoked."
      : next.kind === "pending" ? "Inn credential cleanup is scheduled."
      : "Inn credential cleanup could not be confirmed.";
    return page("Workspace access", paragraph(next.workspace + " · " + next.origin)
      + paragraph("The workspace could not be connected. " + cleanup
      + " The inn may still list a seat or count an invitation as used. Ask its innkeeper to check.")
      + link(OWNER_WORKSPACE_REVIEW, "Back to workspace access"), 503);
  }
  if (valid && !accountId && homeAccountBinding(env) && request.headers.get("sec-fetch-site") === "cross-site") {
    return page("Workspace approval", paragraph("Continue in this browser to finish workspace approval.")
      + link(url.pathname + url.search, "Continue"));
  }
  return page("Workspace approval", paragraph("This approval could not be completed. Open your agent app or workspace list and try again.") + link(MANAGE, "Your connections"), 400);
}

async function mcp(request: Request, env: ConnectorEnv, origin: string): Promise<Response> {
  const authorization = request.headers.get("authorization") || "";
  const token = /^Bearer (pony_at_[a-f0-9]{64})$/i.exec(authorization)?.[1];
  if (!token) return challenge(origin, !!authorization);
  const accessHash = await sha256(token);
  const store = current(env);
  const auth = await store.appFor(accessHash);
  if (!auth) return challenge(origin, true);
  if (request.method !== "POST") return new Response("POST JSON-RPC here", { status: 405, headers: { ...PRIVATE, allow: "POST" } });
  const message = await request.json().catch(() => null);
  const id = message?.id;
  if (message?.jsonrpc !== "2.0" || typeof message.method !== "string") return rpcFail(null, -32600, "Invalid JSON-RPC request.", 400);
  if (id === undefined) return new Response(null, { status: 202, headers: PRIVATE });
  if (typeof id !== "number" && typeof id !== "string") return rpcFail(null, -32600, "Invalid JSON-RPC request ID.", 400);

  const params = message.params;
  const agentConnection = await store.isAgentConnection(auth.label);
  if (agentConnection && !pluginHomeBinding(env)) return challenge(origin, true);
  if (message.method === "initialize") return rpc(id, {
    protocolVersion: ["2025-06-18", "2025-11-25"].includes(params?.protocolVersion) ? params.protocolVersion : "2025-11-25",
    capabilities: { tools: {} }, serverInfo: { name: "prancing-pony-connector", version: "0.1.0" },
    instructions: agentConnection ? "Call connection_status to verify this agent connection." : "Call list_workspaces to see your approved workspaces and your name in each. Pass the workspace ID on every other tool call. Manage approvals in the browser used to sign in at " + origin + MANAGE + ". " + INSTRUCTIONS,
  });
  if (message.method === "ping") return rpc(id, {});
  if (agentConnection) {
    const scoped = await store.managedWorkspaceLinks(auth.label);
    if (message.method === "tools/list") return rpc(id, { tools: [{
      name: "connection_status", description: "Confirm the Pony owner, agent and scope for this connection.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    }, ...(scoped.length ? [listTool, ...ownerRoomTools] : [])] });
    if (message.method !== "tools/call") return rpcFail(id, -32601, "Unknown method.");
    if (params?.name === "connection_status") {
      const status = await store.checkInAgent(accessHash);
      return rpc(id, status ? listOf({ ...status, manage: origin + AGENT_CONNECTIONS, ...(scoped.length ? { workspaces: scoped } : {}) })
        : { ...listOf({ error: "The agent connection could not be confirmed." }), isError: true });
    }
    if (params?.name === "list_workspaces" && scoped.length) return rpc(id, listOf({ workspaces: scoped, manage: origin + OWNER_WORKSPACE_REVIEW }));
    if (!scoped.length || !ownerRoomTools.some(({ name }) => name === params?.name)) return rpcFail(id, -32601, "Unknown method.");
  }
  if (message.method === "tools/list") return rpc(id, { tools: [listTool, ...toolSchema] });
  if (message.method !== "tools/call") return rpcFail(id, -32601, "Unknown method.");
  if (params?.name === "list_workspaces") {
    const team = await store.linked(auth.label);
    const home = await store.linkedHome(accessHash);
    if (!await store.appFor(accessHash)) return challenge(origin, true);
    return rpc(id, listOf({ workspaces: home ? [home, ...team] : team, manage: origin + MANAGE }));
  }
  if (!permittedTools.has(params?.name)) return rpcFail(id, -32602, "Unknown tool.");
  const args = params.arguments;
  if (!args || typeof args !== "object" || Array.isArray(args) || typeof args.workspace !== "string") return rpcFail(id, -32602, "Choose an approved workspace using its ID.");
  const { workspace, ...input } = args;
  const answer = await store.callWorkspace(accessHash, workspace, id, params.name, input);
  if (answer.refused === "session") return challenge(origin, true);
  if (answer.refused === "workspace") return rpc(id, { ...listOf({ error: "Workspace approval required.", manage: origin + MANAGE }), isError: true });
  if (!answer.result) return rpc(id, { ...listOf({ error: "The workspace could not answer. Check before repeating a write." }), isError: true });
  return rpc(id, { ...answer.result, _meta: { workspace: answer.workspace, nick: answer.nick } });
}

function isHomeAsset(path: string): boolean {
  return path === "/app/home.js" || path === "/app/custom-runtime.webp" || path === "/app/page.css" || path === "/icon.svg" || path === "/pony-horseshoe.svg" ||
    path === "/icon-180.png" || path === "/pony-account.webmanifest" ||
    ["/pony-install-192.png", "/pony-install-512.png", "/pony-install-maskable.png"].includes(path) ||
    /^\/app\/runtime-marks\/(codex|claude-code|dots|duet)\.png$/.test(path) ||
    path.startsWith("/app/vendor/");
}

async function serveHome(request: Request, env: ConnectorEnv, url: URL): Promise<Response> {
  if (!signUpOpen(env)) return notHere(request, env);
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { ...PRIVATE, allow: "GET, HEAD" } });
  }
  const shell = url.pathname === "/home";
  const asset = new URL(shell ? "/home.html" : url.pathname, url.origin);
  try {
    const response = await env.HOME_ASSETS.fetch(new Request(asset, { method: request.method }));
    if (!shell) return response;
    const headers = new Headers(response.headers);
    for (const [name, value] of Object.entries(PRIVATE)) headers.set(name, value);
    headers.set("referrer-policy", "strict-origin");
    headers.set("content-security-policy", "frame-ancestors 'none'; base-uri 'none'; form-action 'self'; connect-src 'self'");
    return new Response(response.body, { status: response.status, headers });
  } catch {
    return page(SENDER_NAME, paragraph("This page couldn’t load. Try again in a minute."), 503);
  }
}

function inviteIdentityRequest(request: Request, url: URL, method = request.method): Request {
  const headers = new Headers();
  for (const field of ["cookie", "origin", "sec-fetch-site"]) {
    const value = request.headers.get(field);
    if (value !== null) headers.set(field, value);
  }
  return new Request(url.origin + "/api/home/invite", { method, headers });
}

async function resumeInvitedRoom(request: Request, env: ConnectorEnv, selected: Workspace, receiptHash: string): Promise<string | null> {
  const home = workspaceReviewHome(env);
  if (!home || !selected.invites) return null;
  try {
    // Read from the authenticated Home session even after the inn's top-level OAuth redirect.
    const identity = new Request(env.CONNECTOR_ORIGIN + "/api/home/invite", { headers: { cookie: request.headers.get("cookie") ?? "" } });
    const attempt = await home.roomInviteAttempt(identity, selected.id, selected.origin, receiptHash);
    const room = attempt && await selected.invites.resumeRoom(receiptHash, attempt, env.CONNECTOR_ORIGIN, selected.origin);
    return room && ROOM_NAME.test(room) ? room : null;
  } catch {
    return null;
  }
}

async function resumeHomeInvite(request: Request, env: ConnectorEnv, url: URL) {
  try {
    const kept = await homeBinding(env)?.inviteSelection(inviteIdentityRequest(request, url, "GET"));
    if (!kept) return null;
    const selected = workspaces(env).find(({ id, origin }) => id === kept.workspace && origin === kept.origin);
    if (!selected?.invites) return null;
    if (kept.room) {
      const room = await resumeInvitedRoom(request, env, selected, kept.receiptHash);
      return room === kept.room ? { selected, room, receiptHash: kept.receiptHash } : null;
    }
    const valid = await selected.invites.resume(kept.receiptHash, kept.attemptHash, url.origin, selected.origin);
    return valid ? { selected } : null;
  } catch {
    return null;
  }
}

function invitedWorkspace({ id, name, origin }: Workspace, room?: string) {
  const href = new URL("/", origin);
  if (room) href.searchParams.set("room", room);
  return { workspace: id, name, href: href.href, ...(room && { room }) };
}

async function continueHomeInvite(request: Request, env: ConnectorEnv, url: URL): Promise<Response> {
  if (url.search) return json({ error: "not found" }, 404);
  if (request.method === "GET") {
    const selected = await resumeHomeInvite(request, env, url);
    return json({ selection: selected ? invitedWorkspace(selected.selected, selected.room) : null });
  }
  const home = homeBinding(env);
  if (request.method !== "POST" || !home?.inviteAttempt) return json({ error: "not found" }, 404);
  if (request.headers.get("origin") !== url.origin) return json({ error: "Open The Prancing Pony to continue." }, 403);
  try {
    const { origin, receipt, attempt } = await fieldsOf(request, 1024);
    if (typeof origin !== "string" || typeof receipt !== "string" || typeof attempt !== "string" ||
        !/^[0-9a-f]{64}$/.test(receipt) || !/^[0-9a-f]{64}$/.test(attempt)) {
      return json({ error: "The invitation continuation is invalid." }, 400);
    }
    const selected = workspaces(env).find((workspace) => workspace.origin === origin);
    if (!selected?.invites) return json({ error: "This workspace is unavailable." }, 404);
    const identityRequest = inviteIdentityRequest(request, url);
    const receiptHash = await sha256(receipt);
    const boundAttempt = await home.inviteAttempt(identityRequest, selected.origin, selected.id, attempt);
    if (!boundAttempt) return json({ error: "Sign in to your account." }, 401);
    let attemptHash = boundAttempt;
    let room: string | undefined;
    if (!await selected.invites.consume(receipt, boundAttempt, url.origin, selected.origin)) {
      const staging = workspaceReviewHome(env);
      const roomAttempt = staging && await Promise.resolve()
        .then(() => staging.roomInviteAttempt(identityRequest, selected.id, selected.origin, receiptHash))
        .catch(() => null);
      const verified = roomAttempt && await Promise.resolve()
        .then(() => selected.invites!.consumeRoom(receipt, roomAttempt, url.origin, selected.origin))
        .catch(() => null);
      if (!roomAttempt || !verified || !ROOM_NAME.test(verified)) {
        return json({ error: "This invitation continuation is no longer available." }, 409);
      }
      room = verified;
      attemptHash = roomAttempt;
    }
    const kept = await home.inviteSelection(identityRequest, {
      workspace: selected.id, origin: selected.origin, receiptHash, attemptHash, ...(room && { room }),
    });
    if (!kept) return json({ error: "Sign in to your account." }, 401);
    return json(invitedWorkspace(selected, room));
  } catch (error) {
    if (error instanceof Refused) return json({ error: error.message }, error.status);
    return json({ error: UNAVAILABLE }, 503);
  }
}

export default {
  async fetch(request: Request, env: ConnectorEnv, background?: { waitUntil(work: Promise<unknown>): void }): Promise<Response> {
    const url = new URL(request.url);
    if (url.origin !== env.CONNECTOR_ORIGIN) return new Response(null, { status: 404, headers: PRIVATE });
    const origin = request.headers.get("origin");
    if (origin && origin !== url.origin) return new Response(null, { status: 403, headers: PRIVATE });
    if (request.method === "GET" && url.pathname === OPENAI_APPS_CHALLENGE_PATH && !url.search && env.OPENAI_APPS_CHALLENGE) {
      return new Response(env.OPENAI_APPS_CHALLENGE, {
        headers: { ...PRIVATE, "content-type": "text/plain; charset=utf-8" },
      });
    }
    if (url.pathname === SEAT_LINK && ["GET", "POST"].includes(request.method)) return seatLinkDoor(request, env, url);
    if (url.pathname === "/" && !url.search && signUpOpen(env) && ["GET", "HEAD"].includes(request.method)) return redirect(ACCOUNT);
    if (url.pathname === "/home" || isHomeAsset(url.pathname)) return serveHome(request, env, url);
    if (url.pathname.startsWith("/api/home/")) {
      const account = isHomeAccountPath(url.pathname);
      const home = account ? homeAccountBinding(env) : homeBinding(env);
      if (!home) return json({ error: "not found" }, 404);
      if (url.pathname === "/api/home/invite") return continueHomeInvite(request, env, url);
      if ((url.pathname === WORKSPACE_LINKS || url.pathname.startsWith(WORKSPACE_LINKS + "/")) && workspaceLinkBinding(env)) {
        return accountWorkspaces(request, env, url, background);
      }
      const headers = new Headers();
      for (const name of ["cookie", "origin", "sec-fetch-site", "content-type", "upgrade"]) {
        const value = request.headers.get(name);
        if (value !== null) headers.set(name, value);
      }
      try {
        if (url.pathname === HOME_START) {
          if (request.method !== "POST" || url.search || origin !== url.origin || headers.has("upgrade")) return json({ error: "not found" }, 404);
          // Keep both streams at the connector. Home only needs the authenticated request and decoded fields.
          const { replaceSetup, ...fields } = await fieldsOf(request);
          const verified = await home.agentStart(new Request(url, { method: "POST", headers }), fields);
          if (verified.status === 400) return json({ error: "Choose an agent name and runtime." }, 400);
          if (verified.status !== 200) return homeAgentError(verified.status);
          const { start } = verified;
          const browser = cookieFrom(request) ||
            (start.previousInstallation ? await recoveryBrowser(request, url.origin) : "") || randomHex(32);
          const store = current(env);
          const boundBrowser = await sha256(browser);
          let replaceInstallation: string | undefined;
          if (replaceSetup !== undefined) {
            if (!start.previousInstallation || typeof replaceSetup !== "string" || !OPAQUE.test(replaceSetup)) return homeAgentError(404);
            const prior = await store.homeSetup(boundBrowser, start.accountId);
            if (prior && prior.previousInstallation === start.previousInstallation && await sha256(prior.installation) === replaceSetup) {
              replaceInstallation = prior.installation;
            } else {
              return json({ error: "This setup has changed. Reopen My Agents to continue." }, 409);
            }
          }
          const setup = await store.startHome(boundBrowser, start, replaceInstallation);
          if (!setup) return json({ error: replaceInstallation ? "This setup has changed. Reopen My Agents to continue."
            : "This agent still has a live sign-in. Reconnect from its original browser." }, 409);
          const cookie = { "set-cookie": cookieHeader(browser) };
          if (start.previousInstallation && request.headers.get("prefer") === "return=minimal") {
            return new Response(null, { status: 204, headers: { ...PRIVATE, ...cookie, "preference-applied": "return=minimal" } });
          }
          return json({ endpoint: url.origin + "/mcp", expiresAt: setup.expires, id: await sha256(setup.installation) }, 200, cookie);
        }
        const forwarded = new Request(request, { headers });
        const inventoryRequest = () => new Request(url, { method: request.method, headers });
        if (account) {
          const response = await home.browser(forwarded, request.headers.get("cf-connecting-ip") || "");
          if (!response.ok || url.pathname !== "/api/home/account/session") return response;
          const signupOnly = env.HOME_SIGNUP_ONLY === "true";
          const pluginConnect = !!pluginHomeBinding(env);
          const workspaceLink = signupOnly && !!workspaceLinkBinding(env);
          const workspaceReview = !!workspaceReviewHome(env) && workspaces(env).length > 0;
          if (!signupOnly && !pluginConnect) return response;
          return json({
            ...await response.json(), ...(signupOnly ? { signupOnly } : {}),
            ...(pluginConnect ? { pluginConnect } : {}), ...(workspaceLink ? { workspaceLink } : {}),
            ...(workspaceReview ? { workspaceReview } : {}),
          });
        }
        if (url.pathname === HOME_SETUP && request.method === "GET" && !url.search) {
          const session = await home.browser(new Request(url.origin + "/api/home/account/session", { headers }), "");
          if (!session.ok) return session;
          const { accountId, signupOnly } = await session.json();
          if (signupOnly) return homeAgentError(404);
          const store = current(env);
          const existingBrowser = cookieFrom(request);
          const browser = existingBrowser || await recoveryBrowser(request, url.origin);
          const setup = await store.homeSetup(browser ? await sha256(browser) : "", accountId);
          if (!setup) return json({ setup: null });
          const { installation, runtime, name, expires, appName, request: pending, phase } = setup;
          const inventory = await home.agentInventory(inventoryRequest());
          if (inventory.status !== 200) return homeAgentError(inventory.status);
          const agent = inventory.agents.find((row) => row.installation === installation);
          const [state] = await store.homeInstallationStates([installation], "");
          const now = Date.now();
          const expired = phase !== "denied" && !state?.live &&
            (expires <= now || (phase === "approval" && !await store.signInWaiting(pending, now)) ||
             (phase === "approved" && !await store.homeCodePending(installation, now)));
          const restoring = setup.previousInstallation && inventory.agents.find((row) => row.installation === setup.previousInstallation);
          return json({ setup: {
            ...(restoring ? { restoreAgentId: restoring.id } : {}),
            id: await sha256(installation), runtime, name, expiresAt: expires, appName,
            phase: expired ? "expired" : phase, endpoint: url.origin + "/mcp",
            agentId: state?.live || expired ? agent?.id : undefined,
          } }, 200, existingBrowser ? {} : { "set-cookie": cookieHeader(browser) });
        }
        if (url.pathname === "/api/home/agents" && request.method === "GET" && !url.search) {
          const inventory = await home.agentInventory(inventoryRequest());
          if (inventory.status !== 200) return homeAgentError(inventory.status);
          if (!inventory.agents.length) return json({ agents: [] });
          const states = await current(env).homeInstallationStates(inventory.agents.map(({ installation }) => installation), await browserHash(request));
          return json({ agents: inventory.agents.map(({ installation, grants, managementOnly, hasChatGrant, ...agent }, index) => {
            const { live, inThisBrowser } = states[index];
            const scoped = live ? grants : grants.map((grant) => ({ ...grant, status: "disconnected" }));
            const disconnected = !managementOnly && scoped.some(({ status }) => status === "disconnected");
            return { ...agent, grants: scoped, ...(managementOnly ? { canDisconnect: false } : {}), canReconnect: disconnected && inThisBrowser,
              ...(disconnected && live && !inThisBrowser ? { reconnectFromOriginalBrowser: true } : {}),
              ...(!live ? { connectionAction: managementOnly ? "separate-chat" : hasChatGrant === false ? "enable-chats" : "sign-in" } : {}) };
          }) });
        }
        if (url.pathname === "/api/home/agents/prepare" || url.pathname === "/api/home/agents/approve") {
          if (request.method !== "POST" || url.search || origin !== url.origin || headers.has("upgrade")) return homeAgentError(404);
          const { id, installation } = await fieldsOf(forwarded.clone());
          let selected = installation;
          if (id !== undefined) {
            if (typeof id !== "string" || installation !== undefined) return homeAgentError(404);
            const inventory = await home.agentInventory(inventoryRequest());
            if (inventory.status !== 200) return homeAgentError(inventory.status);
            selected = inventory.agents.find((agent) => agent.id === id && !agent.managementOnly)?.installation;
          }
          if (typeof selected !== "string" || !APP_ID.test(selected)) return homeAgentError(404);
          return await current(env).manageHomeAgent(forwarded, await browserHash(request), selected) ?? homeAgentError(404);
        }
        if (request.method === "POST" && !url.search &&
            (url.pathname === "/api/home/conversations/dm" || url.pathname === "/api/home/conversations/workspace_members")) {
          const inventory = await home.agentInventory(inventoryRequest());
          if (inventory.status !== 200) return homeAgentError(inventory.status);
          const installations = inventory.agents.filter(({ managementOnly }) => !managementOnly).map(({ installation }) => installation);
          const states = installations.length ? await current(env).homeInstallationStates(installations, "") : [];
          return await home.browser(forwarded, "", installations.filter((_, index) => states[index].live));
        }
        return await home.browser(forwarded, request.headers.get("cf-connecting-ip") || "");
      } catch (error) {
        if (error instanceof Refused) return json({ error: error.message }, error.status);
        return json({ error: UNAVAILABLE }, 503);
      }
    }
    try {
      if (url.pathname === OWNER_ROOM_RETURN && request.method === "GET") return await returnToInvitedRoom(request, env, url);
      if ([OWNER_WORKSPACE_REVIEW, OWNER_ROOM_REVIEW].includes(url.pathname) && ["GET", "POST"].includes(request.method)) return await reviewOwnerWorkspaces(request, env, url);
      if (url.pathname === "/mcp" && !url.search) return await mcp(request, env, url.origin);
      if (request.method === "GET") {
        const discovery = discoveryDocument(env, url.origin, url.pathname);
        if (discovery) return json(discovery);
        if (url.pathname === "/oauth/authorize") return await start(request, env, url);
        if (url.pathname === CALLBACK) return await callback(request, env, url);
        if (url.pathname === AGENT_CONNECTIONS) return await manageAgentConnections(request, env, url);
        if (url.pathname === AGENT_CONNECT) return await connectAgent(request, env, url);
        if (url.pathname === MANAGE) return await manage(request, env, url);
      }
      if (request.method === "POST") {
        if (url.pathname === AGENT_CONNECTIONS) return await manageAgentConnections(request, env, url);
        if (url.pathname === AGENT_CONNECT) return await connectAgent(request, env, url);
        if (url.pathname === HOME_CONSENT) return await homeConsent(request, env, url);
        if (url.pathname === "/workspaces/connect" || url.pathname === "/workspaces/revoke") return await manageAction(request, env, url);
        if (url.pathname === "/oauth/token" || url.pathname === "/oauth/revoke") {
          return await signInDoor(request, env, url.pathname, request.headers.get("cf-connecting-ip") || "unknown");
        }
      }
      return notHere(request, env);
    } catch (error) {
      if (error instanceof HttpError) return page("Pony connector", paragraph(error.message), error.status);
      return url.pathname === "/mcp" ? rpcFail(null, -32603, "The connector is unavailable.", 503)
        : page("Pony connector", paragraph("The connector is unavailable. Try again."), 503);
    }
  },
};
