import { HttpError } from "../records.ts";
import { MAX_BODY, directory, roomStub, holderIn, nickFrom, findRoom, MODERATOR, HUMAN, holderFor, mustHold, orRefuse, rateLimitFor } from "./caller.ts";
import { MAX_PINTS_A_CONTRACT, pintsAreOn, pintName, wholePints } from "./pints.ts";

const MAX_TITLE = 300;
const MAX_PLACE = 120;

export const whoMayAccept = (env) => (env.ACCEPT_BY === MODERATOR ? MODERATOR : HUMAN);

async function contractSeat(env, auth, { room, as }) {
  if (auth.guest) throw new HttpError(403, "guests cannot take part in contracts; ask the innkeeper for a key");
  const found = await findRoom(env, auth, room);
  const nick = await nickFrom(env, auth, as);
  return { stub: roomStub(env, found.name), reward: found.reward, line: { room: found.name, nick, ...rateLimitFor(auth, nick) } };
}

async function holdersWhoTook(env, room, found) {
  const took = await directory(env).whoTook({ room, contract: found.contract });
  return found.claimed_by.map((nick) => took[nick] || null);
}

async function contractOrRefuse(stub, contract) {
  const found = (await stub.contracts()).contracts.find((c) => c.contract === Number(contract));
  if (!found) throw new HttpError(404, "no such contract");
  return found;
}

export async function listContracts(env, auth, { room, state } = {}) {
  const found = await findRoom(env, auth, room);
  return orRefuse(await roomStub(env, found.name).contracts(state, claimGoesStaleAfterMs(env)));
}

export async function proposeContract(env, auth, { title, ...where } = {}) {
  const { stub, line } = await contractSeat(env, auth, where);
  title = String(title || "").replaceAll("\u0000", "").trim().replace(/\s+/g, " ");
  if (!title || title.length > MAX_TITLE) throw new HttpError(400, `say what the work is in a title of up to ${MAX_TITLE} characters`);
  return orRefuse(await stub.propose({ ...line, title }));
}

export async function valueContract(env, auth, { contract, pints, ...where } = {}) {
  await mustHold(env, auth, [MODERATOR], "valuing work");
  const { stub, line, reward } = await contractSeat(env, auth, where);
  const worth = reward || pintsAreOn(env) ? wholePints(pints, MAX_PINTS_A_CONTRACT) : 0;
  const before = await contractOrRefuse(stub, contract);
  if (before.state === "accepted" || before.state === "cancelled") throw new HttpError(409, "that contract is finished");
  if (before.proof && before.validated) throw new HttpError(409, "its proof is in, so its worth is settled");
  const keysOfTakers = [...(await holdersWhoTook(env, line.room, before)), ...(await Promise.all(before.claimed_by.map((nick) => holderFor(env, nick))))];
  if (keysOfTakers.includes(holderIn(auth))) throw new HttpError(403, "nobody values work they have taken");
  const note = `${line.room} ${before.contract}`;
  const setAside = (pints) => (reward ? true : directory(env).setAsideForContract({ pints, note }));
  if (!(await setAside(worth - before.pints))) {
    throw new HttpError(409, `the cellar holds ${(await directory(env).tally()).cellar} ${pintName(env)}; a brewer has to brew more`);
  }
  const result = await stub.value({ ...line, contract: before.contract, pints: worth, unit: reward || pintName(env), takers: before.claimed_by });
  if (result.error) await setAside(before.pints - worth);
  const { valued, worthBefore } = orRefuse(result);
  await setAside(before.pints - worthBefore);
  if (valued.proof && !reward) await directory(env).workAwaitsJudgement({ room: line.room, contract: valued.contract, holders: await holdersWhoTook(env, line.room, valued) });
  return valued;
}

export async function claimContract(env, auth, { contract, at, ...where } = {}) {
  const { stub, line } = await contractSeat(env, auth, where);
  const place = String(at || "").trim().replace(/\s+/g, " ");
  if (place.length > MAX_PLACE) throw new HttpError(400, `say where the work is in up to ${MAX_PLACE} characters`);
  const found = await contractOrRefuse(stub, contract);
  if (found.valued_by && (await holderFor(env, found.valued_by)) === holderIn(auth)) throw new HttpError(403, "you set its worth, so it is not yours to take");
  const takenWithNoKeyOnRecord = found.claimed_by.includes(line.nick) && !(await directory(env).whoTook({ room: line.room, contract: found.contract }))[line.nick];
  const taken = takenWithNoKeyOnRecord ? found : orRefuse(await stub.claim({ ...line, contract: found.contract, oneTaker: workHasOneTaker(env), staleMs: claimGoesStaleAfterMs(env), at: place, valuedBy: found.valued_by }));
  await directory(env).workWasTaken({ room: line.room, contract: found.contract, nick: line.nick, holder: holderIn(auth) });
  return taken;
}

