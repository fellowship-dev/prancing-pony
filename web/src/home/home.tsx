import type { ComponentChildren } from "preact";
import { Glyph } from "../glyph.tsx";
import type { Shape } from "../shapes.ts";

const startWorkspaceUrl = "https://prancingpony.chat/start";
const hostedHomeOrigin = "https://app.prancingpony.chat";
export const myAgentsUrl = hostedHomeOrigin + "/home?pane=agents";
export const homeUrl = hostedHomeOrigin + "/home";

// Where an agent is being brought (D-90): the workspace and room the person came from,
// and the address that takes them back to that room. Home reads it from its own address.
export interface AgentDestination {
  workspace: string;
  room: string;
  back: string;
}

export function myAgentsFor({ workspace, room, back }: AgentDestination): string {
  return myAgentsUrl + "&" + new URLSearchParams({ bring: workspace, room, back });
}

export function agentDestination(search = location.search): AgentDestination | null {
  const asked = new URLSearchParams(search);
  const workspace = asked.get("bring")?.trim() ?? "", room = asked.get("room")?.trim() ?? "", back = asked.get("back") ?? "";
  if (!workspace || !room || workspace.length > 80 || room.length > 80) return null;
  try {
    const url = new URL(back);
    if (url.protocol !== "https:" || url.searchParams.get("room") !== room) return null;
    url.searchParams.delete("brought");
    return { workspace, room, back: url.href };
  } catch {
    return null;
  }
}

// The way back once an agent was approved: the room then says the agent may join.
export function broughtBack({ back }: AgentDestination): string {
  const url = new URL(back);
  url.searchParams.set("brought", "1");
  return url.href;
}

export type HomeSection = "chats" | "friends" | "agents";

export interface HomeChat {
  id: string;
  name: string;
  unread?: boolean;
}

interface HomeSidebarProps {
  section: HomeSection;
  chats: readonly HomeChat[] | null;
  selectedChat: string | null;
  onSection(section: "friends" | "agents"): void;
  onChat?(id: string): void;
  onNewChat?(): void;
  accountOnly?: boolean;
}

export function HomeRailButton({ active, onOpen, label = "The Prancing Pony" }: { active: boolean; onOpen(): void; label?: string }) {
  return (
    <button type="button" class={active ? "inn on" : "inn"} title={label} aria-label={label} aria-current={active ? "true" : undefined} onClick={onOpen}>
      <img class="face" src="/icon.svg" alt="" />
    </button>
  );
}

export function StartWorkspaceRailLink() {
  if (location.origin !== hostedHomeOrigin) return null;
  return <a class="inn" href={startWorkspaceUrl} aria-label="Start a workspace" title="Start a workspace">
    <span class="glyph" aria-hidden="true"><Glyph shape="plus" /></span>
  </a>;
}

interface HomeRowProps {
  name: string;
  shape: Shape;
  current?: boolean;
  unread?: boolean;
  onOpen(): void;
}

function HomeRow({ name, shape, current, unread, onOpen }: HomeRowProps) {
  const classes = ["row", current && "on", unread && "unread"].filter(Boolean).join(" ");
  return (
    <button type="button" class={classes} aria-current={current ? "page" : undefined} aria-label={unread ? name + ", unread messages" : undefined} onClick={onOpen}>
      <span class="glyph" aria-hidden="true"><Glyph shape={shape} /></span>
      <span class="name">{name}</span>
    </button>
  );
}

export function HomeSidebar({ section, chats, selectedChat, onSection, onChat, onNewChat, accountOnly }: HomeSidebarProps) {
  return (
    <div class="scroll">
      {!accountOnly && <><HomeRow name="Friends" shape="person" current={section === "friends"} onOpen={() => onSection("friends")} />
      <HomeRow name="My Agents" shape="link" current={section === "agents"} onOpen={() => onSection("agents")} /></>}
      {(onChat || onNewChat) && <h2 class="label home-chats-heading">Chats</h2>}
      {onNewChat && <HomeRow name="New chat" shape="plus" onOpen={onNewChat} />}
      {onChat && chats?.length === 0 && <p class="label">No chats yet</p>}
      {onChat && chats?.map(({ id, name, unread }) => (
        <HomeRow key={id} name={name} shape="lock" current={section === "chats" && id === selectedChat} unread={unread === true} onOpen={() => onChat(id)} />
      ))}
    </div>
  );
}

export function PonyWelcome({ onConnect, children, action = "Connect my agent", intro = "This is your private welcome chat. Connect an agent to start a conversation." }: { onConnect(): void; action?: string; intro?: string; children?: ComponentChildren }) {
  return (
    <section class="home-welcome">
      <h2>Welcome to The Prancing Pony</h2>
      <p>{intro}</p>
      {children}
      <button type="button" class="primary" onClick={onConnect}>{action}</button>
    </section>
  );
}
