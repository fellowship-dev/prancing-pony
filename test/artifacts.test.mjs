import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { BrowserCommandTimeout, withBrowserCommandDeadline } from "./browser.mjs";
import { OWNER, makeEnv, seatsAt, serverOn, worker } from "./inn.mjs";

const INN = "https://pony.test";
const ARTIFACTS = "https://artifacts.pony.test";
const AN_ARTIFACT = "<!doctype html>\n<html><head><title>Release notes &amp; fixes</title></head><body><script>document.title = 1</script><a href=\"https://brightwater.example/release\">out</a></body></html>";
const OLD_ANSWER_FOR_A_FILE = "default-src 'none'; sandbox";
const A_SECOND_ARTIFACT = "<title>\n  The   second plan\u200b </title><p>two</p>";
const POLICY = "sandbox allow-scripts allow-forms; default-src 'none'; script-src 'unsafe-inline' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com data:; img-src data: blob:; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; frame-ancestors ";

async function innThatKeepsFiles(extra) {
  const env = makeEnv(extra);
  const kept = new Map();
  env.FILES = {
    put: async (key, bytes, options) => { kept.set(key, { bytes: new Uint8Array(bytes), ...options }); },
    get: async (key) => (kept.has(key) ? { body: kept.get(key).bytes, httpMetadata: kept.get(key).httpMetadata, customMetadata: kept.get(key).customMetadata } : null),
    head: async (key) => (kept.has(key) ? { httpMetadata: kept.get(key).httpMetadata, customMetadata: kept.get(key).customMetadata } : null),
    delete: async (key) => { kept.delete(key); },
  };
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  await call("POST", "/api/rooms", OWNER, { name: "vault", visibility: "private" });
  const seat = seatsAt(call);
  const sam = await seat("sam-gardener", "samwise");
  const pip = await seat("pip-took", "pippin", [], ["vault"]);
  const ask = (method, url, { key, body, type = "application/json", headers = {} } = {}) => worker.fetch(new Request(url, {
    method,
    body: body === undefined ? undefined : typeof body === "string" || body instanceof Uint8Array ? body : JSON.stringify(body),
    headers: { ...(body === undefined ? {} : { "content-type": type }), ...(key ? { authorization: "Bearer " + key } : {}), ...headers },
  }), env);
  const leave = async (who, room, name, { body = AN_ARTIFACT, type = "text/html" } = {}) => {
    const sent = await ask("POST", `${INN}/api/files?room=${room}&name=${encodeURIComponent(name)}`, { key: who.key, body, type });
    assert.equal(sent.status, 201, `${name} is left in ${room}`);
    return (await sent.json()).url;
  };
  const view = async (who, url, headers = {}) => {
    const answered = await ask("POST", `${INN}/api/files/view`, { key: who.key, body: { url }, headers });
    return { status: answered.status, headers: answered.headers, ...(await answered.json()) };
  };
  const versions = async (who, url) => {
    const answered = await ask("GET", `${INN}/api/files/versions?url=${encodeURIComponent(url)}`, { key: who.key });
    return { status: answered.status, ...(await answered.json()) };
  };
  return { env, call, kept, sam, pip, ask, leave, view, versions };
}

const innThatOpensArtifacts = (extra = {}) => innThatKeepsFiles({ ARTIFACT_ADDRESS: "artifacts.pony.test", ...extra });

const neverRunsHere = (answered, where) => {
  const runsNothing = answered.headers.get("content-security-policy") === OLD_ANSWER_FOR_A_FILE && answered.headers.get("x-content-type-options") === "nosniff";
  const isHtml = (answered.headers.get("content-type") || "").includes("html");
  const isHandedOver = (answered.headers.get("content-disposition") || "").startsWith("attachment");
  assert.ok(answered.status !== 200 || (runsNothing && (!isHtml || isHandedOver)), `${where}: the inn's own address hands HTML over as a download that runs nothing, or does not answer it`);
};

test("with no artifact address set, an .html file is the download it was, and the inn says nothing of artifacts", async () => {
  const { sam, ask, leave, view, versions, call } = await innThatKeepsFiles();
  const url = await leave(sam, "lobby", "notes.html");
  const asked = await ask("GET", url, { key: sam.key });
  assert.equal(asked.status, 200);
  assert.equal(await asked.text(), AN_ARTIFACT, "the bytes are the file's own, with nothing added");
  assert.deepEqual(
    ["content-type", "content-disposition", "x-content-type-options", "content-security-policy", "cross-origin-resource-policy", "cache-control", "vary"].map((name) => asked.headers.get(name)),
    ["text/html", 'attachment; filename="notes.html"', "nosniff", OLD_ANSWER_FOR_A_FILE, "cross-origin", "private, no-cache", "authorization"],
  );
  assert.equal("artifact_address" in (await call("GET", "/api/info")).data, false, "the inn names no artifact address");
  assert.equal((await view(sam, url)).status, 404, "no view link is made");
  assert.equal((await versions(sam, url)).status, 404, "and no versions are listed");
  const elsewhere = await ask("GET", `${ARTIFACTS}/api/info`);
  assert.equal(elsewhere.status, 200, "a request under any other host name is answered as the inn, as before");
  const page = await ask("GET", `${INN}/`, { headers: { accept: "text/html" } });
  assert.equal(page.headers.get("content-security-policy"), null, "the inn's own page is served as it was");
});

test("an artifact address needs a files bucket and a host name, or the inn opens no artifacts", async () => {
  for (const ARTIFACT_ADDRESS of ["", "artifacts.pony.test/v", "not a host", "ftp://artifacts.pony.test", "https://artifacts.pony.test/?x=1"]) {
    const { call } = await innThatKeepsFiles({ ARTIFACT_ADDRESS });
    assert.equal("artifact_address" in (await call("GET", "/api/info")).data, false, `ARTIFACT_ADDRESS=${ARTIFACT_ADDRESS}`);
  }
  const noBucket = serverOn(makeEnv({ ARTIFACT_ADDRESS: "artifacts.pony.test" }));
  assert.equal("artifact_address" in (await noBucket("GET", "/api/info")).data, false, "an inn that keeps no files opens no artifacts");
  for (const [ARTIFACT_ADDRESS, read] of [["artifacts.pony.test", ARTIFACTS], ["https://artifacts.pony.test/", ARTIFACTS], ["http://localhost:8788", "http://localhost:8788"]]) {
    const { call } = await innThatKeepsFiles({ ARTIFACT_ADDRESS });
    assert.equal((await call("GET", "/api/info")).data.artifact_address, read);
  }
});

