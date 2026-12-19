import assert from "node:assert/strict";
import connector, { ConnectorDirectory } from "../connector/src/index.ts";
import { makeEnv, namespace } from "./inn.mjs";

const origin = "https://account.example.test";
const env = makeEnv({
  CONNECTOR_ORIGIN: origin, CONNECTOR_WORKSPACES: {},
  HOME_SIGNUP_ONLY: "true", HOME_PLUGIN_CONNECT: "true",
  HOME_BROWSER: {
    connectOwner: async () => ({ accountId: "fixture-account", seatLinks: [] }),
    workspaceInstallationOwners: async (installations) => installations.map(() => null),
  },
});
env.DIRECTORY = namespace(ConnectorDirectory, env);
const store = env.DIRECTORY.get("directory");
// A management row at the directory boundary. No sign-in, key, or grant is issued.
store.agentConnections = async () => [{ installation: "fixture-installation", app: "Codex", name: "rowan-codex", status: "connected", agent: "fixture-agent" }];
const inventory = await connector.fetch(new Request(origin + "/workspaces/agents", { headers: { accept: "application/json" } }), env);
assert.equal(inventory.status, 200);
const payload = await inventory.json();
assert.deepEqual(payload, {
  connections: [{ installation: "fixture-installation", app: "Codex", name: "rowan-codex", status: "Connected", canDisconnect: true }],
  setup: null,
});

const now = Date.now();
store.sql.exec("INSERT INTO connector_installations VALUES (?, ?, ?, ?)", "fixture-installation", "fixture-browser", "Codex", now + 60_000);
store.sql.exec("INSERT INTO connector_installations VALUES (?, ?, ?, ?)", "fixture-workspace-installation", "fixture-browser", "Codex", now + 60_000);
store.sql.exec(`INSERT INTO connector_agent_signins (request, browser, installation, app, back, account, choice, expires, approved, firstCheckInAt)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, "fixture-attempt", "fixture-browser", "fixture-installation", "Codex",
  "https://app.example.test/", "fixture-account", JSON.stringify({ name: "rowan-codex" }), now + 60_000, 1, now);
const setup = store.managementSetup("fixture-browser", "fixture-account");
assert.deepEqual(setup, { id: "fixture-installation", app: "Codex", name: "rowan-codex", phase: "managed" });
const listed = await store.installations("fixture-browser", "fixture-account");
assert.deepEqual(listed.map(row => ({ ...row })), [{ installation: "fixture-workspace-installation", app: "Codex" }]);
assert.equal(await store.manage("fixture-browser", "fixture-installation", "fixture-account"), null);
console.log(JSON.stringify({ inventory: payload, managementSetup: setup, manageableInstallations: listed, managementInstallationCanManageWorkspaces: false }, null, 2));
