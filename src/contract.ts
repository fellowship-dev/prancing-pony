export const PROPOSE = "propose";
export const VALUE = "value";
export const CLAIM = "claim";
export const PROOF = "proof";
export const ACCEPT = "accept";
export const REJECT = "reject";
export const CANCEL = "cancel";
export const RELEASE = "release";

export const STEPS = [PROPOSE, VALUE, CLAIM, PROOF, ACCEPT, REJECT, CANCEL, RELEASE];
export const finishes = (kind) => kind === ACCEPT || kind === CANCEL;
export const judges = (kind) => finishes(kind) || kind === REJECT;

export const DELETED_WORDS = "(this message was deleted)";
const WORDS_OF_A_STEP = ["title", "proof", "reason", "at"];
export const withoutItsWords = (ref: string): string => JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(ref)).map(([field, value]) => [field, WORDS_OF_A_STEP.includes(field) ? DELETED_WORDS : value])));

export const STATES_LATEST_FIRST = [["cancelled", (row) => row.cancelled_by], ["accepted", (row) => row.accepted_by], ["proven", (row) => row.proof], ["claimed", (row, takers) => takers.length], ["open", (row) => row.validated], ["proposed", () => true]];
export const STATES = STATES_LATEST_FIRST.map(([name]) => name).reverse();

export const isFinished = (contract) => contract.state === "accepted" || contract.state === "cancelled";
export const takersChanged = (contract, takers) => String(contract.claimed_by) !== String(takers);
export const proofReworded = (contract, proofRead) => contract.proof !== proofRead;
export const wentStaleBy = (claimedBy, proof, times, staleMs, now) => staleMs > 0 && claimedBy.length > 0 && !proof && now - Math.max(times[CLAIM] || 0, times[REJECT] || 0) > staleMs;

export const VALUING_WORK_YOU_TOOK = { error: "nobody values work they have taken", status: 403 };
export const TAKING_WORK_YOU_VALUED = { error: "you set its worth, so it is not yours to take", status: 403 };
export const JUDGING_YOUR_OWN_WORK = { error: "nobody judges their own work", status: 403 };
export const cellarIsShort = (cellar, unit) => ({ error: `the cellar holds ${cellar} ${unit}; a brewer has to brew more`, status: 409 });
export const noKeyOnRecordFor = (nicks) => ({ error: `no key is on record for ${nicks.join(", ")}; they take the work again first, so the pay reaches them`, status: 409 });

export const tookItThemselves = (caller, takers) => takers.keys.includes(caller.holder);
export const judgesTheirOwnWork = (caller, nick, contract, takers) => tookItThemselves(caller, takers) || contract.claimed_by.includes(nick);
export const payFor = (contract, takers, split) => contract.claimed_by.map((nick, index) => ({ nick, holder: takers.onRecord[index], pints: split[nick] || 0 }));
export const unpaidIn = (pay) => pay.filter(({ holder, pints }) => pints > 0 && !holder).map(({ nick }) => nick);
