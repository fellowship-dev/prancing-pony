import { batch, signal } from "@preact/signals";
import { createRef } from "preact";
import type { Door } from "../api.ts";
import { pointsByTouch } from "../dom.ts";
import { hostOf, innHere, type Facts, type Inn } from "../inns.ts";
import { bareName } from "../names.ts";

type Card = "entry" | "splash" | "recognised";

interface Asked {
  link: string;
  byKey: { address: string; key: string } | null;
}

interface RoomSeen {
  name: string;
  here: number;
  lines: number;
}

interface Look {
  agent_first?: boolean;
  agent?: string | null;
  name?: string | null;
  by?: { name: string; display?: string } | null;
  about?: string | null;
  rooms: RoomSeen[];
}

interface Invitation {
  agent: string | null | undefined;
  name: string;
  by: string;
  inn: string;
  where: string;
  about: string;
  rooms: RoomSeen[];
}

interface Known {
  inn: string;
  as: string;
  open: string;
  stay: string;
}

interface Listed {
  rooms: { name: string; archived?: unknown }[];
}

interface Here {
  here?: { nick: string }[];
}

const SPLASH_ROOMS_ASKED = 6;
const STAYED = "Stayed where you were.";

export const shown = signal(true);
export const card = signal<Card>("entry");
export const said = signal("");
export const entering = signal(false);
export const byKey = signal(false);
export const guestDoor = signal(false);
export const invitation = signal<Invitation>({ agent: undefined, name: "", by: "", inn: "", where: "", about: "", rooms: [] });
export const inside = signal("");
export const nameSaid = signal("");
export const confirmationSaid = signal("");
export const coming = signal(false);
export const stayWord = signal("");
export const known = signal<Known>({ inn: "", as: "", open: "", stay: "" });
export const opening = signal(false);
export const fields = { confirmation: createRef<HTMLInputElement>(), invite: createRef<HTMLInputElement>(), address: createRef<HTMLInputElement>(), key: createRef<HTMLInputElement>(), name: createRef<HTMLInputElement>() };

const nothing = () => {};
let entry: { enter(asked: Asked): void; guest(): void } = { enter: nothing, guest: nothing };
let onSplash: { come(): void; stay(): void } = { come: nothing, stay: nothing };
let onKnown: { open(): void; join(): void; stay(): void } = { open: nothing, join: nothing, stay: nothing };

const valueOf = (field: { current: HTMLInputElement | null }) => (field.current ? field.current.value : "");
const statusOf = (error: unknown) => (error && typeof error === "object" && "status" in error && typeof error.status === "number" ? error.status : 0);

export const answerAtTheDoor = (given: typeof entry) => { entry = given; };
export const busy = (on: boolean) => { entering.value = on; };

function doorBack(on: boolean) {
  batch(() => {
    shown.value = on;
    card.value = "entry";
    coming.value = false;
    opening.value = false;
  });
}

export const hideDoor = () => doorBack(false);

export function showDoor(error = "") {
  batch(() => {
    doorBack(true);
    said.value = error;
  });
}

export async function offerTheDoor() {
  if (fields.address.current) fields.address.current.value = location.origin;
  if (!pointsByTouch() && fields.invite.current) fields.invite.current.focus();
  try { guestDoor.value = !!(JSON.parse(((await (await fetch("/api/info")).json()) as { manifest: string }).manifest) as { open?: unknown }).open; } catch {}
}

function enter() {
  const invite = valueOf(fields.invite);
  said.value = "";
  if (!byKey.value) return entry.enter({ link: invite, byKey: null });
  entry.enter({ link: invite.includes("/join/") ? invite : "", byKey: { address: valueOf(fields.address), key: valueOf(fields.key) } });
}

export const walkInAsGuest = () => entry.guest();

export function swapEntry() {
  batch(() => {
    byKey.value = !byKey.value;
    said.value = "";
  });
  const field = byKey.value ? fields.address.current : fields.invite.current;
  if (field) field.focus();
}

async function lookAt(base: string, code: string): Promise<Look | null> {
  try { const answer = await fetch(base + "/api/invites/" + code); return answer.ok ? ((await answer.json()) as Look) : null; } catch { return null; }
}

export async function showInvitation<Met extends { name: Facts["name"]; open?: unknown }>(base: string, code: string, meeting: Promise<Met>): Promise<{ met: Met; look: Look | null }> {
  const [met, look] = await Promise.all([meeting, lookAt(base, code)]);
  batch(() => {
    shown.value = true;
    invitation.value = { agent: look?.agent_first ? look.agent || null : undefined, name: look?.name || "", by: look && look.by ? look.by.display || bareName(look.by.name) : "", inn: met.name, where: new URL(base || location.origin).host, about: (look && look.about) || "", rooms: look ? look.rooms : [] };
    inside.value = "";
  });
  if (met.open) countInside(base);
  return { met, look };
}

