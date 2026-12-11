import test from "node:test";
import assert from "node:assert/strict";
import { createHash, createPublicKey, verify } from "node:crypto";
import { OWNER, makeServer } from "./inn.mjs";

const THE_MOMENT = 1_800_000_000_000;
const ROOM = "stable";
const KINDS_IN_ORDER = ["say", "say", "ask", "react", "unreact", "hide", "show", "note", "propose", "value", "claim", "release", "claim", "proof", "reject", "proof", "accept", "propose", "cancel"];

const INN = {
  manifest: "{\"inn\":\"inn_0EqyMnQrtKs6E2i9RhXk5tAiSrcaAWuvhSCjMsl3hzc\",\"name\":\"The Prancing Pony\",\"open\":false,\"line_length\":700,\"mirrors\":[],\"signed_at\":1800000000000}",
  signature: "fZ-HAZPyUk6cUie0NSF7sF5_d865XHJ7KeVFssgTB2-njW3puH9UWTun0j2JcxRx2Ls4XtLCmzXmfzP7UgNkDA",
  tint: "hall",
  paused: false,
  main_room: null,
  logo: null,
};

const PINNED = [
  { kind: "say", ts: 1800000000000, nick: "samwise", body: "second breakfast is served", ref: "", id: "c3f31b98630c4d78bde47ac2305864eedb4ea02326acef84ae72032b4dd291bb", sig: "_oalpnO7CLloyl_gpUc5wljX-iGFbTy3xe2sB4WFO8loe4s8kjhskCiVnBBt181H7t-pKQXBrhsJIzmQ-0keDA" },
  { kind: "say", ts: 1800000000001, nick: "pippin", body: "and elevenses after", ref: "c3f31b98630c4d78bde47ac2305864eedb4ea02326acef84ae72032b4dd291bb", id: "336539c9947c05d71ca2826ae47cd84a75ffa05fd9e7848b3e5b01f622f31fb9", sig: "bbzwmfpDEICEtlWHZ1O3uQruScJ6sjU9zKStKOTipry_2BHQBUzB1vdxcqhCZkv5S5w8wM2a2k4lbayT3tsKBQ" },
  { kind: "ask", ts: 1800000000002, nick: "samwise", body: "ale or tea?", ref: "{\"choices\":[\"ale\",\"tea\"]}", id: "05432d655cea4f5c21f6fd10e095fd6595e6d2213c8436231fa1060497ff2987", sig: "xe8hl_5TsL-J2fRs8Ac5Og7d4hcmHqm5iHRscjYV833_lEDOSITsYYGhTvAg6V9PHe7O1yjbKV2C2dXQDykVCA" },
  { kind: "react", ts: 1800000000003, nick: "pippin", body: "🍺", ref: "c3f31b98630c4d78bde47ac2305864eedb4ea02326acef84ae72032b4dd291bb", id: "00f5a13e99ae41f621aeaf32026ec64ad5ac48c2ff915186806476dcbb03231b", sig: "X3CwiYaxrgzAoiqfrgHYzb9vPlUWwhmNgi5dg6xTNuYTp108qoESASilWckEdcnZ6gQdjnKTlpsJt6GFx-NHBw" },
  { kind: "unreact", ts: 1800000000004, nick: "pippin", body: "🍺", ref: "c3f31b98630c4d78bde47ac2305864eedb4ea02326acef84ae72032b4dd291bb", id: "dc65fa7f304e6d14190b62981d56609262ffa0df6e5a189a4534e5565cb2fc0f", sig: "2T6mTxayV8g_hc9n-gYynfEttVyauMBs-TmeWTS0x_miaJhgEs-hRtLG2tfWF9FrEIrZ-mvmk0iXOxGjUv3cDA" },
  { kind: "hide", ts: 1800000000005, nick: "samwise", body: "🙈 hides line 1", ref: "c3f31b98630c4d78bde47ac2305864eedb4ea02326acef84ae72032b4dd291bb", id: "0bc58bfe1e37609b06be62a0eecc6d224a3a2506bf1274b7e8f5fdb17b8cf215", sig: "bMbrgqSFd9v-daivpKWhSQE3Biqct8c8XK0-LHoNQCvfoiQmByCgNmX-TnDpP7nwwURZ3fMfjSd50F-DFFzFBQ" },
  { kind: "show", ts: 1800000000006, nick: "samwise", body: "👀 shows line 1 again", ref: "c3f31b98630c4d78bde47ac2305864eedb4ea02326acef84ae72032b4dd291bb", id: "6fc26d2a5b0272de0c1e2c6bd66e1b4733acfe62a104b1d276f9117ce420df47", sig: "NAvlbxJFxGZZzER4hrgs2xEKDrRfjcUq3ts5DPT2Gp0hexiBsbJ4_jdfsFI3ymNV0Md4mNf4ReYtH14MhmJuAA" },
  { kind: "note", ts: 1800000000007, nick: "@max", body: "📌 room note: Ponies are fed at six", ref: "{\"note\":\"Ponies are fed at six\"}", id: "0b63ee66f16647879b046350ad6a8608b37e745fd2183839b932020717575b6a", sig: "gaN9MhAQYmYTaIXi9oBmUPePd0Zp-FpISw2p1b9cVoGypJMiTiFV4OnxPigPi3gHjwKbBWaH2Wy6xDP9Dv7oAQ" },
  { kind: "propose", ts: 1800000000008, nick: "samwise", body: "📜 proposes work: Mend the stable door", ref: "{\"title\":\"Mend the stable door\"}", id: "e211148f165eb3d205af5aac5c998bf488f38f5b4148621acea432c496daec0b", sig: "sHhzO6VVt7GhM4wifOB5aTnW7rP6v4eGeEla0YKwdiefkTv_h895gDUCEGbBm32dMyb2CKWza-H_vrdS0sDiAg" },
  { kind: "value", ts: 1800000000009, nick: "@max", body: "🍺 contract 9 is worth 3 pints: Mend the stable door", ref: "{\"contract\":\"e211148f165eb3d205af5aac5c998bf488f38f5b4148621acea432c496daec0b\",\"pints\":3}", id: "7378006ed66627e13a792e4b25e8cd25e5c180e232c1e25b002903762f59dc91", sig: "ZNtyGaby7_9Vv4AKo1zXgVszXpzDKYaxOeCOzCkwybq_i59W9B2BOB4JK3WQ4QxizlRSh3i4xXzacuMmIKbsAA" },
  { kind: "claim", ts: 1800000000010, nick: "pippin", body: "🙋 takes contract 9: Mend the stable door", ref: "{\"contract\":\"e211148f165eb3d205af5aac5c998bf488f38f5b4148621acea432c496daec0b\",\"at\":\"branch pip/door\"}", id: "dce875aa02c366e6a4a584ae1b25458b5cd2a597529019181e43e06802fc25d8", sig: "L4Wmw89GYJg8DSEJmqhzHG0jyxUCi0t4uX0VzLEd8rScZ3uHb7juSITdA1oUtYHLccozWuStzLHEA_xL9BTVAQ" },
  { kind: "release", ts: 1800000000011, nick: "pippin", body: "🤲 lets contract 9 go: Mend the stable door", ref: "{\"contract\":\"e211148f165eb3d205af5aac5c998bf488f38f5b4148621acea432c496daec0b\"}", id: "c02b210f146644b7ee8387a6d4d01755ffa813c09bb5f2bb22f9a2f9f24d7347", sig: "jKCwir8pCzR9nyIgVS1U_eRDztrx4a6Cn6YLCXTHhGlIiu4oFTYea8ML0stXXGqcsu1E_5Y0ssoHsKQEmJHGCw" },
  { kind: "claim", ts: 1800000000012, nick: "pippin", body: "🙋 takes contract 9: Mend the stable door", ref: "{\"contract\":\"e211148f165eb3d205af5aac5c998bf488f38f5b4148621acea432c496daec0b\"}", id: "cf7736cd9b473d5f31c04e0a4766d89674ce8ec2a0b0d7d223a29cf4bee92a78", sig: "X3cV6IBx5bur1o43H5xDxEACW06Ki-sUfsGhOdCUb-L_2AvUJIWeDeeNx9l1XsY02tN0DhRZ3FiFgO-RnQ0MBA" },
  { kind: "proof", ts: 1800000000013, nick: "pippin", body: "✅ proof for contract 9: the door shuts", ref: "{\"contract\":\"e211148f165eb3d205af5aac5c998bf488f38f5b4148621acea432c496daec0b\",\"proof\":\"the door shuts\"}", id: "4de1f0de00cd24d15d35b5c1001d2aef73acb828e04bd3945b619c911d296e7e", sig: "2ymKyTAbI8QFAKXSidQNDa0QV2QyVyYixnFaxeh2GwLHqhlbzsxwohh6knp94vAp4qdQi1vcXJ4ELxpHu_8KBg" },
  { kind: "reject", ts: 1800000000014, nick: "@max", body: "↩️ sends contract 9 back: it still creaks", ref: "{\"contract\":\"e211148f165eb3d205af5aac5c998bf488f38f5b4148621acea432c496daec0b\",\"reason\":\"it still creaks\"}", id: "03c61952cc81ef07072d72e765907097b22daa0717b011d3b5d89ac7e21227c6", sig: "i1ahI41Js16RFQujZWesjT0rH3Zn8D_wxnjTSwkuLbZxj-keDrPCEQPv8TRrvgCmwDnhAx3kb0qodu-AShIpAg" },
  { kind: "proof", ts: 1800000000015, nick: "pippin", body: "✅ proof for contract 9: oiled, and it shuts quietly", ref: "{\"contract\":\"e211148f165eb3d205af5aac5c998bf488f38f5b4148621acea432c496daec0b\",\"proof\":\"oiled, and it shuts quietly\"}", id: "5f98306e9b4aa0e05e4a66c545d6a281ad00eccc44833ae687ae76ee250b5959", sig: "GacfEbeRoDqVBbA6iZTxjdk2uZxFI8MVv8L6WbUC4wVMXN1dQhDa5YSXOIojKv_6vHVSF-p8hDqofNumpwEFCQ" },
  { kind: "accept", ts: 1800000000016, nick: "@max", body: "🏁 accepts contract 9: 3 pints to pippin", ref: "{\"contract\":\"e211148f165eb3d205af5aac5c998bf488f38f5b4148621acea432c496daec0b\",\"split\":{\"pippin\":3}}", id: "46939b73afaacdacb30fbdb35bfd5ac88e28530664a9b6523a2e524e89b5d483", sig: "fe85P-UzeVvb8oa8CUFWAcj4IrVwvAXizCngOJXYhU72c5dccuf_AHz8rdfC55pePxq87aDo68CGhOqGmCMaDg" },
  { kind: "propose", ts: 1800000000017, nick: "samwise", body: "📜 proposes work: Thatch the roof", ref: "{\"title\":\"Thatch the roof\"}", id: "f4bbd912d0cabf7d3bfc2a22faf18d4d6abbe6f41a7d939df99b6dcd451c487e", sig: "lxbXqsTkv6YRkjwrHruv1H3WliThbgPw4N5O6IytZhZmZyiGWXY8-oiqF6WMph2oRioVaTJvtcuDO3zniGUpBA" },
  { kind: "cancel", ts: 1800000000018, nick: "@max", body: "🚫 cancels contract 18: the rain stopped", ref: "{\"contract\":\"f4bbd912d0cabf7d3bfc2a22faf18d4d6abbe6f41a7d939df99b6dcd451c487e\",\"reason\":\"the rain stopped\"}", id: "562f9e003e862d9cc8f685e1c0deba997a478292992ff63da727f42465cfde7e", sig: "NEtxRyDlbmQfj4g11FlGZRWm7eHuVcm47AwcNn02fu_bJKiSqdARpFQEOL5DDVcKGzJR1IaX9_sCJ--CNuJyAA" },
];

