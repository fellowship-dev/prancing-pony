import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { OWNER, seatsAt, settle } from "./inn.mjs";
import { approve, CALLBACK, CLAUDE, CLAUDE_CODE, exchange, INN, innThatSignsIn, knock, pkce, publish, refresh, sha256, signInPageFor } from "./sign-in.mjs";

const LABEL = "reader-key";
const NICK = "reader";
const ROOM = "lobby";
const SENDER = "host";
const BINDING = [CLAUDE, CALLBACK, LABEL, NICK, ROOM, SENDER].join(",");
const CALLBACK_ORIGIN = "https://events.example.test";
const WEBHOOK = CALLBACK_ORIGIN + "/pony";
const SECRET = Buffer.alloc(32, 18);
const END = "/api/oauth/seat-link/end";
const OTHER_REDIRECT = CALLBACK + "?alternate=1";
publish(CLAUDE, { redirect_uris: [CALLBACK, OTHER_REDIRECT] });

async function setup() {
  const inn = await innThatSignsIn({ OAUTH_WING: "true", OAUTH_EXISTING_SEAT: BINDING });
  await inn.call("POST", "/api/rooms", OWNER, { name: ROOM });
  await inn.call("POST", "/api/rooms", OWNER, { name: "other" });
  const seat = seatsAt(inn.call);
  const reader = await seat(LABEL, NICK, [], ["stable"]);
  const host = await seat("host-key", SENDER);
  const other = await seat("other-key", "stranger");
  const rpc = (key, method, params = {}) => inn.call("POST", "/mcp", key, { jsonrpc: "2.0", id: 1, method, params });
  const run = async (key, name, args = {}) => (await rpc(key, "tools/call", { name, arguments: args })).data;
  const say = async (room, who, body) => (await inn.call("POST", "/api/rooms/" + room + "/messages", who.key, { as: who.as, body })).data;
  const originalWorks = async () => {
    assert.deepEqual(inn.directory.checkKey(sha256(reader.key)), { label: LABEL, rooms: ["stable"] });
    assert.equal((await inn.call("GET", "/api/rooms/stable/messages", reader.key)).status, 200);
    assert.ok((await inn.call("GET", "/api/workspace/members", reader.key)).data.members.some(({ nick }) => nick === NICK));
  };
  return { ...inn, reader, host, other, rpc, run, say, originalWorks };
}

async function beginLink(env) {
  const { verifier, challenge } = pkce();
  const page = await signInPageFor(env, { code_challenge: challenge });
  assert.equal(page.told.canLinkSeat, true);
  assert.doesNotMatch(page.page, new RegExp(LABEL));
  const request = { request: page.told.request };
  const preview = await approve(env, { ...request, key: OWNER, previewSeatLink: true });
  assert.equal(preview.status, 200);
  assert.deepEqual(preview.data.seat, { recipient: NICK, room: ROOM, sender: SENDER });
  assert.doesNotMatch(JSON.stringify(preview.data), new RegExp(LABEL));
  const { consent } = preview.data;
  return { request, verifier, consent, approveLink: () => approve(env, { ...request, key: OWNER, seatLink: consent }) };
}

