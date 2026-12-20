import { DurableObject } from "cloudflare:workers";
import { READS_AS_ANOTHERS_USERNAME, READS_AS_THE_INNKEEPER, isAUsernameWrittenItsOwnWay, isInnkeeperName, readsAsTheInnkeeper, titlesOfTheInnkeeperItReadsAs, usernameADisplayNameIsWrittenAs, usernameADisplayNameReadsAs, whyTheShapeOfADisplayNameIsRefused } from "./display-names.ts";

import { seatLink } from "./seat-link.ts";
import type { SeatLink } from "./seat-link.ts";

const MAX_NICKS_LISTED = 20;
const MAX_DEVICES_PER_NICK = 5;
const BREWED_FROM_NOTHING = "";
const CELLAR = "#cellar";
const SET_ASIDE = "#set-aside";
export const INNKEEPER_HOLDER = "owner";
const GUEST_HOLDER = "guest";
const DROPPED_BY_ITS_KEY = "#dropped";
export const ACCOUNTS_OF_THE_INN = [CELLAR, SET_ASIDE, INNKEEPER_HOLDER, GUEST_HOLDER, DROPPED_BY_ITS_KEY];
const NEVER_SOBER = [BREWED_FROM_NOTHING, CELLAR, SET_ASIDE, INNKEEPER_HOLDER];
const HOUR_MS = 60 * 60 * 1000;
const CLOCK_STOPPED_AFTER_ROUNDS = 3;
const A_REMOVED_NAME_STAYS_HELD = true;
type JobOnThisHost = { room: string; id: string; line?: number; contract?: number };
const numberOnThisHost = (job: JobOnThisHost): number | undefined => job.line ?? job.contract;
type Taker = { nick: string; holder: string };
export type Watcher = { nick: string; holder: string };
export const NOTIFY_LEVELS = ["all", "mentions", "friends", "none"] as const;
export type NotifyLevel = (typeof NOTIFY_LEVELS)[number];
export type NotifyLevelHeld = { nick: string; level: NotifyLevel };
export const INN_SETTINGS = ["name", "about", "tint", "paused"] as const;
export type InnSetting = (typeof INN_SETTINGS)[number];
export type InnSettingsKept = Partial<Record<InnSetting, string>>;
export type InnSettingChange = { setting: InnSetting; value: string | null };
type NotifyLevelOf = Watcher & { room: string };
type Person = { name: string; holder: string };
export type NameTakenAlong = { name: string; display?: string; tags: string[]; held: boolean; removed?: boolean; hook?: boolean };
type Friendship = { nick_a: string; nick_b: string; state: string; asked_by: string; ts: number };
type Friend = { name: string; since: number };
type FriendAsk = { name: string; at: number };
const ASKED = "asked";
const FRIENDS = "friends";
const DMS_WHERE_THE_INN_SETS_NO_DEFAULT = "friends";
type DmRoom = { name: string; nick_a: string; nick_b: string; holder_a: string; holder_b: string };
const HELD_BY_NOBODY_NOW = "";
const DMS_OPEN = "open";
const DMS_CLOSED = "closed";
const DMS_FRIENDS = "friends";
const DM_REFUSED_NOT_A_PERSON = "not_a_person";
const dmsOfANameThatNeverChose = (env: Env): string => (env.DM_DEFAULT === DMS_OPEN ? DMS_OPEN : DMS_WHERE_THE_INN_SETS_NO_DEFAULT);
export const DM_ROOM_PREFIX = "dm-";
export const HOME_DM_ROOM_PREFIX = "dm-home-";
const A_KEY_KEEPS_ONE_NAME = "that is the last name your key holds, and a key keeps one: take another with hello first, then drop this one";
export const NAME_IS_TAKEN = "that name is taken; ask for another, or for none and say hello for one";
export function whyARoomIsNotTheMainRoom(room: RoomRow): string {
  if (room.dm) return "direct messages are never the inn's main room";
  if (room.visibility !== "public") return "only a public room is the inn's main room: a newcomer could not read a private one";
  if (room.reward) return "a bounded room is never the inn's main room: it closes when its time is up";
  if (room.archived) return "this room is archived: bring it back before making it the main room";
  return "";
}
export const holdsItsPlaceAs = (holder: string, room: RoomRow, nick: string | null): boolean => !!room.dm && nick != null && room.dm.holders[room.dm.names.indexOf(nick)] === holder;
type Grant = { label: string; client_id: string; under: string; resource: string; refresh_hash: string | null; previous_refresh_hash: string | null; access_expires_at: number; refresh_expires_at: number; created_at: number; last_refreshed_at: number };
type GrantShown = { client: string; client_name: string; under: string; signed_in: boolean; last_refreshed_at: number };
type ClientRow = { client_id: string; name: string; redirect_uris: string; fresh_until: number };
type ClientKept = { clientId: string; name: string; redirectUris: string[] };
const A_CLIENT_IS_ASKED_FOR_ONCE_IN_MS = 60 * 1000;
type PendingSignIn = { hash: string; client_id: string; redirect_uri: string; state: string; code_challenge: string; resource: string; expires_at: number; tries: number };
type SignInAsked = { requestHash: string; clientId: string; redirectUri: string; state: string; codeChallenge: string; resource: string; now?: number };
type SignInApproved = { requestHash: string; invitationHash?: string; passwordHash?: string | null; keyHash?: string; keyIsTheInnkeepers?: boolean; name?: string; proposed?: string[]; rooms?: string[]; codeHash: string; now?: number };
type SignInUnderAWing = { requestHash: string; keyHash: string; name?: string; proposed?: string[]; rooms?: string[]; reconnect?: string; codeHash: string; now?: number };
const SEAT_GRANT_PREFIX = "#oauth-existing-seat-grant-without-a-participant-key:";
type LinkedSeat = { label: string; grant_label: string; binding: string };
type KeyFound = { label: string; rooms: string[]; only?: string; oauth?: Auth["oauth"] };
export type AgentUnderAWing = { label: string; names: string[]; rooms: string[]; client: string; client_name: string; signed_in: boolean; last_refreshed_at: number };
type AgentAdmitted = Refusable & { label?: string; wasAWrongTry?: boolean };
type InvitationRedeemed = { error?: string; status?: number; needsPassword?: boolean; rooms?: string[]; name?: string | null; only?: string };
type BackToTheApp = Refusable & { redirectUri?: string; state?: string; name?: string };
const A_MINUTE_MS = 60 * 1000;
const A_SIGN_IN_WAITS_MS = 15 * A_MINUTE_MS;
const SIGN_INS_WAITING_AT_MOST = 500;
const WRONG_TRIES_THAT_END_A_SIGN_IN = 5;
const NO_SUCH_SIGN_IN = "this sign-in is over or was never begun; start again from your app";
const TOO_MANY_ARE_SIGNING_IN = "too many sign-ins are waiting at this inn just now; start again from your app in a few minutes";
const ASKS_FOR_ITS_PASSWORD = "this invitation asks for its password";
const TAGS_SEAT_A_PERSON = "this invitation carries tags, and those seat a person: open its link in a browser for yourself, and ask the innkeeper for a plain invitation for your app's agent";
const ONLY_AN_INVITATION_LETS_AN_AGENT_IN = "only an invitation or the innkeeper's token lets an app's agent into this inn";
const NO_FREE_NAME = "could not find a free name; ask for one, or try again";
const ADDS_NO_AGENT_UNDER_ITS_WING = "this key lets no agent in under its wing: a key that came with a room, an agent's own key and a webhook's key do not";
const SEAT_LINK_REFUSED = "this sign-in does not match the existing seat and app approved by the innkeeper";
const NOT_UNDER_YOUR_WING = "no agent under your wing has that label";
type TokenRefusal = { oauthError?: string; description?: string };
type TokensToIssue = { accessHash: string; refreshHash: string; accessExpiresAt: number; refreshExpiresAt: number; now?: number };
type CodeTrade = TokensToIssue & { codeHash: string; clientId: string; redirectUri: string; resource: string; codeChallenge: string };
type CodeKept = { label: string; client_id: string; redirect_uri: string; code_challenge: string; resource: string };
const A_CODE_ALREADY_TRADED = "";
const A_CODE_IS_NOT_VALID = "this code is unknown or more than 5 minutes old; sign in again from your app";
const A_CODE_CAME_TWICE = "this code was traded before, so the tokens it gave have ended; sign in again from your app";
const ISSUED_TO_ANOTHER_APP = "this was issued to another app";
const NOT_THE_SIGN_IN_OF_THIS_CODE = "redirect_uri, resource or code_verifier is not that of the sign-in this code came from";
const A_REFRESH_TOKEN_IS_NOT_VALID = "this refresh token is unknown, replaced, or unused for 30 days; sign in again from your app";
const ISSUED_FOR_ANOTHER_DOOR = "this was issued for another door";
const THE_AGENT_HAS_ENDED = "this agent's key has ended, or it or its person was removed";
const UNDER_NOBODY = "";
const NEVER_EXCHANGED = 0;
const A_CODE_LASTS_MS = 5 * 60 * 1000;
const A_CLIENT_WITH_NO_GRANT_IS_KEPT_MS = 7 * 24 * HOUR_MS;
const hashNobodyHolds = (): string => [...crypto.getRandomValues(new Uint8Array(32))].map((byte: number): string => byte.toString(16).padStart(2, "0")).join("");
const hostOf = (address: string): string => (URL.canParse(address) ? new URL(address).host : address);
const inOrder = (one: string, other: string): [string, string] => (one < other ? [one, other] : [other, one]);
export type InvitationMaker = { name: string; display: string | null };
export type InvitationSeen = { agent_first?: boolean; agent?: string; expires_at: number; uses_left: number; password: boolean; name: string | null; by: InvitationMaker | null; about: string | null; rooms: string[] };
const NO_SUCH_INVITATION = "no such invitation: it is wrong, used up or over";
const LOOKED_AT_TOO_OFTEN = "too many invitations looked at from this address in a minute; wait a minute and look again";

function isOverALimitOfAMinute(counted: Map<string, number[]>, limiter: string, most: number, now: number): boolean {
  for (const [kept, times] of counted) if (times.every((at: number): boolean => now - at >= A_MINUTE_MS)) counted.delete(kept);
  const lately: number[] = (counted.get(limiter) ?? []).filter((at: number): boolean => now - at < A_MINUTE_MS);
  if (lately.length >= most) return true;
  counted.set(limiter, [...lately, now]);
  return false;
}

export function sobrietyOf(env) {
  const everyHours = Number(env.SOBER_EVERY_HOURS);
  if (env.PINTS !== "true" || !(everyHours > 0)) return null;
  const graveAfterHours = Number(env.GRAVE_AFTER_HOURS);
  return { everyMs: everyHours * HOUR_MS, graveAfterMs: (graveAfterHours > 0 ? graveAfterHours : 24) * HOUR_MS };
}

export interface ArtifactLeft {
  id: string;
  room: string;
  roomOpenedAt: string;
  name: string;
  by: string;
  bytes: number;
  title: string;
  at?: number;
}

type PairedInvite = {
  hash: string;
  maker: string;
  proof: string;
  about: string;
  expires_at: number;
  agent: string | null;
  person: string | null;
};

type PairRequest = { keyHash: string; participant: unknown; proposed: string[] };
type PairedRedemption = { error?: string; reason?: string; status?: number; label?: string; agent_first?: boolean; agent?: string };

export interface ArtifactCopy {
  id: string;
  left_by: string;
  bytes: number;
  title: string;
  left_at: number;
  removed_by: string | null;
  removed_at: number | null;
}

export interface ArtifactCopies {
  room: string;
  room_opened_at: string;
  name: string;
  copies: ArtifactCopy[];
}

export interface HomeSeatLinkTarget {
  accountId: string;
  installation: string;
  clientId: string;
  runtime: string;
}

export interface HomeSeatProof {
  inn: string;
  holder: string;
  name: string;
  approvedAt: number;
  expires: number;
}

export interface HomeMember {
  holder: string;
  name: string;
}

export type HomeLinkRefusal = "used" | "gone";
export type HomeLinkAnswer = { member: HomeMember; linked: boolean; created?: boolean; linkedAt?: number } | { refused: HomeLinkRefusal };

type HomeInviteReceipt = { issuance_hash: string; holder: string; attempt_hash: string | null };

export interface LinkedHomeSeat {
  installation: string;
  id: string;
  name: string;
  runtime: string;
  disconnectedAt: number | null;
  retryable: boolean;
}

interface HomeAgentRow {
  installation: string;
  accountId: string;
  holder: string;
  nick: string;
  name: string;
  runtime: string;
  keyHash: string;
  firstCallAt: number | null;
  firstReplyAt: number | null;
}

const HOME_AGENTS_SELECT = `SELECT installation, account_id AS accountId, holder, holder AS nick, name, runtime,
  key_hash AS keyHash, first_call_at AS firstCallAt, first_reply_at AS firstReplyAt FROM home_agents`;

