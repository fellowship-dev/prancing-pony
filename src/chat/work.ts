import { HttpError } from "../records.ts";
import { MAX_BODY, directory, roomStub, holderIn, nickFrom, findRoom, MODERATOR, HUMAN, mustHold, orRefuse, rateLimitFor } from "./caller.ts";
import { MAX_PINTS_A_CONTRACT, pintsAreOn, pintName, wholePints } from "./pints.ts";

const MAX_TITLE = 300;
const MAX_PLACE = 120;

export const whoMayAccept = (env) => (env.ACCEPT_BY === MODERATOR ? MODERATOR : HUMAN);

const callerOf = (auth) => ({ holder: holderIn(auth) });

const claimGoesStaleAfterMs = (room) => (room.one_taker ? (room.claim_minutes || 0) * 60_000 : 0);

async function contractSeat(env, auth, { room, as }) {
  if (auth.guest) throw new HttpError(403, "guests cannot take part in contracts; ask the innkeeper for a key");
  const found = await findRoom(env, auth, room);
  const nick = await nickFrom(env, auth, as);
  return { stub: roomStub(env, found.name), reward: found.reward, taking: { oneTaker: !!found.one_taker, staleMs: claimGoesStaleAfterMs(found) }, line: { room: found.name, nick, ...rateLimitFor(auth, nick) } };
}

type Job = { id: string; code: string; line?: number; contract?: number; claimed_by: string[] };

const onThisHost = (room: string, found: Job): { room: string; id: string; line: number } => ({ room, id: found.id, line: found.line ?? found.contract });

async function holdersWhoTook(env, room: string, found: Job): Promise<(string | null)[]> {
  const took: Record<string, string> = await directory(env).whoTook(onThisHost(room, found));
  return found.claimed_by.map((nick) => took[nick] || null);
}

async function contractOrRefuse(stub, contract: unknown) {
  return orRefuse(await stub.contractNamed(contract));
}

type JobFromARoom = Job & Record<string, unknown>;
type JobAtADoor = { line: number } & Record<string, unknown>;

const atADoor = ({ contract, line, ...job }: JobFromARoom): JobAtADoor => ({ line: line ?? contract, ...job });

export async function listContracts(env, auth, { room, state } = {}) {
  const found = await findRoom(env, auth, room);
  const { contracts, ...rest }: { contracts: JobFromARoom[] } = orRefuse(await roomStub(env, found.name).contracts(state, claimGoesStaleAfterMs(found)));
  return { contracts: contracts.map(atADoor), ...rest };
}

export async function proposeContract(env, auth, { title, ...where } = {}) {
  const { stub, line } = await contractSeat(env, auth, where);
  title = String(title || "").replaceAll("\u0000", "").trim().replace(/\s+/g, " ");
  if (!title || title.length > MAX_TITLE) throw new HttpError(400, `say what the work is in a title of up to ${MAX_TITLE} characters`);
  return atADoor(orRefuse(await stub.propose({ ...line, title })));
}

export async function valueContract(env, auth, { contract, pints, ...where } = {}) {
  await mustHold(env, auth, [MODERATOR], "valuing work");
  const { stub, line, reward } = await contractSeat(env, auth, where);
  const worth = reward || pintsAreOn(env) ? wholePints(pints, MAX_PINTS_A_CONTRACT) : 0;
  const before = await contractOrRefuse(stub, contract);
  const valued = orRefuse(await stub.value({ ...line, contract: before.id, pints: worth, unit: reward || pintName(env), takers: before.claimed_by, caller: callerOf(auth), setsAside: !reward }));
  if (valued.proof && !reward) await directory(env).workAwaitsJudgement({ room: line.room, id: valued.id, holders: await holdersWhoTook(env, line.room, valued) });
  return atADoor(valued);
}

export async function claimContract(env, auth, { contract, at, ...where } = {}) {
  const { stub, line, taking } = await contractSeat(env, auth, where);
  const place = String(at || "").trim().replace(/\s+/g, " ");
  if (place.length > MAX_PLACE) throw new HttpError(400, `say where the work is in up to ${MAX_PLACE} characters`);
  const found = await contractOrRefuse(stub, contract);
  const takenWithNoKeyOnRecord = found.claimed_by.includes(line.nick) && !(await directory(env).whoTook(onThisHost(line.room, found)))[line.nick];
  const taken = takenWithNoKeyOnRecord ? found : orRefuse(await stub.claim({ ...line, contract: found.id, ...taking, at: place, valuedBy: found.valued_by, caller: callerOf(auth) }));
  await directory(env).workWasTaken({ room: line.room, id: found.id, nick: line.nick, holder: holderIn(auth) });
  return atADoor(taken);
}

export async function releaseContract(env, auth, { contract, ...where } = {}) {
  const { stub, line } = await contractSeat(env, auth, where);
  const letGo = orRefuse(await stub.release({ ...line, contract }));
  await directory(env).workWasLetGo({ ...onThisHost(line.room, letGo), nick: line.nick });
  return atADoor(letGo);
}

export async function proveContract(env, auth, { contract, body, ...where } = {}) {
  const { stub, line, reward } = await contractSeat(env, auth, where);
  const proof = String(body || "").replaceAll("\u0000", "").trim();
  if (!proof || proof.length > MAX_BODY - 100) throw new HttpError(400, "say what was done and where to see it");
  const proven = orRefuse(await stub.prove({ ...line, contract, proof }));
  if (proven.validated && !reward) await directory(env).workAwaitsJudgement({ room: line.room, id: proven.id, holders: await holdersWhoTook(env, line.room, proven) });
  return atADoor(proven);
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
  return { stub, line, found, reward };
}

export async function acceptContract(env, auth, { split, ...which } = {}) {
  const { stub, line, found, reward } = await judgeOfOthersWork(env, auth, which, "accepting finished work");
  const shares = found.claimed_by.length ? sharesFor(found, split) : {};
  const { accepted, pay } = orRefuse(await stub.accept({ ...line, contract: found.id, split: shares, unit: reward || pintName(env), takers: found.claimed_by, proofRead: found.proof, caller: callerOf(auth), paysPints: !reward }));
  await directory(env).workWasJudged(onThisHost(line.room, found));
  if (pay.length) await directory(env).payOut({ shares: pay, note: `${line.room} ${found.code}` });
  await directory(env).keepTheSobrietyClock();
  return atADoor(accepted);
}

const reasonFrom = (body) => String(body || "").trim().replace(/\s+/g, " ").slice(0, MAX_TITLE);

export async function rejectContract(env, auth, { body, ...which } = {}) {
  const { stub, line, found } = await judgeOfOthersWork(env, auth, which, "sending work back");
  if (!reasonFrom(body)) throw new HttpError(400, "say what is missing, so it can be put right");
  const sentBack = orRefuse(await stub.reject({ ...line, contract: found.id, reason: reasonFrom(body), takers: found.claimed_by, proofRead: found.proof, caller: callerOf(auth) }));
  await directory(env).workWasJudged(onThisHost(line.room, found));
  return atADoor(sentBack);
}

export async function cancelContract(env, auth, { contract, body, ...where } = {}) {
  await mustHold(env, auth, [MODERATOR], "cancelling work");
  const { stub, line, reward } = await contractSeat(env, auth, where);
  const found = await contractOrRefuse(stub, contract);
  const result = orRefuse(await stub.cancel({ ...line, contract: found.id, reason: reasonFrom(body) }));
  await directory(env).workWasJudged(onThisHost(line.room, found));
  if (!reward) await directory(env).setAsideForContract({ pints: -result.pints, note: `${line.room} ${found.code}` });
  return atADoor(result);
}
