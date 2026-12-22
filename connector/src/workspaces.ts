import type { HomeBrowserService } from "../../home/worker.ts";
import { mcpDoorAt, SCOPE } from "../../src/oauth.ts";

const CLIENT_DOCUMENTS = "https://raw.githubusercontent.com/fellowship-dev/prancing-pony/main/.github/";
export const PRODUCTION_CLIENT = CLIENT_DOCUMENTS + "connector-client.json";
export const STAGING_CLIENT = CLIENT_DOCUMENTS + "connector-client-stage.json";
const STAGING_ORIGIN = "https://app-stage.prancingpony.chat";

// An inn sends approval codes only to the callbacks the client document lists. Staging signs in to inns as its own
// client, chosen by its exact origin; every other origin keeps the production client, whose callback only production serves.
export const clientDocumentFor = (connectorOrigin: string): string =>
  connectorOrigin === STAGING_ORIGIN ? STAGING_CLIENT : PRODUCTION_CLIENT;
export const CALLBACK = "/workspaces/callback";

export interface Workspace {
  id: string;
  name: string;
  origin: string;
  clientDocument: string;
  service: { fetch(request: Request): Promise<Response> };
  invites?: Pick<import("../../src/index.ts").WorkspaceHomeInvites, "consume" | "resume" | "consumeRoom" | "resumeRoom" | "reviewAccountLink" | "linkAccount" | "accountLink" | "unlinkAccount">;
}

type Configured = { name: string; origin: string; binding: string; home_invite_binding?: string };
export type ConnectorEnv = Env & {
  CONNECTOR_ORIGIN: string;
  OPENAI_APPS_CHALLENGE?: string;
  HOME_ENABLED?: string;
  HOME_PLUGIN_CONNECT?: string;
  HOME_SEAT_LINK_PILOT?: string;
  HOME_SIGNUP_ONLY?: string;
  HOME_WORKSPACE_LINK?: string;
  HOME_ASSETS?: { fetch(request: Request): Promise<Response> };
  HOME_BROWSER?: Pick<HomeBrowserService, "browser" | "agentStart" | "manageAgent" | "reviewSeatLink" | "confirmSeatLink" | "releaseSeatLink" | "disconnectSeatLink" | "activateAgent" | "restoreAgent" | "endInstallation" | "agentInventory" | "workspaceInstallationOwners" | "installedAgent" | "inviteAttempt" | "roomInviteAttempt" | "inviteSelection" | "chatEnabled" | "connectOwner" | "retainConnectAgent" | "workspaceLinkAttempt" | "workspaceAccountHashes" | "keepWorkspaceLink" | "workspaceLinks" | "removeWorkspaceLink">;
  CONNECTOR_WORKSPACES: Record<string, Configured>;
};

export const homeBinding = (env: ConnectorEnv) =>
  env.HOME_SIGNUP_ONLY !== "true" && env.HOME_ENABLED === "true" ? env.HOME_BROWSER : undefined;
export const homeAccountBinding = (env: ConnectorEnv) =>
  env.HOME_SIGNUP_ONLY === "true" ? env.HOME_BROWSER : homeBinding(env);

export const pluginHomeBinding = (env: ConnectorEnv) =>
  env.HOME_PLUGIN_CONNECT === "true" ? homeAccountBinding(env) : undefined;

export const workspaceReviewHome = (env: ConnectorEnv) =>
  clientDocumentFor(env.CONNECTOR_ORIGIN) === STAGING_CLIENT ? pluginHomeBinding(env) : undefined;

export const workspaceLinkBinding = (env: ConnectorEnv) =>
  env.HOME_WORKSPACE_LINK === "true" ? homeAccountBinding(env) : undefined;

export function workspaces(env: ConnectorEnv): Workspace[] {
  const routes = Object.entries(env.CONNECTOR_WORKSPACES);
  const used = new Set<string>();
  const clientDocument = clientDocumentFor(env.CONNECTOR_ORIGIN);
  return routes.map(([id, { name, origin, binding, home_invite_binding }]) => {
    const url = new URL(origin);
    const service = env[binding];
    if ((id === "home" && homeBinding(env)) || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(id) || !name || name.length > 80 || url.origin !== origin
      || url.protocol !== "https:" || origin === env.CONNECTOR_ORIGIN || used.has(origin)
      || !/^INN_[A-Z0-9_]+$/.test(binding) || typeof service?.fetch !== "function") {
      throw new Error("invalid connector workspace binding");
    }
    used.add(origin);
    const invites = home_invite_binding && /^INN_[A-Z0-9_]+$/.test(home_invite_binding) && env[home_invite_binding];
    return { id, name, origin, clientDocument, service, ...(typeof invites?.consume === "function" ? { invites } : {}) };
  });
}

export const callbackAt = (origin: string): string => origin + CALLBACK;

export function approvalAt(workspace: Workspace, origin: string, state: string, challenge: string): string {
  const url = new URL("/oauth/authorize", workspace.origin);
  url.search = new URLSearchParams({
    client_id: workspace.clientDocument, redirect_uri: callbackAt(origin), response_type: "code", state,
    code_challenge: challenge, code_challenge_method: "S256", resource: mcpDoorAt(workspace.origin), scope: SCOPE,
  }).toString();
  return url.href;
}

export async function tokenRequest(workspace: Workspace, path: "/oauth/token" | "/oauth/revoke", form: Record<string, string>): Promise<Response> {
  return workspace.service.fetch(new Request(workspace.origin + path, {
    method: "POST", redirect: "manual", signal: AbortSignal.timeout(8000),
    body: new URLSearchParams({ ...form, client_id: workspace.clientDocument, resource: mcpDoorAt(workspace.origin) }),
  }));
}

export async function toolRequest(workspace: Workspace, token: string, id: string | number, name: string, args: object): Promise<Response> {
  return workspace.service.fetch(new Request(mcpDoorAt(workspace.origin), {
    method: "POST", redirect: "manual", signal: AbortSignal.timeout(8000),
    headers: { "content-type": "application/json", authorization: "Bearer " + token },
    body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }),
  }));
}
