import { effect, signal } from "@preact/signals";
import { render } from "preact";
import { myAgentsFor } from "../home/home.tsx";
import { store } from "../inns.ts";

type Place = "bar" | "card";
type Offer = { workspace: string; room: string; link: string } | { workspace: string; room: string; brought: true };

const FLAG = "agentInvite";
const offer = signal<Offer | null>(null);
const notNowIn = new Set<string>();

function placeAsked(): Place | null {
  const address = new URL(location.href);
  const asked = address.searchParams.get(FLAG);
  if (asked !== null) {
    address.searchParams.delete(FLAG);
    history.replaceState(history.state, "", address.pathname + address.search + address.hash);
    if (asked === "bar" || asked === "card") store.set(FLAG, asked); else store.drop(FLAG);
  }
  const kept = store.get(FLAG);
  return kept === "bar" || kept === "card" ? kept : null;
}

export const d90Fixture = document.documentElement.hasAttribute("data-d90-fixture");
const invitePlace = d90Fixture ? placeAsked() : null;

const cameBack = new URLSearchParams(location.search).has("brought");
const broughtKey = (base: string) => "agentBrought." + base;

export function offerAgentInvite({ base, workspace, workspaceId, room, guest, quiet }: {
  base: string; workspace: string; workspaceId?: string; room: string; guest: boolean; quiet: boolean;
}) {
  if (!invitePlace || guest || quiet) { offer.value = null; return; }
  if (cameBack && !store.get(broughtKey(base))) {
    store.set(broughtKey(base), "1");
    offer.value = { workspace, room, brought: true };
    return;
  }
  if (offer.value && "brought" in offer.value && offer.value.room === room) return;
  if (store.get(broughtKey(base)) || notNowIn.has(base)) { offer.value = null; return; }
  const back = new URL(location.origin + location.pathname);
  back.searchParams.set("room", room);
  const link = myAgentsFor({ workspace, ...(workspaceId ? { workspaceId } : {}), room, back: back.href });
  offer.value = { workspace, room, link };
  dismiss = () => { notNowIn.add(base); offer.value = null; };
}

let dismiss = () => { offer.value = null; };

function Invitation({ place }: { place: Place }) {
  const shown = offer.value;
  if (!shown) return null;
  if ("brought" in shown) return place === "card" ? (
    <>
      <h3>Your agent can join #{shown.room}</h3>
      <p>Mention it with @ and its name. Its reply appears here.</p>
      <div class="acts"><button type="button" class="pony-button" onClick={() => { offer.value = null; }}>Done</button></div>
    </>
  ) : (
    <>
      <span role="status">Your agent can join #{shown.room}. Mention it with @ and its name.</span>
      <button type="button" onClick={() => { offer.value = null; }}>Done</button>
    </>
  );
  return place === "card" ? (
    <>
      <h3>Bring your agent to the conversation</h3>
      <p>Set up your agent in My Agents and approve it for {shown.workspace}. You come back to #{shown.room} to mention it.</p>
      <div class="acts">
        <button type="button" class="pony-button" data-kind="ghost" onClick={() => dismiss()}>Not now</button>
        <a class="pony-button" data-kind="primary" href={shown.link}>Set up in My Agents</a>
      </div>
    </>
  ) : (
    <>
      <span>Bring your agent to the conversation.</span>
      <a href={shown.link}>Set up in My Agents</a>
      <button type="button" onClick={() => dismiss()}>Not now</button>
    </>
  );
}

export function mountAgentInvite() {
  if (!invitePlace) return;
  const before = document.getElementById(invitePlace === "card" ? "log" : "composer");
  if (!before) return;
  const at = document.createElement("section");
  at.id = "agentInvite";
  at.hidden = true;
  at.setAttribute("aria-label", "Bring your agent");
  at.dataset.place = invitePlace;
  before.before(at);
  effect(() => { at.hidden = !offer.value; });
  render(<Invitation place={invitePlace} />, at);
}
