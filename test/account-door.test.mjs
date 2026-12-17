import assert from "node:assert/strict";
import test from "node:test";
import connector from "../connector/src/index.ts";
import { homeServiceFixture, origin } from "./fixtures/home-service.mjs";

test("with sign-up on, the front door leads to it and a closed page offers the way there", async () => {
  const { edge, env, signIn } = homeServiceFixture();
  edge.HOME_ENABLED = env.HOME_ENABLED = "false";
  edge.HOME_SIGNUP_ONLY = env.HOME_SIGNUP_ONLY = "true";
  edge.HOME_ASSETS = { fetch: () => Promise.resolve(new Response("asset")) };
  const { cookie } = await signIn("door@example.test");
  const visit = (path, headers = {}, method = "GET") => connector.fetch(new Request(origin + path, {
    method, headers: { accept: "text/html,application/xhtml+xml", ...headers },
  }), edge);
  const front = await visit("/");
  assert.equal(front.status, 303);
  assert.equal(front.headers.get("location"), "/home");
  assert.equal((await visit("/", {}, "HEAD")).status, 303);

  for (const path of ["/login", "/home/agents", "/start", "/home.html"]) {
    const closed = await visit(path);
    const shown = await closed.text();
    assert.equal(closed.status, 404, path);
    assert.match(closed.headers.get("content-type"), /^text\/html/);
    assert.match(shown, /<h1>This page isn’t here<\/h1>/);
    assert.match(shown, /<a href="\/home">Create an account or sign in<\/a>/);
    assert.match(shown, /<link rel="stylesheet" href="\/app\/page\.css">/);
    assert.doesNotMatch(shown, /\bHome\b/);
  }
  for (const quiet of [await visit("/login", { accept: "*/*" }), await visit("/login", {}, "POST"),
    await connector.fetch(new Request("https://other.test/login", { headers: { accept: "text/html" } }), edge)]) {
    assert.equal(quiet.status, 404);
    assert.equal(await quiet.text(), "");
  }
  for (const path of ["/api/rooms", "/api", "/oauth/token", "/oauth/nope", "/.well-known/nope"]) {
    const scripted = await visit(path);
    assert.equal(scripted.status, 404, path);
    assert.equal(await scripted.text(), "", path);
  }
  const api = await visit("/api/home/agents");
  assert.equal(api.status, 404);
  assert.deepEqual(await api.json(), { error: "not found" });
  assert.equal((await visit("/mcp")).status, 401);

  const agents = await visit("/workspaces/agents", { cookie });
  const signedIn = await agents.text();
  assert.equal(agents.status, 200);
  assert.match(signedIn, /<h1>Agents aren’t open yet<\/h1>/);
  assert.match(signedIn, /Connecting your own agents to an account isn’t open yet\./);
  assert.match(signedIn, /<a href="\/home">Back to your account<\/a>/);
  assert.doesNotMatch(signedIn, /[Ss]ign in|Open Pony|\bHome\b/);
  const asBefore = async (headers) => {
    const answered = await visit("/workspaces/agents", headers);
    assert.equal(answered.status, 401);
    assert.match(await answered.text(), /<h1>Agent connections<\/h1><p>Sign in to Pony to manage your agent connections\.<\/p><p><a href="\/home">Open Pony<\/a><\/p>/);
  };
  await asBefore({});
  await asBefore({ cookie: "__Host-pony-home=" + "ab".repeat(32) });

  delete edge.HOME_SIGNUP_ONLY;
  await asBefore({ cookie });
  await asBefore({});
  for (const path of ["/", "/login"]) {
    const off = await visit(path);
    assert.equal(off.status, 404);
    assert.equal(await off.text(), "");
  }
});
