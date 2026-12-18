import type { ComponentChildren } from "preact";
import { Glyph } from "../glyph.tsx";
import type { Shape } from "../shapes.ts";

export const startWorkspaceUrl = "https://prancingpony.chat/start";
export const myAgentsUrl = "https://app.prancingpony.chat/home?pane=agents";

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
  workspaceInRail?: boolean;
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

export function HomeSidebar({ section, chats, selectedChat, onSection, onChat, onNewChat, workspaceInRail, accountOnly }: HomeSidebarProps) {
  return (
    <div class="scroll">
      {!accountOnly && <><HomeRow name="Friends" shape="person" current={section === "friends"} onOpen={() => onSection("friends")} />
      <HomeRow name="My Agents" shape="link" current={section === "agents"} onOpen={() => onSection("agents")} /></>}
      {(onChat || onNewChat) && <h2 class="label home-chats-heading">Chats</h2>}
      {onNewChat && <HomeRow name="New chat" shape="plus" onOpen={onNewChat} />}
      {onChat && chats?.length === 0 && <p class="label">No chats yet</p>}
      {!onChat && !workspaceInRail && <a class="home-start-workspace" href={startWorkspaceUrl}>Start a workspace</a>}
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