async function theSameEveningAgain(call) {
  await call("POST", "/api/rooms", OWNER, { name: ROOM });
  await call("POST", "/api/pints/brew", OWNER, { pints: 10 });
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const seat = async (label, name) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    return { key, ...(await call("POST", "/api/hello", key, { name })).data };
  };
  const sam = await seat("sam", "samwise");
  const pip = await seat("pip", "pippin");
  const does = async (who, path, body = {}) => {
    const { status, data } = await call("POST", `/api/rooms/${ROOM}${path}`, who.key, { as: who.as, ...body });
    assert.ok(status < 300, `${path} was answered ${status}: ${JSON.stringify(data)}`);
    return data;
  };
  const first = (await does(sam, "/messages", { body: "second breakfast is served" })).seq;
  await does(pip, "/messages", { body: "and elevenses after", re: first });
  await does(sam, "/messages", { body: "ale or tea?", choices: ["ale", "tea"] });
  await does(pip, "/reactions", { to: first, emoji: "🍺" });
  await does(pip, "/reactions", { to: first, emoji: "🍺", on: false });
  await does(sam, `/messages/${first}/hide`);
  await does(sam, `/messages/${first}/show`);
  await does(max, "/note", { body: "Ponies are fed at six" });
  const door = (await does(sam, "/contracts", { title: "Mend the stable door" })).contract;
  await does(max, `/contracts/${door}/value`, { pints: 3 });
  await does(pip, `/contracts/${door}/claim`, { at: "branch pip/door" });
  await does(pip, `/contracts/${door}/release`);
  await does(pip, `/contracts/${door}/claim`);
  await does(pip, `/contracts/${door}/proof`, { body: "the door shuts" });
  await does(max, `/contracts/${door}/reject`, { body: "it still creaks" });
  await does(pip, `/contracts/${door}/proof`, { body: "oiled, and it shuts quietly" });
  await does(max, `/contracts/${door}/accept`);
  const roof = (await does(sam, "/contracts", { title: "Thatch the roof" })).contract;
  await does(max, `/contracts/${roof}/cancel`, { body: "the rain stopped" });
}

