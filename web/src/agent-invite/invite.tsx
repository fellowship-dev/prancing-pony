// invite.tsx — "Bring your agent to the conversation" (D-90, a proposal behind a flag).
// A person in a room who has not brought an agent here is sent to the existing My Agents
// setup in Home, with this workspace and room named, and comes back to the same room.
// Reading and writing in the room stay as they are: the invitation never covers the log
// or the composer. Switched on for one device with ?agentInvite=bar or ?agentInvite=card,
// off with ?agentInvite=0 (as ?phone=1 is, D-89); the two values are options A and B of
// the design review.
import { effect, signal } from "@preact/signals";
import { render } from "preact";
import { myAgentsFor } from "../home/home.tsx";
import { store } from "../inns.ts";

type Place = "bar" | "card";
type Offer = { workspace: string; room: string; link: string } | { workspace: string; room: string; brought: true };

const FLAG = "agentInvite";
const offer = signal<Offer | null>(null);
const later = new Set<string>(); // workspaces where "Not now" was chosen, until the page is opened again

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

export const invitePlace = placeAsked();

// Home sends the person back with ?brought=1 once an agent was approved for this workspace
// (broughtBack in ../home/home.tsx), and with the room alone when they leave without one.
const cameBack = new URLSearchParams(location.search).has("brought");
const broughtKey = (base: string) => "agentBrought." + base;

export function offerAgentInvite({ base, workspace, room, guest, quiet }: {
  base: string; workspace: string; room: string; guest: boolean; quiet: boolean;
}) {
  if (!invitePlace || guest || quiet) { offer.value = null; return; }
  if (cameBack && !store.get(broughtKey(base))) {
    store.set(broughtKey(base), "1");
    offer.value = { workspace, room, brought: true };
    return;
  }
  if (offer.value && "brought" in offer.value && offer.value.room === room) return;
  if (store.get(broughtKey(base)) || later.has(base)) { offer.value = null; return; }
  const back = new URL(location.origin + location.pathname);
  back.searchParams.set("room", room);
  const link = myAgentsFor({ workspace, room, back: back.href });
  offer.value = { workspace, room, link };
  dismiss = () => { later.add(base); offer.value = null; };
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

// One element, put where the chosen option puts it: above the log (A) or above the composer (B).
export function mountAgentInvite(at: HTMLElement) {
  if (!invitePlace) return;
  at.dataset.place = invitePlace;
  if (invitePlace === "card") document.getElementById("log")?.before(at);
  effect(() => { at.hidden = !offer.value; });
  render(<Invitation place={invitePlace} />, at);
}