test("a view crosses gzipped by the inn itself when the browser takes gzip, since no-transform stops Cloudflare doing it, and whole when it does not", async () => {
  const { sam, ask, leave, view } = await innThatOpensArtifacts();
  const url = await leave(sam, "lobby", "notes.html");
  const link = (await view(sam, url)).view;
  const whole = await ask("GET", link);
  assert.deepEqual([whole.status, whole.headers.get("content-encoding"), whole.headers.get("vary")], [200, null, "accept-encoding"], "a browser that names no encoding gets the page as it is");
  const page = await whole.text();
  for (const taken of ["gzip", "br, GZIP;q=0.8", "gzip, deflate, br, zstd"]) {
    const pressed = await ask("GET", link, { headers: { "accept-encoding": taken } });
    assert.deepEqual([pressed.status, pressed.headers.get("content-encoding"), pressed.headers.get("vary"), pressed.headers.get("cache-control")], [200, "gzip", "accept-encoding", "private, no-store, no-transform"], taken);
    assert.equal(gunzipSync(Buffer.from(await pressed.arrayBuffer())).toString("utf8"), page, `${taken}: unpressed, it is the same page`);
  }
  for (const refused of ["identity", "br", "gzip;q=0", "gzip; q=0.0, br"]) {
    const plain = await ask("GET", link, { headers: { "accept-encoding": refused } });
    assert.deepEqual([plain.headers.get("content-encoding"), await plain.text()], [null, page], refused);
  }
});

test("a view link opens the artifact at the artifact address with the headers that stop fetch, forms, storage and framing, and sets no cookie", async () => {
  const { sam, ask, leave, view } = await innThatOpensArtifacts();
  const url = await leave(sam, "lobby", "notes.html");
  const made = await view(sam, url);
  assert.equal(made.status, 200);
  assert.equal(made.expires_in, 60, "the link's life is told in seconds");
  assert.equal(made.headers.get("cache-control"), "no-store");
  assert.match(made.view, /^https:\/\/artifacts\.pony\.test\/v\/[A-Za-z0-9_-]{40,}$/);

  const opened = await ask("GET", made.view);
  assert.equal(opened.status, 200);
  assert.deepEqual(
    Object.fromEntries(["content-type", "content-security-policy", "permissions-policy", "referrer-policy", "x-content-type-options", "cross-origin-opener-policy", "cache-control", "x-dns-prefetch-control"].map((name) => [name, opened.headers.get(name)])),
    {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": POLICY + INN,
      "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "cross-origin-opener-policy": "same-origin",
      "cache-control": "private, no-store, no-transform",
      "x-dns-prefetch-control": "off",
    },
  );
  const policy = opened.headers.get("content-security-policy");
  assert.equal(policy.split(";")[0], "sandbox allow-scripts allow-forms", "the sandbox gives scripts and forms and nothing else: no same origin, so no storage and no cookie");
  for (const never of ["webrtc", "allow-same-origin", "allow-popups", "allow-top-navigation", "allow-modals", "allow-downloads", "*", "'unsafe-eval'"]) assert.equal(policy.includes(never), false, `the policy never says ${never}`);
  assert.equal(opened.headers.get("set-cookie"), null, "no cookie is set");
  assert.equal(opened.headers.get("access-control-allow-origin"), null, "no other site reads the artifact with a script");
  assert.equal(opened.headers.get("content-disposition"), null);

  const served = await opened.text();
  assert.ok(served.startsWith("<!doctype html><script>"), "the inn's own script comes right after the doctype, so the artifact keeps its mode");
  assert.ok(served.endsWith(AN_ARTIFACT.slice("<!doctype html>".length)), "and the file follows whole");
  assert.ok(served.includes(`const room=${JSON.stringify(INN)};`), "the script tells only the page that asked");

  const again = await ask("GET", made.view);
  assert.equal(again.status, 200, "the link opens again within its minute, as for Open in its own tab");
});

test("a view link carries no key, and the artifact address reads none: a key sent there opens nothing", async () => {
  const { sam, kept, ask, leave, view } = await innThatOpensArtifacts();
  const url = await leave(sam, "lobby", "notes.html");
  const { view: link } = await view(sam, url);
  const token = link.split("/v/")[1];
  const shown = Buffer.from(token, "base64url").toString("latin1");
  const hash = createHash("sha256").update(sam.key).digest();
  for (const [what, secret] of [["the key", sam.key], ["the key's hash", hash.toString("hex")], ["the key's hash as bytes", hash.toString("latin1")], ["the key's label", sam.label], ["the file", [...kept.keys()][0]]]) {
    assert.equal(link.includes(secret) || shown.includes(secret), false, `the link does not show ${what}`);
  }
  const withAKey = await ask("GET", link, { key: sam.key, headers: { cookie: "key=" + sam.key } });
  const without = await ask("GET", link);
  assert.equal(await withAKey.text(), await without.text(), "a key or a cookie sent with the link changes nothing");
  assert.equal(withAKey.headers.get("vary"), "accept-encoding", "the answer varies by encoding only, never by a key");

  const path = new URL(url).pathname;
  const knocks = [["GET", "/"], ["GET", "/api/info"], ["GET", "/api/rooms"], ["POST", "/api/rooms"], ["GET", path], ["POST", "/api/files/view"], ["POST", "/mcp"], ["GET", "/join/abc"], ["GET", "/v/"], ["GET", "/v/" + "A".repeat(60)], ["POST", new URL(link).pathname], ["HEAD", new URL(link).pathname], ["OPTIONS", "/api/rooms"], ["GET", "/v/x/.." + path], ["GET", new URL(link).pathname + "/"]];
  for (const [method, at] of knocks) {
    for (const key of [OWNER, sam.key]) {
      const answered = await ask(method, ARTIFACTS + at, { key, ...(method === "POST" ? { body: { url } } : {}), headers: { accept: "text/html" } });
      assert.equal(answered.status, 404, `${method} ${at} at the artifact address`);
      assert.equal(answered.headers.get("set-cookie"), null);
      assert.equal(answered.headers.get("access-control-allow-origin"), null);
      assert.equal((answered.headers.get("content-type") || "").includes("html"), false, `${method} ${at} answers no HTML`);
    }
  }
});