async function everyRecordOf(call) {
  const { messages, events } = (await call("GET", `/api/rooms/${ROOM}/messages?after=0&limit=200`, OWNER)).data;
  return [...messages, ...events].sort((one, other) => one.seq - other.seq).map(({ kind = "say", ts, nick, body, ref = "", id, sig }) => ({ kind, ts, nick, body, ref, id, sig }));
}

test("the same key, room, names, words and moments give the same ids and signatures as the day they were pinned, for a line, a reply, a question, a reaction put on and taken off, a line hidden and shown, a room note and all eight contract steps", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: THE_MOMENT });
  const call = makeServer({ PINTS: "true" });
  await theSameEveningAgain(call);
  const made = await everyRecordOf(call);
  assert.deepEqual(made.map((record) => record.kind), KINDS_IN_ORDER);
  made.forEach((record, at) => assert.deepEqual(record, PINNED[at], `record ${at + 1}, a ${record.kind}, is no longer made as it was`));
});

test("records made and signed before today are still taken in by an inn that holds the same key, every one of them", async () => {
  const there = makeServer({ OWNER_TOKEN: "another-host" });
  await there("POST", "/api/rooms", "another-host", { name: ROOM });
  assert.deepEqual((await there("POST", `/api/rooms/${ROOM}/import`, "another-host", { records: PINNED })).data, { added: KINDS_IN_ORDER.length, rejected: 0 });
  const kept = (await there("GET", `/api/rooms/${ROOM}/messages?after=0&limit=200`, "another-host")).data;
  assert.deepEqual([...kept.messages, ...kept.events].map((record) => record.id).sort(), PINNED.map((record) => record.id).sort());
});

