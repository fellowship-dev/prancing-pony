import { ACTIONS, toolIsShutWhilePaused } from "../actions.ts";
import { HOME_DM_ROOM_PREFIX } from "../directory.ts";
import { HttpError, sha256 } from "../records.ts";
import { asToken, authenticateByHash, directory, orRefuse, unlessTheDirectoryRunsOlderCode } from "./caller.ts";
import { mostNamesInAGroupDm } from "./friends.ts";

interface HomePerson {
  holder: string;
  nick: string;
  keyHash: string;
}

interface HomeAgent extends HomePerson {
  installation: string;
}

export interface VerifiedHomeContext {
  account: { id: string; owner: HomePerson; agents: readonly HomeAgent[] };
  caller: { kind: "browser"; keyHash: string } | { kind: "agent"; installation: string; keyHash: string };
}

const CHAT_ACTIONS = new Map(ACTIONS
  .filter(({ name }) => ["list_rooms", "read", "search", "say", "inbox"].includes(name))
  .map((action) => [action.name, action]));
const notFound = () => new HttpError(404, "no such Home conversation or action");
const unauthorized = () => new HttpError(401, "Home sign-in required");

async function activePrincipal(env: Env, principal: HomePerson, resource: string, owner?: HomePerson): Promise<Auth | null> {
  if (!/^[a-f0-9]{64}$/.test(principal.keyHash)) return null;
  const auth = await authenticateByHash(env, principal.keyHash, undefined, owner ? resource : "").catch((error: unknown) => {
    if (error instanceof HttpError && (error.status === 401 || error.status === 403)) return null;
    throw error;
  });
  if (!auth || auth.owner || auth.guest || auth.only || auth.label !== principal.holder ||
      !(await directory(env).nickBelongsTo(principal.nick, principal.holder))) return null;
  if (!owner) return auth.oauth ? null : auth;
  return auth.oauth && !auth.oauth.seatLink &&
    (await directory(env).isUnderTheWingOf(owner.holder, principal.holder)) ? auth : null;
}

async function openGroup(env: Env, context: VerifiedHomeContext, resource: string, prefix: string, names: unknown) {
  const { owner, agents } = context.account;
  if (!Array.isArray(names) || !names.length || names.length >= mostNamesInAGroupDm(env) ||
      names.some((name: unknown) => typeof name !== "string") || new Set(names).size !== names.length) {
    throw new HttpError(400, "choose distinct people or agents for this conversation");
  }
  const selected = names.map((name) => agents.find((agent) => agent.nick === name));
  if (selected.some((agent) => !agent || agent.holder === owner.holder) ||
      new Set(selected.map((agent) => agent.holder)).size !== selected.length ||
      new Set(selected.map((agent) => agent.installation)).size !== selected.length) throw notFound();
  const active = await Promise.all(selected.map((agent) => activePrincipal(env, agent, resource, owner)));
  if (active.some((auth) => !auth)) throw notFound();
  const sides = [owner, ...selected].map(({ nick, holder }) => ({ name: nick, holder }));
  const members = sides.map(({ name, holder }) => JSON.stringify([name, holder])).sort();
  const room = prefix + (await sha256(JSON.stringify(members))).slice(0, 24);
  return orRefuse(await unlessTheDirectoryRunsOlderCode(
    () => directory(env).openHomeGroup({ room, sides }),
    "Home conversations are not ready yet",
  ));
}

// Only a private service adapter may construct the context and supply the configured resource.
export async function runHomeConversation(
  env: Env, { resource }: { resource: string }, context: VerifiedHomeContext,
  action: string, input: Readonly<Record<string, unknown>> = {},
) {
  const { account, caller } = context;
  if (!account.id || !resource || (caller.kind !== "browser" && caller.kind !== "agent")) throw unauthorized();
  const { owner, agents } = account;
  const ownerAuth = await activePrincipal(env, owner, resource);
  if (!ownerAuth) throw unauthorized();

  const agent = caller.kind === "agent"
    ? agents.find(({ installation, keyHash }) => installation === caller.installation && keyHash === caller.keyHash)
    : undefined;
  const principal = caller.kind === "browser" && caller.keyHash === owner.keyHash ? owner : agent;
  const auth = agent ? await activePrincipal(env, agent, resource, owner) : ownerAuth;
  if (!principal || !auth) throw unauthorized();

  const as = await asToken(env, principal.nick);
  if (input.as != null && input.as !== as) throw notFound();
  if (action === "hello") return { nick: principal.nick, as };
  if (action === "workspace_members") {
    if (agent) return { members: [{ nick: principal.nick }] };
    const active = await Promise.all(agents.map((record) => activePrincipal(env, record, resource, owner)));
    return { members: [owner, ...agents.filter((_, index) => active[index])].map(({ nick }) => ({ nick })) };
  }

  const homeRoomPrefix = HOME_DM_ROOM_PREFIX + (await sha256(account.id)).slice(0, 32) + "-";
  const scopedAuth = { ...auth, homeRoomPrefix };
  if (action === "dm") {
    if (agent) throw notFound();
    await toolIsShutWhilePaused(env, scopedAuth, HOME_GROUP_ACTION, {});
    return openGroup(env, context, resource, homeRoomPrefix, input.names);
  }

  const chat = CHAT_ACTIONS.get(action);
  if (!chat) throw notFound();
  const args = { ...input, as, wait: 0 };
  await toolIsShutWhilePaused(env, scopedAuth, chat, args);
  return chat.run(env, scopedAuth, args);
}

const HOME_GROUP_ACTION = ACTIONS.find(({ name }) => name === "dm");
