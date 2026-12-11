import test from "node:test";
import assert from "node:assert/strict";

Object.defineProperty(globalThis, "location", { value: new URL("https://inn.test/"), configurable: true, writable: true });
const asked = [];
const MB = 1024 * 1024;
const answers = { "https://inn.test/api/inn/logo": ["image/png", 200], "https://svg.test/api/inn/logo": ["image/svg+xml", 200], "https://gone.test/api/inn/logo": ["application/json", 404], "https://big.test/api/inn/logo": ["image/png", 200, MB + 1], "https://said-big.test/api/inn/logo": ["image/webp", 200, 3, { "content-length": String(MB + 1) }], "https://whole.test/api/inn/logo": ["image/jpeg", 200, MB] };
globalThis.fetch = async (address, how) => {
  asked.push({ address, how });
  if (address === "https://moved.test/api/inn/logo") {
    if (how?.redirect === "error") throw new TypeError("redirect refused");
    return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } });
  }
  const [type, status, bytes = 3, more = {}] = answers[address] || ["text/plain", 404];
  return new Response(new Uint8Array(bytes), { status, headers: { "content-type": type, ...more } });
};
const { logoOf } = await import("../web/src/pictures.ts");

test("an inn's logo is fetched once from that inn, without a key, and handed over as a picture of its own type", async () => {
  const shown = await logoOf({ base: "", logo: "/api/inn/logo" });
  assert.match(shown, /^blob:/);
  assert.equal(await logoOf({ base: "", logo: "/api/inn/logo" }), shown);
  assert.equal(asked.filter((one) => one.address === "https://inn.test/api/inn/logo").length, 1);
  assert.deepEqual(asked[0].how, { redirect: "error" });
});

test("no logo, a logo on another host, an SVG or a refusal show none", async () => {
  assert.equal(logoOf({ base: "https://inn.test" }), null);
  assert.equal(logoOf({ base: "https://inn.test", logo: null }), null);
  assert.equal(logoOf({ base: "https://inn.test", logo: "https://elsewhere.test/logo.png" }), null);
  await assert.rejects(logoOf({ base: "https://svg.test", logo: "/api/inn/logo" }));
  await assert.rejects(logoOf({ base: "https://gone.test", logo: "/api/inn/logo" }));
});

test("a logo the inn answers through a redirect, or over the inn's 1 MB limit, shows none; one of exactly 1 MB shows", async () => {
  await assert.rejects(logoOf({ base: "https://moved.test", logo: "/api/inn/logo" }));
  await assert.rejects(logoOf({ base: "https://big.test", logo: "/api/inn/logo" }));
  await assert.rejects(logoOf({ base: "https://said-big.test", logo: "/api/inn/logo" }));
  assert.match(await logoOf({ base: "https://whole.test", logo: "/api/inn/logo" }), /^blob:/);
});

test("a logo is refused on the page before it is sent when it is missing, not a PNG, JPEG or WebP, or over 1 MB", async () => {
  const { logoUnfit } = await import("../web/src/pictures.ts");
  assert.equal(logoUnfit(null), "Choose a picture first.");
  assert.match(logoUnfit(new File(["<svg/>"], "logo.svg", { type: "image/svg+xml" })), /PNG, JPEG or WebP/);
  assert.match(logoUnfit(new File([new Uint8Array(MB + 1)], "logo.png", { type: "image/png" })), /over 1 MB/);
  assert.equal(logoUnfit(new File([new Uint8Array(MB)], "logo.webp", { type: "image/webp" })), null);
});

test("the inn's refusal of a logo is said in words for 400, 403 and 413, and in the inn's own words otherwise", async () => {
  const { logoRefusal } = await import("../web/src/pictures.ts");
  const refused = (status, message = "the inn answered " + status) => Object.assign(new Error(message), { status });
  assert.match(logoRefusal(refused(400)), /contents match its type/);
  assert.equal(logoRefusal(refused(403)), "Only the innkeeper changes the inn's logo.");
  assert.equal(logoRefusal(refused(413)), "A logo is at most 1 MB.");
  assert.equal(logoRefusal(refused(404, "this inn keeps no files")), "this inn keeps no files");
});
