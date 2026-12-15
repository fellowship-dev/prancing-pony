import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { OWNER, seatsAt, settle } from "./inn.mjs";
import { innThatSignsIn, signedIn } from "./sign-in.mjs";

const secretBytes = Buffer.alloc(32, 11);
const callback = "https://callbacks.example.test/pony";
const params = {
  name: "mention.created", arguments: { room: "lobby" },
  delivery: { mode: "webhook", url: callback, secret: "whsec_" + secretBytes.toString("base64") },
};

test("one explicit mention from the configured sender reaches the verified cloud callback", async (t) => {
  const inn = await innThatSignsIn({ MCP_EVENT_WAKE: "lobby,maxfindel,galga,https://callbacks.example.test" });
  await inn.call("POST", "/api/rooms", OWNER, { name: "lobby" });
  await inn.call("POST", "/api/rooms", OWNER, { name: "other" });
  const seat = seatsAt(inn.call);
  const max = await seat("max", "maxfindel");
  const otherMember = await seat("other-member", "different");
  assert.ok(otherMember.key);
  const signed = await signedIn(inn, { name: "galga" });
  const key = signed.access_token;

  const rpc = (method, params = {}, bearer = key) => inn.call("POST", "/mcp", bearer, { jsonrpc: "2.0", id: 1, method, params });
  const run = (name, args) => rpc("tools/call", { name, arguments: args });
  assert.deepEqual((await rpc("initialize")).data.result.capabilities.events, {});
  assert.equal((await rpc("initialize", {}, otherMember.key)).data.result.capabilities.events, undefined);
  assert.deepEqual((await rpc("events/list")).data.result.events.map(({ name }) => name), ["mention.created"]);

  const delivery = [];
  let rejectOnce = false;
  let signOutOnDelivery = false;
  let unsubscribeOnDelivery = false;
  t.mock.method(globalThis, "fetch", async (url, request) => {
    assert.equal(url, callback);
    assert.equal(request.redirect, "error");
    const headers = new Headers(request.headers);
    const id = headers.get("webhook-id");
    const signed = createHmac("sha256", secretBytes).update(id + "." + headers.get("webhook-timestamp") + "." + request.body).digest("base64");
    assert.equal(headers.get("webhook-signature"), "v1," + signed);
    const body = JSON.parse(request.body);
    delivery.push({ id, body });
    if (body.type === "verification") return Response.json({ challenge: body.challenge });
    if (unsubscribeOnDelivery) {
      unsubscribeOnDelivery = false;
      await rpc("events/unsubscribe", params);
      return new Response(null, { status: 503 });
    }
    if (rejectOnce) { rejectOnce = false; return new Response(null, { status: 503 }); }
    if (signOutOnDelivery) inn.directory.endGrantTokens("galga");
    return new Response(null, { status: 200 });
  });
  assert.equal((await rpc("events/subscribe", { ...params, delivery: { ...params.delivery, url: "https://unapproved.example.test/callback" } })).data.error.code, -32602);
  assert.equal((await rpc("events/subscribe", { ...params, arguments: { room: "other" } })).data.error.code, -32602);
  const first = (await rpc("events/subscribe", params)).data.result;
  const again = (await rpc("events/subscribe", params)).data.result;
  assert.equal(again.id, first.id);
  assert.equal(delivery.length, 1, "refreshing the same callback reuses verification");

  const watch = inn.env.WATCHES.get("galga\ngalga");
  const alarms = [];
  watch.ctx.storage.setAlarm = async (at) => { alarms.push(at); };
  const say = (room, who, body) => inn.call("POST", "/api/rooms/" + room + "/messages", who.key, { as: who.as, body });
  await say("lobby", max, "ordinary line");
  await say("lobby", max, "@everyone");
  await say("lobby", otherMember, "@galga different sender");
  await say("other", max, "@galga different room");
  await settle();
  assert.deepEqual(alarms, []);

  const matching = (await say("lobby", max, "@galga test this private text stays at the inn")).data;
  await settle();
  assert.equal(alarms.length, 1);
  rejectOnce = true;
  await watch.alarm();
  assert.equal(delivery[1].id, matching.id);
  assert.equal(alarms.length, 2, "a transient failure left one retry");
  watch.ctx.storage.sql.exec("UPDATE mcp_mention_deliveries SET due = 0");
  await watch.alarm();
  await watch.alarm();
  assert.equal(delivery.length, 3);
  assert.deepEqual(delivery[2], delivery[1], "retry keeps the same signed event identity");
  assert.deepEqual(delivery[2].body.data, { room: "lobby", line: matching.seq, sender: "maxfindel", recipient: "galga" });
  assert.doesNotMatch(JSON.stringify(delivery[2]), /private text/);

  const who = JSON.parse((await run("hello", {})).data.result.content[0].text);
  const reply = { room: "lobby", as: who.as, re: matching.seq, once: matching.id, body: "Cloud wake canary received." };
  const firstReply = JSON.parse((await run("say", reply)).data.result.content[0].text);
  const nextReply = JSON.parse((await run("say", reply)).data.result.content[0].text);
  assert.equal(firstReply.seq, nextReply.seq);
  const replayed = (await inn.call("GET", "/api/rooms/lobby/messages", max.key)).data.messages;
  assert.equal(replayed.filter(({ re, body }) => re === matching.seq && body === reply.body).length, 1);

  await say("lobby", max, "@galga queued before unsubscribe");
  await settle();
  assert.deepEqual((await rpc("events/unsubscribe", params)).data.result, {});
  await watch.alarm();
  assert.equal(delivery.length, 3, "unsubscribe cancels a queued event");
  assert.equal((await rpc("events/subscribe", params)).data.result.id, first.id);
  assert.equal(delivery.length, 4, "a new subscription verifies the callback again");

  await say("lobby", max, "@galga queued during authorization");
  await settle();
  const generation = inn.directory.cloudMentionGeneration.bind(inn.directory);
  const auth = t.mock.method(inn.directory, "cloudMentionGeneration", async (request) => {
    auth.mock.restore();
    await rpc("events/unsubscribe", params);
    return generation(request);
  });
  await watch.alarm();
  assert.equal(delivery.length, 4, "unsubscribe during authorization prevents the callback");
  await rpc("events/subscribe", params);

  const canceled = (await say("lobby", max, "@galga queued during delivery")).data;
  await settle();
  unsubscribeOnDelivery = true;
  await watch.alarm();
  assert.equal(delivery.at(-1).id, canceled.id);
  assert.equal(watch.ctx.storage.sql.exec("SELECT due FROM mcp_mention_deliveries WHERE id = ?", canceled.id).one().due, null,
    "a failed in-flight callback cannot restore a canceled retry");
  await rpc("events/subscribe", params);
  await watch.alarm();
  assert.equal(delivery.length, 7, "a new subscription does not replay the canceled event");

  await say("lobby", max, "@galga first queued before sign-out");
  await say("lobby", max, "@galga second queued before sign-out");
  await settle();
  signOutOnDelivery = true;
  await watch.alarm();
  assert.equal(delivery.length, 8, "sign-out during delivery stops the next event already in the batch");
});
