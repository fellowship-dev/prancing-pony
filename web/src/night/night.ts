import { batch, computed, signal } from "@preact/signals";
import { copyOut, pointsByTouch } from "../dom.ts";
import { bareName } from "../names.ts";

type Step = "list" | "agent" | "invite";

export interface Asked {
  label: string;
  uses: number;
  minutes: number;
}

export interface Made {
  link: string;
  code: string;
  expires_at: number;
}

interface Seat {
  line: string;
  code: string;
  until: number;
  sat: string;
}

interface Host {
  invite(asked: Asked): Promise<Made | null>;
  spent(code: string): Promise<boolean | null>;
  forPeople(link: string): string;
  known(): string[];
  nameRoom(): void;
  startLine(text: string): void;
}

const AGENT_ASKED: Asked = { label: "agent", uses: 1, minutes: 60 };
const TEAMMATE_ASKED: Asked = { label: "teammate", uses: 1, minutes: 24 * 60 };
const AGENT_LINE = "Join my inn: ";

export const night = signal(false);
export const step = signal<Step>("list");
export const seats = signal<Seat[]>([]);
export const teammate = signal("");
export const asking = signal(false);
export const said = signal("");
export const copied = signal("");
export const uncopied = signal("");
export const sharing = () => typeof navigator.share === "function" && pointsByTouch();

export const seated = computed(() => seats.value.filter((seat) => seat.sat).map((seat) => seat.sat));
export const offerSecond = computed(() => seats.value.length === 1 && !!seats.value[0]?.sat);
export const talk = computed(() => (seated.value.length === 2 ? seated.value.map((name) => "@" + name).join(" ") + " meet each other: say hello, and say what you can do." : ""));

let host: Host | null = null;
const known = new Set<string>();
const weighed = new Set<string>();

export function welcomeKeeper(given: Host) {
  host = given;
  batch(() => {
    night.value = true;
    step.value = "list";
    seats.value = [];
    teammate.value = "";
    said.value = "";
    copied.value = "";
    uncopied.value = "";
  });
}

async function asked(how: Asked): Promise<Made | null> {
  if (!host) return null;
  batch(() => { asking.value = true; said.value = ""; });
  try { return await host.invite(how); }
  catch (error) { said.value = "The inn made no invitation: " + (error instanceof Error ? error.message : String(error)); return null; }
  finally { asking.value = false; }
}

async function seatAnAgent() {
  if (!host || asking.value) return;
  for (const name of host.known()) known.add(bareName(name));
  const made = await asked(AGENT_ASKED);
  if (made) seats.value = [...seats.value, { line: AGENT_LINE + made.link, code: made.code, until: made.expires_at, sat: "" }];
}

export function bringAgent() {
  step.value = "agent";
  if (!seats.value.length) seatAnAgent();
}

export const bringSecond = () => seatAnAgent();

export function inviteTeammate() {
  step.value = "invite";
  if (!teammate.value && host) {
    const people = host;
    asked(TEAMMATE_ASKED).then((made) => { if (made) teammate.value = people.forPeople(made.link); });
  }
}

const sitsIn = (code: string, name: string) => {
  known.add(name);
  seats.value = seats.value.map((seat) => (seat.code === code ? { ...seat, sat: name } : seat));
};

export async function heard(nick: string, kind?: string) {
  const name = bareName(nick);
  if (!night.value || !host || kind || known.has(name) || weighed.has(name)) return;
  const waiting = seats.value.filter((seat) => !seat.sat && Date.now() < seat.until);
  if (!waiting.length) return;
  weighed.add(name);
  try {
    for (const seat of waiting) {
      const spent = await host.spent(seat.code);
      if (spent === null) return;
      if (spent && !seats.value.some((one) => one.code === seat.code && one.sat)) return sitsIn(seat.code, name);
    }
    known.add(name);
  } finally { weighed.delete(name); }
}

export async function copy(text: string, shown?: HTMLElement | null) {
  const done = await copyOut(text, shown);
  batch(() => { copied.value = done ? text : ""; uncopied.value = done ? "" : text; });
}

export async function share(text: string) {
  try { await navigator.share({ text }); } catch { return; }
}

export const nameRoom = () => host && host.nameRoom();
export const sayToBoth = () => host && talk.value && host.startLine(talk.value);
export const backToList = () => { step.value = "list"; };
export const hideNight = () => { night.value = false; };
