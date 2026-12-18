import assert from "node:assert/strict";
import { fork, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { membershipAuthority } from "./checkpoint.mjs";
import { relay } from "./relay.mjs";

async function listen(server, t) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(() => resolve())));
  return "http://127.0.0.1:" + server.address().port;
}

async function browserDevice(browser, origin, id, suite, configuration = {}) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const params = new URLSearchParams({ id, suite });
  if (configuration.publicKey) params.set("checkpointKey", configuration.publicKey);
  if (configuration.mode) params.set("mode", configuration.mode);
  await page.goto(origin + "/?" + params);
  await page.waitForFunction(() => !!globalThis.device, undefined, { timeout: 5000 });
  return (method, ...args) =>
    page.evaluate(({ method, args }) => globalThis.device[method](...args), { method, args });
}

function localCheckpointArgument({ publicKey, mode }) {
  return mode === "unguarded-control" ? ["--unguarded-control"] : publicKey ? [publicKey] : [];
}

function agentDevice(t, suite, configuration = {}) {
  const child = fork(new URL("./agent.mjs", import.meta.url), [suite, ...localCheckpointArgument(configuration)]);
  t.after(() => child.kill());
  return async (method, ...args) => {
    // Commands run serially in this fixture, so each response belongs to the only pending call.
    const response = new Promise((resolve, reject) => {
      const onMessage = (result) => {
        child.off("exit", onExit);
        if (result.error) reject(new Error(result.error));
        else resolve(result.value);
      };
      const onExit = (code) => {
        child.off("message", onMessage);
        reject(new Error("Agent exited with code " + code));
      };
      child.once("message", onMessage);
      child.once("exit", onExit);
    });
    child.send({ method, args });
    return response;
  };
}

