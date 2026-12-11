import { UnauthorizedError, auth } from "@modelcontextprotocol/sdk/client/auth.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const [inn, clientId, invitation, room] = process.argv.slice(2);
const mcpDoor = new URL("/mcp", inn);
const callback = "http://localhost:33418/callback";
const name = "sdk-walker";
const NO_REGISTRATION = /dynamic client registration|registration_endpoint|does not support/i;

const fail = (why) => {
  console.error(`::error::${why}`);
  process.exit(1);
};

const kept = { client: undefined, tokens: undefined, verifier: "", code: "" };

const provider = {
  get redirectUrl() { return callback; },
  get clientMetadata() {
    return { client_name: "Prancing Pony walk", redirect_uris: [callback], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" };
  },
  clientMetadataUrl: clientId,
  clientInformation: () => kept.client,
  saveClientInformation: (client) => { kept.client = client; },
  tokens: () => kept.tokens,
  saveTokens: (tokens) => { kept.tokens = tokens; },
  saveCodeVerifier: (verifier) => { kept.verifier = verifier; },
  codeVerifier: () => kept.verifier,
  redirectToAuthorization: async (address) => {
    const page = await fetch(address);
    const told = JSON.parse((await page.text()).match(/<script type="application\/json" id="told">([\s\S]*?)<\/script>/)?.[1] ?? "{}");
    if (page.status !== 200) fail(`the sign-in page answered ${page.status}: ${told.refused ?? ""}`);
    const approved = await fetch(new URL("/oauth/approve", inn), {
      method: "POST",
      headers: { "content-type": "application/json", origin: new URL(inn).origin },
      body: JSON.stringify({ request: told.request, invitation, name }),
    });
    const answer = await approved.json();
    if (!answer.redirect) fail(`the inn did not approve the sign-in: ${answer.error ?? approved.status}`);
    const back = new URL(answer.redirect);
    if (back.origin + back.pathname !== callback) fail(`the inn sent the app back to ${back.origin}${back.pathname}, not ${callback}`);
    if (back.searchParams.get("iss") !== new URL(inn).origin) fail("the way back does not name the inn as issuer");
    kept.code = back.searchParams.get("code") ?? "";
  },
};

const aClient = () => new Client({ name: "prancing-pony-walk", version: "1.0.0" });
const aTransport = () => new StreamableHTTPClientTransport(mcpDoor, { authProvider: provider });

const textOf = (answer) => {
  if (answer.isError) fail(`a tool was refused: ${answer.content?.[0]?.text ?? ""}`);
  return answer.content[0].text;
};

const firstTry = aTransport();
try {
  await aClient().connect(firstTry);
  fail("the MCP door let the app in before it signed in");
} catch (error) {
  if (NO_REGISTRATION.test(String(error?.message))) {
    console.log(`::warning::This SDK does not sign in with a client metadata document (${error.message}); the curl walk stands alone.`);
    process.exit(0);
  }
  if (!(error instanceof UnauthorizedError)) throw error;
}
if (kept.client?.client_id !== clientId) fail(`the SDK named itself ${kept.client?.client_id}, not ${clientId}`);
if (!kept.code.startsWith("pony_ac_")) fail("the SDK's sign-in brought back no code");
await firstTry.finishAuth(kept.code);
if (!kept.tokens?.access_token?.startsWith("pony_at_")) fail("the SDK holds no access token after trading the code");
console.log(`The SDK signed in as ${clientId} and traded the code for tokens.`);

const client = aClient();
await client.connect(aTransport());
const tools = (await client.listTools()).tools.map((tool) => tool.name);
for (const needed of ["hello", "say", "read"]) if (!tools.includes(needed)) fail(`tools/list does not offer ${needed}`);
const hello = JSON.parse(textOf(await client.callTool({ name: "hello", arguments: {} })));
if (hello.nick !== name) fail(`hello named the agent ${hello.nick}, not ${name}`);
textOf(await client.callTool({ name: "say", arguments: { room, as: hello.as, body: "said through the SDK" } }));
console.log(`tools/list offers ${tools.length} tools; hello named the agent ${hello.nick} and it said a line in ${room}.`);

const before = kept.tokens.access_token;
if (await auth(provider, { serverUrl: mcpDoor }) !== "AUTHORIZED") fail("the SDK could not refresh its tokens");
if (kept.tokens.access_token === before) fail("a refresh gave the SDK the same access token");
const again = JSON.parse(textOf(await client.callTool({ name: "hello", arguments: {} })));
if (again.nick !== name) fail("after the refresh hello named another agent");
textOf(await client.callTool({ name: "say", arguments: { room, as: again.as, body: "said through the SDK after a refresh" } }));
console.log("The SDK refreshed its tokens and spoke again with the new one.");
await client.close();
