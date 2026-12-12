import { batch, computed, signal } from "@preact/signals";
import { copyOut, pointsByTouch } from "../dom.ts";
import { bareName } from "../names.ts";

type Step = "list" | "agent" | "invite";

export interface Asked {
  label: string;
  uses: number;
  minutes: number;
}

interface Seat {
  line: string;
  sat: string;
}

interface Host {
  invite(asked: Asked): Promise<string>;
  forPeople(link: string): string;
  known(): string[];
  nameRoom(): void;
  startLine(text: string): void;
}

const AGENT_ASKED: Asked = { label: "agent", uses: 1, minutes: 60 };
const TEAMMATE_ASKED: Asked = { label: "teammate", uses: 2, minutes: 24 * 60 };
const AGENT_LINE = "Join my inn: ";

export const night = signal(false);
export const step = signal<Step>("list");
export const seats = signal<Seat[]>([]);
export const teammate = signal("");
export const asking = signal(false);
export const said = signal("");
export const copied = signal("");
export const sharing = () => typeof navigator.share === "function" && pointsByTouch();

export const seated = computed(() => seats.value.filter((seat) => seat.sat).map((seat) => seat.sat));
export const offerSecond = computed(() => seats.value.length === 1 && !!seats.value[0]?.sat);
export const talk = computed(() => (seated.value.length === 2 ? seated.value.map((name) => "@" + name).join(" ") + " meet each other: say hello, and say what you can do." : ""));

let host: Host | null = null;
const known = new Set<string>();

export function welcomeKeeper(given: Host) {
  host = given;
  batch(() => {
    night.value = true;
    step.value = "list";
    seats.value = [];
    teammate.value = "";
    said.value = "";
  });
}

async function asked(how: Asked): Promise<string> {
  if (!host) return "";
  batch(() => { asking.value = true; said.value = ""; });
  try { return await host.invite(how); }
  catch (error) { said.value = "The inn made no invitation: " + (error instanceof Error ? error.message : String(error)); return ""; }
  finally { asking.value = false; }
}

async function seatAnAgent() {
  if (!host || asking.value) return;
  for (const name of host.known()) known.add(bareName(name));
  const link = await asked(AGENT_ASKED);
  if (link) seats.value = [...seats.value, { line: AGENT_LINE + link, sat: "" }];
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
    asked(TEAMMATE_ASKED).then((link) => { if (link) teammate.value = people.forPeople(link); });
  }
}

export function heard(nick: string) {
  const name = bareName(nick);
  if (!night.value || known.has(name)) return;
  const waiting = seats.value.findIndex((seat) => !seat.sat);
  if (waiting < 0) return;
  known.add(name);
  seats.value = seats.value.map((seat, at) => (at === waiting ? { ...seat, sat: name } : seat));
}

export async function copy(text: string) {
  if (await copyOut(text)) copied.value = text;
}

export async function share(text: string) {
  try { await navigator.share({ text }); } catch { return; }
}

export const nameRoom = () => host && host.nameRoom();
export const sayToBoth = () => host && talk.value && host.startLine(talk.value);
export const backToList = () => { step.value = "list"; };
export const hideNight = () => { night.value = false; };