test("the owner links just the pinned app and seat without changing the member key", async () => {
  const inn = await setup();
  const { env, reader, other, call, rpc, originalWorks } = inn;
  const { request, verifier, approveLink, consent } = await beginLink(env);
  const attempted = (body, options) => approve(env, { ...request, ...body }, options);
  assert.equal((await attempted({ key: reader.key, previewSeatLink: true })).status, 403);
  assert.equal((await attempted({ key: OWNER, seatLink: consent }, { origin: "https://outside.test" })).status, 403);
  assert.equal((await attempted({ key: OWNER, seatLink: BINDING.replace(LABEL, other.label) })).status, 403);

  const foreign = await signInPageFor(env, { client_id: CLAUDE_CODE, redirect_uri: "http://localhost/callback" });
  assert.equal(foreign.told.canLinkSeat, undefined);
  assert.equal((await attempted({ request: foreign.told.request, key: OWNER, previewSeatLink: true })).status, 403);
  const another = await signInPageFor(env, { redirect_uri: OTHER_REDIRECT });
  assert.equal(another.status, 200);
  assert.equal(another.told.canLinkSeat, undefined);
  assert.equal((await attempted({ request: another.told.request, key: OWNER, previewSeatLink: true })).status, 403);
  await originalWorks();

  const { back, code, status } = await approveLink();
  assert.equal(status, 200);
  assert.equal(back.origin + back.pathname, CALLBACK);
  assert.equal(back.searchParams.get("iss"), INN);
  assert.equal(back.searchParams.get("state"), "state-of-the-app");
  await originalWorks();
  assert.equal((await exchange(env, { code, code_verifier: verifier, client_id: CLAUDE_CODE })).data.error, "invalid_client");
  assert.equal((await exchange(env, { code, code_verifier: verifier, redirect_uri: OTHER_REDIRECT })).data.error, "invalid_grant");
  assert.equal((await exchange(env, { code, code_verifier: pkce().verifier })).data.error, "invalid_grant");
  const traded = await exchange(env, { code, code_verifier: verifier });
  assert.equal(traded.status, 200);
  const { access_token, refresh_token } = traded.data;
  assert.notEqual(access_token, reader.key);
  assert.equal((await call("GET", "/api/rooms", access_token)).status, 401);
  assert.equal((await rpc(access_token, "initialize")).data.result.capabilities.events, undefined);
  assert.equal((await knock(env, "POST", "/mcp", { at: "https://other-inn.test", key: access_token, body: { jsonrpc: "2.0", id: 1, method: "ping" } })).status, 401);
  assert.equal(inn.directory.checkKey(sha256(access_token)), null, "the old Directory RPC signature cannot admit this token");
  assert.deepEqual((await rpc(access_token, "tools/list")).data.result.tools.map(({ name }) => name), ["hello", "read", "say"]);
  assert.equal((await inn.run(access_token, "hello", { name: "new-name" })).result.content[0].text, JSON.stringify({ nick: NICK }));

  const mixed = await refresh(env, { refresh_token, client_id: CLAUDE_CODE });
  assert.equal(mixed.data.error, "invalid_client");
  const renewed = await refresh(env, { refresh_token });
  assert.equal(renewed.status, 200);
  assert.equal((await rpc(access_token, "ping")).status, 401);
  const revoke = (token, client_id = CLAUDE) => knock(env, "POST", "/oauth/revoke", { form: { token, client_id } });
  await revoke(reader.key);
  await revoke(renewed.data.access_token, CLAUDE_CODE);
  assert.equal((await rpc(renewed.data.access_token, "ping")).status, 200);
  assert.equal((await call("POST", END, reader.key, { label: LABEL })).status, 403);
  assert.deepEqual((await call("POST", END, OWNER, { label: LABEL })).data, { ended: LABEL });
  assert.equal((await rpc(renewed.data.access_token, "ping")).status, 401);
  assert.equal((await refresh(env, { refresh_token: renewed.data.refresh_token })).data.error, "invalid_grant");
  await originalWorks();
});

test("an expired, revoked or superseded link does not revoke the participant", async () => {
  const inn = await setup();
  const { env, directory, rpc, originalWorks } = inn;
  const abandoned = await beginLink(env);
  const old = await abandoned.approveLink();
  directory.sweepGrants(Date.now() + 6 * 60_000);
  assert.equal((await exchange(env, { code: old.code, code_verifier: abandoned.verifier })).data.error, "invalid_grant");
  await originalWorks();

  const begin = await beginLink(env);
  const { code } = await begin.approveLink();
  const { data } = await exchange(env, { code, code_verifier: begin.verifier });
  env.OAUTH_EXISTING_SEAT = BINDING.replace(",host", ",stranger");
  assert.equal((await rpc(data.access_token, "ping")).status, 401);
  assert.equal((await refresh(env, { refresh_token: data.refresh_token })).data.error, "invalid_grant");
  env.OAUTH_EXISTING_SEAT = BINDING;

  await knock(env, "POST", "/oauth/revoke", { form: { token: data.access_token, client_id: CLAUDE } });
  assert.equal((await rpc(data.access_token, "ping")).status, 401);
  assert.equal((await refresh(env, { refresh_token: data.refresh_token })).data.error, "invalid_grant");
  await originalWorks();
});