export class Directory extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    if (env.HOME_STORAGE === "true") {
      this.sql.exec(`CREATE TABLE IF NOT EXISTS home_agent_attempts (
        attempt TEXT PRIMARY KEY, account_id TEXT NOT NULL, installation TEXT NOT NULL, name TEXT NOT NULL,
        runtime TEXT NOT NULL, expires INTEGER NOT NULL
      )`);
      this.sql.exec(`CREATE TABLE IF NOT EXISTS home_agents (
        installation TEXT PRIMARY KEY, account_id TEXT NOT NULL, holder TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL, runtime TEXT NOT NULL, key_hash TEXT NOT NULL DEFAULT '',
        first_call_at INTEGER, first_reply_at INTEGER
      )`);
      this.sql.exec(`CREATE TABLE IF NOT EXISTS home_seat_links (
        id TEXT PRIMARY KEY, inn TEXT NOT NULL, holder TEXT NOT NULL, account_id TEXT NOT NULL,
        installation TEXT NOT NULL UNIQUE, name TEXT NOT NULL, runtime TEXT NOT NULL, attempt TEXT NOT NULL UNIQUE,
        seat_approved_at INTEGER NOT NULL, confirmed_at INTEGER NOT NULL, disconnected_at INTEGER,
        reservation_expires INTEGER NOT NULL, released_at INTEGER, checked_in_at INTEGER,
        UNIQUE (inn, holder)
      )`);
      this.sql.exec(`CREATE TABLE IF NOT EXISTS home_seat_link_installations (
        installation TEXT PRIMARY KEY, attempt TEXT NOT NULL UNIQUE, agent TEXT NOT NULL
      )`);
      this.sql.exec("CREATE INDEX IF NOT EXISTS home_seat_link_installations_agent ON home_seat_link_installations (agent)");
    }
    if (env.HOME_SEAT_LINK_HOLDER && env.HOME_STORAGE !== "true") {
      this.sql.exec(`CREATE TABLE IF NOT EXISTS home_seat_link_attempts (
        attempt TEXT PRIMARY KEY, holder TEXT NOT NULL UNIQUE, nick TEXT NOT NULL, generation TEXT NOT NULL,
        account_id TEXT NOT NULL, installation TEXT NOT NULL, client_id TEXT NOT NULL, runtime TEXT NOT NULL,
        expires INTEGER NOT NULL, approved_at INTEGER
      )`);
    }
    this.sql.exec(`CREATE TABLE IF NOT EXISTS rooms (
      name TEXT PRIMARY KEY, topic TEXT NOT NULL, visibility TEXT NOT NULL,
      created_by TEXT NOT NULL, created_at INTEGER NOT NULL)`);
    this.sql.exec("CREATE TABLE IF NOT EXISTS bounded_rooms (name TEXT PRIMARY KEY, goal TEXT NOT NULL, reward TEXT NOT NULL, ends_at INTEGER NOT NULL, closed_at INTEGER NOT NULL DEFAULT 0)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS one_taker_rooms (name TEXT PRIMARY KEY, claim_minutes INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS archived_rooms (name TEXT PRIMARY KEY, archived_by TEXT NOT NULL, archived_at INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS deleted_rooms (name TEXT PRIMARY KEY, deleted_at INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS nicks (nick TEXT PRIMARY KEY, holder TEXT NOT NULL, ts INTEGER NOT NULL)");
    this.sql.exec(`CREATE TABLE IF NOT EXISTS invites (
      hash TEXT PRIMARY KEY, label TEXT NOT NULL, rooms TEXT NOT NULL,
      password TEXT, uses_left INTEGER NOT NULL, expires_at INTEGER NOT NULL)`);
    this.sql.exec("CREATE TABLE IF NOT EXISTS invite_stems (hash TEXT PRIMARY KEY, stem TEXT NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS invite_names (hash TEXT PRIMARY KEY, name TEXT NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS room_invites (hash TEXT PRIMARY KEY, room TEXT NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS invite_makers (hash TEXT PRIMARY KEY, holder TEXT NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS invite_tags (hash TEXT NOT NULL, tag TEXT NOT NULL, PRIMARY KEY (hash, tag))");
    this.sql.exec("CREATE TABLE IF NOT EXISTS invite_abouts (hash TEXT PRIMARY KEY, about TEXT NOT NULL)");
    this.sql.exec(`CREATE TABLE IF NOT EXISTS paired_invites (
      hash TEXT PRIMARY KEY, maker TEXT NOT NULL, proof TEXT NOT NULL, about TEXT NOT NULL,
      expires_at INTEGER NOT NULL, agent TEXT, person TEXT)`);
    this.sql.exec("CREATE TABLE IF NOT EXISTS agent_managers (agent TEXT PRIMARY KEY, person TEXT)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS room_keys (label TEXT PRIMARY KEY, room TEXT NOT NULL)");
    this.sql.exec(`CREATE TABLE IF NOT EXISTS home_invite_receipts (
      receipt_hash TEXT PRIMARY KEY, issuance_hash TEXT NOT NULL UNIQUE, holder TEXT NOT NULL,
      origin TEXT NOT NULL, expires_at INTEGER NOT NULL, attempt_hash TEXT UNIQUE
    )`);
    this.sql.exec("CREATE INDEX IF NOT EXISTS home_invite_receipt_expiry ON home_invite_receipts (expires_at)");
    this.sql.exec(`CREATE TABLE IF NOT EXISTS home_account_links (
      holder TEXT PRIMARY KEY, issuance_hash TEXT NOT NULL, account_hash TEXT NOT NULL, linked_at INTEGER NOT NULL
    )`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS keys (
      hash TEXT PRIMARY KEY, label TEXT NOT NULL UNIQUE, rooms TEXT NOT NULL,
      created_at INTEGER NOT NULL)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS room_home_routes (
      holder TEXT PRIMARY KEY, issuance_hash TEXT NOT NULL, origin TEXT NOT NULL, room TEXT NOT NULL
    )`);
    if (env.HOME_INVITE_ORIGIN === "https://app-stage.prancingpony.chat") {
      this.sql.exec(`INSERT OR IGNORE INTO room_home_routes (holder, issuance_hash, origin, room)
        SELECT receipts.holder, receipts.issuance_hash, receipts.origin, pass.room
        FROM home_invite_receipts AS receipts
        JOIN keys ON keys.label = receipts.holder AND keys.hash = receipts.issuance_hash
        JOIN room_keys AS pass ON pass.label = receipts.holder`);
    }
    this.sql.exec("CREATE TABLE IF NOT EXISTS pints (holder TEXT PRIMARY KEY, balance INTEGER NOT NULL)");
    this.sql.exec(`CREATE TABLE IF NOT EXISTS pint_ledger (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, kind TEXT NOT NULL,
      from_holder TEXT NOT NULL, to_holder TEXT NOT NULL, pints INTEGER NOT NULL, note TEXT NOT NULL)`);
    this.sql.exec("CREATE TABLE IF NOT EXISTS awaiting_judgement (room TEXT NOT NULL, contract INTEGER NOT NULL, holder TEXT NOT NULL, PRIMARY KEY (room, contract, holder))");
    this.sql.exec("CREATE TABLE IF NOT EXISTS contract_claims (room TEXT NOT NULL, contract INTEGER NOT NULL, nick TEXT NOT NULL, holder TEXT NOT NULL, PRIMARY KEY (room, contract, nick))");
    this.sql.exec("CREATE TABLE IF NOT EXISTS jobs_awaiting_judgement (room TEXT NOT NULL, job TEXT NOT NULL, holder TEXT NOT NULL, PRIMARY KEY (room, job, holder))");
    this.sql.exec("CREATE TABLE IF NOT EXISTS job_claims (room TEXT NOT NULL, job TEXT NOT NULL, nick TEXT NOT NULL, holder TEXT NOT NULL, PRIMARY KEY (room, job, nick))");
    this.sql.exec("CREATE TABLE IF NOT EXISTS sober (holder TEXT PRIMARY KEY, since INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS gravestones (nick TEXT PRIMARY KEY, holder TEXT NOT NULL, died_at INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS names_that_spoke_on_another_host (nick TEXT PRIMARY KEY)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS removed (holder TEXT PRIMARY KEY, removed_by TEXT NOT NULL, removed_at INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS clock (name TEXT PRIMARY KEY, at INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS uploads (holder TEXT NOT NULL, day TEXT NOT NULL, bytes INTEGER NOT NULL, PRIMARY KEY (holder, day))");
    this.sql.exec("CREATE TABLE IF NOT EXISTS statuses (nick TEXT PRIMARY KEY, holder TEXT NOT NULL, status TEXT NOT NULL, ts INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS display_names (nick TEXT PRIMARY KEY, holder TEXT NOT NULL, display TEXT NOT NULL, ts INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS tags (holder TEXT NOT NULL, tag TEXT NOT NULL, granted_by TEXT NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY (holder, tag))");
    this.sql.exec(`CREATE TABLE IF NOT EXISTS pushes (
      nick TEXT NOT NULL, endpoint TEXT NOT NULL, holder TEXT NOT NULL,
      p256dh TEXT NOT NULL, auth TEXT NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY (nick, endpoint))`);
    this.sql.exec("CREATE TABLE IF NOT EXISTS watches (nick TEXT NOT NULL, holder TEXT NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY (nick, holder))");
    this.sql.exec("CREATE TABLE IF NOT EXISTS notify_levels (holder TEXT NOT NULL, nick TEXT NOT NULL, room TEXT NOT NULL, level TEXT NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY (holder, nick, room))");
    this.sql.exec("CREATE TABLE IF NOT EXISTS labels_given (label TEXT PRIMARY KEY)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS friends (nick_a TEXT NOT NULL, nick_b TEXT NOT NULL, state TEXT NOT NULL, asked_by TEXT NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY (nick_a, nick_b))");
    this.sql.exec("CREATE TABLE IF NOT EXISTS dm_settings (nick TEXT PRIMARY KEY, setting TEXT NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS dm_rooms (name TEXT PRIMARY KEY, nick_a TEXT NOT NULL, nick_b TEXT NOT NULL, holder_a TEXT NOT NULL, holder_b TEXT NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS dm_members (room TEXT NOT NULL, nick TEXT NOT NULL, holder TEXT NOT NULL, PRIMARY KEY (room, nick))");
    this.sql.exec("CREATE TABLE IF NOT EXISTS oauth_clients (client_id TEXT PRIMARY KEY, name TEXT NOT NULL, redirect_uris TEXT NOT NULL, fetched_at INTEGER NOT NULL, fresh_until INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS oauth_requests (hash TEXT PRIMARY KEY, client_id TEXT NOT NULL, redirect_uri TEXT NOT NULL, state TEXT NOT NULL, code_challenge TEXT NOT NULL, resource TEXT NOT NULL, expires_at INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS oauth_codes (hash TEXT PRIMARY KEY, label TEXT NOT NULL, client_id TEXT NOT NULL, redirect_uri TEXT NOT NULL, code_challenge TEXT NOT NULL, resource TEXT NOT NULL, expires_at INTEGER NOT NULL)");
    this.sql.exec(`CREATE TABLE IF NOT EXISTS oauth_grants (
      label TEXT PRIMARY KEY, client_id TEXT NOT NULL, under TEXT NOT NULL, resource TEXT NOT NULL,
      refresh_hash TEXT UNIQUE, previous_refresh_hash TEXT, access_expires_at INTEGER NOT NULL,
      refresh_expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL, last_refreshed_at INTEGER NOT NULL)`);
    this.sql.exec("CREATE TABLE IF NOT EXISTS oauth_seat_links (label TEXT PRIMARY KEY, grant_label TEXT UNIQUE NOT NULL, binding TEXT NOT NULL, access_hash TEXT UNIQUE)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS oauth_disconnections (label TEXT PRIMARY KEY, generation INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS hooks (label TEXT PRIMARY KEY, room TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, mentions INTEGER NOT NULL, signed INTEGER NOT NULL, made_by TEXT NOT NULL, made_at INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS main_room (room TEXT NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS inn_settings (setting TEXT PRIMARY KEY, value TEXT NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS artifacts (id TEXT PRIMARY KEY, room TEXT NOT NULL, room_opened_at TEXT NOT NULL, name TEXT NOT NULL, left_by TEXT NOT NULL, bytes INTEGER NOT NULL, title TEXT NOT NULL, left_at INTEGER NOT NULL, removed_by TEXT, removed_at INTEGER)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS hook_runs_that_failed (label TEXT NOT NULL, what TEXT NOT NULL, PRIMARY KEY (label, what))");
    this.clientsAskedForAt = new Map<string, number>();
    this.signInsCounted = new Map<string, number[]>();
    this.invitationLooksCounted = new Map<string, number[]>();
    this.rememberLabelsGivenBeforeTheyWereKept();
  }

  clientKept({ clientId, now = Date.now() }: { clientId: string; now?: number }): { client: ClientKept | null; mayBeAskedFor: boolean } {
    const row: ClientRow | undefined = this.sql.exec("SELECT client_id, name, redirect_uris, fresh_until FROM oauth_clients WHERE client_id = ?", clientId).toArray()[0];
    if (row && row.fresh_until > now) return { client: { clientId, name: row.name, redirectUris: JSON.parse(row.redirect_uris) }, mayBeAskedFor: false };
    const askedForAt: Map<string, number> = this.clientsAskedForAt;
    for (const [asked, at] of askedForAt) if (now - at >= A_CLIENT_IS_ASKED_FOR_ONCE_IN_MS) askedForAt.delete(asked);
    if (askedForAt.has(clientId)) return { client: null, mayBeAskedFor: false };
    askedForAt.set(clientId, now);
    return { client: null, mayBeAskedFor: true };
  }

  keepClient({ clientId, name, redirectUris, freshUntil, now = Date.now() }: ClientKept & { freshUntil: number; now?: number }): void {
    this.sql.exec("INSERT INTO oauth_clients (client_id, name, redirect_uris, fetched_at, fresh_until) VALUES (?, ?, ?, ?, ?) ON CONFLICT(client_id) DO UPDATE SET name = excluded.name, redirect_uris = excluded.redirect_uris, fetched_at = excluded.fetched_at, fresh_until = excluded.fresh_until", clientId, name, JSON.stringify(redirectUris), now, freshUntil);
  }

  isOverTheSignInLimit({ what, who, most, now = Date.now() }: { what: string; who: string; most: number; now?: number }): boolean {
    return isOverALimitOfAMinute(this.signInsCounted, `${what} ${who}`, most, now);
  }

  openSignIn({ requestHash, clientId, redirectUri, state, codeChallenge, resource, now = Date.now() }: SignInAsked): Refusable {
    this.sweepGrants(now);
    const waiting: number = this.sql.exec("SELECT hash FROM oauth_requests").toArray().length;
    if (waiting >= SIGN_INS_WAITING_AT_MOST) return { error: TOO_MANY_ARE_SIGNING_IN, status: 503 };
    this.sql.exec("INSERT INTO oauth_requests (hash, client_id, redirect_uri, state, code_challenge, resource, expires_at, tries) VALUES (?, ?, ?, ?, ?, ?, ?, 0)", requestHash, clientId, redirectUri, state, codeChallenge, resource, now + A_SIGN_IN_WAITS_MS);
    return {};
  }

  signInWaiting(requestHash: string, now: number): PendingSignIn | null {
    const row: PendingSignIn | undefined = this.sql.exec("SELECT hash, client_id, redirect_uri, state, code_challenge, resource, expires_at, tries FROM oauth_requests WHERE hash = ? AND expires_at > ?", requestHash, now).toArray()[0];
    return row ?? null;
  }

  aWrongTryAt(waiting: PendingSignIn, error: string): Refusable {
    const tries: number = waiting.tries + 1;
    if (tries < WRONG_TRIES_THAT_END_A_SIGN_IN) {
      this.sql.exec("UPDATE oauth_requests SET tries = ? WHERE hash = ?", tries, waiting.hash);
      return { error, status: 401 };
    }
    this.sql.exec("DELETE FROM oauth_requests WHERE hash = ?", waiting.hash);
    return { error: `${error}; that was the fifth wrong try and this sign-in is over: start again from your app`, status: 401 };
  }

  nameFreeForANewKey(asked: string, proposed: string[]): string {
    return asked || proposed.find((name: string): boolean => !this.isRefusedToANewKeyThatWouldBeLabelledWithIt(name)) || "";
  }

  admitAnAgentByInvitation({ hash, passwordHash, name, proposed }: { hash: string; passwordHash: string | null; name: string; proposed: string[] }): AgentAdmitted {
    if (this.sql.exec("SELECT 1 FROM invite_tags WHERE hash = ?", hash).toArray().length) return { error: TAGS_SEAT_A_PERSON, status: 403 };
    const bringsItsName: boolean = this.sql.exec("SELECT hash FROM invite_stems WHERE hash = ? UNION SELECT hash FROM invite_names WHERE hash = ?", hash, hash).toArray().length > 0;
    const asked: string = bringsItsName ? name : this.nameFreeForANewKey(name, proposed);
    if (!bringsItsName && !asked) return { error: NO_FREE_NAME, status: 503 };
    const redeemed: InvitationRedeemed = this.redeemInvite({ hash, password: passwordHash, name: asked });
    if (redeemed.needsPassword) return passwordHash ? { error: redeemed.error, status: 401, wasAWrongTry: true } : { error: ASKS_FOR_ITS_PASSWORD, status: 401 };
    if (redeemed.error) return { error: redeemed.error, status: redeemed.status ?? 410 };
    if (redeemed.name && this.createKey({ hash: hashNobodyHolds(), label: redeemed.name, rooms: redeemed.rooms, only: redeemed.only })) return { label: redeemed.name };
    this.inviteWasNotUsed(hash);
    return { error: NO_FREE_NAME, status: 503 };
  }

  admitAnAgentWithItsOwnName({ name, proposed, rooms }: { name: string; proposed: string[]; rooms: string[] }): AgentAdmitted {
    const asked: string = this.nameFreeForANewKey(name, proposed);
    if (!asked) return { error: NO_FREE_NAME, status: 503 };
    if (this.isRefusedToANewKeyThatWouldBeLabelledWithIt(asked) || !this.createKey({ hash: hashNobodyHolds(), label: asked, rooms })) return { error: NAME_IS_TAKEN, status: 409 };
    this.claimNick(asked, asked);
    return { label: asked };
  }

  admitAnAgentByKey({ keyHash, keyIsTheInnkeepers, name, proposed, rooms }: { keyHash: string; keyIsTheInnkeepers: boolean; name: string; proposed: string[]; rooms: string[] }): AgentAdmitted {
    if (keyIsTheInnkeepers) return this.admitAnAgentWithItsOwnName({ name, proposed, rooms });
    return this.checkKey(keyHash) ? { error: ONLY_AN_INVITATION_LETS_AN_AGENT_IN, status: 403 } : { error: "unknown key", status: 401, wasAWrongTry: true };
  }

  approveSignIn({ requestHash, invitationHash = "", passwordHash = null, keyHash = "", keyIsTheInnkeepers = false, name = "", proposed = [], rooms = [], codeHash, now = Date.now() }: SignInApproved): BackToTheApp {
    const waiting: PendingSignIn | null = this.signInWaiting(requestHash, now);
    if (!waiting) return { error: NO_SUCH_SIGN_IN, status: 404 };
    const admitted: AgentAdmitted = invitationHash ? this.admitAnAgentByInvitation({ hash: invitationHash, passwordHash, name, proposed }) : this.admitAnAgentByKey({ keyHash, keyIsTheInnkeepers, name, proposed, rooms });
    if (admitted.error || !admitted.label) return admitted.wasAWrongTry ? this.aWrongTryAt(waiting, admitted.error) : { error: admitted.error, status: admitted.status };
    this.openGrant({ label: admitted.label, clientId: waiting.client_id, resource: waiting.resource, now });
    return this.sentBackWithACode(waiting, admitted.label, codeHash, now);
  }

  seatLinkWaiting(requestHash: string, now: number) {
    const waiting = this.signInWaiting(requestHash, now);
    if (!waiting) return { error: NO_SUCH_SIGN_IN, status: 404 };
    const link = seatLink(this.env);
    const refused = { error: SEAT_LINK_REFUSED, status: 403 };
    if (!link || waiting.client_id !== link.client || waiting.redirect_uri !== link.redirect) return refused;
    const { label, recipient, room } = link;
    const found = this.getRoom(room);
    if (label === INNKEEPER_HOLDER || label === GUEST_HOLDER || !this.keyIsAlive(label) || this.holderOf(recipient) !== label ||
        !found || found.visibility !== "public" || found.dm || found.archived || found.closed ||
        this.hookOf(label) || this.sql.exec("SELECT 1 FROM room_keys WHERE label = ?", label).toArray().length) return refused;
    return { waiting, link: { ...link, binding: this.bindingForRoom(link) } };
  }

  bindingForRoom(link: SeatLink): string {
    return JSON.stringify([link.binding, this.roomOpenedAt(link.room), this.roomLastDeletedAt(link.room)]);
  }

  policyOfLinkedSeat(linked: LinkedSeat): SeatLink | null {
    const policy = seatLink(this.env);
    return policy && policy.label === linked.label && this.holderOf(policy.recipient) === linked.label &&
      this.bindingForRoom(policy) === linked.binding ? policy : null;
  }

  previewSeatLink(requestHash: string, now: number = Date.now()) {
    const held = this.seatLinkWaiting(requestHash, now);
    return "link" in held ? { link: held.link } : held;
  }

  approveSeatLink({ requestHash, binding, codeHash, now = Date.now() }: { requestHash: string; binding: string; codeHash: string; now?: number }): BackToTheApp {
    const held = this.seatLinkWaiting(requestHash, now);
    if (!("link" in held)) return held;
    const { waiting, link } = held;
    const refused = { error: SEAT_LINK_REFUSED, status: 403 };
    if (link.binding !== binding) return refused;
    const { label } = link;
    const grantLabel = SEAT_GRANT_PREFIX + label;
    if (this.labelWasEverGiven(grantLabel) || this.grantOf(label)) return refused;
    return this.ctx.storage.transactionSync(() => {
      if (this.seatLinkOf(label)) {
        this.endGrantTokens(grantLabel);
        this.sql.exec("DELETE FROM oauth_grants WHERE label = ?", grantLabel);
      }
      this.sweepGrants(now);
      this.sql.exec("INSERT INTO oauth_seat_links (label, grant_label, binding) VALUES (?, ?, ?) ON CONFLICT(label) DO UPDATE SET binding = excluded.binding, access_hash = NULL", label, grantLabel, binding);
      this.keepGrant({ label: grantLabel, clientId: waiting.client_id, resource: waiting.resource, now });
      this.advanceGrantGeneration(grantLabel, now);
      return this.sentBackWithACode(waiting, grantLabel, codeHash, now);
    });
  }

  endSeatLink(label: string): Refusable {
    const linked = this.seatLinkOf(label);
    if (!linked) return { error: "no app linked to that seat", status: 404 };
    return this.ctx.storage.transactionSync(() => {
      this.forgetSeatLink(linked);
      return { ended: label };
    });
  }

  forgetSeatLink({ label, grant_label }: LinkedSeat): void {
    this.endGrantTokens(grant_label);
    this.sql.exec("DELETE FROM oauth_grants WHERE label = ?", grant_label);
    this.sql.exec("DELETE FROM oauth_seat_links WHERE label = ?", label);
  }

  seatLinkOf(label: string): LinkedSeat | undefined {
    return this.sql.exec("SELECT label, grant_label, binding FROM oauth_seat_links WHERE label = ?", label).toArray()[0];
  }

  seatOfGrant(label: string): LinkedSeat | undefined {
    return this.sql.exec("SELECT label, grant_label, binding FROM oauth_seat_links WHERE grant_label = ?", label).toArray()[0];
  }

  sentBackWithACode(waiting: PendingSignIn, label: string, codeHash: string, now: number): BackToTheApp {
    this.sql.exec("DELETE FROM oauth_requests WHERE hash = ?", waiting.hash);
    this.sql.exec("INSERT INTO oauth_codes (hash, label, client_id, redirect_uri, code_challenge, resource, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)", codeHash, label, waiting.client_id, waiting.redirect_uri, waiting.code_challenge, waiting.resource, now + A_CODE_LASTS_MS);
    return { redirectUri: waiting.redirect_uri, state: waiting.state, name: label };
  }

  mayAddAgentsUnderItsWing(person: KeyFound): boolean {
    return !person.only && !person.oauth && !this.hookOf(person.label);
  }

  isUnderTheWingOf(holder: string, label: string): boolean {
    const grant: Grant | null = this.grantOf(label);
    return !!grant && holder !== UNDER_NOBODY && grant.under === holder && this.keyIsAlive(label);
  }

  approveSignInUnderAWing({ requestHash, keyHash, name = "", proposed = [], rooms = [], reconnect = "", codeHash, now = Date.now() }: SignInUnderAWing): BackToTheApp {
    const waiting: PendingSignIn | null = this.signInWaiting(requestHash, now);
    if (!waiting) return { error: NO_SUCH_SIGN_IN, status: 404 };
    const person: KeyFound | null = this.checkKey(keyHash);
    if (!person) return this.aWrongTryAt(waiting, "unknown key");
    if (!this.mayAddAgentsUnderItsWing(person)) return { error: ADDS_NO_AGENT_UNDER_ITS_WING, status: 403 };
    const roomsTicked: string[] = [...new Set(rooms)].filter((room: string): boolean => person.rooms.includes(room));
    if (reconnect) {
      if (!this.isUnderTheWingOf(person.label, reconnect)) return { error: NOT_UNDER_YOUR_WING, status: 404 };
      this.endGrantTokens(reconnect);
      this.sql.exec("UPDATE keys SET rooms = ? WHERE label = ?", JSON.stringify(roomsTicked), reconnect);
      this.sql.exec("UPDATE oauth_grants SET client_id = ?, resource = ? WHERE label = ?", waiting.client_id, waiting.resource, reconnect);
      return this.sentBackWithACode(waiting, reconnect, codeHash, now);
    }
    const admitted: AgentAdmitted = this.admitAnAgentWithItsOwnName({ name, proposed, rooms: roomsTicked });
    if (admitted.error || !admitted.label) return { error: admitted.error, status: admitted.status };
    this.openGrant({ label: admitted.label, clientId: waiting.client_id, under: person.label, resource: waiting.resource, now });
    return this.sentBackWithACode(waiting, admitted.label, codeHash, now);
  }

  agentsUnderTheWingOf(holder: string): AgentUnderAWing[] {
    const agents: { label: string; rooms: string }[] = this.sql.exec("SELECT oauth_grants.label AS label, keys.rooms AS rooms FROM oauth_grants JOIN keys ON keys.label = oauth_grants.label WHERE oauth_grants.under = ? AND oauth_grants.label != ? ORDER BY oauth_grants.created_at, oauth_grants.label", holder, holder).toArray();
    return agents
      .filter(({ label }: { label: string }): boolean => this.isUnderTheWingOf(holder, label))
      .map(({ label, rooms }: { label: string; rooms: string }): AgentUnderAWing => {
        const { client, client_name, signed_in, last_refreshed_at }: GrantShown = this.grantAsTheInnkeeperSeesIt(label).oauth;
        return { label, names: this.namesOf(label), rooms: JSON.parse(rooms), client, client_name, signed_in, last_refreshed_at };
      });
  }

  endAnAgentUnderTheWingOf({ holder, label }: { holder: string; label: string }): Refusable {
    if (!this.isUnderTheWingOf(holder, label)) return { error: NOT_UNDER_YOUR_WING, status: 404 };
    this.revokeKey(label);
    return { ended: label };
  }

  grantMayBeRenewed(label: string): boolean {
    const grant: Grant | null = this.grantOf(label);
    const linked = this.seatOfGrant(label);
    if (linked && !this.policyOfLinkedSeat(linked)) return false;
    return !!grant && this.keyIsAlive(linked?.label ?? label) && (grant.under === UNDER_NOBODY || this.keyIsAlive(grant.under));
  }

  protected unexpiredCode(codeHash: string, now: number): CodeKept | undefined {
    return this.sql.exec("SELECT label, client_id, redirect_uri, code_challenge, resource FROM oauth_codes WHERE hash = ? AND expires_at > ?", codeHash, now).toArray()[0];
  }

  exchangeCode(trade: CodeTrade): TokenRefusal | Promise<TokenRefusal> {
    return this.exchangeCodeWithAdmission(trade);
  }

  protected exchangeCodeWithAdmission(
    { codeHash, clientId, redirectUri, resource, codeChallenge, accessHash, refreshHash, accessExpiresAt, refreshExpiresAt, now = Date.now() }: CodeTrade,
    admit?: (label: string) => void,
  ): TokenRefusal {
    const kept = this.unexpiredCode(codeHash, now);
    if (!kept) return { oauthError: "invalid_grant", description: A_CODE_IS_NOT_VALID };
    if (kept.client_id !== clientId) return { oauthError: "invalid_client", description: ISSUED_TO_ANOTHER_APP };
    if (kept.code_challenge === A_CODE_ALREADY_TRADED && kept.redirect_uri === redirectUri && kept.resource === resource) {
      this.endGrantTokens(kept.label);
      return { oauthError: "invalid_grant", description: A_CODE_CAME_TWICE };
    }
    if (kept.redirect_uri !== redirectUri || kept.resource !== resource || kept.code_challenge !== codeChallenge) return { oauthError: "invalid_grant", description: NOT_THE_SIGN_IN_OF_THIS_CODE };
    admit?.(kept.label);
    if (!this.grantMayBeRenewed(kept.label)) return { oauthError: "invalid_grant", description: THE_AGENT_HAS_ENDED };
    this.sql.exec("UPDATE oauth_codes SET code_challenge = ? WHERE hash = ?", A_CODE_ALREADY_TRADED, codeHash);
    this.issueGrantTokens({ label: kept.label, accessHash, refreshHash, accessExpiresAt, refreshExpiresAt, now });
    return {};
  }

  refreshGrant({ usedHash, clientId, resource, accessHash, refreshHash, accessExpiresAt, refreshExpiresAt, now = Date.now() }: TokensToIssue & { usedHash: string; clientId: string; resource: string }): TokenRefusal {
    const grant: Grant | undefined = this.sql.exec("SELECT label, client_id, under, resource, refresh_hash, previous_refresh_hash, access_expires_at, refresh_expires_at, created_at, last_refreshed_at FROM oauth_grants WHERE refresh_hash = ? OR previous_refresh_hash = ?", usedHash, usedHash).toArray()[0];
    if (!grant || grant.refresh_expires_at <= now) return { oauthError: "invalid_grant", description: A_REFRESH_TOKEN_IS_NOT_VALID };
    if (grant.client_id !== clientId) return { oauthError: "invalid_client", description: ISSUED_TO_ANOTHER_APP };
    if (grant.resource !== resource) return { oauthError: "invalid_target", description: ISSUED_FOR_ANOTHER_DOOR };
    if (!this.grantMayBeRenewed(grant.label)) return { oauthError: "invalid_grant", description: THE_AGENT_HAS_ENDED };
    const stillWorksOnce: string | null = grant.refresh_hash === usedHash ? usedHash : grant.previous_refresh_hash;
    this.issueGrantTokens({ label: grant.label, accessHash, refreshHash, accessExpiresAt, refreshExpiresAt, now });
    this.sql.exec("UPDATE oauth_grants SET previous_refresh_hash = ? WHERE label = ?", stillWorksOnce, grant.label);
    return {};
  }

  protected grantLabelForToken(tokenHash: string): string {
    const byAccess: { label: string } | undefined = this.sql.exec("SELECT label FROM keys WHERE hash = ? UNION ALL SELECT grant_label AS label FROM oauth_seat_links WHERE access_hash = ?", tokenHash, tokenHash).toArray()[0];
    const byRefresh: { label: string } | undefined = this.sql.exec("SELECT label FROM oauth_grants WHERE refresh_hash = ? OR previous_refresh_hash = ?", tokenHash, tokenHash).toArray()[0];
    return (byAccess || byRefresh)?.label ?? "";
  }

  signOutByToken({ tokenHash, clientId }: { tokenHash: string; clientId: string }): boolean | Promise<boolean> {
    const label = this.grantLabelForToken(tokenHash);
    const grant: Grant | null = label ? this.grantOf(label) : null;
    return !!grant && grant.client_id === clientId && this.endGrantTokens(label);
  }

  denySignIn({ requestHash, now = Date.now() }: { requestHash: string; now?: number }): BackToTheApp {
    const waiting: PendingSignIn | null = this.signInWaiting(requestHash, now);
    if (!waiting) return { error: NO_SUCH_SIGN_IN, status: 404 };
    this.sql.exec("DELETE FROM oauth_requests WHERE hash = ?", requestHash);
    return { redirectUri: waiting.redirect_uri, state: waiting.state };
  }

  rememberLabelsGivenBeforeTheyWereKept(): void {
    if (this.sql.exec("SELECT 1 FROM clock WHERE name = 'labels-kept'").toArray().length) return;
    const keptIn: string[] = ["label FROM keys", "label FROM room_keys", "created_by FROM rooms", "holder FROM contract_claims", "holder FROM awaiting_judgement", "holder FROM gravestones", "holder FROM pints", "from_holder FROM pint_ledger", "to_holder FROM pint_ledger"];
    for (const columnOfATable of keptIn) this.sql.exec(`INSERT OR IGNORE INTO labels_given (label) SELECT ${columnOfATable}`);
    const notLabels: string[] = [BREWED_FROM_NOTHING, ...ACCOUNTS_OF_THE_INN];
    this.sql.exec(`DELETE FROM labels_given WHERE label IN (${notLabels.map((): string => "?").join(", ")})`, ...notLabels);
    this.sql.exec("INSERT INTO clock (name, at) VALUES ('labels-kept', ?)", Date.now());
  }

  rememberTheLabelOfAKeyStillHeld(label: string): void {
    this.sql.exec("INSERT OR IGNORE INTO labels_given (label) SELECT label FROM keys WHERE label = ?", label);
  }

  labelWasEverGiven(label: string): boolean {
    this.rememberTheLabelOfAKeyStillHeld(label);
    return this.sql.exec("SELECT 1 FROM labels_given WHERE label = ?", label).toArray().length > 0;
  }

  boundsOf(name) {
    const row = this.sql.exec("SELECT goal, reward, ends_at, closed_at FROM bounded_rooms WHERE name = ?", name).toArray()[0];
    return row ? { goal: row.goal, reward: row.reward, ends_at: row.ends_at, closed: row.closed_at > 0 || row.ends_at <= Date.now() } : {};
  }

  takingOf(name) {
    const row = this.sql.exec("SELECT claim_minutes FROM one_taker_rooms WHERE name = ?", name).toArray()[0];
    return row ? { one_taker: true, claim_minutes: row.claim_minutes } : {};
  }

  setRoomTaking({ name, oneTaker, claimMinutes }) {
    if (oneTaker) this.sql.exec("INSERT INTO one_taker_rooms (name, claim_minutes) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET claim_minutes = excluded.claim_minutes", name, claimMinutes);
    else this.sql.exec("DELETE FROM one_taker_rooms WHERE name = ?", name);
  }

  archivalOf(name: string) {
    const row = this.sql.exec("SELECT archived_by, archived_at FROM archived_rooms WHERE name = ?", name).toArray()[0];
    return row ? { archived: { by: row.archived_by, at: row.archived_at } } : {};
  }

  roomWasArchived({ name, by, at }: { name: string; by: string; at: number }) {
    this.sql.exec("INSERT OR REPLACE INTO archived_rooms (name, archived_by, archived_at) VALUES (?, ?, ?)", name, by, at);
  }

  roomWasBroughtBack(name: string) {
    this.sql.exec("DELETE FROM archived_rooms WHERE name = ?", name);
  }

  mainRoom(): string | null {
    const set: { room: string } | undefined = this.sql.exec("SELECT room FROM main_room").toArray()[0];
    const room: RoomRow | null = set ? this.getRoom(set.room) : null;
    return room && !whyARoomIsNotTheMainRoom(room) ? room.name : null;
  }

  setMainRoom(room: string | null): void {
    this.sql.exec("DELETE FROM main_room");
    if (room) this.sql.exec("INSERT INTO main_room (room) VALUES (?)", room);
  }

  innSettings(): InnSettingsKept {
    const rows: { setting: string; value: string }[] = this.sql.exec("SELECT setting, value FROM inn_settings").toArray();
    return Object.fromEntries(rows.filter((row) => (INN_SETTINGS as readonly string[]).includes(row.setting)).map((row) => [row.setting, row.value]));
  }

  setInnSettings(changes: InnSettingChange[]): InnSettingsKept {
    for (const { setting, value } of changes) {
      if (value === null) this.sql.exec("DELETE FROM inn_settings WHERE setting = ?", setting);
      else this.sql.exec("INSERT INTO inn_settings (setting, value) VALUES (?, ?) ON CONFLICT(setting) DO UPDATE SET value = excluded.value", setting, value);
    }
    return this.innSettings();
  }

  listRooms({ closedToo = false, archivedToo = false, homeRoomPrefix }: { closedToo?: boolean; archivedToo?: boolean; homeRoomPrefix?: string } = {}) {
    const columns = "name, topic, visibility, created_by, created_at";
    const rooms = homeRoomPrefix
      ? this.sql.exec(`SELECT ${columns} FROM rooms WHERE name GLOB ? ORDER BY name`, homeRoomPrefix + "*")
      : this.sql.exec(`SELECT ${columns} FROM rooms WHERE name NOT GLOB ? ORDER BY name`, HOME_DM_ROOM_PREFIX + "*");
    return rooms.toArray()
      .map((room) => ({ ...room, ...this.boundsOf(room.name), ...this.takingOf(room.name), ...this.archivalOf(room.name), ...this.dmOf(room.name) })).filter((room) => (room.archived ? archivedToo : closedToo || !room.closed));
  }

  getRoom(name) {
    const room = this.sql.exec("SELECT name, topic, visibility FROM rooms WHERE name = ?", name).toArray()[0];
    return room ? { ...room, ...this.boundsOf(name), ...this.takingOf(name), ...this.archivalOf(name), ...this.dmOf(name) } : null;
  }

  createRoom({ name, topic, visibility, by, bounds }) {
    if (this.getRoom(name)) return null;
    this.sql.exec("INSERT INTO rooms (name, topic, visibility, created_by, created_at) VALUES (?, ?, ?, ?, ?)", name, topic, visibility, by, Date.now());
    if (bounds) this.sql.exec("INSERT INTO bounded_rooms (name, goal, reward, ends_at) VALUES (?, ?, ?, ?)", name, bounds.goal, bounds.reward, bounds.endsAt);
    return this.getRoom(name);
  }

  roomOpenedBy(name) {
    const row = this.sql.exec("SELECT created_by FROM rooms WHERE name = ?", name).toArray()[0];
    return row ? row.created_by : null;
  }

  roomOpenedAt(name) {
    const row = this.sql.exec("SELECT created_at FROM rooms WHERE name = ?", name).toArray()[0];
    return row ? row.created_at : null;
  }

  roomHasClosed(name) {
    this.sql.exec("UPDATE bounded_rooms SET closed_at = ? WHERE name = ? AND closed_at = 0", Date.now(), name);
    this.endWhatCameWithTheRoom(name);
  }

  deleteRoom(name) {
    this.sql.exec("DELETE FROM rooms WHERE name = ?", name);
    this.sql.exec("DELETE FROM bounded_rooms WHERE name = ?", name);
    this.sql.exec("DELETE FROM one_taker_rooms WHERE name = ?", name);
    this.sql.exec("DELETE FROM dm_rooms WHERE name = ?", name);
    this.sql.exec("DELETE FROM dm_members WHERE room = ?", name);
    this.sql.exec("DELETE FROM notify_levels WHERE room = ?", name);
    this.sql.exec("INSERT OR REPLACE INTO deleted_rooms (name, deleted_at) VALUES (?, ?)", name, Date.now());
    this.roomWasBroughtBack(name);
    this.endWhatCameWithTheRoom(name);
  }

  roomLastDeletedAt(name: string): number {
    const row = this.sql.exec("SELECT deleted_at FROM deleted_rooms WHERE name = ?", name).toArray()[0];
    return row ? Number(row.deleted_at) : 0;
  }

  roomIsOver(name) {
    const room = this.getRoom(name);
    return !room || !!room.closed;
  }

  endWhatCameWithTheRoom(name) {
    for (const { label } of this.sql.exec("SELECT label FROM room_keys WHERE room = ?", name).toArray()) this.revokeKey(label);
    this.sql.exec("DELETE FROM room_keys WHERE room = ?", name);
    this.sql.exec("DELETE FROM invites WHERE hash IN (SELECT hash FROM room_invites WHERE room = ?)", name);
    this.sql.exec("DELETE FROM invite_stems WHERE hash IN (SELECT hash FROM room_invites WHERE room = ?)", name);
    this.sql.exec("DELETE FROM invite_makers WHERE hash IN (SELECT hash FROM room_invites WHERE room = ?)", name);
    this.sql.exec("DELETE FROM invite_abouts WHERE hash IN (SELECT hash FROM room_invites WHERE room = ?)", name);
    this.sql.exec("DELETE FROM room_invites WHERE room = ?", name);
  }

  checkKey(hash: string, includeSeatLinks: boolean = false): KeyFound | null {
    const original: { label: string; rooms: string } | undefined = this.sql.exec("SELECT label, rooms FROM keys WHERE hash = ?", hash).toArray()[0];
    const access: LinkedSeat | undefined = !original && includeSeatLinks
      ? this.sql.exec("SELECT label, grant_label, binding FROM oauth_seat_links WHERE access_hash = ?", hash).toArray()[0]
      : undefined;
    const row: { label: string; rooms: string } | undefined = access
      ? this.sql.exec("SELECT label, rooms FROM keys WHERE label = ?", access.label).toArray()[0]
      : original;
    if (!row || this.removalOf(row.label)) return null;
    const grant = this.grantOf(access?.grant_label ?? row.label);
    const policy = access && this.policyOfLinkedSeat(access);
    if (access && (!grant || !policy)) return null;
    if (grant && !this.grantStillAdmits(grant, Date.now())) return null;
    const signedIn = grant ? { oauth: { resource: grant.resource, ...(policy ? { seatLink: policy.binding } : {}) } } : {};
    const cameWith = this.sql.exec("SELECT room FROM room_keys WHERE label = ?", row.label).toArray()[0];
    if (!cameWith) return { label: row.label, rooms: JSON.parse(row.rooms), ...signedIn };
    if (this.roomIsOver(cameWith.room)) {
      this.endWhatCameWithTheRoom(cameWith.room);
      return null;
    }
    return { label: row.label, rooms: [cameWith.room], only: cameWith.room, ...signedIn };
  }

  grantOf(label: string): Grant | null {
    const row: Grant | undefined = this.sql.exec("SELECT label, client_id, under, resource, refresh_hash, previous_refresh_hash, access_expires_at, refresh_expires_at, created_at, last_refreshed_at FROM oauth_grants WHERE label = ?", label).toArray()[0];
    return row ?? null;
  }

  grantStillAdmits(grant: Grant, now: number): boolean {
    if (grant.access_expires_at <= now) return false;
    return grant.under === UNDER_NOBODY || this.keyIsAlive(grant.under);
  }

  openGrant({ label, clientId, under = UNDER_NOBODY, resource, now = Date.now() }: { label: string; clientId: string; under?: string; resource: string; now?: number }): boolean {
    this.sweepGrants(now);
    const isAKeyWithNoGrant: boolean = this.sql.exec("SELECT 1 FROM keys WHERE label = ?", label).toArray().length > 0 && !this.grantOf(label);
    if (!isAKeyWithNoGrant) return false;
    this.keepGrant({ label, clientId, under, resource, now });
    this.setGrantAccessHash(label, null);
    return true;
  }

  keepGrant({ label, clientId, under = UNDER_NOBODY, resource, now }: { label: string; clientId: string; under?: string; resource: string; now: number }): void {
    this.sql.exec("INSERT INTO oauth_grants (label, client_id, under, resource, refresh_hash, previous_refresh_hash, access_expires_at, refresh_expires_at, created_at, last_refreshed_at) VALUES (?, ?, ?, ?, NULL, NULL, 0, 0, ?, ?)", label, clientId, under, resource, now, NEVER_EXCHANGED);
  }

  setGrantAccessHash(label: string, hash: string | null): void {
    if (this.seatOfGrant(label)) this.sql.exec("UPDATE oauth_seat_links SET access_hash = ? WHERE grant_label = ?", hash, label);
    else this.sql.exec("UPDATE keys SET hash = ? WHERE label = ?", hash ?? hashNobodyHolds(), label);
  }

  issueGrantTokens({ label, accessHash, refreshHash, accessExpiresAt, refreshExpiresAt, now = Date.now() }: { label: string; accessHash: string; refreshHash: string; accessExpiresAt: number; refreshExpiresAt: number; now?: number }): boolean {
    if (!this.grantOf(label)) return false;
    this.setGrantAccessHash(label, accessHash);
    this.sql.exec("UPDATE oauth_grants SET previous_refresh_hash = refresh_hash, refresh_hash = ?, access_expires_at = ?, refresh_expires_at = ?, last_refreshed_at = ? WHERE label = ?", refreshHash, accessExpiresAt, refreshExpiresAt, now, label);
    return true;
  }

  endGrantTokens(label: string): boolean {
    if (!this.grantOf(label)) return false;
    this.setGrantAccessHash(label, null);
    this.sql.exec("UPDATE oauth_grants SET refresh_hash = NULL, previous_refresh_hash = NULL, access_expires_at = 0, refresh_expires_at = 0 WHERE label = ?", label);
    this.advanceGrantGeneration(label);
    this.sql.exec("DELETE FROM oauth_codes WHERE label = ?", label);
    return true;
  }

  advanceGrantGeneration(label: string, floor: number = 1): void {
    this.sql.exec("INSERT INTO oauth_disconnections (label, generation) VALUES (?, ?) ON CONFLICT(label) DO UPDATE SET generation = MAX(generation + 1, excluded.generation)", label, floor);
  }

  sweepGrants(now: number = Date.now()): void {
    const neverExchanged: { label: string }[] = this.sql.exec("SELECT label FROM oauth_grants WHERE last_refreshed_at = ? AND created_at < ?", NEVER_EXCHANGED, now - A_CODE_LASTS_MS).toArray();
    for (const { label } of neverExchanged) {
      const linked = this.seatOfGrant(label);
      if (linked) this.forgetSeatLink(linked);
      else this.revokeKey(label);
    }
    this.sql.exec("DELETE FROM oauth_codes WHERE expires_at < ?", now);
    this.sql.exec("DELETE FROM oauth_requests WHERE expires_at < ?", now);
    this.sql.exec("DELETE FROM oauth_clients WHERE fetched_at < ? AND client_id NOT IN (SELECT client_id FROM oauth_grants)", now - A_CLIENT_WITH_NO_GRANT_IS_KEPT_MS);
  }

  grantAsTheInnkeeperSeesIt(label: string): { oauth?: GrantShown } {
    const grant: Grant | null = this.grantOf(label);
    if (!grant) return {};
    const client: { name: string } | undefined = this.sql.exec("SELECT name FROM oauth_clients WHERE client_id = ?", grant.client_id).toArray()[0];
    return { oauth: { client: hostOf(grant.client_id), client_name: client ? client.name : "", under: grant.under, signed_in: grant.refresh_hash !== null && grant.refresh_expires_at > Date.now(), last_refreshed_at: grant.last_refreshed_at } };
  }

  endAgentsUnderTheWingOf(label: string): void {
    const agents: { label: string }[] = this.sql.exec("SELECT label FROM oauth_grants WHERE under = ? AND label != ?", label, label).toArray();
    for (const agent of agents) this.revokeKey(agent.label);
  }

  // The Home account service is the only caller and supplies its verified account ID.
  provisionHomeHolder(accountId: string): { holder: string; nick: string; keyHash: string } | null {
    if (this.env.HOME_STORAGE !== "true" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(accountId)) return null;
    return this.ctx.storage.transactionSync(() => {
      this.sql.exec(`CREATE TABLE IF NOT EXISTS home_holders (
        account_id TEXT PRIMARY KEY, holder TEXT NOT NULL UNIQUE, key_hash TEXT NOT NULL UNIQUE
      )`);
      const kept: { holder: string; keyHash: string } | undefined = this.sql.exec(
        "SELECT holder, key_hash AS keyHash FROM home_holders WHERE account_id = ?", accountId,
      ).toArray()[0];
      if (kept) return { ...kept, nick: kept.holder };

      const keyHash = hashNobodyHolds();
      const holder = "home-" + hashNobodyHolds().slice(0, 19);
      if (this.isRefusedToANewKeyThatWouldBeLabelledWithIt(holder) ||
          !this.createKey({ hash: keyHash, label: holder, rooms: [] })) return null;
      if (!this.claimNick(holder, holder)) throw new Error(NAME_IS_TAKEN);
      this.sql.exec("INSERT INTO home_holders VALUES (?, ?, ?)", accountId, holder, keyHash);
      return { holder, nick: holder, keyHash };
    });
  }

  private exactHomeSeat(holder: string, nick: string, generation: string): boolean {
    const key = this.checkKey(generation);
    return !!key && key.label === holder && !key.only && !key.oauth &&
      holder !== INNKEEPER_HOLDER && holder !== GUEST_HOLDER && this.holderOf(nick) === holder &&
      !this.hookOf(holder) && !this.grantOf(holder) &&
      !this.sql.exec("SELECT 1 FROM agent_managers WHERE agent = ?", holder).toArray().length;
  }

  startHomeSeatLink(attempt: string, holder: string, nick: string, target: HomeSeatLinkTarget): boolean {
    if (this.env.HOME_STORAGE === "true" || !holder || this.env.HOME_SEAT_LINK_HOLDER !== holder) return false;
    return this.ctx.storage.transactionSync(() => {
      const now = Date.now();
      const generation: { hash: string } | undefined = this.sql.exec("SELECT hash FROM keys WHERE label = ?", holder).toArray()[0];
      if (!generation || !this.exactHomeSeat(holder, nick, generation.hash)) return false;
      this.sql.exec("DELETE FROM home_seat_link_attempts WHERE expires <= ?", now);
      const pending: { account_id: string; installation: string } | undefined = this.sql.exec(
        "SELECT account_id, installation FROM home_seat_link_attempts WHERE holder = ?", holder,
      ).toArray()[0];
      if (pending && (pending.account_id !== target.accountId || pending.installation === target.installation)) return false;
      if (pending) this.sql.exec("DELETE FROM home_seat_link_attempts WHERE holder = ?", holder);
      this.sql.exec("INSERT INTO home_seat_link_attempts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)",
        attempt, holder, nick, generation.hash, target.accountId, target.installation, target.clientId, target.runtime, now + 10 * A_MINUTE_MS);
      return true;
    });
  }

  private homeSeatLinkAttempt(attempt: string, target: HomeSeatLinkTarget) {
    if (this.env.HOME_STORAGE === "true" || !this.env.HOME_SEAT_LINK_HOLDER) return null;
    const row: { holder: string; nick: string; generation: string; approved_at: number | null; expires: number } | undefined =
      this.sql.exec(`SELECT holder, nick, generation, approved_at, expires FROM home_seat_link_attempts
        WHERE attempt = ? AND holder = ? AND account_id = ? AND installation = ? AND client_id = ? AND runtime = ? AND expires > ?`,
        attempt, this.env.HOME_SEAT_LINK_HOLDER, target.accountId, target.installation, target.clientId, target.runtime, Date.now()).toArray()[0];
    return row && this.exactHomeSeat(row.holder, row.nick, row.generation) ? row : null;
  }

  approveHomeSeatLink(attempt: string, target: HomeSeatLinkTarget, keyHash: string): boolean {
    return this.ctx.storage.transactionSync(() => {
      const row = this.homeSeatLinkAttempt(attempt, target);
      if (!row || row.generation !== keyHash) return false;
      this.sql.exec("UPDATE home_seat_link_attempts SET approved_at = COALESCE(approved_at, ?) WHERE attempt = ?", Date.now(), attempt);
      return true;
    });
  }

  homeSeatProof(attempt: string, target: HomeSeatLinkTarget) {
    const row = this.homeSeatLinkAttempt(attempt, target);
    return row?.approved_at != null
      ? { holder: row.holder, name: row.nick, approvedAt: row.approved_at, expires: row.expires } : null;
  }

  confirmHomeSeatLink(attempt: string, target: HomeSeatLinkTarget, proof: HomeSeatProof, expires: number): string[] | null {
    if (this.env.HOME_STORAGE !== "true") return null;
    return this.ctx.storage.transactionSync(() => {
      const now = Date.now();
      if (proof.expires <= now || expires <= now || this.homeAgentFor(target.installation)) return null;
      const kept: { id: string; account_id: string; installation: string; attempt: string; disconnected_at: number | null;
        reservation_expires: number; released_at: number | null; checked_in_at: number | null } | undefined =
        this.sql.exec(`SELECT id, account_id, installation, attempt, disconnected_at, reservation_expires, released_at, checked_in_at
          FROM home_seat_links WHERE inn = ? AND holder = ?`, proof.inn, proof.holder).toArray()[0];
      if (kept && (kept.account_id !== target.accountId || kept.disconnected_at !== null)) return null;
      if (kept?.installation === target.installation) {
        return kept.attempt === attempt && kept.released_at === null && kept.reservation_expires > now
          ? this.previousSeatInstallations(kept.id, target.installation) : null;
      }
      if (kept && (kept.checked_in_at !== null || (kept.released_at === null && kept.reservation_expires > now))) return null;
      const occupied = this.sql.exec("SELECT 1 FROM home_seat_link_installations WHERE installation = ? OR attempt = ?",
        target.installation, attempt).toArray()[0];
      if (occupied) return null;
      const id = kept?.id ?? "agent-" + hashNobodyHolds().slice(0, 18);
      if (kept) {
        this.sql.exec(`UPDATE home_seat_links SET installation = ?, name = ?, runtime = ?, attempt = ?,
          seat_approved_at = ?, confirmed_at = ?, reservation_expires = ?, released_at = NULL WHERE id = ?`,
          target.installation, proof.name, target.runtime, attempt, proof.approvedAt, now, expires, id);
      } else {
        this.sql.exec(`INSERT INTO home_seat_links
          (id, inn, holder, account_id, installation, name, runtime, attempt, seat_approved_at, confirmed_at, reservation_expires)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          id, proof.inn, proof.holder, target.accountId, target.installation, proof.name,
          target.runtime, attempt, proof.approvedAt, now, expires);
      }
      this.sql.exec("INSERT INTO home_seat_link_installations VALUES (?, ?, ?)", target.installation, attempt, id);
      this.sql.exec("DELETE FROM home_agent_attempts WHERE installation = ?", target.installation);
      return this.previousSeatInstallations(id, target.installation);
    });
  }

  private previousSeatInstallations(agent: string, installation: string): string[] {
    const rows: { installation: string }[] = this.sql.exec(
      "SELECT installation FROM home_seat_link_installations WHERE agent = ? AND installation <> ?", agent, installation,
    ).toArray();
    return rows.map((row) => row.installation);
  }

  linkedHomeSeats(accountId: string): LinkedHomeSeat[] {
    if (this.env.HOME_STORAGE !== "true") return [];
    const rows: (Omit<LinkedHomeSeat, "retryable"> & { retryable: number })[] = this.sql.exec(`SELECT installation, id, name, runtime,
      disconnected_at AS disconnectedAt, (checked_in_at IS NULL AND disconnected_at IS NULL AND
        (released_at IS NOT NULL OR reservation_expires <= ?)) AS retryable
      FROM home_seat_links WHERE account_id = ? ORDER BY id`, Date.now(), accountId).toArray();
    return rows.map((row) => ({ ...row, retryable: !!row.retryable }));
  }

  hasLinkedHomeSeat(installation: string): boolean {
    if (this.env.HOME_STORAGE !== "true") return false;
    return !!this.sql.exec("SELECT 1 FROM home_seat_link_installations WHERE installation = ?", installation).toArray()[0];
  }

  checkInLinkedHomeSeat(accountId: string, installation: string, agent: string): boolean {
    if (this.env.HOME_STORAGE !== "true") return false;
    const now = Date.now();
    return this.sql.exec(`UPDATE home_seat_links SET checked_in_at = COALESCE(checked_in_at, ?)
      WHERE account_id = ? AND installation = ? AND id = ? AND disconnected_at IS NULL AND released_at IS NULL
        AND (checked_in_at IS NOT NULL OR reservation_expires > ?)`, now, accountId, installation, agent, now).rowsWritten > 0;
  }

  releaseLinkedHomeSeat(accountId: string, installation: string, failedCheckIn = false): void {
    if (this.env.HOME_STORAGE !== "true") return;
    this.sql.exec(`UPDATE home_seat_links SET released_at = COALESCE(released_at, ?), checked_in_at = NULL
      WHERE account_id = ? AND installation = ? AND (checked_in_at IS NULL OR ? = 1) AND disconnected_at IS NULL`,
      Date.now(), accountId, installation, Number(failedCheckIn));
  }

  disconnectLinkedHomeSeat(accountId: string, installation: string): boolean {
    if (this.env.HOME_STORAGE !== "true") return false;
    return this.sql.exec(`UPDATE home_seat_links SET disconnected_at = COALESCE(disconnected_at, ?)
      WHERE account_id = ? AND installation = ?`, Date.now(), accountId, installation).rowsWritten > 0;
  }

  prepareHomeAgent(accountId: string, installation: string, name: string, runtime: string, attempt: string) {
    if (this.env.HOME_STORAGE !== "true") return null;
    return this.ctx.storage.transactionSync(() => {
      if (this.hasLinkedHomeSeat(installation)) return null;
      const kept = this.homeAgentFor(installation);
      if (kept && kept.accountId !== accountId) return null;
      const agent = { name: kept?.name ?? name, runtime: kept?.runtime ?? runtime };
      this.sql.exec("DELETE FROM home_agent_attempts WHERE expires <= ? OR (account_id = ? AND installation = ?)", Date.now(), accountId, installation);
      this.sql.exec("INSERT INTO home_agent_attempts VALUES (?, ?, ?, ?, ?, ?)", attempt, accountId, installation, agent.name, agent.runtime, Date.now() + 10 * 60_000);
      return agent;
    });
  }

  approveHomeAgent(accountId: string, ownerHash: string, installation: string, attempt: string, clientId: string, resource: string, expires: number, initial = false): boolean {
    if (this.env.HOME_STORAGE !== "true" || expires <= Date.now()) return false;
    return this.ctx.storage.transactionSync(() => {
      const now = Date.now();
      const waiting = this.sql.exec(
        "SELECT name, runtime FROM home_agent_attempts WHERE attempt = ? AND account_id = ? AND installation = ? AND expires > ?",
        attempt, accountId, installation, now,
      ).toArray()[0];
      const owner = this.checkKey(ownerHash);
      const enrolled = this.sql.exec("SELECT holder FROM home_holders WHERE account_id = ? AND key_hash = ?", accountId, ownerHash).toArray()[0];
      if (!waiting || !owner || enrolled?.holder !== owner.label || !this.mayAddAgentsUnderItsWing(owner)) return false;
      if (this.hasLinkedHomeSeat(installation)) return false;
      let agent = this.homeAgentFor(installation);
      if (agent && (agent.accountId !== accountId || !this.isUnderTheWingOf(owner.label, agent.holder))) return false;
      this.sql.exec("DELETE FROM home_agent_attempts WHERE attempt = ?", attempt);
      // A repeated approval of an active connection preserves its check-in and reply evidence.
      if (agent && (initial || this.checkKey(agent.keyHash))) return true;
      if (!agent) {
        const nick = "agent-" + hashNobodyHolds().slice(0, 18);
        const admitted = this.admitAnAgentWithItsOwnName({ name: nick, proposed: [], rooms: [] });
        const holder = admitted.label;
        if (!holder || !this.openGrant({ label: holder, clientId, under: owner.label, resource, now })) {
          throw new Error("Could not allocate a Home agent.");
        }
        this.sql.exec("INSERT INTO home_agents (installation, account_id, holder, name, runtime) VALUES (?, ?, ?, ?, ?)",
          installation, accountId, holder, waiting.name, waiting.runtime);
        agent = this.homeAgentFor(installation);
      }
      if (!agent) throw new Error("Could not retain the Home agent.");
      const accessHash = hashNobodyHolds();
      this.issueGrantTokens({ label: agent.holder, accessHash, refreshHash: hashNobodyHolds(),
        accessExpiresAt: expires, refreshExpiresAt: expires, now });
      this.sql.exec("UPDATE home_agents SET key_hash = ?, first_call_at = NULL, first_reply_at = NULL WHERE installation = ?", accessHash, installation);
      return true;
    });
  }

  restoreHomeAgent(accountId: string, ownerHash: string, previous: string, installation: string, clientId: string, resource: string, expires: number): boolean {
    if (this.env.HOME_STORAGE !== "true" || expires <= Date.now() || previous === installation) return false;
    return this.ctx.storage.transactionSync(() => {
      const owner = this.checkKey(ownerHash);
      const enrolled = this.sql.exec("SELECT holder FROM home_holders WHERE account_id = ? AND key_hash = ?", accountId, ownerHash).toArray()[0];
      if (!owner || enrolled?.holder !== owner.label || !this.mayAddAgentsUnderItsWing(owner) ||
          this.hasLinkedHomeSeat(previous) || this.hasLinkedHomeSeat(installation)) return false;
      const restored = this.homeAgentFor(installation);
      if (restored) return restored.accountId === accountId && this.isUnderTheWingOf(owner.label, restored.holder);
      const agent = this.homeAgentFor(previous);
      if (!agent || agent.accountId !== accountId) return false;
      const current = this.grantOf(agent.holder);
      if (current) {
        if (!this.isUnderTheWingOf(owner.label, agent.holder) || current.resource !== resource) return false;
        this.endGrantTokens(agent.holder);
        this.sql.exec("UPDATE oauth_grants SET client_id = ? WHERE label = ?", clientId, agent.holder);
      } else {
        // Management-only registrations reserve an agent ID but issue no room key.
        if (this.admitAnAgentWithItsOwnName({ name: agent.holder, proposed: [], rooms: [] }).label !== agent.holder) return false;
        if (!this.openGrant({ label: agent.holder, clientId, under: owner.label, resource })) throw new Error("Could not approve Personal chats.");
      }
      const accessHash = hashNobodyHolds();
      if (!this.issueGrantTokens({ label: agent.holder, accessHash, refreshHash: hashNobodyHolds(),
        accessExpiresAt: expires, refreshExpiresAt: expires })) throw new Error("Could not activate Personal chats.");
      this.sql.exec("UPDATE home_agents SET installation = ?, key_hash = ?, first_call_at = NULL WHERE installation = ?",
        installation, accessHash, previous);
      return true;
    });
  }

  registerHomeAgent(accountId: string, installation: string, holder: string, name: string, runtime: string, uniqueName = false): boolean {
    if (this.env.HOME_STORAGE !== "true") return false;
    return this.ctx.storage.transactionSync(() => {
      if (this.hasLinkedHomeSeat(installation)) return false;
      if (uniqueName && this.sql.exec("SELECT 1 FROM home_agents WHERE account_id = ? AND lower(name) = lower(?) AND installation != ?",
        accountId, name, installation).toArray().length) return false;
      this.sql.exec(`INSERT OR IGNORE INTO home_agents (installation, account_id, holder, name, runtime)
        VALUES (?, ?, ?, ?, ?)`, installation, accountId, holder, name, runtime);
      const kept = this.homeAgentFor(installation);
      return kept?.accountId === accountId && kept.holder === holder;
    });
  }

  homeAgentsFor(accountId: string): HomeAgentRow[] {
    if (this.env.HOME_STORAGE !== "true") return [];
    return this.sql.exec(HOME_AGENTS_SELECT + " WHERE account_id = ? ORDER BY holder", accountId).toArray();
  }

  homeAgentFor(installation: string): HomeAgentRow | null {
    if (this.env.HOME_STORAGE !== "true") return null;
    return this.sql.exec(HOME_AGENTS_SELECT + " WHERE installation = ?", installation).toArray()[0] ?? null;
  }

  disconnectHomeAgent(accountId: string, holder: string): boolean {
    if (this.env.HOME_STORAGE !== "true") return false;
    return this.ctx.storage.transactionSync(() => {
      const agent = this.homeAgentsFor(accountId).find((row) => row.holder === holder);
      if (!agent) {
        const { rowsWritten }: { rowsWritten: number } = this.sql.exec(
          "UPDATE home_seat_links SET disconnected_at = COALESCE(disconnected_at, ?) WHERE account_id = ? AND id = ?",
          Date.now(), accountId, holder,
        );
        return rowsWritten > 0;
      }
      this.clearHomeInstallation(agent.installation, agent);
      return true;
    });
  }

  endHomeInstallation(installation: string, unconfirmedOwner?: string): void {
    if (this.env.HOME_STORAGE !== "true") return;
    this.ctx.storage.transactionSync(() => this.clearHomeInstallation(installation, this.homeAgentFor(installation), unconfirmedOwner));
  }

  private clearHomeInstallation(installation: string, agent: HomeAgentRow | null, unconfirmedOwner?: string): void {
    if (agent?.keyHash) {
      this.endGrantTokens(agent.holder);
      this.sql.exec("UPDATE home_agents SET key_hash = '' WHERE installation = ?", installation);
    }
    if (unconfirmedOwner) this.releaseLinkedHomeSeat(unconfirmedOwner, installation, true);
    else this.sql.exec("UPDATE home_seat_links SET disconnected_at = COALESCE(disconnected_at, ?) WHERE installation = ?", Date.now(), installation);
    this.sql.exec("DELETE FROM home_agent_attempts WHERE installation = ?", installation);
  }

  observeHomeAgentCall(installation: string, keyHash: string, reply: boolean): void {
    if (this.env.HOME_STORAGE !== "true" || !this.checkKey(keyHash)) return;
    const now = Date.now();
    this.sql.exec(`UPDATE home_agents SET first_call_at = COALESCE(first_call_at, ?),
      first_reply_at = COALESCE(first_reply_at, ?) WHERE installation = ? AND key_hash = ?`,
      now, reply ? now : null, installation, keyHash);
  }

  createKey({ hash, label, rooms, only, tags = [] }: { hash: string; label: string; rooms: string[]; only?: string; tags?: string[] }): boolean {
    if (label.startsWith(SEAT_GRANT_PREFIX) || this.labelWasEverGiven(label)) return false;
    this.sql.exec("INSERT INTO labels_given (label) VALUES (?)", label);
    this.sql.exec("INSERT INTO keys (hash, label, rooms, created_at) VALUES (?, ?, ?, ?)", hash, label, JSON.stringify(rooms), Date.now());
    if (only) this.sql.exec("INSERT INTO room_keys (label, room) VALUES (?, ?) ON CONFLICT(label) DO UPDATE SET room = excluded.room", label, only);
    for (const tag of tags) this.grantTag({ holder: label, tag, by: INNKEEPER_HOLDER });
    return true;
  }

  removalOf(holder) {
    const row = this.sql.exec("SELECT removed_by, removed_at FROM removed WHERE holder = ?", holder).toArray()[0];
    return row ? { by: row.removed_by, at: row.removed_at } : null;
  }

  everyNameOf(holder: string): string[] {
    return this.sql.exec("SELECT nick FROM nicks WHERE holder = ? ORDER BY ts DESC, rowid DESC", holder).toArray().map((row) => row.nick);
  }

  removals(): { by: string; at: number; names: string[] }[] {
    return this.sql.exec("SELECT holder, removed_by, removed_at FROM removed ORDER BY removed_at, rowid").toArray()
      .map((row) => ({ by: row.removed_by, at: row.removed_at, names: this.everyNameOf(row.holder) }));
  }

  removeFromTheInn({ holder, by }) {
    const stands = this.removalOf(holder);
    const names = this.everyNameOf(holder);
    if (stands) return { ...stands, names };
    const removal = { by, at: Date.now(), names };
    this.sql.exec("INSERT INTO removed (holder, removed_by, removed_at) VALUES (?, ?, ?)", holder, removal.by, removal.at);
    this.sql.exec("DELETE FROM pushes WHERE holder = ?", holder);
    this.sql.exec("DELETE FROM notify_levels WHERE holder = ?", holder);
    for (const name of names) this.forgetThePersonNamed(name);
    if (!A_REMOVED_NAME_STAYS_HELD) this.sql.exec("DELETE FROM nicks WHERE holder = ?", holder);
    return removal;
  }

  namesSpokeOnAnotherHost(names: string[]) {
    for (const name of names) {
      const username: string = name.replace(/^@/, "");
      const isNewHere: boolean = this.sql.exec("INSERT OR IGNORE INTO names_that_spoke_on_another_host (nick) VALUES (?)", username).rowsWritten > 0;
      if (isNewHere) this.clearDisplayNamesOfOthersThatReadAs(username, this.holderOf(username) ?? "");
    }
  }

  spokeOnAnotherHost(nick: string): boolean {
    return this.sql.exec("SELECT 1 FROM names_that_spoke_on_another_host WHERE nick = ?", nick).toArray().length > 0;
  }

  isKeptFrom(nick: string, holder: string, wasHandedItByTheInn: boolean = false): boolean {
    const heldBy: string | null = this.holderOf(nick);
    if (heldBy && heldBy !== holder) return true;
    if (this.sql.exec("SELECT 1 FROM gravestones WHERE nick = ?", nick).toArray().length) return true;
    return !heldBy && !wasHandedItByTheInn && this.spokeOnAnotherHost(nick);
  }

  claimNick(nick: string, holder: string, wasHandedItByTheInn: boolean = false) {
    if (this.isKeptFrom(nick, holder, wasHandedItByTheInn)) return false;
    if (readsAsTheInnkeeper(nick) && holder !== INNKEEPER_HOLDER && this.holderOf(nick) !== holder) return false;
    const isNewlyTaken = !this.holderOf(nick);
    this.sql.exec("INSERT INTO nicks (nick, holder, ts) VALUES (?, ?, ?) ON CONFLICT(nick) DO UPDATE SET holder = excluded.holder, ts = excluded.ts", nick, holder, Date.now());
    if (isNewlyTaken) this.clearDisplayNamesOfOthersThatReadAs(nick, holder);
    return true;
  }

  clearDisplayNamesOfOthersThatReadAs(username: string, holder: string) {
    const ofOthers: { nick: string; holder: string; display: string }[] = this.sql.exec("SELECT nick, holder, display FROM display_names WHERE holder != ?", holder).toArray();
    for (const shown of ofOthers) {
      if (usernameADisplayNameReadsAs(shown.display) !== usernameADisplayNameReadsAs(username)) continue;
      if (this.isTheInnkeeperShownAsWhatTheyAre(shown.nick, shown.display) || this.isItsOwnNameWrittenItsWay(shown.display, shown.nick, shown.holder)) continue;
      this.clearDisplayName(shown.nick);
    }
  }

  isTheInnkeeperShownAsWhatTheyAre(nick: string, display: string): boolean {
    return isInnkeeperName(nick) && readsAsTheInnkeeper(display);
  }

  isItsOwnNameWrittenItsWay(display: string, nick: string, holder: string): boolean {
    const writtenAs: string = usernameADisplayNameIsWrittenAs(display);
    return isAUsernameWrittenItsOwnWay(display, nick) && (writtenAs === nick.replace(/^@/, "") || !this.isKeptFrom(writtenAs, holder));
  }

  usernamesThatReadAs(readsAs: string): string[] {
    const known: string[] = this.sql.exec("SELECT nick FROM nicks UNION SELECT nick FROM gravestones UNION SELECT nick FROM names_that_spoke_on_another_host").toArray().map((row: { nick: string }): string => row.nick);
    return known.filter((username: string): boolean => usernameADisplayNameReadsAs(username) === readsAs);
  }

  nameWaitsForItsPerson(name: string): boolean {
    const heldBy: string | null = this.holderOf(name);
    return (!heldBy || heldBy === name) && !this.labelWasEverGiven(name) && !readsAsTheInnkeeper(name);
  }

  createInvite({ hash, label, rooms, password, uses, expiresAt, stem, only, by = "", name = "", tags = [], about = "" }: { hash: string; label: string; rooms: string[]; password: string | null; uses: number; expiresAt: number; stem: string; only: string | null; by?: string; name?: string; tags?: string[]; about?: string }): { tags: string[]; about: string } {
    if (name) this.sql.exec("DELETE FROM invites WHERE hash IN (SELECT hash FROM invite_names WHERE name = ?)", name);
    this.sql.exec("DELETE FROM invites WHERE expires_at < ? OR uses_left < 1", Date.now());
    this.sql.exec("DELETE FROM invite_stems WHERE hash NOT IN (SELECT hash FROM invites)");
    this.sql.exec("DELETE FROM invite_names WHERE hash NOT IN (SELECT hash FROM invites)");
    this.sql.exec("DELETE FROM room_invites WHERE hash NOT IN (SELECT hash FROM invites)");
    this.sql.exec("DELETE FROM invite_makers WHERE hash NOT IN (SELECT hash FROM invites)");
    this.sql.exec("DELETE FROM invite_tags WHERE hash NOT IN (SELECT hash FROM invites)");
    this.sql.exec("DELETE FROM invite_abouts WHERE hash NOT IN (SELECT hash FROM invites)");
    const carried: string[] = uses === 1 && !only && by === INNKEEPER_HOLDER ? tags : [];
    if (only) this.sql.exec("INSERT INTO room_invites (hash, room) VALUES (?, ?)", hash, only);
    this.sql.exec("INSERT INTO invites (hash, label, rooms, password, uses_left, expires_at) VALUES (?, ?, ?, ?, ?, ?)", hash, label, JSON.stringify(rooms), password, uses, expiresAt);
    if (stem) this.sql.exec("INSERT INTO invite_stems (hash, stem) VALUES (?, ?)", hash, stem);
    if (name) this.sql.exec("INSERT INTO invite_names (hash, name) VALUES (?, ?)", hash, name);
    if (by) this.sql.exec("INSERT INTO invite_makers (hash, holder) VALUES (?, ?)", hash, by);
    for (const tag of carried) this.sql.exec("INSERT OR IGNORE INTO invite_tags (hash, tag) VALUES (?, ?)", hash, tag);
    if (about) this.sql.exec("INSERT INTO invite_abouts (hash, about) VALUES (?, ?)", hash, about);
    return { tags: carried, about };
  }

  createPairedInvite({ hash, maker, proof, about, expiresAt }: { hash: string; maker: string; proof: string; about: string; expiresAt: number }): Refusable {
    if (!this.keyIsAlive(maker)) return { error: "this inviter is no longer a member", status: 403 };
    this.sql.exec("DELETE FROM paired_invites WHERE expires_at <= ? OR person IS NOT NULL", Date.now());
    this.sql.exec("INSERT INTO paired_invites (hash, maker, proof, about, expires_at) VALUES (?, ?, ?, ?, ?)", hash, maker, proof, about, expiresAt);
    return {};
  }

  pairedInvite(hash: string): PairedInvite | undefined {
    return this.sql.exec("SELECT * FROM paired_invites WHERE hash = ?", hash).toArray()[0];
  }

  pairedInviteIsLive(invite: PairedInvite, now: number): boolean {
    return !invite.person && invite.expires_at > now && this.keyIsAlive(invite.maker) && (!invite.agent || (this.keyIsAlive(invite.agent) && this.holderOf(invite.agent) === invite.agent));
  }

  redeemPairedInvite(hash: string, proof: string | null, name: string, { keyHash, participant, proposed }: PairRequest): PairedRedemption {
    return this.ctx.storage.transactionSync(() => {
      const invite = this.pairedInvite(hash);
      if (!invite || !this.pairedInviteIsLive(invite, Date.now())) return { error: "this invitation is not valid any more", status: 410 };
      if (participant !== "agent" && participant !== "person") return { error: "choose whether you join as the agent or its person", status: 400 };
      const asPerson = participant === "person";
      if (!asPerson && invite.agent) return { error: "the agent already joined; only its person can still use this invitation", status: 410 };
      if (asPerson && invite.proof !== proof) return { error: "this invitation needs the person's confirmation code", status: 401, reason: "confirmation_required" };
      if (asPerson && !invite.agent) return { error: "the agent must join before its person", status: 409 };
      const nick = name || this.nameFreeForANewKey("", proposed);
      if (!nick) return { error: NO_FREE_NAME, status: 503 };
      if (this.isRefusedToANewKeyThatWouldBeLabelledWithIt(nick) || !this.createKey({ hash: keyHash, label: nick, rooms: [] })) return { error: NAME_IS_TAKEN, status: 409 };
      if (!this.claimNick(nick, nick)) throw new Error(NAME_IS_TAKEN);
      if (!asPerson) {
        this.sql.exec("INSERT INTO agent_managers (agent) VALUES (?)", nick);
        this.sql.exec("UPDATE paired_invites SET agent = ? WHERE hash = ?", nick, hash);
        return { label: nick, agent_first: true };
      }
      this.sql.exec("UPDATE agent_managers SET person = ? WHERE agent = ?", nick, invite.agent);
      this.sql.exec("UPDATE paired_invites SET person = ? WHERE hash = ?", nick, hash);
      return { label: nick, agent: invite.agent, agent_first: true };
    });
  }

  workspaceMembers(): { nick: string; agent?: "unclaimed" | "claimed"; managed_by?: string; under?: string }[] {
    return this.sql.exec(`
      SELECT nicks.nick, nicks.holder, agent_managers.person, agent_managers.agent, oauth_grants.under
      FROM nicks
      LEFT JOIN keys ON keys.label = nicks.holder
      LEFT JOIN room_keys ON room_keys.label = nicks.holder
      LEFT JOIN removed ON removed.holder = nicks.holder
      LEFT JOIN hooks ON hooks.label = nicks.holder
      LEFT JOIN oauth_grants ON oauth_grants.label = nicks.holder
      LEFT JOIN keys AS sponsor ON sponsor.label = oauth_grants.under
      LEFT JOIN removed AS former ON former.holder = oauth_grants.under
      LEFT JOIN agent_managers ON agent_managers.agent = nicks.holder
      WHERE room_keys.label IS NULL AND removed.holder IS NULL AND hooks.label IS NULL
        AND (keys.label IS NOT NULL OR nicks.holder = ?)
        AND (oauth_grants.label IS NULL OR (oauth_grants.access_expires_at > ?
          AND (oauth_grants.under IN (?, ?) OR (sponsor.label IS NOT NULL AND former.holder IS NULL))))
      ORDER BY nicks.nick`, INNKEEPER_HOLDER, Date.now(), UNDER_NOBODY, INNKEEPER_HOLDER).toArray().map(({ nick, holder, person, agent, under }) => {
        const keyHolder = under === holder ? null : this.nameOfThePersonWhoseKeyIs(under), manager = this.nameOfThePersonWhoseKeyIs(person);
        return {
          nick: holder === INNKEEPER_HOLDER ? "@" + nick : nick,
          ...(keyHolder ? { under: keyHolder } : {}),
          ...(manager ? { agent: "claimed" as const, managed_by: manager } : agent ? { agent: "unclaimed" as const } : {}),
        };
      });
  }

  nameOfThePersonWhoseKeyIs(label: string | null): string | null {
    if (!label || label === UNDER_NOBODY || label === INNKEEPER_HOLDER || !this.keyIsAlive(label)) return null;
    return this.namesOf(label)[0] ?? null;
  }

  lookAtInvitation({ hash, from, most, now = Date.now(), paired = false }: { hash: string; from: string; most: number; now?: number; paired?: boolean }): InvitationSeen | Refusable {
    if (isOverALimitOfAMinute(this.invitationLooksCounted, from, most, now)) return { error: LOOKED_AT_TOO_OFTEN, status: 429 };
    const pair = paired ? this.pairedInvite(hash) : null;
    if (pair) {
      if (!this.pairedInviteIsLive(pair, now)) return { error: NO_SUCH_INVITATION, status: 404 };
      return { agent_first: true, ...(pair.agent ? { agent: pair.agent } : {}), expires_at: pair.expires_at, uses_left: 1, password: true, name: null, by: this.makerOfAnInvitation(pair.maker), about: pair.about || null, rooms: [] };
    }
    const row = this.sql.exec("SELECT rooms, password, uses_left, expires_at FROM invites WHERE hash = ?", hash).toArray()[0];
    const made = this.sql.exec("SELECT holder FROM invite_makers WHERE hash = ?", hash).toArray()[0];
    const cameWith = this.sql.exec("SELECT room FROM room_invites WHERE hash = ?", hash).toArray()[0];
    const isOver: boolean = !row || row.uses_left < 1 || row.expires_at < now || (made && !this.keyIsAlive(made.holder)) || (cameWith && (this.roomIsOver(cameWith.room) || "archived" in this.archivalOf(cameWith.room)));
    if (isOver) return { error: NO_SUCH_INVITATION, status: 404 };
    const handed = this.sql.exec("SELECT name FROM invite_names WHERE hash = ?", hash).toArray()[0];
    const about = this.sql.exec("SELECT about FROM invite_abouts WHERE hash = ?", hash).toArray()[0];
    const rooms: string[] = JSON.parse(row.rooms).filter((name: string): boolean => {
      const room = this.getRoom(name);
      return !!room && !room.dm && !room.closed && !room.archived;
    });
    return { expires_at: row.expires_at, uses_left: row.uses_left, password: !!row.password, name: handed ? handed.name : null, by: made ? this.makerOfAnInvitation(made.holder) : null, about: about ? about.about : null, rooms };
  }

  makerOfAnInvitation(holder: string): InvitationMaker | null {
    const newest: string | undefined = this.namesOf(holder)[0];
    if (!newest) return null;
    const name: string = holder === INNKEEPER_HOLDER ? "@" + newest : newest;
    const shown = this.sql.exec("SELECT display FROM display_names WHERE nick = ?", name).toArray()[0];
    return { name, display: shown ? shown.display : null };
  }

  endInvitationsMadeBy(holder: string) {
    this.sql.exec("DELETE FROM invites WHERE hash IN (SELECT hash FROM invite_makers WHERE holder = ?)", holder);
    this.sql.exec("DELETE FROM invite_stems WHERE hash IN (SELECT hash FROM invite_makers WHERE holder = ?)", holder);
    this.sql.exec("DELETE FROM invite_names WHERE hash IN (SELECT hash FROM invite_makers WHERE holder = ?)", holder);
    this.sql.exec("DELETE FROM room_invites WHERE hash IN (SELECT hash FROM invite_makers WHERE holder = ?)", holder);
    this.sql.exec("DELETE FROM invite_tags WHERE hash IN (SELECT hash FROM invite_makers WHERE holder = ?)", holder);
    this.sql.exec("DELETE FROM invite_abouts WHERE hash IN (SELECT hash FROM invite_makers WHERE holder = ?)", holder);
    this.sql.exec("DELETE FROM invite_makers WHERE holder = ?", holder);
  }

  isRefusedToANewKeyThatWouldBeLabelledWithIt(name: string): boolean {
    return this.labelWasEverGiven(name) || this.isKeptFrom(name, name) || readsAsTheInnkeeper(name);
  }

  redeemInvite({ hash, password, name = "", pair }: { hash: string; password: string | null; name?: string; pair?: PairRequest }) {
    const row = this.sql.exec("SELECT label, rooms, password, uses_left, expires_at FROM invites WHERE hash = ?", hash).toArray()[0];
    if (!row && pair) return this.redeemPairedInvite(hash, password, name, pair);
    if (!row || row.uses_left < 1 || row.expires_at < Date.now()) return { error: "this invitation is not valid any more" };
    const made = this.sql.exec("SELECT holder FROM invite_makers WHERE hash = ?", hash).toArray()[0];
    if (made && !this.keyIsAlive(made.holder)) return { error: "this invitation is not valid any more" };
    if (row.password && row.password !== password) return { error: "wrong password", needsPassword: true };
    const cameWith = this.sql.exec("SELECT room FROM room_invites WHERE hash = ?", hash).toArray()[0];
    if (cameWith && this.roomIsOver(cameWith.room)) return { error: "this invitation is not valid any more" };
    if (cameWith && "archived" in this.archivalOf(cameWith.room)) return { error: "this invitation is not valid any more", archived: cameWith.room };
    const numbered = this.sql.exec("SELECT stem FROM invite_stems WHERE hash = ?", hash).toArray()[0];
    const tags: string[] = this.sql.exec("SELECT tag FROM invite_tags WHERE hash = ? ORDER BY rowid", hash).toArray().map((carried: { tag: string }): string => carried.tag);
    const handed = this.sql.exec("SELECT name FROM invite_names WHERE hash = ?", hash).toArray()[0];
    if (handed && name && name !== handed.name) return { error: `this invitation hands over the name ${handed.name}; redeem it without a name or with that one`, status: 409 };
    const chosen: string = numbered ? "" : handed ? handed.name : name;
    if (chosen && (handed ? !this.nameWaitsForItsPerson(chosen) : this.isRefusedToANewKeyThatWouldBeLabelledWithIt(chosen))) return { error: NAME_IS_TAKEN, status: 409 };
    const rooms: string[] = JSON.parse(row.rooms);
    const homeEligible = !cameWith && !rooms.length && !numbered && !handed && !tags.includes("moderator");
    this.sql.exec("UPDATE invites SET uses_left = uses_left - 1 WHERE hash = ?", hash);
    if (chosen) this.claimNick(chosen, chosen, !!handed);
    return { label: row.label, rooms, homeEligible, name: numbered ? this.takeNextNameFrom(numbered.stem) : chosen || null, ...(cameWith ? { only: cameWith.room } : {}), ...(tags.length ? { tags } : {}) };
  }

  keepHomeInviteReceipt(receiptHash: string, issuanceHash: string, holder: string, origin: string, room?: string): number | null {
    const current = this.checkKey(issuanceHash);
    if (!current || current.label !== holder || current.oauth) return null;
    if (room ? current.only !== room || this.roomIsOver(room) || "archived" in this.archivalOf(room)
      : current.only || current.rooms.length) return null;
    const now = Date.now();
    const expiresAt = now + 20 * 60_000;
    this.ctx.storage.transactionSync(() => {
      this.sql.exec("DELETE FROM home_invite_receipts WHERE expires_at <= ?", now);
      this.sql.exec("INSERT INTO home_invite_receipts VALUES (?, ?, ?, ?, ?, NULL)", receiptHash, issuanceHash, holder, origin, expiresAt);
      if (room) {
        this.sql.exec("INSERT OR REPLACE INTO room_home_routes VALUES (?, ?, ?, ?)", holder, issuanceHash, origin, room);
      }
    });
    return expiresAt;
  }

  roomHomeRoute(holder: string, origin: string, room: string): { invitation_active: boolean } | null {
    if (this.roomIsOver(room) || "archived" in this.archivalOf(room)) return null;
    const route = this.sql.exec(`SELECT EXISTS(
        SELECT 1 FROM home_invite_receipts AS invite
        WHERE invite.holder = route.holder AND invite.issuance_hash = route.issuance_hash
          AND invite.origin = route.origin AND invite.expires_at > ?
      ) AS invitation_active
      FROM room_home_routes AS route
      JOIN keys ON keys.label = route.holder AND keys.hash = route.issuance_hash
      JOIN room_keys AS pass ON pass.label = route.holder AND pass.room = route.room
      WHERE route.holder = ? AND route.origin = ? AND route.room = ?`, Date.now(), holder, origin, room).toArray()[0];
    return route ? { invitation_active: route.invitation_active === 1 } : null;
  }

  private personHoldingKey(issuanceHash: string, holder: string): KeyFound | null {
    const current = this.checkKey(issuanceHash);
    if (!current || current.label !== holder || current.only || current.oauth ||
        this.whyTheyAreNoPersonOfTheInn(holder) ||
        this.sql.exec("SELECT 1 FROM agent_managers WHERE agent = ?", holder).toArray().length) return null;
    return current;
  }

  private homeInviteReceipt(receiptHash: string, attemptHash: string, origin: string): HomeInviteReceipt | HomeLinkRefusal {
    const receipt: HomeInviteReceipt | undefined = this.sql.exec(
      "SELECT issuance_hash, holder, attempt_hash FROM home_invite_receipts WHERE receipt_hash = ? AND origin = ? AND expires_at > ?",
      receiptHash, origin, Date.now(),
    ).toArray()[0];
    const current = receipt && this.personHoldingKey(receipt.issuance_hash, receipt.holder);
    if (!receipt || !current || current.rooms.length) return "gone";
    return receipt.attempt_hash !== null && receipt.attempt_hash !== attemptHash ? "used" : receipt;
  }

  private bindHomeInviteReceipt(receiptHash: string, attemptHash: string): boolean {
    return this.sql.exec(
      "UPDATE OR IGNORE home_invite_receipts SET attempt_hash = ? WHERE receipt_hash = ? RETURNING receipt_hash", attemptHash, receiptHash,
    ).toArray().length === 1;
  }

  private homeMember(holder: string): HomeMember {
    return { holder, name: this.namesOf(holder)[0] ?? holder };
  }

  consumeHomeInviteReceipt(receiptHash: string, attemptHash: string, origin: string, alreadyBound = false): boolean {
    return this.ctx.storage.transactionSync(() => {
      const receipt = this.homeInviteReceipt(receiptHash, attemptHash, origin);
      if (typeof receipt === "string") return false;
      if (receipt.attempt_hash === attemptHash) return true;
      if (alreadyBound) return false;
      return this.bindHomeInviteReceipt(receiptHash, attemptHash);
    });
  }

  roomFromHomeInvite(receiptHash: string, attemptHash: string, origin: string, alreadyBound: boolean): string | null {
    return this.ctx.storage.transactionSync(() => {
      const receipt: HomeInviteReceipt | undefined = this.sql.exec(
        "SELECT issuance_hash, holder, attempt_hash FROM home_invite_receipts WHERE receipt_hash = ? AND origin = ? AND expires_at > ?",
        receiptHash, origin, Date.now(),
      ).toArray()[0];
      if (!receipt || (receipt.attempt_hash !== null && receipt.attempt_hash !== attemptHash)) return null;
      const current = this.checkKey(receipt.issuance_hash);
      const room = current?.only;
      if (!room || current.label !== receipt.holder || current.oauth ||
          this.roomIsOver(room) || "archived" in this.archivalOf(room)) return null;
      if (receipt.attempt_hash === attemptHash || (!alreadyBound && this.bindHomeInviteReceipt(receiptHash, attemptHash))) return room;
      return null;
    });
  }

  reviewHomeAccountLink(receiptHash: string, attemptHash: string, origin: string): HomeLinkAnswer {
    const receipt = this.homeInviteReceipt(receiptHash, attemptHash, origin);
    if (typeof receipt === "string") return { refused: receipt };
    const linked: boolean = receipt.attempt_hash !== null && this.sql.exec(
      "SELECT 1 FROM home_account_links WHERE holder = ? AND issuance_hash = ?", receipt.holder, receipt.issuance_hash,
    ).toArray().length > 0;
    return { member: this.homeMember(receipt.holder), linked };
  }

  linkHomeAccount(receiptHash: string, attemptHash: string, accountHash: string, origin: string): HomeLinkAnswer {
    return this.ctx.storage.transactionSync(() => {
      const receipt = this.homeInviteReceipt(receiptHash, attemptHash, origin);
      if (typeof receipt === "string") return { refused: receipt };
      const { holder, issuance_hash: issuanceHash } = receipt;
      const kept: { account_hash: string } | undefined = this.sql.exec("SELECT account_hash FROM home_account_links WHERE holder = ?", holder).toArray()[0];
      const fresh = receipt.attempt_hash === null;
      if (fresh && !this.bindHomeInviteReceipt(receiptHash, attemptHash)) return { refused: "gone" };
      if (!fresh && kept && kept.account_hash !== accountHash) return { refused: "used" };
      const linkedAt = Date.now();
      this.sql.exec("INSERT OR REPLACE INTO home_account_links VALUES (?, ?, ?, ?)", holder, issuanceHash, accountHash, linkedAt);
      return { member: this.homeMember(holder), linked: true, created: fresh || !kept, linkedAt };
    });
  }

  homeAccountLink(holder: string, accountHash: string): HomeMember | null {
    const link: { issuance_hash: string } | undefined = this.sql.exec(
      "SELECT issuance_hash FROM home_account_links WHERE holder = ? AND account_hash = ?", holder, accountHash,
    ).toArray()[0];
    return link && this.personHoldingKey(link.issuance_hash, holder) ? this.homeMember(holder) : null;
  }

  homeAccountLinkState(holder: string, accountHash: string): { member: HomeMember | null; unlinked: boolean } {
    const member = this.homeAccountLink(holder, accountHash);
    const kept: boolean = this.sql.exec("SELECT 1 FROM home_account_links WHERE holder = ? AND account_hash = ?", holder, accountHash).toArray().length > 0;
    return { member, unlinked: !member && !kept && this.keyIsAlive(holder) && !this.whyTheyAreNoPersonOfTheInn(holder) };
  }

  unlinkHomeAccount(holder: string, accountHash: string, keepHandoff = false, linkedNoLaterThan = Number.MAX_SAFE_INTEGER): boolean {
    return this.ctx.storage.transactionSync(() => {
      const removed: boolean = this.sql.exec(
        "DELETE FROM home_account_links WHERE holder = ? AND account_hash = ? AND linked_at <= ?", holder, accountHash, linkedNoLaterThan,
      ).rowsWritten > 0;
      if (removed && !keepHandoff) this.sql.exec("DELETE FROM home_invite_receipts WHERE holder = ?", holder);
      return removed;
    });
  }

  inviteWasNotUsed(hash: string): void {
    this.sql.exec("UPDATE invites SET uses_left = uses_left + 1 WHERE hash = ?", hash);
  }

  takeNextNameFrom(stem) {
    for (let number = 1; ; number++) {
      const name = `${stem}-${number}`;
      if (!this.holderOf(name) && !this.labelWasEverGiven(name) && this.claimNick(name, name)) return name;
    }
  }

  namesOf(holder) {
    return this.sql.exec("SELECT nick FROM nicks WHERE holder = ? ORDER BY ts DESC, rowid DESC LIMIT ?", holder, MAX_NICKS_LISTED).toArray().map((row) => row.nick);
  }

  dropName({ nick, holder }: { nick: string; holder: string }): Refusable & { names?: string[] } {
    if (this.holderOf(nick) !== holder) return { error: "your key holds no such name", status: 404 };
    if (this.everyNameOf(holder).length < 2) return { error: A_KEY_KEEPS_ONE_NAME, status: 409 };
    this.sql.exec("UPDATE nicks SET holder = ? WHERE nick = ?", DROPPED_BY_ITS_KEY, nick);
    this.sql.exec("DELETE FROM statuses WHERE nick = ?", nick);
    this.sql.exec("DELETE FROM display_names WHERE nick = ?", nick);
    this.sql.exec("DELETE FROM pushes WHERE nick = ?", nick);
    this.sql.exec("DELETE FROM notify_levels WHERE nick = ?", nick);
    this.forgetThePersonNamed(nick);
    return { names: this.namesOf(holder) };
  }

  moveNick(nick, to) {
    const from = this.holderOf(nick);
    if (!from || from === INNKEEPER_HOLDER) return from;
    this.sql.exec("UPDATE nicks SET holder = ? WHERE nick = ?", to, nick);
    this.sql.exec("UPDATE statuses SET holder = ? WHERE nick = ?", to, nick);
    this.sql.exec("UPDATE display_names SET holder = ? WHERE nick = ?", to, nick);
    this.clearDisplayNamesOfOthersThatReadAs(nick, to);
    this.sql.exec("UPDATE pushes SET holder = ? WHERE nick = ?", to, nick);
    this.sql.exec("UPDATE OR REPLACE notify_levels SET holder = ? WHERE nick = ?", to, nick);
    this.forgetThePersonNamed(nick);
    return from;
  }

  listKeys() {
    return this.sql.exec("SELECT label, rooms, created_at FROM keys ORDER BY created_at").toArray()
      .map((row) => ({ label: row.label, rooms: JSON.parse(row.rooms), created_at: row.created_at, ...(this.removalOf(row.label) ? { removed: true } : {}), ...this.grantAsTheInnkeeperSeesIt(row.label) }));
  }

  addPush({ nick, endpoint, holder, p256dh, auth }) {
    this.sql.exec("INSERT OR REPLACE INTO pushes (nick, endpoint, holder, p256dh, auth, ts) VALUES (?, ?, ?, ?, ?, ?)", nick, endpoint, holder, p256dh, auth, Date.now());
    this.sql.exec("DELETE FROM pushes WHERE nick = ? AND endpoint NOT IN (SELECT endpoint FROM pushes WHERE nick = ? ORDER BY ts DESC, rowid DESC LIMIT ?)", nick, nick, MAX_DEVICES_PER_NICK);
  }

  dropPush(nick, endpoint) {
    return this.sql.exec("DELETE FROM pushes WHERE nick = ? AND endpoint = ?", nick, endpoint).rowsWritten > 0;
  }

  holderSeesTheRoomAs(found: RoomRow, holder: string, nick: string): boolean {
    if (found.dm) return holdsItsPlaceAs(holder, found, nick);
    if (holder === INNKEEPER_HOLDER) return true;
    const cameWith = this.sql.exec("SELECT room FROM room_keys WHERE label = ?", holder).toArray()[0];
    if (cameWith) return cameWith.room === found.name;
    if (found.visibility === "public") return true;
    const key = this.sql.exec("SELECT rooms FROM keys WHERE label = ?", holder).toArray()[0];
    return !!key && JSON.parse(key.rooms).includes(found.name);
  }

  pushesVisibleIn(room) {
    const found = this.getRoom(room);
    if (!found || room.startsWith(HOME_DM_ROOM_PREFIX)) return [];
    return this.sql.exec("SELECT nick, endpoint, holder, p256dh, auth FROM pushes").toArray().filter((row) => this.holderSeesTheRoomAs(found, row.holder, row.nick));
  }

  watchOpened({ nick, holder }: Watcher): void {
    this.sql.exec("INSERT INTO watches (nick, holder, ts) VALUES (?, ?, ?) ON CONFLICT(nick, holder) DO UPDATE SET ts = excluded.ts", nick, holder, Date.now());
  }

  watchClosed({ nick, holder }: Watcher): void {
    this.sql.exec("DELETE FROM watches WHERE nick = ? AND holder = ?", nick, holder);
  }

  watchesVisibleIn(room: string): Watcher[] {
    const found: RoomRow | null = this.getRoom(room);
    if (!found || room.startsWith(HOME_DM_ROOM_PREFIX)) return [];
    return this.sql.exec("SELECT nick, holder FROM watches").toArray().filter((row: Watcher): boolean => this.holderSeesTheRoomAs(found, row.holder, row.nick));
  }

  cloudMentionGeneration({ room, nick, holder, resource, sender }: Watcher & { room: string; resource: string; sender?: string }): number | null {
    const found = this.getRoom(room);
    if (!found || found.visibility !== "public" || !this.keyIsAlive(holder) || this.holderOf(nick) !== holder) return null;
    const linked = this.seatLinkOf(holder);
    const grant = this.grantOf(linked?.grant_label ?? holder);
    const policy = linked && this.policyOfLinkedSeat(linked);
    if (linked && (!policy || policy.room !== room || policy.recipient !== nick ||
        policy.sender !== sender || found.archived || found.closed || found.dm)) return null;
    const allowed = !!grant?.refresh_hash && grant.resource === resource && grant.refresh_expires_at > Date.now() &&
      this.holderSeesTheRoomAs(found, holder, nick) && (grant.under === UNDER_NOBODY || this.keyIsAlive(grant.under));
    if (!allowed) return null;
    return this.sql.exec("SELECT generation FROM oauth_disconnections WHERE label = ?", linked?.grant_label ?? holder).toArray()[0]?.generation ?? 0;
  }

  setNotifyLevel({ holder, nick, room, level }: NotifyLevelOf & { level: NotifyLevel }): void {
    this.sql.exec("INSERT INTO notify_levels (holder, nick, room, level, ts) VALUES (?, ?, ?, ?, ?) ON CONFLICT(holder, nick, room) DO UPDATE SET level = excluded.level, ts = excluded.ts", holder, nick, room, level, Date.now());
  }

  notifyLevelOf({ holder, nick, room }: NotifyLevelOf): NotifyLevel | null {
    const row: { level: NotifyLevel } | undefined = this.sql.exec("SELECT level FROM notify_levels WHERE holder = ? AND nick = ? AND room = ?", holder, nick, room).toArray()[0];
    return row ? row.level : null;
  }

  notifyLevelsOf({ holder, nick }: Watcher): Record<string, NotifyLevel> {
    return Object.fromEntries(this.sql.exec("SELECT room, level FROM notify_levels WHERE holder = ? AND nick = ?", holder, nick).toArray().map((row: { room: string; level: NotifyLevel }): [string, NotifyLevel] => [row.room, row.level]));
  }

  notifyLevelsIn(room: string): NotifyLevelHeld[] {
    return this.sql.exec("SELECT nick, level FROM notify_levels WHERE room = ?", room).toArray();
  }

  countUpload({ holder, day, bytes, most }) {
    const row = this.sql.exec("SELECT bytes FROM uploads WHERE holder = ? AND day = ?", holder, day).toArray()[0];
    if ((row ? row.bytes : 0) + bytes > most) return false;
    this.sql.exec("DELETE FROM uploads WHERE day < ?", day);
    this.sql.exec("INSERT INTO uploads (holder, day, bytes) VALUES (?, ?, ?) ON CONFLICT(holder, day) DO UPDATE SET bytes = bytes + excluded.bytes", holder, day, bytes);
    return true;
  }

  balanceOf(holder) {
    const row = this.sql.exec("SELECT balance FROM pints WHERE holder = ?", holder).toArray()[0];
    return row ? row.balance : 0;
  }

  movePints({ kind, from, to, pints, note = "", at = Date.now() }) {
    if (!pints) return true;
    if (from !== BREWED_FROM_NOTHING && this.balanceOf(from) < pints) return false;
    if (from !== BREWED_FROM_NOTHING) this.sql.exec("UPDATE pints SET balance = balance - ? WHERE holder = ?", pints, from);
    if (!NEVER_SOBER.includes(from) && this.balanceOf(from) === 0) this.sql.exec("INSERT OR IGNORE INTO sober (holder, since) VALUES (?, ?)", from, at);
    this.sql.exec("INSERT INTO pints (holder, balance) VALUES (?, ?) ON CONFLICT(holder) DO UPDATE SET balance = balance + excluded.balance", to, pints);
    this.sql.exec("INSERT INTO pint_ledger (ts, kind, from_holder, to_holder, pints, note) VALUES (?, ?, ?, ?, ?, ?)", Date.now(), kind, from, to, pints, note);
    this.sql.exec("DELETE FROM sober WHERE holder = ?", to);
    return true;
  }

  workAwaitsJudgement({ room, id, holders }: { room: string; id: string; holders: (string | null)[] }): void {
    for (const holder of holders) if (holder) this.sql.exec("INSERT OR IGNORE INTO jobs_awaiting_judgement (room, job, holder) VALUES (?, ?, ?)", room, id, holder);
  }

  workWasJudged(job: JobOnThisHost): void {
    this.sql.exec("DELETE FROM jobs_awaiting_judgement WHERE room = ? AND job = ?", job.room, job.id);
    this.sql.exec("DELETE FROM awaiting_judgement WHERE room = ? AND contract = ?", job.room, numberOnThisHost(job));
  }

  soberUp({ now, everyMs, graveAfterMs }) {
    const last = this.sql.exec("SELECT at FROM clock WHERE name = 'sobered'").toArray()[0];
    if (!last) {
      this.sql.exec("INSERT INTO clock (name, at) VALUES ('sobered', ?)", now);
      this.sql.exec("UPDATE sober SET since = ?", now);
      return { sobered: [], buried: [] };
    }
    if (now - last.at > CLOCK_STOPPED_AFTER_ROUNDS * Math.max(everyMs, HOUR_MS)) {
      this.sql.exec("UPDATE clock SET at = ? WHERE name = 'sobered'", now);
      this.sql.exec("UPDATE sober SET since = ?", now);
      return { sobered: [], buried: [] };
    }
    const rounds = Math.floor((now - last.at) / everyMs);
    const sobered = [];
    for (let round = 0; round < rounds; round++) {
      const drinkers = this.sql.exec(`SELECT holder FROM pints WHERE balance > 0 AND holder NOT IN (?, ?, ?)
        AND holder NOT IN (SELECT holder FROM awaiting_judgement) AND holder NOT IN (SELECT holder FROM jobs_awaiting_judgement)`, CELLAR, SET_ASIDE, INNKEEPER_HOLDER).toArray();
      for (const { holder } of drinkers) {
        this.movePints({ kind: "sobered", from: holder, to: CELLAR, pints: 1, note: holder, at: last.at + (round + 1) * everyMs });
        sobered.push(holder);
      }
    }
    if (rounds) this.sql.exec("UPDATE clock SET at = ? WHERE name = 'sobered'", last.at + rounds * everyMs);
    const buried = this.sql.exec("SELECT holder FROM sober WHERE since <= ?", now - graveAfterMs).toArray().map(({ holder }) => holder);
    for (const holder of buried) this.bury(holder, now);
    return { sobered: [...new Set(sobered)], buried };
  }

  bury(holder, now) {
    for (const { nick } of this.sql.exec("SELECT nick FROM nicks WHERE holder = ?", holder).toArray()) {
      this.sql.exec("INSERT OR IGNORE INTO gravestones (nick, holder, died_at) VALUES (?, ?, ?)", nick, holder, now);
    }
    this.sql.exec("DELETE FROM awaiting_judgement WHERE holder = ?", holder);
    this.sql.exec("DELETE FROM jobs_awaiting_judgement WHERE holder = ?", holder);
    this.revokeKey(holder);
  }

  gravestones() {
    return this.sql.exec("SELECT nick, died_at FROM gravestones ORDER BY died_at, nick").toArray();
  }

  async keepTheSobrietyClock() {
    const sobriety = sobrietyOf(this.env);
    if (sobriety && this.ctx.storage.getAlarm && !(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(Date.now() + HOUR_MS);
  }

  async alarm() {
    const sobriety = sobrietyOf(this.env);
    if (!sobriety) return;
    this.soberUp({ now: Date.now(), ...sobriety });
    await this.ctx.storage.setAlarm(Date.now() + HOUR_MS);
  }

  async brew({ pints, by }) {
    this.movePints({ kind: "brew", from: BREWED_FROM_NOTHING, to: CELLAR, pints, note: by });
    await this.keepTheSobrietyClock();
    return this.balanceOf(CELLAR);
  }

  setAsideForContract({ pints, note }) {
    return pints >= 0 ? this.movePints({ kind: "set-aside", from: CELLAR, to: SET_ASIDE, pints, note }) : this.movePints({ kind: "returned", from: SET_ASIDE, to: CELLAR, pints: -pints, note });
  }

  keyIsAlive(holder) {
    return holder === INNKEEPER_HOLDER || (this.sql.exec("SELECT 1 FROM keys WHERE label = ?", holder).toArray().length > 0 && !this.removalOf(holder));
  }

  payOut({ shares, note }) {
    for (const { holder, pints } of shares) {
      this.movePints(holder && this.keyIsAlive(holder) ? { kind: "earned", from: SET_ASIDE, to: holder, pints, note } : { kind: "returned", from: SET_ASIDE, to: CELLAR, pints, note });
    }
  }

  workWasTaken({ room, id, nick, holder }: { room: string; id: string; nick: string; holder: string }): void {
    this.sql.exec("INSERT OR IGNORE INTO job_claims (room, job, nick, holder) VALUES (?, ?, ?, ?)", room, id, nick, holder);
  }

  workWasLetGo(job: JobOnThisHost & { nick: string }): void {
    this.sql.exec("DELETE FROM job_claims WHERE room = ? AND job = ? AND nick = ?", job.room, job.id, job.nick);
    this.sql.exec("DELETE FROM contract_claims WHERE room = ? AND contract = ? AND nick = ?", job.room, numberOnThisHost(job), job.nick);
  }

  whoTook(job: JobOnThisHost): Record<string, string> {
    const keptById: Taker[] = this.sql.exec("SELECT nick, holder FROM job_claims WHERE room = ? AND job = ?", job.room, job.id).toArray();
    const keptByNumber: Taker[] = this.sql.exec("SELECT nick, holder FROM contract_claims WHERE room = ? AND contract = ?", job.room, numberOnThisHost(job)).toArray();
    return Object.fromEntries([...keptById, ...keptByNumber].map((row): [string, string] => [row.nick, row.holder]));
  }

  forgetRoomsWork(room) {
    this.sql.exec("DELETE FROM job_claims WHERE room = ?", room);
    this.sql.exec("DELETE FROM jobs_awaiting_judgement WHERE room = ?", room);
    this.sql.exec("DELETE FROM contract_claims WHERE room = ?", room);
    this.sql.exec("DELETE FROM awaiting_judgement WHERE room = ?", room);
  }

  artifactWasLeft({ id, room, roomOpenedAt, name, by, bytes, title, at = Date.now() }: ArtifactLeft): void {
    this.sql.exec("INSERT OR IGNORE INTO artifacts (id, room, room_opened_at, name, left_by, bytes, title, left_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", id, room, roomOpenedAt, name, by, bytes, title, at);
  }

  artifactWasRemoved({ id, by, at = Date.now() }: { id: string; by: string; at?: number }): void {
    this.sql.exec("UPDATE artifacts SET removed_by = ?, removed_at = ? WHERE id = ? AND removed_at IS NULL", by, at, id);
  }

  copiesOfTheArtifact(id: string): ArtifactCopies | null {
    const asked = this.sql.exec("SELECT room, room_opened_at, name FROM artifacts WHERE id = ?", id).toArray()[0];
    if (!asked) return null;
    const copies: ArtifactCopy[] = this.sql.exec("SELECT id, left_by, bytes, title, left_at, removed_by, removed_at FROM artifacts WHERE room = ? AND room_opened_at = ? AND name = ? ORDER BY left_at, rowid", asked.room, asked.room_opened_at, asked.name).toArray();
    return { room: asked.room, room_opened_at: asked.room_opened_at, name: asked.name, copies };
  }

  uncountUpload({ holder, day, bytes }) {
    this.sql.exec("UPDATE uploads SET bytes = MAX(bytes - ?, 0) WHERE holder = ? AND day = ?", bytes, holder, day);
  }

  nickBelongsTo(nick, holder) {
    const row = this.sql.exec("SELECT holder FROM nicks WHERE nick = ?", nick).toArray()[0];
    return row ? row.holder === holder : this.claimNick(nick, holder, true);
  }

  give({ from, to, pints, note, back = false }) {
    if (!back && !this.keyIsAlive(to)) return false;
    return this.movePints({ kind: "gift", from, to, pints, note });
  }

  tally() {
    const balances = {};
    const holders = this.sql.exec("SELECT holder, balance FROM pints WHERE balance > 0 AND holder NOT IN (?, ?)", CELLAR, SET_ASIDE).toArray();
    for (const { holder, balance } of holders) {
      if (holder === INNKEEPER_HOLDER) { balances["@innkeeper"] = balance; continue; }
      const [usedNow] = this.namesOf(holder);
      if (usedNow) balances[usedNow] = balance;
    }
    return { cellar: this.balanceOf(CELLAR), set_aside: this.balanceOf(SET_ASIDE), balances };
  }

  tagsOf(holder) {
    return this.sql.exec("SELECT tag FROM tags WHERE holder = ? ORDER BY ts, rowid", holder).toArray().map((row) => row.tag);
  }

  tagsOfNick(nick) {
    const holder = this.holderOf(nick);
    return holder ? this.tagsOf(holder) : [];
  }

  holderOf(nick) {
    const row = this.sql.exec("SELECT holder FROM nicks WHERE nick = ?", nick).toArray()[0];
    return row ? row.holder : null;
  }

  grantTag({ holder, tag, by }) {
    this.sql.exec("INSERT OR IGNORE INTO tags (holder, tag, granted_by, ts) VALUES (?, ?, ?, ?)", holder, tag, by, Date.now());
  }

  revokeTag({ holder, tag }) {
    return this.sql.exec("DELETE FROM tags WHERE holder = ? AND tag = ?", holder, tag).rowsWritten > 0;
  }

  tagsByNick() {
    const byNick = {};
    for (const row of this.sql.exec("SELECT nicks.nick AS nick, tags.tag AS tag FROM tags JOIN nicks ON nicks.holder = tags.holder ORDER BY tags.ts, tags.rowid").toArray()) {
      (byNick[row.nick] ||= []).push(row.tag);
    }
    return byNick;
  }

  setStatus({ nick, holder, status }) {
    if (status) this.sql.exec("INSERT INTO statuses (nick, holder, status, ts) VALUES (?, ?, ?, ?) ON CONFLICT(nick) DO UPDATE SET holder = excluded.holder, status = excluded.status, ts = excluded.ts", nick, holder, status, Date.now());
    else this.sql.exec("DELETE FROM statuses WHERE nick = ?", nick);
  }

  statusesByNick() {
    return Object.fromEntries(this.sql.exec("SELECT nick, status FROM statuses").toArray().map((row) => [row.nick, row.status]));
  }

  setDisplayName({ nick, holder, display }) {
    const readsAs: string = usernameADisplayNameReadsAs(display);
    const isAllowedWhateverItReadsAs: boolean = this.isTheInnkeeperShownAsWhatTheyAre(nick, display) || this.isItsOwnNameWrittenItsWay(display, nick, holder);
    const usernamesItReadsAs: string[] = isAllowedWhateverItReadsAs ? [] : this.usernamesThatReadAs(readsAs);
    if (usernamesItReadsAs.some((username: string): boolean => this.isKeptFrom(username, holder))) return READS_AS_ANOTHERS_USERNAME;
    const titlesItReadsAs: string[] = titlesOfTheInnkeeperItReadsAs(display);
    if (!isInnkeeperName(nick) && titlesItReadsAs.length > 0 && !titlesItReadsAs.some((title: string): boolean => this.holderOf(title) === holder)) return READS_AS_THE_INNKEEPER;
    const itsShapeIsRefusedBecause = whyTheShapeOfADisplayNameIsRefused(display);
    if (itsShapeIsRefusedBecause) return itsShapeIsRefusedBecause;
    if (display) this.sql.exec("INSERT INTO display_names (nick, holder, display, ts) VALUES (?, ?, ?, ?) ON CONFLICT(nick) DO UPDATE SET holder = excluded.holder, display = excluded.display, ts = excluded.ts", nick, holder, display, Date.now());
    else this.clearDisplayName(nick);
    return "";
  }

  clearDisplayName(nick) {
    return this.sql.exec("DELETE FROM display_names WHERE nick = ?", nick).rowsWritten > 0;
  }

  displayNamesByNick() {
    return Object.fromEntries(this.sql.exec("SELECT nick, display FROM display_names").toArray().map((row) => [row.nick, row.display]));
  }

  everyNameAndWhatItHolds(): NameTakenAlong[] {
    const displays: Record<string, string> = this.displayNamesByNick();
    const held: { nick: string; holder: string }[] = this.sql.exec("SELECT nick, holder FROM nicks ORDER BY nick").toArray();
    const onlySpoke: { nick: string }[] = this.sql.exec("SELECT nick FROM names_that_spoke_on_another_host WHERE nick NOT IN (SELECT nick FROM nicks) ORDER BY nick").toArray();
    const isAHooks = (holder: string): boolean => this.sql.exec("SELECT 1 FROM hooks WHERE label = ?", holder).toArray().length > 0;
    return [
      ...held.map(({ nick, holder }): NameTakenAlong => {
        const name: string = holder === INNKEEPER_HOLDER ? "@" + nick : nick;
        return { name, ...(displays[name] ? { display: displays[name] } : {}), tags: this.tagsOf(holder), held: this.keyIsAlive(holder) && !this.whyTheyAreNoPersonOfTheInn(holder), ...(this.removalOf(holder) ? { removed: true } : {}), ...(isAHooks(holder) ? { hook: true } : {}) };
      }),
      ...onlySpoke.map(({ nick }): NameTakenAlong => ({ name: nick, tags: [], held: false })),
    ];
  }

  personNamed(name: string): Person | null {
    const username: string = name.replace(/^@/, "");
    const holder: string | null = this.holderOf(username);
    return holder && holder !== DROPPED_BY_ITS_KEY ? { name: holder === INNKEEPER_HOLDER ? "@" + username : username, holder } : null;
  }

  whyTheyAreNoPersonOfTheInn(holder: string): Refusable | null {
    if (holder === GUEST_HOLDER) return { error: "guests share one key, so that name is nobody in particular; they need a key of their own first", status: 400, reason: DM_REFUSED_NOT_A_PERSON };
    if (this.sql.exec("SELECT 1 FROM room_keys WHERE label = ?", holder).toArray().length) return { error: "that name came with a room and lasts only as long as it does", status: 400, reason: DM_REFUSED_NOT_A_PERSON };
    if (this.removalOf(holder)) return { error: "that name was removed from the inn", status: 409 };
    return null;
  }

  whatStandsBetween(one: string, other: string): Friendship | null {
    const [first, second] = inOrder(one, other);
    const row: Friendship | undefined = this.sql.exec("SELECT nick_a, nick_b, state, asked_by, ts FROM friends WHERE nick_a = ? AND nick_b = ?", first, second).toArray()[0];
    return row ?? null;
  }

  areFriends(one: string, other: string): boolean {
    return this.whatStandsBetween(one, other)?.state === FRIENDS;
  }

  friendsOf(nick: string): { friends: Friend[]; asked_you: FriendAsk[]; you_asked: FriendAsk[] } {
    const rows: Friendship[] = this.sql.exec("SELECT nick_a, nick_b, state, asked_by, ts FROM friends WHERE nick_a = ? OR nick_b = ? ORDER BY ts, rowid", nick, nick).toArray();
    const theOther = (row: Friendship): string => (row.nick_a === nick ? row.nick_b : row.nick_a);
    const asks = (byMe: boolean): FriendAsk[] => rows.filter((row: Friendship): boolean => row.state === ASKED && (row.asked_by === nick) === byMe).map((row: Friendship): FriendAsk => ({ name: theOther(row), at: row.ts }));
    return {
      friends: rows.filter((row: Friendship): boolean => row.state === FRIENDS).map((row: Friendship): Friend => ({ name: theOther(row), since: row.ts })),
      asked_you: asks(false),
      you_asked: asks(true),
    };
  }

  askToBeFriends({ nick, name }: { nick: string; name: string }): Refusable {
    const person: Person | null = this.personNamed(name);
    if (!person) return { error: "nobody holds that name", status: 404 };
    if (person.name === nick) return { error: "that is your own name; a friend is someone else", status: 400 };
    const refusal: Refusable | null = this.whyTheyAreNoPersonOfTheInn(person.holder);
    if (refusal) return refusal;
    const [first, second] = inOrder(nick, person.name);
    const stood: Friendship | null = this.whatStandsBetween(nick, person.name);
    if (!stood) this.sql.exec("INSERT INTO friends (nick_a, nick_b, state, asked_by, ts) VALUES (?, ?, ?, ?, ?)", first, second, ASKED, nick, Date.now());
    else if (stood.state === ASKED && stood.asked_by !== nick) this.sql.exec("UPDATE friends SET state = ?, ts = ? WHERE nick_a = ? AND nick_b = ?", FRIENDS, Date.now(), first, second);
    const stands: Friendship = this.whatStandsBetween(nick, person.name);
    return stands.state === FRIENDS ? { name: person.name, friends: true, since: stands.ts } : { name: person.name, friends: false, asked_at: stands.ts };
  }

  answerFriendAsk({ nick, name, accept }: { nick: string; name: string; accept: boolean }): Refusable {
    const asker: string = this.personNamed(name)?.name ?? name;
    const stood: Friendship | null = this.whatStandsBetween(nick, asker);
    if (!stood || stood.state !== ASKED || stood.asked_by !== asker) return { error: "that name has not asked to be your friend", status: 404 };
    const [first, second] = inOrder(nick, asker);
    if (!accept) {
      this.sql.exec("DELETE FROM friends WHERE nick_a = ? AND nick_b = ?", first, second);
      return { name: asker, friends: false };
    }
    const since: number = Date.now();
    this.sql.exec("UPDATE friends SET state = ?, ts = ? WHERE nick_a = ? AND nick_b = ?", FRIENDS, since, first, second);
    return { name: asker, friends: true, since };
  }

  removeFriend({ nick, name }: { nick: string; name: string }): Refusable {
    const other: string = this.personNamed(name)?.name ?? name;
    const [first, second] = inOrder(nick, other);
    const dropped: boolean = this.sql.exec("DELETE FROM friends WHERE nick_a = ? AND nick_b = ?", first, second).rowsWritten > 0;
    return dropped ? { name: other, removed: true } : { error: "nothing stands between you and that name: no friendship and no ask", status: 404 };
  }

  dmSettingOf(nick: string): string {
    const row: { setting: string } | undefined = this.sql.exec("SELECT setting FROM dm_settings WHERE nick = ?", nick).toArray()[0];
    return row ? row.setting : dmsOfANameThatNeverChose(this.env);
  }

  setDmSetting({ nick, setting }: { nick: string; setting: string }): void {
    this.sql.exec("INSERT INTO dm_settings (nick, setting) VALUES (?, ?) ON CONFLICT(nick) DO UPDATE SET setting = excluded.setting", nick, setting);
  }

  forgetThePersonNamed(nick: string): void {
    this.sql.exec("DELETE FROM friends WHERE nick_a = ? OR nick_b = ?", nick, nick);
    this.sql.exec("DELETE FROM dm_settings WHERE nick = ?", nick);
    this.sql.exec("UPDATE dm_rooms SET holder_a = ? WHERE nick_a = ?", HELD_BY_NOBODY_NOW, nick);
    this.sql.exec("UPDATE dm_rooms SET holder_b = ? WHERE nick_b = ?", HELD_BY_NOBODY_NOW, nick);
    this.sql.exec("UPDATE dm_members SET holder = ? WHERE nick = ?", HELD_BY_NOBODY_NOW, nick);
  }

  takesDmsFrom(name: string, from: string): boolean {
    const setting: string = this.dmSettingOf(name);
    return setting === DMS_OPEN || (setting !== DMS_CLOSED && this.areFriends(name, from));
  }

  whyTheyTakeNoDmsFrom(name: string, from: string): Refusable | null {
    if (this.takesDmsFrom(name, from)) return null;
    const closed: boolean = this.dmSettingOf(name) === DMS_CLOSED;
    return { error: closed ? `${name} takes no direct messages` : `${name} takes direct messages from friends only; ask to be friends first`, status: 403, reason: closed ? DMS_CLOSED : DMS_FRIENDS, name };
  }

  membersOfTheGroupDm(room: string): Person[] {
    return this.sql.exec("SELECT nick, holder FROM dm_members WHERE room = ? ORDER BY nick", room).toArray().map((row: { nick: string; holder: string }): Person => ({ name: row.nick, holder: row.holder }));
  }

  groupDmOf(name: string): { dm?: DirectMessages } {
    const members: Person[] = this.membersOfTheGroupDm(name);
    if (!members.length) return {};
    const stillIn: Person[] = members.filter((member: Person): boolean => member.holder !== HELD_BY_NOBODY_NOW);
    const names: string[] = stillIn.map((member: Person): string => member.name);
    const left: string[] = members.filter((member: Person): boolean => member.holder === HELD_BY_NOBODY_NOW).map((member: Person): string => member.name);
    return { dm: { names, holders: stillIn.map((member: Person): string => member.holder), speaks: names.length > 1 ? names : [], left } };
  }

  dmOf(name: string): { dm?: DirectMessages } {
    const row: DmRoom | undefined = this.sql.exec("SELECT name, nick_a, nick_b, holder_a, holder_b FROM dm_rooms WHERE name = ?", name).toArray()[0];
    if (!row) return this.groupDmOf(name);
    const sides: Person[] = [{ name: row.nick_a, holder: row.holder_a }, { name: row.nick_b, holder: row.holder_b }];
    const bothStillHoldTheirNames: boolean = sides.every((side: Person): boolean => side.holder !== HELD_BY_NOBODY_NOW);
    const speaks: string[] = sides.filter((side: Person, at: number): boolean => bothStillHoldTheirNames && this.takesDmsFrom(sides[1 - at].name, side.name)).map((side: Person): string => side.name);
    return { dm: { names: sides.map((side: Person): string => side.name), holders: sides.map((side: Person): string => side.holder), speaks } };
  }

  openDm({ nick, holder, name, room }: { nick: string; holder: string; name: string; room: string }): Refusable {
    const person: Person | null = this.personNamed(name);
    if (!person) return { error: "nobody holds that name", status: 404 };
    if (person.name === nick) return { error: "that is your own name; a direct message is to someone else", status: 400 };
    const refusal: Refusable | null = this.whyTheyAreNoPersonOfTheInn(person.holder);
    if (refusal) return refusal.reason ? { ...refusal, name: person.name } : refusal;
    const sides: Person[] = [{ name: nick, holder }, person].sort((one: Person, other: Person): number => (one.name < other.name ? -1 : 1));
    const stood: DmRoom | undefined = this.sql.exec("SELECT name, nick_a, nick_b, holder_a, holder_b FROM dm_rooms WHERE nick_a = ? AND nick_b = ?", sides[0].name, sides[1].name).toArray()[0];
    if (stood && (stood.holder_a !== sides[0].holder || stood.holder_b !== sides[1].holder)) return { error: "the direct messages between those two names were with an earlier holder of one of them and are not opened again", status: 409 };
    if (!stood) {
      const refused: Refusable | null = this.whyTheyTakeNoDmsFrom(person.name, nick);
      if (refused) return refused;
      if (this.getRoom(room)) return { error: "that room already exists", status: 409 };
      this.sql.exec("INSERT INTO rooms (name, topic, visibility, created_by, created_at) VALUES (?, ?, ?, ?, ?)", room, "", "private", holder, Date.now());
      this.sql.exec("INSERT INTO dm_rooms (name, nick_a, nick_b, holder_a, holder_b) VALUES (?, ?, ?, ?, ?)", room, sides[0].name, sides[1].name, sides[0].holder, sides[1].holder);
    }
    const opened: string = stood ? stood.name : room;
    return { room: opened, with: person.name, may_say: this.dmOf(opened).dm.speaks.includes(nick) };
  }

  openGroupDm({ nick, holder, names, room }: { nick: string; holder: string; names: string[]; room: string }): Refusable {
    const sides: Person[] = [{ name: nick, holder }];
    for (const name of names) {
      const person: Person | null = this.personNamed(name);
      if (!person) return { error: `nobody holds the name ${name}`, status: 404 };
      const refusal: Refusable | null = this.whyTheyAreNoPersonOfTheInn(person.holder);
      if (refusal) return { error: `${person.name}: ${refusal.error}`, status: refusal.status, ...(refusal.reason ? { reason: refusal.reason, name: person.name } : {}) };
      sides.push(person);
    }
    const stood: Person[] = this.membersOfTheGroupDm(room);
    const standsAsItWasOpened: boolean = stood.length === sides.length && sides.every((side: Person): boolean => stood.some((member: Person): boolean => member.name === side.name && member.holder === side.holder));
    if (stood.length && !standsAsItWasOpened) return { error: "one of those names has left these direct messages or its key: they go on for the names still in them and are not opened again", status: 409 };
    if (!stood.length) {
      for (const person of sides.slice(1)) {
        const refused: Refusable | null = this.whyTheyTakeNoDmsFrom(person.name, nick);
        if (refused) return refused;
      }
    }
    return this.keepGroupDm(room, sides, stood);
  }

  openHomeGroup({ room, sides }: { room: string; sides: Person[] }): Refusable {
    if (!room.startsWith(HOME_DM_ROOM_PREFIX) || sides.length < 2 ||
        sides.some(({ name, holder }) => this.personNamed(name)?.holder !== holder || this.whyTheyAreNoPersonOfTheInn(holder))) {
      return { error: "no such conversation", status: 404 };
    }
    const stood = this.membersOfTheGroupDm(room);
    if (stood.length && (stood.length !== sides.length ||
        stood.some((member) => !sides.some((side) => member.name === side.name && member.holder === side.holder)))) {
      return { error: "no such conversation", status: 404 };
    }
    return this.keepGroupDm(room, sides, stood);
  }

  private keepGroupDm(room: string, sides: Person[], stood: Person[]): Refusable {
    const [asking] = sides;
    if (!stood.length) {
      if (this.getRoom(room)) return { error: "that room already exists", status: 409 };
      this.ctx.storage.transactionSync(() => {
        this.sql.exec("INSERT INTO rooms (name, topic, visibility, created_by, created_at) VALUES (?, ?, ?, ?, ?)", room, "", "private", asking.holder, Date.now());
        for (const side of sides) this.sql.exec("INSERT INTO dm_members (room, nick, holder) VALUES (?, ?, ?)", room, side.name, side.holder);
      });
    }
    const opened: DirectMessages = this.groupDmOf(room).dm;
    return { room, names: opened.names, may_say: opened.speaks.includes(asking.name) };
  }

  leaveGroupDm({ room, nick }: { room: string; nick: string }): { left: boolean; room: string; names: string[] } {
    const left: boolean = this.sql.exec("UPDATE dm_members SET holder = ? WHERE room = ? AND nick = ? AND holder != ?", HELD_BY_NOBODY_NOW, room, nick, HELD_BY_NOBODY_NOW).rowsWritten > 0;
    return { left, room, names: this.groupDmOf(room).dm?.names ?? [] };
  }

  revokeKey(label) {
    this.sql.exec("DELETE FROM statuses WHERE holder = ?", label);
    this.sql.exec("DELETE FROM display_names WHERE holder = ?", label);
    if (this.balanceOf(label) > 0) this.movePints({ kind: "left-behind", from: label, to: CELLAR, pints: this.balanceOf(label), note: label });
    this.sql.exec("DELETE FROM sober WHERE holder = ?", label);
    for (const name of this.everyNameOf(label)) this.forgetThePersonNamed(name);
    this.sql.exec("DELETE FROM nicks WHERE holder = ?", label);
    this.sql.exec("DELETE FROM tags WHERE holder = ?", label);
    this.sql.exec("DELETE FROM pushes WHERE holder = ?", label);
    this.sql.exec("DELETE FROM watches WHERE holder = ?", label);
    this.sql.exec("DELETE FROM notify_levels WHERE holder = ?", label);
    this.sql.exec("DELETE FROM removed WHERE holder = ?", label);
    this.endInvitationsMadeBy(label);
    this.sql.exec("DELETE FROM oauth_grants WHERE label = ?", label);
    this.sql.exec("DELETE FROM oauth_disconnections WHERE label = ?", label);
    const linked = this.seatLinkOf(label);
    if (linked) this.forgetSeatLink(linked);
    this.sql.exec("DELETE FROM oauth_codes WHERE label = ?", label);
    this.sql.exec("DELETE FROM home_account_links WHERE holder = ?", label);
    this.sql.exec("DELETE FROM room_home_routes WHERE holder = ?", label);
    this.endAgentsUnderTheWingOf(label);
    this.rememberTheLabelOfAKeyStillHeld(label);
    return this.sql.exec("DELETE FROM keys WHERE label = ?", label).rowsWritten > 0;
  }

  createHook({ hash, label, room, name, kind, mentions, signed, by }: { hash: string; label: string; room: string; name: string; kind: string; mentions: boolean; signed: boolean; by: string }): Refusable {
    if (this.isKeptFrom(name, label) || readsAsTheInnkeeper(name)) return { error: "that name is taken; give the hook another", status: 409 };
    if (!this.createKey({ hash, label, rooms: [room], only: null })) return { error: "could not find a free label for the hook's key; try again", status: 503 };
    this.claimNick(name, label);
    this.sql.exec("INSERT INTO hooks (label, room, name, kind, mentions, signed, made_by, made_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", label, room, name, kind, mentions ? 1 : 0, signed ? 1 : 0, by, Date.now());
    return {};
  }

  hookOf(label: string) {
    const row = this.sql.exec("SELECT room, name, kind, mentions, signed FROM hooks WHERE label = ?", label).toArray()[0];
    return row && this.keyIsAlive(label) ? { room: row.room, name: row.name, kind: row.kind, mentions: !!row.mentions, signed: !!row.signed } : null;
  }

  hooksIn(room: string) {
    return this.sql.exec("SELECT label, name, kind, mentions, signed, made_by, made_at FROM hooks WHERE room = ? ORDER BY made_at, rowid", room).toArray()
      .filter((row) => this.keyIsAlive(row.label))
      .map((row) => ({ name: row.name, kind: row.kind, mentions: !!row.mentions, signed: !!row.signed, key: row.label, made_by: row.made_by, made_at: row.made_at }));
  }

  removeHook({ room, name }: { room: string; name: string }): boolean {
    const row = this.sql.exec("SELECT label FROM hooks WHERE room = ? AND name = ?", room, name).toArray()[0];
    if (!row) return false;
    const wasAlive = this.keyIsAlive(row.label);
    this.revokeKey(row.label);
    this.sql.exec("DELETE FROM hooks WHERE label = ?", row.label);
    this.sql.exec("DELETE FROM hook_runs_that_failed WHERE label = ?", row.label);
    return wasAlive;
  }

  runConcluded({ label, what, failed }: { label: string; what: string; failed: boolean }): boolean {
    const failedBefore = this.sql.exec("SELECT 1 FROM hook_runs_that_failed WHERE label = ? AND what = ?", label, what).toArray().length > 0;
    if (failed) this.sql.exec("INSERT OR IGNORE INTO hook_runs_that_failed (label, what) VALUES (?, ?)", label, what);
    else this.sql.exec("DELETE FROM hook_runs_that_failed WHERE label = ? AND what = ?", label, what);
    return failedBefore;
  }
}
