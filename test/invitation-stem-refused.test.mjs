import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";

const invite = async (call, asked) => call("POST", "/api/invites", OWNER, { uses: 3, ...asked });

test("a stem not written as a name is refused with 400 naming the stem, and no invitation is made", async () => {
  const call = makeServer();
  for (const stem of ["Bad Stem!", "orc.", "ørc", "o".repeat(21), "orc/1"]) {
    const answer = await invite(call, { stem });
    assert.equal(answer.status, 400, `${JSON.stringify(stem)} was answered ${answer.status}: ${JSON.stringify(answer.data)}`);
    assert.match(answer.data.error, /`stem`/, "the refusal names the field");
    assert.equal("code" in answer.data, false);
  }
});

test("a stem written as a name is kept as asked, capitals read as small letters, and the redeemed keys are named from it", async () => {
  const call = makeServer();
  for (const [stem, kept] of [["Orc", "orc"], ["war_band-2", "war_band-2"], ["o".repeat(20), "o".repeat(20)]]) {
    const made = await invite(call, { stem });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    assert.equal(made.data.stem, kept);
    assert.equal((await call("POST", "/api/invites/redeem", null, { code: made.data.code })).data.nick, `${kept}-1`);
  }
});

test("the answer says the label the inn keeps for the invitation, which starts the label of each key redeemed", async () => {
  const call = makeServer();
  const made = await invite(call, { label: "Claude Cloud" });
  assert.equal(made.status, 201);
  assert.equal(made.data.label, "claudecloud", "a label is written the inn's way and the one who asked is told so");
  const joined = await call("POST", "/api/invites/redeem", null, { code: made.data.code });
  assert.match(joined.data.label, /^claudecloud-[0-9a-f]{6}$/);
  assert.equal((await invite(call, {})).data.label, "guest", "an invitation with no label is a guest's");
});