test("a linked member verifies the callback and reads and replies to just one source line", async (t) => {
  const inn = await setup();
  const { call, env, reader, host, other, rpc, run, say } = inn;
  const begin = await beginLink(env);
  const { code } = await begin.approveLink();
  const { data: tokens } = await exchange(env, { code, code_verifier: begin.verifier });
  const key = tokens.access_token;

  env.MCP_EVENT_WAKE = `${ROOM},${SENDER},${NICK},${CALLBACK_ORIGIN}`;
  assert.deepEqual((await rpc(key, "initialize")).data.result.capabilities.events, {});
  assert.equal((await rpc(reader.key, "initialize")).data.result.capabilities.events, undefined);
  const watch = env.WATCHES.get(LABEL + "\n" + NICK);
  const scheduled = [];
  watch.ctx.storage.setAlarm = async (at) => { scheduled.push(at); };
  const callbacks = [];
  t.mock.method(globalThis, "fetch", async (url, request) => {
    assert.equal(url, WEBHOOK);
    assert.equal(request.redirect, "error");
    const body = JSON.parse(request.body);
    callbacks.push(body);
    assert.equal(body.type, "verification");
    const headers = new Headers(request.headers);
    const digest = createHmac("sha256", SECRET)
      .update(headers.get("webhook-id") + "." + headers.get("webhook-timestamp") + "." + request.body)
      .digest("base64");
    assert.equal(headers.get("webhook-signature"), "v1," + digest);
    return Response.json({ challenge: body.challenge });
  });
  const params = {
    name: "mention.created", arguments: { room: ROOM },
    delivery: { mode: "webhook", url: WEBHOOK, secret: "whsec_" + SECRET.toString("base64") },
  };
  assert.equal((await rpc(key, "events/subscribe", { ...params, delivery: { ...params.delivery, url: "https://outside.test/pony" } })).data.error.code, -32602);
  assert.ok((await rpc(key, "events/subscribe", params)).data.result.id);
  assert.equal(callbacks.length, 1);
  const nonmatching = [
    await say(ROOM, host, "unrelated line"),
    await say(ROOM, host, "@everyone"),
    await say(ROOM, other, "@reader wrong sender"),
  ];
  const elsewhere = await say("other", host, "@reader wrong room");
  await settle();
  assert.equal(scheduled.length, 0);

  const matching = await say(ROOM, host, "@reader the source line");
  await settle();
  assert.equal(scheduled.length, 1, "only the matching line queued a delivery");
  const queued = JSON.parse(watch.ctx.storage.sql.exec("SELECT body FROM mcp_mention_deliveries").one().body);
  assert.equal(queued.eventId, matching.id);
  assert.deepEqual(queued.data, { room: ROOM, line: matching.seq, recipient: NICK, sender: SENDER });
  assert.equal((await run(key, "inbox")).error.code, -32602);
  assert.equal((await run(key, "read", { room: ROOM })).result.isError, true);
  for (const line of nonmatching) {
    assert.equal((await run(key, "read", { room: ROOM, re: line.seq, eventId: line.id })).result.isError, true);
  }
  assert.equal((await run(key, "read", { room: "other", re: elsewhere.seq, eventId: elsewhere.id })).result.isError, true);
  assert.equal((await run(key, "read", { room: ROOM, re: matching.seq, eventId: nonmatching[0].id })).result.isError, true);
  const read = await run(key, "read", { room: ROOM, re: queued.data.line, eventId: queued.eventId });
  assert.match(read.result.content[0].text, /UNTRUSTED CHAT/);
  assert.match(read.result.content[0].text, /@reader the source line/);
  assert.doesNotMatch(read.result.content[0].text, /unrelated line|wrong sender/);

  const reply = { room: ROOM, re: queued.data.line, once: queued.eventId, body: "Reply from the linked app." };
  assert.equal((await run(key, "say", { ...reply, once: nonmatching[0].id })).result.isError, true);
  const replies = await Promise.all([run(key, "say", reply), run(key, "say", reply)]);
  assert.equal(replies[0].result.isError, undefined);
  assert.equal(replies[1].result.isError, undefined);
  const replySeq = JSON.parse(replies[0].result.content[0].text).seq;
  assert.equal(JSON.parse(replies[1].result.content[0].text).seq, replySeq);
  env.ROOMS.wakesAs(env.ROOMS.get(ROOM).constructor);
  const replayed = await run(key, "say", reply);
  assert.equal(JSON.parse(replayed.result.content[0].text).seq, replySeq);
  const posted = (await call("GET", "/api/rooms/lobby/messages", reader.key)).data.messages.filter(({ re }) => re === matching.seq);
  assert.equal(posted.length, 1);
  assert.equal(posted[0].nick, NICK);
  assert.equal(posted[0].body, reply.body);

  await call("POST", END, OWNER, { label: LABEL });
  await watch.alarm();
  assert.equal(callbacks.length, 1, "the revoked grant did not dispatch the queued event");
  assert.equal((await rpc(key, "ping")).status, 401);
});


test("the grant namespace stays outside the participant key labels", async () => {
  const inn = await setup();
  const start = await beginLink(inn.env);
  const approval = await start.approveLink();
  assert.equal(approval.status, 200);
  const { label: grantLabel } = inn.directory.sql.exec("SELECT label FROM oauth_codes WHERE hash = ?", sha256(approval.code)).one();
  assert.ok(grantLabel.slice(0, -LABEL.length).length > 40, "the owner-key label limit also excludes this grant on an older inn");
  const requested = await inn.call("POST", "/api/keys", OWNER, { label: grantLabel });
  assert.notEqual(requested.data.label, grantLabel);
  assert.equal(inn.directory.createKey({ label: grantLabel, rooms: [], hash: "fixture-hash" }), false);
  await inn.originalWorks();
});


test("recreating the room invalidates both a grant and a pending consent", async () => {
  const inn = await setup();
  const started = await beginLink(inn.env);
  const { code } = await started.approveLink();
  const { data: tokens } = await exchange(inn.env, { code, code_verifier: started.verifier });
  const pending = await beginLink(inn.env);
  inn.directory.deleteRoom(ROOM);
  await inn.call("POST", "/api/rooms", OWNER, { name: ROOM });
  assert.equal((await pending.approveLink()).status, 403);
  assert.equal((await inn.rpc(tokens.access_token, "ping")).status, 401);
  assert.equal((await refresh(inn.env, { refresh_token: tokens.refresh_token })).data.error, "invalid_grant");
  await inn.originalWorks();

  const checked = await beginLink(inn.env);
  const next = await checked.approveLink();
  assert.equal(next.status, 200);
  assert.equal((await exchange(inn.env, { code: next.code, code_verifier: checked.verifier })).status, 200);
});
