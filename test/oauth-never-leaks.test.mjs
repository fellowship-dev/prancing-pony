import test from "node:test";
import assert from "node:assert/strict";
import { OWNER } from "./inn.mjs";
import { approve, exchange, innThatSignsIn, knock, pkce, refresh } from "./sign-in.mjs";

test("with codes, tokens, a verifier, an invitation and a key in hand, no logged fault holds any of them, no answer but the token door's holds a token, and every token answer is kept nowhere", async () => {
  const logged = [];
  const wasLogging = console.error;
  console.error = (...said) => logged.push(said.map(String).join(" "));
  try {
    const inn = await innThatSignsIn();
    const sam = (await inn.call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
    const { code: invitation, link } = await inn.invitation({ uses: 3, password: "mellon" });
    const { verifier, challenge } = pkce();
    const request = await inn.begin({ code_challenge: challenge });
    const wrong = await approve(inn.env, { request, invitation: link, password: "wrong", name: "wren" });
    const { code } = await approve(inn.env, { request, invitation: link, password: "mellon", name: "wren" });
    const refusedExchange = await exchange(inn.env, { code, code_verifier: pkce().verifier });
    const first = await exchange(inn.env, { code, code_verifier: verifier });
    const second = await refresh(inn.env, { refresh_token: first.data.refresh_token });
    const tokens = second.data;
    for (const answered of [first, refusedExchange, second]) assert.equal(answered.answered.headers.get("cache-control"), "no-store");

    const rooms = inn.env.ROOMS;
    inn.env.ROOMS = { idFromName: rooms.idFromName, get: () => { throw new Error("no such table: messages"); } };
    const answers = [JSON.stringify(wrong.data), JSON.stringify(refusedExchange.data)];
    const broken = await knock(inn.env, "POST", "/mcp", { key: tokens.access_token, body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read", arguments: { room: "stable" } } } });
    answers.push(await broken.text());
    answers.push(JSON.stringify((await inn.call("GET", "/api/rooms/stable/messages", sam)).data));
    answers.push(JSON.stringify((await inn.call("GET", "/api/rooms", tokens.access_token)).data));
    answers.push(JSON.stringify((await inn.call("GET", "/api/keys", OWNER)).data));
    inn.env.ROOMS = rooms;
    assert.ok(logged.length > 0, "faults were made to happen");

    const secrets = [invitation, link, "mellon", sam, OWNER, request, code, verifier, first.data.access_token, first.data.refresh_token, tokens.access_token, tokens.refresh_token];
    for (const secret of secrets) {
      assert.equal(logged.some((line) => line.includes(secret)), false, `no logged line holds ${secret.slice(0, 10)}`);
      assert.equal(answers.some((said) => said.includes(secret)), false, `no answer outside the token door holds ${secret.slice(0, 10)}`);
    }
  } finally {
    console.error = wasLogging;
  }
});