async function countInside(base: string) {
  try {
    const listed = ((await (await fetch(base + "/api/rooms")).json()) as Listed).rooms.filter((room) => !room.archived);
    if (!listed.length) return;
    const here = new Set<string>();
    for (const room of listed.slice(0, SPLASH_ROOMS_ASKED)) for (const person of ((await (await fetch(base + "/api/rooms/" + encodeURIComponent(room.name) + "/who")).json()) as Here).here || []) here.add(person.nick);
    inside.value = (listed.length === 1 ? "1 public room" : listed.length + " public rooms") + " · " + (listed.length > SPLASH_ROOMS_ASKED ? "at least " : "") + here.size + " here now";
  } catch {}
}

export function recognise(held: Inn, innId: string, back: Door | null): Promise<boolean> {
  const named = bareName(held.nick || "");
  const there = back ? innHere(back) : undefined;
  const { inn, by } = invitation.value;
  batch(() => {
    known.value = {
      inn,
      as: "This device is in " + inn + (named ? " as " + named : "") + ". " + (by ? by + "'s invitation" : "The invitation") + " was not used.",
      open: "Open " + inn + (named ? " as " + named : ""),
      stay: !back || (!!there && there.inn === innId) ? "" : "Stay in " + ((there && there.name) || hostOf(back)),
    };
    card.value = "recognised";
  });
  return new Promise((chose, stayed) => {
    onKnown = {
      open: () => { opening.value = true; chose(false); },
      join: () => chose(true),
      stay: () => stayed(new Error(STAYED)),
    };
  });
}

export const openAsKnown = () => { if (!opening.value) onKnown.open(); };
export const joinAsNew = () => onKnown.join();
export const stayAsKnown = () => onKnown.stay();

function isNameRefusal(error: unknown): error is Error {
  if (!(error instanceof Error)) return false;
  const status = statusOf(error);
  return (status === 400 && error.message.startsWith("a name is letters, digits")) ||
    (status === 409 && /^(that name is taken;|this invitation hands over the name )/.test(error.message));
}

export function splashed<T>(held: boolean, stayAs: string | null, redeem: (name: string, confirmation: string) => Promise<T>): Promise<T | null> {
  batch(() => {
    card.value = "splash";
    nameSaid.value = "";
    confirmationSaid.value = "";
    stayWord.value = held ? "Back" : stayAs == null ? "" : stayAs ? "Stay as " + stayAs : "Stay where you were";
  });
  if (fields.confirmation.current) fields.confirmation.current.value = "";
  if (fields.name.current) {
    fields.name.current.value = "";
    if (!pointsByTouch()) fields.name.current.focus();
  }
  return new Promise((cameIn, turnedAway) => {
    onSplash = {
      stay: () => (held ? cameIn(null) : turnedAway(new Error(STAYED))),
      come: async () => {
        const name = valueOf(fields.name).trim();
        const agent = invitation.value.agent;
        const confirmation = agent ? valueOf(fields.confirmation).trim() : "";
        if (agent === null) return;
        if (agent && !confirmation) {
          confirmationSaid.value = "Enter the code your inviter sent you privately.";
          fields.confirmation.current?.focus();
          return;
        }
        batch(() => {
          nameSaid.value = "";
          confirmationSaid.value = "";
          coming.value = true;
        });
        try { cameIn(await redeem(name, confirmation)); }
        catch (error) {
          if (agent && statusOf(error) === 401) {
            coming.value = false;
            confirmationSaid.value = "That confirmation code didn’t match. Try again.";
            fields.confirmation.current?.select();
            return;
          }
          if (!name || !isNameRefusal(error)) return turnedAway(error);
          batch(() => {
            coming.value = false;
            nameSaid.value = error.message;
          });
          fields.name.current?.focus();
        } finally {
          if (fields.confirmation.current) fields.confirmation.current.value = "";
        }
      },
    };
  });
}

export const comeIn = () => { if (!coming.value) onSplash.come(); };
export const stayOnSplash = () => onSplash.stay();

export const onEnterKey = (go: () => void) => (event: KeyboardEvent) => { if (event.key === "Enter") go(); };
export const enterIfFree = () => { if (!entering.value) enter(); };