test("a view link stops after 60 seconds, and one that was changed or made by another inn never opens", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { sam, ask, leave, view } = await innThatOpensArtifacts();
  const url = await leave(sam, "lobby", "notes.html");
  const { view: link } = await view(sam, url);
  t.mock.timers.tick(59_000);
  assert.equal((await ask("GET", link)).status, 200, "59 seconds on, it opens");
  t.mock.timers.tick(1_000);
  const late = await ask("GET", link);
  assert.equal(late.status, 404, "60 seconds on, it does not");
  assert.equal(late.headers.get("cache-control"), "private, no-store, no-transform", "a refusal is no-transform too, so Cloudflare adds no script of its own to anything the artifact address answers");
  assert.equal((late.headers.get("content-type") || "").includes("html"), false);
  t.mock.timers.tick(3_600_000);
  assert.equal((await ask("GET", link)).status, 404);

  const fresh = (await view(sam, url)).view;
  const token = fresh.split("/v/")[1];
  for (const at of [0, 5, 20, token.length - 3]) {
    const changed = token.slice(0, at) + (token[at] === "A" ? "B" : "A") + token.slice(at + 1);
    assert.equal((await ask("GET", `${ARTIFACTS}/v/${changed}`)).status, 404, `one letter changed at ${at}`);
  }
  assert.equal((await ask("GET", `${ARTIFACTS}/v/${token.slice(0, -4)}`)).status, 404, "cut short");

  const other = await innThatOpensArtifacts({ INN_KEY: "22".repeat(32) });
  const theirs = (await other.view(other.sam, await other.leave(other.sam, "lobby", "notes.html"))).view;
  assert.equal((await other.ask("GET", theirs)).status, 200);
  assert.equal((await ask("GET", theirs)).status, 404, "a link another inn made opens nothing here");
});

test("a view link is made only for a key that reads the file's room, and is checked again when it is opened", async () => {
  const { call, sam, pip, ask, leave, view, versions } = await innThatOpensArtifacts();
  const secret = await leave(pip, "vault", "plan.html");
  assert.equal((await view(sam, secret)).status, 404, "a key that does not read the room gets no link");
  assert.equal((await versions(sam, secret)).status, 404, "and no versions");
  assert.equal((await ask("POST", `${INN}/api/files/view`, { body: { url: secret } })).status, 401, "nor does a caller with no key");
  assert.equal((await view(sam, `${INN}/files/${"ab".repeat(16)}/gone.html`)).status, 404, "a file that is not there");

  const ended = (await view(pip, secret)).view;
  assert.equal((await ask("GET", ended)).status, 200);
  assert.equal((await call("POST", "/api/keys/revoke", OWNER, { label: pip.label })).status, 200);
  assert.equal((await ask("GET", ended)).status, 404, "once the key ends, a link it was given opens nothing");

  const open = await leave(sam, "lobby", "notes.html");
  const removed = (await view(sam, open)).view;
  assert.equal((await call("POST", "/api/files/remove", sam.key, { url: open })).status, 200);
  assert.equal((await ask("GET", removed)).status, 404, "once the file is removed, so does a link to it");

  const kept = await leave(sam, "lobby", "later.html");
  const deleted = (await view(sam, kept)).view;
  assert.equal((await call("POST", "/api/rooms/lobby/delete", OWNER, {})).status, 200);
  assert.equal((await ask("GET", deleted)).status, 404, "and once the room is deleted");
});

test("a guest at an open door opens a public room's artifact and no private room's", async () => {
  const { pip, sam, ask, leave } = await innThatOpensArtifacts({ OPEN_DOOR: "true" });
  const asGuest = async (url) => {
    const answered = await ask("POST", `${INN}/api/files/view`, { body: { url } });
    return { status: answered.status, ...(await answered.json()) };
  };
  const made = await asGuest(await leave(sam, "lobby", "notes.html"));
  assert.equal(made.status, 200);
  assert.equal((await ask("GET", made.view)).status, 200);
  assert.equal((await asGuest(await leave(pip, "vault", "plan.html"))).status, 404);
});

test("with an artifact address set, the inn's own address still never runs a file, whatever its name, type or path", async () => {
  const { sam, ask, leave, view } = await innThatOpensArtifacts();
  const crafted = [["notes.html", "text/html"], ["NOTES.HTML", "text/html; charset=utf-8"], ["notes.html", "image/png"], ["notes.html", "text/plain"], ["notes.png", "text/html"], ["notes.html.png", "text/html"], ["a/../notes.html", "application/xhtml+xml"], ["notes.svg", "image/svg+xml"], ["notes.html", "TEXT/HTML ; x=1"], ["..html", "text/html"]];
  for (const [name, type] of crafted) {
    const url = await leave(sam, "lobby", name, { type });
    const path = new URL(url).pathname;
    for (const at of [path, path + "/", path + "?as=x&download=0", path.replace("/files/", "/files//"), path + "%2f..", "/v" + path, path.replace("/files/", "/v/")]) {
      for (const accept of ["text/html", "*/*"]) neverRunsHere(await ask("GET", INN + at, { key: sam.key, headers: { accept } }), `${name} as ${type} at ${at}`);
    }
  }
  const link = (await view(sam, await leave(sam, "lobby", "notes.html"))).view;
  const atTheInn = await ask("GET", INN + new URL(link).pathname, { key: sam.key, headers: { accept: "text/html" } });
  assert.equal(atTheInn.status, 404, "a view link's path at the inn's own address opens nothing");
  assert.equal((await view(sam, await leave(sam, "lobby", "notes.png", { type: "text/html" }))).status, 400, "a file opens as an artifact by its name, .html, whatever type it was left with");
  assert.equal((await view(sam, await leave(sam, "lobby", "notes.htm"))).status, 400);
  const shouted = await ask("GET", (await view(sam, await leave(sam, "lobby", "NOTES.HTML", { type: "image/png" }))).view);
  assert.equal(shouted.headers.get("content-type"), "text/html; charset=utf-8", "at the artifact address an artifact is always HTML, under the sandbox");
  assert.ok(shouted.headers.get("content-security-policy").startsWith("sandbox allow-scripts allow-forms;"));
});