function openMlsDevice(t, configuration = {}) {
  const child = spawn("./openmls-peer/target/debug/pony-openmls-proof", localCheckpointArgument(configuration), {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  t.after(() => child.kill());
  return async (method, ...args) => {
    await new Promise((resolve, reject) => {
      child.stdin.write(JSON.stringify({ method, args }) + "\n", (error) =>
        error ? reject(error) : resolve());
    });
    const reply = await replies.next();
    assert.equal(reply.done, false, "OpenMLS peer exited before replying");
    const { value, error } = JSON.parse(reply.value);
    if (error) throw new Error(error);
    return value;
  };
}

function withCheckpoint(call, checkpoint) {
  if (!checkpoint) return call;
  return async (method, ...args) => {
    if (method !== "send") return call(method, ...args);
    const nonce = await call("beginSend");
    const url = new URL("/checkpoint", checkpoint.origin);
    url.searchParams.set("nonce", nonce);
    let signed = null;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (response.ok) signed = await response.json();
    } catch {
      // Each endpoint fails closed when the transport cannot supply a usable response.
    }
    return call("send", args[0], signed);
  };
}

const unguardedControl = { mode: "unguarded-control" };
const classical = "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519";
const experimental = "MLS_256_XWING_AES256GCM_SHA256_MLDSA65";

async function exerciseChat(t, suite, expectedSuiteId, useOpenMls = false, useCheckpoint = false) {
  const directory = await mkdtemp(join(tmpdir(), "pony-mls-proof-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const authority = useCheckpoint ? membershipAuthority() : null;
  const checkpoint = authority && { publicKey: authority.publicKey, origin: await listen(authority.server, t) };
  const relayUrl = await listen(relay(directory, authority?.currentCheckpoint), t);
  const bundle = await build({
    entryPoints: ["browser.mjs"], bundle: true, write: false, format: "esm", platform: "browser",
  });
  const origin = await listen(createServer((request, response) => {
    if (request.url === "/browser.js") {
      response.writeHead(200, { "content-type": "text/javascript" }).end(bundle.outputFiles[0].text);
    } else {
      response.writeHead(200, { "content-type": "text/html" }).end('<script type="module" src="/browser.js"></script>');
    }
  }), t);
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());

  const configuration = checkpoint ?? unguardedControl;
  const owner = withCheckpoint(await browserDevice(browser, origin, "owner-browser", suite, configuration), checkpoint);
  const second = withCheckpoint(await browserDevice(browser, origin, "second-browser", suite, configuration), checkpoint);
  const outsider = await browserDevice(browser, origin, "agent-runtime", suite);
  const newAgent = (options) => useOpenMls ? openMlsDevice(t, options) : agentDevice(t, suite, options);
  const agent = withCheckpoint(newAgent(configuration), checkpoint);
  for (const device of [owner, second, agent]) {
    assert.equal(await device("suiteId"), expectedSuiteId);
  }

  // Only public signature keys cross this fixture's out-of-band enrollment channel.
  const pins = await Promise.all([owner("publicIdentity"), second("publicIdentity"), agent("publicIdentity")]);
  for (const device of [owner, second, agent]) await device("pin", pins);
  await outsider("pin", [await outsider("publicIdentity")]);
  await outsider("create", "unrelated-group");
  const group = "synthetic-private-chat";
  await owner("create", group);

  let frameId = 0;
  async function viaRelay(wire) {
    const address = relayUrl + "/frames/" + ++frameId;
    const body = Buffer.from(wire, "base64");
    const write = await fetch(address, { method: "POST", body });
    assert.equal(write.status, 201);
    const read = await fetch(address);
    assert.equal(read.status, 200);
    const stored = Buffer.from(await read.arrayBuffer());
    assert.deepEqual(stored, body);
    return stored.toString("base64");
  }

  await t.test("signed KeyPackage with a substituted device key is refused", async () => {
    const substituted = await viaRelay(await outsider("keyPackage"));
    await assert.rejects(owner("add", substituted), /Unpinned device key/);
  });

  if (suite === experimental) {
    await t.test("the experimental room refuses a classical device KeyPackage", async () => {
      const olderDevice = openMlsDevice(t);
      assert.equal(await olderDevice("suiteId"), 1);
      const classicalPackage = await viaRelay(await olderDevice("keyPackage"));
      await assert.rejects(owner("add", classicalPackage), /Wrong MLS cipher suite/);
    });
  }

  const first = await owner("add", await viaRelay(await agent("keyPackage")));
  await viaRelay(first.commit);
  const agentWelcome = await viaRelay(first.welcome);
  await assert.rejects(outsider("join", agentWelcome, group));
  await agent("join", agentWelcome, group);
  if (authority) authority.publish(await owner("membershipCheckpoint"));

  const oldText = "pony-fixture-before-device-add-4991";
  const ownerText = "pony-fixture-browser-to-agent-9317";
  const agentText = "pony-fixture-agent-to-browser-2844";
  const staleText = "pony-fixture-withheld-removal-5352";
  const freshText = "pony-fixture-updated-native-sender-9368";
  const afterText = "pony-fixture-after-device-removal-7542";
  if (authority) await t.test("browser and agent without a verification key emit no frame", async () => {
    const browserWithoutKey = await browserDevice(browser, origin, "without-checkpoint", suite);
    const agentWithoutKey = newAgent();
    await browserWithoutKey("create", group);
    if (!useOpenMls) await agentWithoutKey("create", group);
    const before = (await readdir(directory)).length;
    for (const sender of [browserWithoutKey, agentWithoutKey]) {
      await assert.rejects(async () => viaRelay(await sender("send", staleText)), /Checkpoint verification key required/);
    }
    assert.equal((await readdir(directory)).length, before);
  });
  const oldFrame = await viaRelay(await owner("send", oldText));
  assert.deepEqual(await agent("receive", oldFrame), { text: oldText, sender: 0 });

  const added = await owner("add", await viaRelay(await second("keyPackage")));
  assert.equal(await agent("receive", await viaRelay(added.commit)), null);
  await second("join", await viaRelay(added.welcome), group);
  if (authority) authority.publish(await owner("membershipCheckpoint"));
  await t.test("a newly admitted device cannot decrypt an earlier epoch", async () => {
    await assert.rejects(second("receive", oldFrame));
  });

  await t.test("browser and agent decrypt across the relay and reject tampering and replay", async () => {
    const ownerFrame = await viaRelay(await owner("send", ownerText));
    const tampered = Buffer.from(ownerFrame, "base64");
    tampered[tampered.length - 1] ^= 1;
    await assert.rejects(agent("receive", await viaRelay(tampered.toString("base64"))));
    assert.deepEqual(await agent("receive", ownerFrame), { text: ownerText, sender: 0 });
    assert.deepEqual(await second("receive", ownerFrame), { text: ownerText, sender: 0 });
    await assert.rejects(agent("receive", ownerFrame));
    await assert.rejects(outsider("receive", ownerFrame));

    const reply = await viaRelay(await agent("send", agentText));
    assert.deepEqual(await owner("receive", reply), { text: agentText, sender: 1 });
    assert.deepEqual(await second("receive", reply), { text: agentText, sender: 1 });
  });

  await t.test("the removed device retains old state and cannot decrypt the next epoch", async (removalTest) => {
    const inFlight = authority ? [
      await owner("send", staleText), await agent("send", staleText),
    ] : [];
    const removed = await owner("remove", 2, "second-browser");
    const removal = await viaRelay(removed.commit);
    assert.equal(removed.welcome, null);
    if (authority) await removalTest.test("the sender refuses stale, replayed and unavailable membership before relay write", async () => {
      const oldSigned = authority.lastResponse();
      assert.ok(oldSigned, "The authority issued the previous accepted checkpoint");
      authority.publish(await owner("membershipCheckpoint"));
      const before = (await readdir(directory)).length;
      async function refuse(senders, reason) {
        for (const sender of senders) {
          await assert.rejects(async () => viaRelay(await sender("send", staleText)), reason);
        }
        assert.equal((await readdir(directory)).length, before);
      }
      await refuse([second, agent], /Checkpoint membership mismatch/);
      authority.replay(oldSigned);
      await refuse([owner, second, agent], /Checkpoint challenge mismatch/);
      authority.replay({ ...oldSigned, payload: oldSigned.payload + " " });
      await refuse([owner, second, agent], /Checkpoint signature invalid/);
      authority.replay(null);
      authority.setAvailable(false);
      await refuse([owner, second, agent], /Checkpoint unavailable/);
      authority.setAvailable(true);
      assert.equal((await readdir(directory)).length, before);
    });
    if (authority) await removalTest.test("removal between encryption and append refuses the old epoch", async (raceTest) => {
      const before = (await readdir(directory)).length;
      for (const frame of inFlight) {
        const response = await fetch(relayUrl + "/frames/" + (frameId + 1), {
          method: "POST", body: Buffer.from(frame, "base64"),
        });
        assert.equal(response.status, 409);
        assert.equal(await response.text(), "Stale application epoch");
      }
      assert.equal((await readdir(directory)).length, before);
      await raceTest.test("negative control: bypassing append can still expose in-flight ciphertext", async () => {
        for (const [sender, frame] of inFlight.entries()) {
          assert.deepEqual(await second("receive", frame), { text: staleText, sender });
        }
      });
    });
    if (useOpenMls && !authority) await removalTest.test("withholding removal exposes stale sends to the removed device", async () => {
      const stale = await viaRelay(await agent("send", staleText));
      // Withholding the commit leaves both devices in the preceding epoch.
      assert.deepEqual(await second("receive", stale), { text: staleText, sender: 1 });
      await assert.rejects(owner("receive", stale, { currentEpochOnly: true }), /Stale application epoch/);
    });
    assert.equal(await agent("receive", removal), null);
    if (authority) await removalTest.test("a signed checkpoint with the current epoch and wrong roster cannot authorize a send", async () => {
      const current = await owner("membershipCheckpoint");
      const before = (await readdir(directory)).length;
      authority.publish({ ...current, roster: [] });
      await assert.rejects(async () => viaRelay(await agent("send", staleText)), /Checkpoint membership mismatch/);
      assert.equal((await readdir(directory)).length, before);
      authority.publish(current);
    });
    // The removed device refuses to erase anything and can inspect the removal commit.
    // Leave its state intact for the first attempt, then also try processing the commit.
    const after = await viaRelay(await owner("send", afterText));
    assert.deepEqual(await agent("receive", after), { text: afterText, sender: 0 });
    if (useOpenMls || authority) {
      const fresh = await viaRelay(await agent("send", freshText));
      assert.deepEqual(await owner("receive", fresh, { currentEpochOnly: true }), { text: freshText, sender: 1 });
      await assert.rejects(second("receive", fresh));
    }
    await assert.rejects(second("receive", after));
    try {
      await second("receive", removal);
    } catch {
      // A failed removal commit is allowed for the excluded receiver.
    }
    await assert.rejects(second("receive", after));
    await assert.rejects(outsider("receive", after));
  });

  await t.test("relay disk records contain MLS frames without fixture body text", async () => {
    const files = await readdir(directory);
    assert.equal(files.length, frameId);
    for (const name of files) {
      const record = await readFile(join(directory, name));
      assert.ok(record.length > 0);
      for (const plaintext of [oldText, ownerText, agentText, afterText, staleText, freshText]) {
        assert.equal(record.includes(Buffer.from(plaintext)), false);
      }
    }
  });
}

test("unguarded control: classical MLS browser and agent exchange", { timeout: 45_000 }, (t) =>
  exerciseChat(t, classical, 1));

test("unguarded control: experimental hybrid post-quantum MLS exchange", { timeout: 45_000 }, (t) =>
  exerciseChat(t, experimental, 0xf017));

test("unguarded control: RFC 9420 suite 1 interop with native OpenMLS", { timeout: 45_000 }, (t) =>
  exerciseChat(t, classical, 1, true));

test("guarded browser and native OpenMLS with an independent membership authority", { timeout: 45_000 }, (t) =>
  exerciseChat(t, classical, 1, true, true));

test("guarded browser and JavaScript agent with an independent membership authority", { timeout: 45_000 }, (t) =>
  exerciseChat(t, classical, 1, false, true));

test("guarded browser and JavaScript agent on the experimental hybrid suite", { timeout: 45_000 }, (t) =>
  exerciseChat(t, experimental, 0xf017, false, true));