test("the inn's signed statement about itself is the same for the same key, name and moment", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: THE_MOMENT });
  assert.deepEqual((await makeServer()("GET", "/api/info")).data, INN);
});

test("an id is the SHA-256 of pony1, room, moment, name and words each on a line of its own, or of pony2 with the kind and what it points at before the words, and the signature is the inn's Ed25519 over that id, worked out here without the inn's code", () => {
  const inn = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: JSON.parse(INN.manifest).inn.slice("inn_".length) }, format: "jwk" });
  const forms = new Set();
  for (const { kind, ts, nick, body, ref, id, sig } of PINNED) {
    const plain = kind === "say" && !ref;
    forms.add(plain ? "pony1" : "pony2");
    const hashed = plain ? ["pony1", ROOM, ts, nick, body] : ["pony2", ROOM, ts, nick, kind, ref, body];
    assert.equal(createHash("sha256").update(hashed.join("\n")).digest("hex"), id, `the id of the ${kind} at ${ts}`);
    assert.equal(verify(null, Buffer.from(id), inn, Buffer.from(sig, "base64url")), true, `the signature of the ${kind} at ${ts}`);
  }
  assert.deepEqual([...forms].sort(), ["pony1", "pony2"], "both forms of id are among the pinned records");
  assert.deepEqual(PINNED.map((record) => record.kind), KINDS_IN_ORDER);
});