test("only the page that asked for the link may frame the artifact, and the inn's own page is framed by nobody and frames nothing else", async () => {
  const { sam, ask, leave, view } = await innThatOpensArtifacts();
  const url = await leave(sam, "lobby", "notes.html");
  const framedBy = async (origin) => (await ask("GET", (await view(sam, url, origin === undefined ? {} : { origin })).view)).headers.get("content-security-policy").split("frame-ancestors ")[1];
  assert.equal(await framedBy(undefined), INN, "asked with no Origin, the inn's own address");
  assert.equal(await framedBy(INN), INN);
  assert.equal(await framedBy("https://inns.example"), "https://inns.example", "a page at another address that holds the key frames what it asked for");
  for (const crafted of ["null", "*", "https://evil.example; script-src *", "https://evil.example https://also.example", "javascript:alert(1)", "data:text/html,x", "'self'"]) {
    const allowed = await framedBy(crafted);
    assert.match(allowed, /^https:\/\/(pony\.test|evil\.example)$/, `Origin: ${crafted} names one address and adds nothing to the policy`);
  }
  const page = await ask("GET", `${INN}/`, { headers: { accept: "text/html" } });
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("content-security-policy"), `frame-ancestors 'none'; frame-src ${ARTIFACTS}`, "no site frames the inn's own page, and a frame in it goes nowhere but the artifact address");
});

test("a paused inn still opens an artifact, since opening one changes nothing", async () => {
  const { sam, ask, leave, view, env } = await innThatOpensArtifacts();
  const url = await leave(sam, "lobby", "notes.html");
  env.PAUSED = "true";
  const made = await view(sam, url);
  assert.equal(made.status, 200);
  assert.equal((await ask("GET", made.view)).status, 200);
});

test("a file of the same name left in the same room is the next version, and each copy says who left it, its title and whether it was removed", async () => {
  const { call, sam, pip, leave, versions } = await innThatOpensArtifacts();
  const first = await leave(sam, "vault", "plan.html").catch(() => null);
  assert.equal(first, null, "a key leaves an artifact only in a room it reads");
  const one = await leave(pip, "vault", "plan.html");
  const two = await leave(pip, "vault", "plan.html", { body: A_SECOND_ARTIFACT });
  const elsewhere = await leave(sam, "lobby", "plan.html", { body: "<p>no title</p>" });

  const listed = await versions(pip, one);
  assert.equal(listed.status, 200);
  assert.deepEqual([listed.name, listed.room, listed.version, listed.of], ["plan.html", "vault", 1, 2]);
  assert.deepEqual(listed.versions.map((copy) => [copy.version, copy.url, copy.by, copy.bytes, copy.title, "removed" in copy]), [
    [2, two, "pippin", Buffer.byteLength(A_SECOND_ARTIFACT), "The second plan", false],
    [1, one, "pippin", AN_ARTIFACT.length, "Release notes & fixes", false],
  ]);
  assert.ok(listed.versions.every((copy) => Number.isInteger(copy.at)));
  assert.equal((await versions(pip, two)).version, 2);

  const alone = await versions(sam, elsewhere);
  assert.deepEqual([alone.room, alone.version, alone.of, alone.versions[0].title, alone.versions[0].by], ["lobby", 1, 1, null, "samwise"], "a file of that name in another room is no version of this one");

  assert.equal((await call("POST", "/api/files/remove", pip.key, { url: one })).status, 200);
  const after = await versions(pip, two);
  assert.deepEqual(after.versions.map((copy) => [copy.version, copy.removed?.by ?? null]), [[2, null], [1, "pippin"]], "a removed copy keeps its number and says who removed it");
  assert.equal((await versions(pip, one)).version, 1, "and its own link still lists the versions, for the card left behind");
  assert.equal((await versions(sam, one)).status, 404, "to a key that reads the room only");
  assert.equal((await versions(pip, `${INN}/files/${"ab".repeat(16)}/gone.html`)).status, 404);
  assert.equal((await versions(pip, `${INN}/files/${"ab".repeat(16)}/map.png`)).status, 400, "a picture has no versions");
});

test("an artifact left before the inn kept a record of it is recorded when its card is first drawn or it is first opened, and its versions count from then", async () => {
  const inn = await innThatKeepsFiles();
  const first = await inn.leave(inn.sam, "lobby", "old.html");
  const second = await inn.leave(inn.sam, "lobby", "old.html", { body: A_SECOND_ARTIFACT });
  inn.env.ARTIFACT_ADDRESS = "artifacts.pony.test";
  const listed = await inn.versions(inn.sam, first);
  assert.deepEqual([listed.status, listed.version, listed.of], [200, 1, 1]);
  assert.deepEqual([listed.versions[0].url, listed.versions[0].by, listed.versions[0].bytes, listed.versions[0].title], [first, null, AN_ARTIFACT.length, "Release notes & fixes"], "who left it was not kept, so by is null");
  assert.equal((await inn.ask("GET", (await inn.view(inn.sam, second)).view)).status, 200, "opening the other copy records it too");
  const both = await inn.versions(inn.sam, first);
  assert.deepEqual([both.of, both.versions.map((copy) => copy.url)], [2, [second, first]]);
  const third = await inn.leave(inn.sam, "lobby", "old.html");
  assert.deepEqual([(await inn.versions(inn.sam, third)).version, (await inn.versions(inn.sam, third)).of], [3, 3]);
});

