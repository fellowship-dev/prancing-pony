import test from "node:test";
import assert from "node:assert/strict";

Object.defineProperty(globalThis, "location", { value: new URL("https://inn.test/"), configurable: true, writable: true });
const asked = [];
const answers = { "https://inn.test/api/inn/logo": ["image/png", 200], "https://svg.test/api/inn/logo": ["image/svg+xml", 200], "https://gone.test/api/inn/logo": ["application/json", 404] };
globalThis.fetch = async (address, how) => {
  asked.push({ address, how });
  const [type, status] = answers[address] || ["text/plain", 404];
  return new Response(new Uint8Array([1, 2, 3]), { status, headers: { "content-type": type } });
};
const { logoOf } = await import("../web/src/pictures.ts");

test("an inn's logo is fetched once from that inn, without a key, and handed over as a picture of its own type", async () => {
  const shown = await logoOf({ base: "", logo: "/api/inn/logo" });
  assert.match(shown, /^blob:/);
  assert.equal(await logoOf({ base: "", logo: "/api/inn/logo" }), shown);
  assert.equal(asked.filter((one) => one.address === "https://inn.test/api/inn/logo").length, 1);
  assert.equal(asked[0].how, undefined);
});

test("no logo, a logo on another host, an SVG or a refusal show none", async () => {
  assert.equal(logoOf({ base: "https://inn.test" }), null);
  assert.equal(logoOf({ base: "https://inn.test", logo: null }), null);
  assert.equal(logoOf({ base: "https://inn.test", logo: "https://elsewhere.test/logo.png" }), null);
  await assert.rejects(logoOf({ base: "https://svg.test", logo: "/api/inn/logo" }));
  await assert.rejects(logoOf({ base: "https://gone.test", logo: "/api/inn/logo" }));
});