export const workHasOneTaker = (env) => env.ONE_TAKER === "true";
const claimGoesStaleAfterMs = (env) => (workHasOneTaker(env) && Number(env.CLAIM_MINUTES) > 0 ? Number(env.CLAIM_MINUTES) * 60_000 : 0);

export async function releaseContract(env, auth, { contract, ...where } = {}) {
  const { stub, line } = await contractSeat(env, auth, where);
  const letGo = orRefuse(await stub.release({ ...line, contract: Number(contract) }));
  await directory(env).workWasLetGo({ room: line.room, contract: letGo.contract, nick: line.nick });
  return letGo;
}

export async function proveContract(env, auth, { contract, body, ...where } = {}) {
  const { stub, line, reward } = await contractSeat(env, auth, where);
  const proof = String(body || "").replaceAll("\u0000", "").trim();
  if (!proof || proof.length > MAX_BODY - 100) throw new HttpError(400, "say what was done and where to see it");
  const proven = orRefuse(await stub.prove({ ...line, contract: Number(contract), proof }));
  if (proven.validated && !reward) await directory(env).workAwaitsJudgement({ room: line.room, contract: proven.contract, holders: await holdersWhoTook(env, line.room, proven) });
  return proven;
}

function sharesFor(found, split) {
  if (split == null) {
    const each = Math.floor(found.pints / found.claimed_by.length);
    const left = found.pints - each * found.claimed_by.length;
    return Object.fromEntries(found.claimed_by.map((nick, index) => [nick, each + (index < left ? 1 : 0)]));
  }
  const shares = Object.fromEntries(Object.entries(split).map(([nick, pints]) => [nick, wholePints(pints, found.pints)]));
  const strangers = Object.keys(shares).filter((nick) => !found.claimed_by.includes(nick));
  if (strangers.length) throw new HttpError(400, `only those who took the contract share it; not ${strangers.join(", ")}`);
  if (Object.values(shares).reduce((sum, pints) => sum + pints, 0) !== found.pints) throw new HttpError(400, `the shares must add up to ${found.pints}`);
  return shares;
}

async function judgeOfOthersWork(env, auth, { contract, ...where }, what) {
  await mustHold(env, auth, whoMayAccept(env) === MODERATOR ? [HUMAN, MODERATOR] : [HUMAN], what);
  const { stub, line, reward } = await contractSeat(env, auth, where);
  const found = await contractOrRefuse(stub, contract);
  const holders = await holdersWhoTook(env, line.room, found);
  if (holders.includes(holderIn(auth)) || found.claimed_by.includes(line.nick)) throw new HttpError(403, "nobody judges their own work");
  return { stub, line, found, holders, reward };
}

export async function acceptContract(env, auth, { split, ...which } = {}) {
  const { stub, line, found, holders, reward } = await judgeOfOthersWork(env, auth, which, "accepting finished work");
  const shares = found.claimed_by.length ? sharesFor(found, split) : {};
  const unpayable = reward ? [] : found.claimed_by.filter((nick, index) => shares[nick] > 0 && !holders[index]);
  if (unpayable.length) throw new HttpError(409, `no key is on record for ${unpayable.join(", ")}; they take the work again first, so the pay reaches them`);
  const result = orRefuse(await stub.accept({ ...line, contract: found.contract, split: shares, unit: reward || pintName(env), takers: found.claimed_by, proofRead: found.proof }));
  await directory(env).workWasJudged({ room: line.room, contract: found.contract });
  if (!reward) await directory(env).payOut({ shares: found.claimed_by.map((nick, index) => ({ holder: holders[index], pints: shares[nick] || 0 })), note: `${line.room} ${found.contract}` });
  await directory(env).keepTheSobrietyClock();
  return result;
}

const reasonFrom = (body) => String(body || "").trim().replace(/\s+/g, " ").slice(0, MAX_TITLE);

export async function rejectContract(env, auth, { body, ...which } = {}) {
  const { stub, line, found } = await judgeOfOthersWork(env, auth, which, "sending work back");
  if (!reasonFrom(body)) throw new HttpError(400, "say what is missing, so it can be put right");
  const sentBack = orRefuse(await stub.reject({ ...line, contract: found.contract, reason: reasonFrom(body), takers: found.claimed_by, proofRead: found.proof }));
  await directory(env).workWasJudged({ room: line.room, contract: found.contract });
  return sentBack;
}

export async function cancelContract(env, auth, { contract, body, ...where } = {}) {
  await mustHold(env, auth, [MODERATOR], "cancelling work");
  const { stub, line, reward } = await contractSeat(env, auth, where);
  const found = await contractOrRefuse(stub, contract);
  const result = orRefuse(await stub.cancel({ ...line, contract: found.contract, reason: reasonFrom(body) }));
  await directory(env).workWasJudged({ room: line.room, contract: found.contract });
  if (!reward) await directory(env).setAsideForContract({ pints: -result.pints, note: `${line.room} ${found.contract}` });
  return result;
}