test("a fault in keeping the record does not fail the upload, the view or the removal: the file is left, opens, and is recorded when the directory answers again", async () => {
  const inn = await innThatOpensArtifacts();
  const directory = inn.env.DIRECTORY.get("directory");
  const works = { left: directory.artifactWasLeft, copies: directory.copiesOfTheArtifact, removed: directory.artifactWasRemoved };
  const broken = () => { throw new Error("the directory's disk is full"); };
  const logged = [];
  const said = console.error;
  console.error = (...words) => logged.push(words.join(" "));
  try {
    directory.artifactWasLeft = broken;
    const url = await inn.leave(inn.sam, "lobby", "notes.html");
    assert.equal(inn.kept.size, 1, "the file is kept");
    directory.copiesOfTheArtifact = broken;
    directory.artifactWasRemoved = broken;
    const listed = await inn.versions(inn.sam, url);
    assert.deepEqual([listed.status, listed.of, listed.versions[0].bytes], [200, 1, null], "its card is drawn from the file alone");
    assert.equal((await inn.ask("GET", (await inn.view(inn.sam, url)).view)).status, 200, "it opens");
    const gone = await inn.leave(inn.sam, "lobby", "gone.html");
    assert.equal((await inn.call("POST", "/api/files/remove", inn.sam.key, { url: gone })).status, 200, "and a file is removed");
    assert.ok(logged.some((line) => line.includes("pony-fault") && line.includes("disk is full")), "the fault is logged");
    Object.assign(directory, { artifactWasLeft: works.left, copiesOfTheArtifact: works.copies, artifactWasRemoved: works.removed });
    const after = await inn.versions(inn.sam, url);
    assert.deepEqual([after.of, after.versions[0].bytes, after.versions[0].title], [1, AN_ARTIFACT.length, "Release notes & fixes"], "the record is made on the next look");
  } finally {
    console.error = said;
  }
});

test("the artifact address is told by its host name: another port, capitals or a last dot do not make it the inn", async () => {
  const { sam, ask, leave, view } = await innThatOpensArtifacts();
  const link = (await view(sam, await leave(sam, "lobby", "notes.html"))).view;
  const path = new URL(link).pathname;
  for (const host of ["artifacts.pony.test:8443", "ARTIFACTS.Pony.Test", "artifacts.pony.test.", "artifacts.pony.test.:8443", "artifacts.pony.test:80"]) {
    for (const scheme of ["https", "http"]) {
      const asInn = await ask("GET", `${scheme}://${host}/api/info`, { key: OWNER });
      assert.equal(asInn.status, 404, `${scheme}://${host}/api/info is not answered as the inn`);
      assert.equal(asInn.headers.get("access-control-allow-origin"), null);
      assert.equal((await ask("GET", `${scheme}://${host}/`, { headers: { accept: "text/html" } })).status, 404, `${scheme}://${host}/ serves no web page`);
      assert.equal((await ask("GET", `${scheme}://${host}${path}`)).status, 200, `${scheme}://${host} opens a view link`);
    }
  }
  for (const host of ["pony.test", "xartifacts.pony.test", "artifacts.pony.test.evil.example", "artifacts.pony.testx"]) {
    assert.equal((await ask("GET", `https://${host}/api/info`)).status, 200, `${host} is the inn`);
    assert.notEqual((await ask("GET", `https://${host}${path}`)).status, 200, `${host} opens no view link`);
  }

  const withAPort = await innThatKeepsFiles({ ARTIFACT_ADDRESS: "http://localhost:8788" });
  assert.equal((await withAPort.ask("GET", "http://localhost:8787/api/info")).status, 200, "a setting that names a port leaves the same host name on another port to the inn");
  assert.equal((await withAPort.ask("GET", "http://localhost:8788/api/info")).status, 404);
  assert.equal((await withAPort.ask("GET", "http://LOCALHOST.:8788/api/info")).status, 404);
  const dotted = await innThatKeepsFiles({ ARTIFACT_ADDRESS: "Artifacts.Pony.Test." });
  assert.equal((await dotted.call("GET", "/api/info")).data.artifact_address, ARTIFACTS, "the setting is read without capitals or a last dot");
  assert.equal((await dotted.ask("GET", `${ARTIFACTS}/api/info`)).status, 404);
});

test("an inn whose artifact address is set to its own host name answers nothing as the inn, and says why", async () => {
  const { ask, env } = await innThatKeepsFiles();
  env.ARTIFACT_ADDRESS = "pony.test";
  for (const [method, at] of [["GET", "/"], ["GET", "/api/info"], ["GET", "/api/rooms"], ["POST", "/api/files/view"], ["POST", "/mcp"]]) {
    const answered = await ask(method, INN + at, { key: OWNER, ...(method === "POST" ? { body: {} } : {}) });
    assert.equal(answered.status, 404, `${method} ${at}`);
    assert.match(await answered.text(), /ARTIFACT_ADDRESS is set wrongly/, "the answer names the setting to mend");
  }
  env.ARTIFACT_ADDRESS = "";
  assert.equal((await ask("GET", `${INN}/api/info`)).status, 200, "unset, the inn answers again");
});

test("a key that came with one room gets no view link and no versions for a file in another room", async () => {
  const { call, sam, pip, ask, leave, view, versions } = await innThatOpensArtifacts();
  const { code } = (await call("POST", "/api/invites", OWNER, { only: "vault", stem: "ana" })).data;
  const pass = (await call("POST", "/api/invites/redeem", null, { code })).data;
  assert.equal(pass.only, "vault");
  const own = await leave(pip, "vault", "plan.html");
  const beyond = await leave(sam, "lobby", "notes.html");
  const opened = await view(pass, own);
  assert.equal(opened.status, 200, "its own room's artifact opens");
  assert.equal((await ask("GET", opened.view)).status, 200);
  assert.equal((await versions(pass, own)).status, 200);
  assert.equal((await view(pass, beyond)).status, 404, "a public room's artifact, which any other key reads, does not");
  assert.equal((await versions(pass, beyond)).status, 404);
  assert.equal((await view(pip, beyond)).status, 200);
});

