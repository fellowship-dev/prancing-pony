import { innName } from "./chat/caller.ts";

const SCOPE = "inn";
const PROTECTED_RESOURCE = "/.well-known/oauth-protected-resource";
const AUTHORIZATION_SERVER = "/.well-known/oauth-authorization-server";
const MCP_DOOR = "/mcp";

export const SIGN_IN_FIRST = "sign in: add this inn in your app, or send Authorization: Bearer <key>";

export const signInIsOn = (env: Env): boolean => env.OAUTH === "true";
export const wingIsOn = (env: Env): boolean => signInIsOn(env) && env.OAUTH_WING === "true";

export const isADiscoveryPath = (path: string): boolean => path.startsWith("/.well-known/oauth-");

export function discoveryDocument(env: Env, origin: string, path: string): Record<string, unknown> | null {
  if (path === PROTECTED_RESOURCE || path === PROTECTED_RESOURCE + MCP_DOOR) {
    return {
      resource: origin + MCP_DOOR,
      authorization_servers: [origin],
      bearer_methods_supported: ["header"],
      scopes_supported: [SCOPE],
      resource_name: innName(env),
    };
  }
  if (path !== AUTHORIZATION_SERVER) return null;
  return {
    issuer: origin,
    authorization_endpoint: origin + "/oauth/authorize",
    token_endpoint: origin + "/oauth/token",
    revocation_endpoint: origin + "/oauth/revoke",
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    scopes_supported: [SCOPE],
  };
}

export function signInChallenge(origin: string, theTokenSentWasRefused: boolean): string {
  const whereToSignIn: string = `resource_metadata="${origin}${PROTECTED_RESOURCE}${MCP_DOOR}"`;
  return theTokenSentWasRefused ? `Bearer error="invalid_token", ${whereToSignIn}` : `Bearer ${whereToSignIn}, scope="${SCOPE}"`;
}
