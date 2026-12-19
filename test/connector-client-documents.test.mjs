import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { worker } from "./inn.mjs";
import { INN, approve, innThatSignsIn, knock, pkce, publish, whatThePageWasTold } from "./sign-in.mjs";
import { PRODUCTION_CLIENT, STAGING_CLIENT, approvalAt, callbackAt, clientDocumentFor, tokenRequest, workspaces } from "../connector/src/workspaces.ts";

const PRODUCTION = "https://app.prancingpony.chat";
const STAGING = "https://app-stage.prancingpony.chat";
const documentAt = (name) => JSON.parse(readFileSync(new URL("../.github/" + name, import.meta.url), "utf8"));
const production = documentAt("connector-client.json");
const staging = documentAt("connector-client-stage.json");
for (const document of [production, staging]) {
  publish(document.client_id, { client_name: document.client_name, redirect_uris: document.redirect_uris });
}

test("production keeps its client document and staging publishes a separate one for its own callback only", () => {
  assert.deepEqual(production, {
    client_id: PRODUCTION_CLIENT, client_name: "The Prancing Pony shared connector", redirect_uris: [PRODUCTION + "/workspaces/callback"],
  });
  assert.deepEqual(staging, {
    client_id: STAGING_CLIENT, client_name: "The Prancing Pony shared connector (staging)", redirect_uris: [STAGING + "/workspaces/callback"],
  });
  assert.notEqual(STAGING_CLIENT, PRODUCTION_CLIENT);
});

test("only the exact staging origin selects the staging client", () => {
  assert.equal(clientDocumentFor(PRODUCTION), PRODUCTION_CLIENT);
  assert.equal(clientDocumentFor(STAGING), STAGING_CLIENT);
  for (const unknown of [
    STAGING + "/", "http://app-stage.prancingpony.chat", "https://APP-STAGE.prancingpony.chat", STAGING + ":443",
    STAGING + ".example", "https://stage.prancingpony.chat", "https://evil.test", "http://127.0.0.1:8787", "",
  ]) assert.equal(clientDocumentFor(unknown), PRODUCTION_CLIENT, unknown);
});

async function connectorAt(origin) {
  const inn = await innThatSignsIn();
  const sent = [];
  const env = {
    CONNECTOR_ORIGIN: origin,
    CONNECTOR_WORKSPACES: { check: { name: "Check", origin: INN, binding: "INN_CHECK" } },
    INN_CHECK: {
      async fetch(request) {
        sent.push({ path: new URL(request.url).pathname, form: new URLSearchParams(await request.clone().text()) });
        return worker.fetch(request, inn.env);
      },
    },
  };
  const [route] = workspaces(env);
  return { inn, route, sent };
}

const approvalPage = (inn, address) => knock(inn.env, "GET", address.pathname + address.search);

for (const [label, origin, client] of [["production", PRODUCTION, PRODUCTION_CLIENT], ["staging", STAGING, STAGING_CLIENT]]) {
  test(`${label} approves, exchanges and revokes at an inn as its own client`, async () => {
    const { inn, route, sent } = await connectorAt(origin);
    assert.equal(route.clientDocument, client);
    const { verifier, challenge } = pkce();
    const address = new URL(approvalAt(route, origin, "connector-state", challenge));
    assert.equal(address.searchParams.get("client_id"), client);
    assert.equal(address.searchParams.get("redirect_uri"), callbackAt(origin));
    const page = await approvalPage(inn, address);
    assert.equal(page.status, 200);
    const { request } = whatThePageWasTold(await page.text());
    const accepted = await approve(inn.env, { request, invitation: (await inn.invitation()).code, name: label + "-agent" });
    assert.equal(accepted.status, 200);
    assert.equal(accepted.back.origin + accepted.back.pathname, callbackAt(origin));
    assert.equal(accepted.back.searchParams.get("state"), "connector-state");

    const exchanged = await tokenRequest(route, "/oauth/token", {
      grant_type: "authorization_code", code: accepted.code, code_verifier: verifier, redirect_uri: callbackAt(origin),
    });
    assert.equal(exchanged.status, 200);
    const { refresh_token: refresh } = await exchanged.json();
    const refreshed = await tokenRequest(route, "/oauth/token", { grant_type: "refresh_token", refresh_token: refresh });
    assert.equal(refreshed.status, 200);
    const revoked = await tokenRequest(route, "/oauth/revoke", { token: (await refreshed.json()).refresh_token });
    assert.equal(revoked.status, 200);
    assert.deepEqual(sent.map(({ path, form }) => [path, form.get("client_id")]), [
      ["/oauth/token", client], ["/oauth/token", client], ["/oauth/revoke", client],
    ]);
  });
}

test("an inn sends neither client's codes to the other environment or to an unknown origin", async () => {
  const { inn, route } = await connectorAt(STAGING);
  const crossed = new URL(approvalAt(route, PRODUCTION, "crossed", pkce().challenge));
  assert.equal(crossed.searchParams.get("client_id"), STAGING_CLIENT);
  assert.equal((await approvalPage(inn, crossed)).status, 400);

  const production = await connectorAt(PRODUCTION);
  const intoStaging = new URL(approvalAt(production.route, STAGING, "crossed", pkce().challenge));
  assert.equal(intoStaging.searchParams.get("client_id"), PRODUCTION_CLIENT);
  assert.equal((await approvalPage(production.inn, intoStaging)).status, 400);

  for (const unknown of [STAGING + ".example", "https://evil.test"]) {
    const elsewhere = await connectorAt(unknown);
    assert.equal(elsewhere.route.clientDocument, PRODUCTION_CLIENT);
    const address = new URL(approvalAt(elsewhere.route, unknown, "unknown", pkce().challenge));
    assert.equal((await approvalPage(elsewhere.inn, address)).status, 400);
  }
});