test("an artifact in direct messages opens for a name in them, said with as where the key holds several, and stops for a name that leaves", async () => {
  const { call, sam, pip, ask } = await innThatOpensArtifacts({ DM_DEFAULT: "open" });
  const second = (await call("POST", "/api/hello", sam.key, { name: "gamgee" })).data;
  const seat = seatsAt(call);
  const merry = await seat("merry-key", "merry");
  const rosie = await seat("rosie-key", "rosie");
  const opened = await call("POST", "/api/dm", sam.key, { as: sam.as, names: ["pippin", "merry"] });
  assert.equal(opened.status < 300, true, JSON.stringify(opened.data));
  const room = opened.data.room;
  const sent = await ask("POST", `${INN}/api/files?room=${room}&name=plan.html&as=${encodeURIComponent(sam.as)}`, { key: sam.key, body: AN_ARTIFACT, type: "text/html" });
  assert.equal(sent.status, 201);
  const { url } = await sent.json();
  const asked = async (who, as, door = "view") => {
    const answered = door === "view"
      ? await ask("POST", `${INN}/api/files/view`, { key: who.key, body: { url, ...(as ? { as } : {}) } })
      : await ask("GET", `${INN}/api/files/versions?url=${encodeURIComponent(url)}${as ? "&as=" + encodeURIComponent(as) : ""}`, { key: who.key });
    return { status: answered.status, ...(await answered.json()) };
  };
  for (const door of ["view", "versions"]) {
    assert.equal((await asked(sam, null, door)).status, 404, `${door}: a key that holds several names and says none is refused`);
    assert.equal((await asked(sam, second.as, door)).status, 404, `${door}: so is its name that is not in the messages`);
    assert.equal((await asked(sam, sam.as, door)).status, 200, `${door}: its name that is in them is answered`);
    assert.equal((await asked(rosie, rosie.as, door)).status, 404, `${door}: a name outside them is refused`);
    assert.equal((await asked(rosie, sam.as, door)).status, 404, `${door}: and cannot borrow another's as`);
    assert.equal((await asked(merry, null, door)).status, 200, `${door}: a key with one name needs no as`);
  }
  assert.equal((await ask("GET", (await asked(sam, sam.as)).view)).status, 200, "the link made with as opens");

  const held = (await asked(pip, pip.as)).view;
  assert.equal((await ask("GET", held)).status, 200);
  assert.equal((await call("POST", `/api/rooms/${room}/leave`, pip.key, { as: pip.as })).status, 200);
  assert.equal((await ask("GET", held)).status, 404, "a link made before the name left opens nothing after, though its key still works");
  assert.equal((await asked(pip, pip.as)).status, 404, "and no new link is made");
  assert.equal((await asked(pip, pip.as, "versions")).status, 404);
  assert.equal((await call("GET", "/api/rooms", pip.key)).status, 200);
});

test("a guest's view link stops when the door is closed", async () => {
  const { sam, ask, leave, env } = await innThatOpensArtifacts({ OPEN_DOOR: "true" });
  const url = await leave(sam, "lobby", "notes.html");
  const made = await (await ask("POST", `${INN}/api/files/view`, { body: { url } })).json();
  assert.equal((await ask("GET", made.view)).status, 200);
  env.OPEN_DOOR = "false";
  assert.equal((await ask("GET", made.view)).status, 404, "the door closed, the link opens nothing");
  assert.equal((await ask("POST", `${INN}/api/files/view`, { body: { url } })).status, 401);
});

test("a key that may not read an artifact the inn has no record of makes the inn read no file and keep no record by asking to remove it", async () => {
  const inn = await innThatKeepsFiles();
  const url = await inn.leave(inn.pip, "vault", "plan.html");
  inn.env.ARTIFACT_ADDRESS = "artifacts.pony.test";
  const id = new URL(url).pathname.split("/")[2];
  const directory = inn.env.DIRECTORY.get("directory");
  const read = [];
  const get = inn.env.FILES.get;
  inn.env.FILES.get = (key) => { read.push(key); return get(key); };
  for (const who of [inn.sam, { key: "pony_not-a-key" }, { key: null }]) {
    const refused = await inn.call("POST", "/api/files/remove", who.key, { url });
    assert.ok([401, 403].includes(refused.status), `answered ${refused.status}`);
  }
  assert.deepEqual(read, [], "the file is not read");
  assert.equal(directory.copiesOfTheArtifact(id), null, "and no record is kept");
  assert.equal(inn.kept.size, 1);
  assert.equal((await inn.call("POST", "/api/files/remove", inn.pip.key, { url })).status, 200, "the key that left it removes it");
  assert.deepEqual(read.length, 1, "and the inn reads it once, to record what is removed");
  assert.equal(directory.copiesOfTheArtifact(id).copies[0].removed_by, "pippin");
});

test("a key taken out of a private room, and not ended, gets no view link, no versions, and nothing from a link it held", async () => {
  const { env, call, pip, ask, leave, view, versions } = await innThatOpensArtifacts();
  const url = await leave(pip, "vault", "plan.html");
  const held = (await view(pip, url)).view;
  assert.equal((await ask("GET", held)).status, 200);
  env.DIRECTORY.get("directory").sql.exec("UPDATE keys SET rooms = '[]' WHERE label = ?", pip.label);
  assert.equal((await call("GET", "/api/rooms", pip.key)).status, 200, "the key still works");
  assert.equal((await ask("GET", held)).status, 404, "the link it held opens nothing");
  assert.equal((await view(pip, url)).status, 404, "no new link is made");
  assert.equal((await versions(pip, url)).status, 404, "and no versions are listed");
  assert.equal((await ask("GET", url, { key: pip.key })).status, 404, "as the file's own link answers");
});

const OPENS_A_PEER_CONNECTION = ["RTCPeerConnection", "webkitRTCPeerConnection", "mozRTCPeerConnection", "RTCDataChannel", "RTCSessionDescription", "RTCIceCandidate", "RTCIceTransport", "RTCRtpSender"];
const NAMED_IN_THE_INNS_SCRIPT = ["window", "document", "parent", "Document", "Element", "MutationObserver", "addEventListener", "location", "PageTransitionEvent"];

