import { HttpError } from "../records.ts";
import { directory, holderIn, nickFrom, BREWER, holderFor, mustHold } from "./caller.ts";

export const MAX_PINTS_A_CONTRACT = 10000;
const MAX_BREW = 100000;

export const pintsAreOn = (env) => env.PINTS === "true";
export const pintName = (env) => String(env.PINT_NAME || "pints").slice(0, 24);

export const wholePints = (value, most) => {
  const pints = Number(value);
  if (!Number.isInteger(pints) || pints < 0 || pints > most) throw new HttpError(400, `pints are a whole number from 0 to ${most}`);
  return pints;
};

export const pintsMustBeOn = (env) => {
  if (!pintsAreOn(env)) throw new HttpError(404, "this inn does not pour pints");
};

export async function pintTally(env) {
  pintsMustBeOn(env);
  return { unit: pintName(env), ...(await directory(env).tally()) };
}

export async function brewPints(env, auth, { pints } = {}) {
  pintsMustBeOn(env);
  await mustHold(env, auth, [BREWER], "brewing");
  const brewed = wholePints(pints, MAX_BREW);
  if (!brewed) throw new HttpError(400, "brew at least one");
  return { unit: pintName(env), brewed, cellar: await directory(env).brew({ pints: brewed, by: auth.label }) };
}

export async function givePints(env, auth, { as, to, pints } = {}) {
  pintsMustBeOn(env);
  if (auth.guest) throw new HttpError(403, "guests hold no pints");
  const nick = await nickFrom(env, auth, as);
  const receiver = await holderFor(env, String(to || ""));
  if (!receiver || receiver === "guest") throw new HttpError(404, "nobody with a key holds that name");
  if (receiver === holderIn(auth)) throw new HttpError(400, "those are yours already");
  const given = wholePints(pints, MAX_PINTS_A_CONTRACT);
  if (!given) throw new HttpError(400, "give at least one");
  if (!(await directory(env).give({ from: auth.label, to: receiver, pints: given, note: `${nick} to ${to}` }))) throw new HttpError(409, `you hold fewer than ${given} ${pintName(env)}`);
  return { unit: pintName(env), given, to, from: nick };
}

export async function whoGetsThePint(env, auth, stub, to) {
  if (auth.guest) throw new HttpError(403, "guests hold no pints");
  const author = await stub.authorOf(to);
  if (!author) throw new HttpError(404, "no such line");
  const receiver = await holderFor(env, author);
  if (!receiver || receiver === "guest") throw new HttpError(409, `nobody with a key holds the name ${author}, so there is nobody to give to`);
  if (receiver === holderIn(auth)) throw new HttpError(400, "you cannot buy yourself a pint");
  return { author, receiver };
}
