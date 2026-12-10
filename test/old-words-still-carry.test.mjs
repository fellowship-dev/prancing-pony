import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";

const ROOM = "stable";
const DOOR = "e211148f165eb3d205af5aac5c998bf488f38f5b4148621acea432c496daec0b";
const ROOF = "f4bbd912d0cabf7d3bfc2a22faf18d4d6abbe6f41a7d939df99b6dcd451c487e";

const MADE_WHEN_THE_INN_WROTE_CONTRACT_AND_A_NUMBER = [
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

test("step lines made when the inn wrote contract and a number are still taken in, every one, keep their words, and take effect on the job their ref names", async () => {
  const call = makeServer({ PINTS: "true" });
  await call("POST", "/api/rooms", OWNER, { name: ROOM });
  const records = MADE_WHEN_THE_INN_WROTE_CONTRACT_AND_A_NUMBER;
  assert.deepEqual(records.filter((record) => /contract \d+/.test(record.body)).length, 9, "nine of these lines name a job by a number");
  assert.deepEqual((await call("POST", `/api/rooms/${ROOM}/import`, OWNER, { records })).data, { added: records.length, rejected: 0 }, "each still verifies");

  const kept = (await call("GET", `/api/rooms/${ROOM}/messages?after=0&limit=200`, OWNER)).data.messages;
  assert.deepEqual(kept.map(({ id, body }) => [id, body]), records.map(({ id, body }) => [id, body]), "under the ids and with the words they were made with");

  const jobs = (await call("GET", `/api/rooms/${ROOM}/contracts`, OWNER)).data.contracts;
  const told = ({ id, code, line, state, validated, valued_by, claimed_by, proof, accepted_by, cancelled_by, split }) => ({ id, code, line, state, validated, valued_by, claimed_by, proof, accepted_by, cancelled_by, split });
  assert.deepEqual(jobs.map(told), [
    { id: DOOR, code: DOOR.slice(0, 8), line: 1, state: "accepted", validated: true, valued_by: "@max", claimed_by: ["pippin"], proof: "oiled, and it shuts quietly", accepted_by: "@max", cancelled_by: "", split: { pippin: 3 } },
    { id: ROOF, code: ROOF.slice(0, 8), line: 10, state: "cancelled", validated: false, valued_by: "", claimed_by: [], proof: "", accepted_by: "", cancelled_by: "@max", split: {} },
  ], "the steps took effect on the jobs their refs name, which here were proposed on lines 1 and 10 and not on the lines 9 and 18 the words say");
  assert.ok(jobs.every((job) => !("contract" in job)));
});

test("a step taken here on a job whose earlier steps say contract and a number is written with the job's code", async () => {
  const call = makeServer({ PINTS: "true" });
  await call("POST", "/api/rooms", OWNER, { name: ROOM });
  const butterbur = (await call("POST", "/api/hello", OWNER, { name: "butterbur" })).data;
  const untilTheSecondProof = MADE_WHEN_THE_INN_WROTE_CONTRACT_AND_A_NUMBER.slice(0, 8);
  assert.deepEqual((await call("POST", `/api/rooms/${ROOM}/import`, OWNER, { records: untilTheSecondProof })).data, { added: 8, rejected: 0 });
  const sentBack = await call("POST", `/api/rooms/${ROOM}/contracts/${DOOR.slice(0, 8)}/reject`, OWNER, { as: butterbur.as, body: "the latch" });
  assert.deepEqual([sentBack.status, sentBack.data.state, sentBack.data.proof], [200, "claimed", ""]);
  const bodies = (await call("GET", `/api/rooms/${ROOM}/messages?after=0&limit=200`, OWNER)).data.messages.map((line) => line.body);
  assert.deepEqual(bodies.slice(-2), ["✅ proof for contract 9: oiled, and it shuts quietly", "↩️ sends job e211148f back: the latch"]);
});