async function aWindowAfterTheInnsScript({ framed = false } = {}) {
  const { sam, ask, leave, view } = await innThatOpensArtifacts();
  const served = await (await ask("GET", (await view(sam, await leave(sam, "lobby", "notes.html"))).view)).text();
  const script = /^<!doctype html><script>([\s\S]*?)<\/script>/.exec(served);
  assert.ok(script, "the inn's script is the first thing after the doctype");
  const removed = [];
  const watchers = [];
  class MutationObserver {
    constructor(seen) { this.seen = seen; this.watched = []; watchers.push(this); }
    observe(what, how) { this.watched.push([what, how]); }
  }
  class Document {
    found = {};
    querySelectorAll(asked) { return this.found[asked] || []; }
    replaceChildren() { removed.push("everything"); }
  }
  class Element {
    constructor(name) { this.name = name; }
    remove() { removed.push(this.name); }
    attachShadow(how) { return { shadowOf: this.name, how }; }
  }
  const window = { Robot() {} };
  for (const name of OPENS_A_PEER_CONNECTION) window[name] = function () {};
  const document = new Document();
  const posted = [];
  const listeners = [];
  const parent = framed ? { postMessage: (said, to) => { posted.push([said, to]); } } : window;
  const reloads = [];
  const location = { reload: () => { reloads.push(removed.slice()); } };
  class PageTransitionEvent {
    #persisted;
    constructor(persisted) { this.#persisted = persisted; }
    get persisted() { return this.#persisted; }
  }
  const world = { window, document, parent, Document, Element, MutationObserver, addEventListener: (...listener) => { listeners.push(listener); }, location, PageTransitionEvent };
  new Function(...NAMED_IN_THE_INNS_SCRIPT, script[1])(...NAMED_IN_THE_INNS_SCRIPT.map((name) => world[name]));
  return { window, document, Element, removed, watchers, posted, listeners, reloads, PageTransitionEvent };
}

test("the inn's script takes WebRTC away before any script of the artifact runs, and the artifact cannot put it back", async () => {
  const { window } = await aWindowAfterTheInnsScript();
  const again = function () {};
  for (const name of OPENS_A_PEER_CONNECTION) {
    assert.equal(window[name], undefined, `${name} is gone`);
    assert.throws(() => { window[name] = again; }, TypeError, `${name} cannot be written`);
    assert.throws(() => Object.defineProperty(window, name, { value: again, configurable: true, writable: true }), TypeError, `${name} cannot be defined again`);
    assert.throws(() => { delete window[name]; }, TypeError, `${name} cannot be deleted and made anew`);
    assert.deepEqual(Object.getOwnPropertyDescriptor(window, name), { value: undefined, writable: false, enumerable: true, configurable: false }, `${name} is undefined for good`);
  }
  assert.equal(typeof window.Robot, "function", "nothing else is taken away");
});

test("the inn's script takes every nested frame out of an artifact, since a frame has a window of its own with WebRTC in it", async () => {
  const { window, document, Element, removed, watchers } = await aWindowAfterTheInnsScript();
  assert.equal(watchers.length, 1);
  assert.deepEqual(watchers[0].watched, [[document, { childList: true, subtree: true }]], "the whole document is watched from the start");
  const remove = Element.prototype.remove;
  Element.prototype.remove = () => {};
  document.querySelectorAll = () => [];
  document.found["iframe,frame"] = [new Element("iframe"), new Element("frame")];
  watchers[0].seen();
  assert.deepEqual(removed, ["iframe", "frame"], "an iframe or a frame is removed when it is put in, whatever the artifact has since done to the functions the script uses");
  Element.prototype.remove = remove;
  const shadow = new Element("host").attachShadow({ mode: "closed" });
  assert.deepEqual(shadow, { shadowOf: "host", how: { mode: "closed" } }, "a shadow root is made as asked");
  assert.equal(watchers[0].watched[1][0], shadow, "and watched as the document is");
  removed.length = 0;
  document.found = { ":root": [new Element("html")] };
  window[0] = {};
  watchers[0].seen();
  assert.deepEqual(removed, ["html"], "a frame the script cannot find, such as one in a closed shadow root, empties the artifact");
});

const UTF8_MARK = [0xef, 0xbb, 0xbf];
const withMark = (marks, text, encoding = "utf8") => Buffer.concat([Buffer.from(marks), Buffer.from(text, encoding)]);
const utf32 = (text, big) => Buffer.concat([...text].map((letter) => { const four = Buffer.alloc(4); four[big ? "writeUInt32BE" : "writeUInt32LE"](letter.codePointAt(0)); return four; }));

test("a file saved as UTF-16 or UTF-32 is never opened as a page: no view link is made, a link already made answers 400, and both say how to mend it", async () => {
  const { sam, kept, ask, view, leave } = await innThatOpensArtifacts();
  const leaveBytes = async (name, bytes) => {
    const sent = await ask("POST", `${INN}/api/files?room=lobby&name=${name}`, { key: sam.key, body: bytes, type: "text/html" });
    assert.equal(sent.status, 201, `${name} is left, as any file is`);
    return (await sent.json()).url;
  };
  const swapped = Buffer.from(AN_ARTIFACT, "utf16le").swap16();
  const saved = [
    ["UTF-16", "little.html", withMark([0xff, 0xfe], AN_ARTIFACT, "utf16le")],
    ["UTF-16", "big.html", Buffer.concat([Buffer.from([0xfe, 0xff]), swapped])],
    ["UTF-32", "little32.html", Buffer.concat([Buffer.from([0xff, 0xfe, 0x00, 0x00]), utf32(AN_ARTIFACT, false)])],
    ["UTF-32", "big32.html", Buffer.concat([Buffer.from([0x00, 0x00, 0xfe, 0xff]), utf32(AN_ARTIFACT, true)])],
  ];
  for (const [encoding, name, bytes] of saved) {
    const said = `This page is saved as ${encoding}. Save it as UTF-8 and leave it again.`;
    const url = await leaveBytes(name, bytes);
    const asked = await view(sam, url);
    assert.deepEqual([asked.status, asked.error, "view" in asked], [400, said, false], `${name}: no view link is made`);
    const download = await ask("GET", url, { key: sam.key });
    assert.deepEqual([download.status, Buffer.from(await download.arrayBuffer()).equals(bytes)], [200, true], `${name}: it is still the download it was`);

    const held = (await view(sam, await leave(sam, "lobby", "held-" + name))).view;
    const key = [...kept.keys()].find((one) => one.endsWith("/held-" + name));
    kept.get(key).bytes = new Uint8Array(bytes);
    const opened = await ask("GET", held);
    assert.deepEqual([opened.status, opened.headers.get("content-type"), await opened.text()], [400, "text/plain; charset=utf-8", said], `${name}: a link to it answers the same words and no HTML`);
    assert.equal(opened.headers.get("content-security-policy"), "default-src 'none'; sandbox; frame-ancestors 'none'");
  }
});

test("a file saved as UTF-8 with a byte-order mark opens, with the inn's script after the mark and after the doctype where there is one", async () => {
  const { sam, ask, view } = await innThatOpensArtifacts();
  const opened = async (name, text) => {
    const sent = await ask("POST", `${INN}/api/files?room=lobby&name=${name}`, { key: sam.key, body: withMark(UTF8_MARK, text), type: "text/html" });
    assert.equal(sent.status, 201);
    const answered = await ask("GET", (await view(sam, (await sent.json()).url)).view);
    assert.equal(answered.status, 200, `${name} opens`);
    return Buffer.from(await answered.arrayBuffer());
  };
  const startsAs = (served, ...parts) => served.subarray(0, Buffer.concat(parts).length).equals(Buffer.concat(parts));
  const mark = Buffer.from(UTF8_MARK);
  const withADoctype = await opened("marked.html", AN_ARTIFACT);
  assert.ok(startsAs(withADoctype, mark, Buffer.from("<!doctype html><script>")), "the mark stays first, then the doctype, then the inn's script");
  assert.ok(withADoctype.toString("utf8").endsWith(AN_ARTIFACT.slice("<!doctype html>".length)), "and the file follows whole");
  const without = await opened("bare.html", A_SECOND_ARTIFACT);
  assert.ok(startsAs(without, mark, Buffer.from("<script>")), "with no doctype the mark still stays first, so it is read as a mark and not as a letter in the page");
  assert.ok(without.toString("utf8").endsWith("</script>" + A_SECOND_ARTIFACT), "and the file follows whole");
  assert.equal(without.indexOf(mark, 1), -1, "the mark is there once");
});

test("Escape pressed inside a framed artifact is told to the page that asked, and to no other, and the artifact still hears the key itself", async () => {
  const { posted, listeners } = await aWindowAfterTheInnsScript({ framed: true });
  const onKeydown = listeners.filter(([kind]) => kind === "keydown");
  assert.equal(onKeydown.length, 1);
  assert.equal(onKeydown[0][2], true, "it listens in the capture phase, before the artifact's own handlers");
  const stopped = [];
  const press = (key) => onKeydown[0][1]({ key, preventDefault: () => stopped.push("preventDefault"), stopPropagation: () => stopped.push("stopPropagation"), stopImmediatePropagation: () => stopped.push("stopImmediatePropagation") });
  press("a");
  press("Enter");
  assert.deepEqual(posted, [], "no other key is told");
  press("Escape");
  assert.deepEqual(posted, [[{ escape: true }, INN]], "the message has one field, and goes to the page that asked only");
  assert.deepEqual(stopped, [], "the key is neither stopped nor prevented");
  assert.deepEqual((await aWindowAfterTheInnsScript()).listeners.map(([kind]) => kind), ["pageshow"], "in a tab of its own the script listens for no key and no tap");
});

test("an artifact the browser shows again from the copy it kept, as on Back, is emptied and asked for again, so a view link past its 60 seconds shows the inn's refusal", async () => {
  for (const framed of [false, true]) {
    const { document, listeners, reloads, PageTransitionEvent } = await aWindowAfterTheInnsScript({ framed });
    const onPageshow = listeners.filter(([kind]) => kind === "pageshow");
    assert.equal(onPageshow.length, 1, "it listens in a tab of its own and in a frame");
    assert.equal(listeners[0], onPageshow[0], "before anything else the script does");
    assert.equal(onPageshow[0][2], true);
    onPageshow[0][1](new PageTransitionEvent(false));
    assert.deepEqual(reloads, [], "a page loaded afresh, as after the reload itself, is not asked for again, so it cannot go round");
    Object.defineProperty(PageTransitionEvent.prototype, "persisted", { get: () => false });
    document.replaceChildren = () => {};
    onPageshow[0][1](new PageTransitionEvent(true));
    assert.deepEqual(reloads, [["everything"]], "a kept copy is emptied and then asked for again, whatever the artifact did to the event or the document");
  }
});

test("the artifact walk stops a stalled CDP command and names the active check", async () => {
  let activeCheck = "phone: Escape with focus in the artifact frame";
  const send = () => new Promise(() => {});
  const cdp = withBrowserCommandDeadline(send, 5, () => activeCheck);
  const waiting = cdp("Input.dispatchMouseEvent", { type: "mousePressed" });
  activeCheck = "a different check";
  await assert.rejects(waiting, (error) => error instanceof BrowserCommandTimeout &&
    error.message === "Input.dispatchMouseEvent (mousePressed) timed out after 5ms during phone: Escape with focus in the artifact frame");
});

test("the CDP deadline keeps replies and immediate command errors", async () => {
  const error = new Error("Chrome rejected the command");
  const cdp = withBrowserCommandDeadline(async (method, params) => {
    if (method === "Runtime.evaluate") return params;
    throw error;
  }, 1000, () => "desktop: open the room");
  assert.deepEqual(await cdp("Runtime.evaluate", { expression: "1" }), { expression: "1" });
  await assert.rejects(cdp("Page.navigate"), (failure) => failure === error);
});
