import { render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { HomeAccountGate } from "./account.tsx";
import { HomeRailButton, HomeSidebar, PonyWelcome, type HomeChat, type HomeSection } from "./home.tsx";
import { NewChat, type HomeParticipant } from "./new-chat.tsx";

const welcome = { id: "welcome", name: "Pony welcome" };
const unavailable = "Home couldn’t load. Try again.";

interface Room {
  name: string;
  visibility: string;
  dm?: { names: string[] };
}

interface Line {
  seq: number;
  nick: string;
  body: string;
}

class ConversationError extends Error {
  constructor(readonly status: number) { super(unavailable); }
}

async function conversation<T>(action: "hello" | "workspace_members" | "list_rooms" | "read" | "dm" | "say", input: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch("/api/home/conversations/" + action, {
    method: "POST",
    mode: "same-origin",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
    signal: signal ?? null,
  });
  if (!response.ok) throw new ConversationError(response.status);
  return response.json();
}

async function loadParticipants(signal: AbortSignal): Promise<HomeParticipant[]> {
  const { nick } = await conversation<{ nick: string }>("hello", {}, signal);
  const { members } = await conversation<{ members: { nick: string }[] }>("workspace_members", {}, signal);
  if (!nick || !Array.isArray(members) || !members.some((member) => member.nick === nick)) throw new Error(unavailable);
  return members.filter((member) => member.nick !== nick && typeof member.nick === "string" && member.nick)
    .map((member) => ({ id: member.nick, name: member.nick, kind: "agent" }));
}

async function openGroup(names: string[]): Promise<string> {
  const { room, may_say } = await conversation<{ room: string; may_say: boolean }>("dm", { names });
  if (typeof room !== "string" || !room || may_say !== true) throw new Error(unavailable);
  return room;
}

async function sendMessage(room: string, body: string, once: string): Promise<string | void> {
  try {
    const { seq } = await conversation<{ seq: number }>("say", { room, body, once });
    if (!Number.isSafeInteger(seq) || seq < 1) throw new Error(unavailable);
  } catch (error) {
    if (error instanceof ConversationError && (error.status === 400 || error.status === 413)) {
      return "Home didn’t accept this message. Shorten it and try again.";
    }
    throw error;
  }
}

const requestedChat = () => new URLSearchParams(location.search).get("chat") || welcome.id;

function ChatHistory({ chat }: { chat: HomeChat }) {
  const [lines, setLines] = useState<Line[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const load = new AbortController();
    void conversation<{ messages: Line[] }>("read", { room: chat.id, peek: true }, load.signal).then(({ messages }) => {
      if (!Array.isArray(messages)) throw new Error(unavailable);
      if (!load.signal.aborted) setLines(messages);
    }).catch(() => { if (!load.signal.aborted) setFailed(true); });
    return () => load.abort();
  }, [chat.id, attempt]);

  return <section class="home-content" aria-label={chat.name}>
    {failed ? <p role="alert">This conversation couldn’t load. <button class="quiet" type="button" onClick={() => {
      setFailed(false);
      setAttempt(attempt + 1);
    }}>Try again</button></p> : lines === null ? <p role="status">Loading conversation…</p>
      : lines.length === 0 ? <p>No messages yet.</p>
      : <ol class="home-history">{lines.map(({ seq, nick, body }) => <li key={seq}><strong>{nick}</strong><p>{body}</p></li>)}</ol>}
    {!failed && lines !== null && <button type="button" class="quiet" onClick={() => setAttempt(attempt + 1)}>Refresh messages</button>}
  </section>;
}

function ConnectorPane() {
  return <section class="home-content">
    <h2>Connect my agent</h2>
    <p>Agent connections to your private Home aren’t available yet.</p>
  </section>;
}

function SignedInHome({ signOut, signingOut, signOutError }: {
  signOut(): void;
  signingOut: boolean;
  signOutError: string;
}) {
  const [chats, setChats] = useState<HomeChat[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [requested, setRequested] = useState(requestedChat);
  const [section, setSection] = useState<HomeSection>("chats");
  const [listOpen, setListOpen] = useState(false);
  const [draft, setDraft] = useState(false);
  const draftOpen = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const load = new AbortController();
    async function open() {
      const { nick } = await conversation<{ nick: string }>("hello", {}, load.signal);
      if (typeof nick !== "string" || !nick) throw new Error(unavailable);
      const { rooms } = await conversation<{ rooms: Room[] }>("list_rooms", {}, load.signal);
      const conversations = rooms.filter(({ visibility, dm }) => visibility === "private" && dm?.names.includes(nick))
        .map(({ name, dm }) => ({ id: name, name: dm?.names.filter((person) => person !== nick).join(", ") || "Private chat" }));
      if (!load.signal.aborted) setChats(conversations);
    }
    void open().catch(() => { if (!load.signal.aborted) setFailed(true); });
    return () => load.abort();
  }, [attempt]);

  useEffect(() => {
    const onBack = () => {
      setRequested(requestedChat());
      openSection("chats");
    };
    window.addEventListener("popstate", onBack);
    return () => window.removeEventListener("popstate", onBack);
  }, []);

  function openSection(next: HomeSection) {
    setListOpen(false);
    draftOpen.current = false;
    setDraft(false);
    setSection(next);
  }

  function openChat(id: string) {
    if (id !== requestedChat()) {
      const url = new URL(location.href);
      if (id === welcome.id) url.searchParams.delete("chat");
      else url.searchParams.set("chat", id);
      history.pushState(null, "", url);
      setRequested(id);
    }
    openSection("chats");
  }

  const selected = chats?.find(({ id }) => id === requested);
  const title = section === "friends" ? "Friends" : section === "agents" ? "My Agents" : draft ? "New chat" : selected?.name ?? "Chats";
  return <div id="app" class="home-app">
    <nav id="rooms" aria-label="Home navigation" class={listOpen ? "open" : undefined}>
      <HomeSidebar section={section} chats={chats ? [welcome, ...chats] : null} selectedChat={draft ? null : selected?.id ?? requested}
        onSection={openSection} onChat={openChat} onNewChat={() => { openSection("chats"); draftOpen.current = true; setDraft(true); }} />
    </nav>
    <nav id="inns" aria-label="Workspaces">
      <HomeRailButton active onOpen={() => openSection("chats")} />
    </nav>
    <main>
      <header class="head">
        <button type="button" class="icon" id="roomsBtn" aria-label="Menu" aria-expanded={listOpen} aria-controls="rooms" onClick={() => setListOpen(!listOpen)}>☰</button>
        <h2 ref={heading} tabIndex={-1}>{title}</h2>
        {section === "agents" && <button type="button" class="quiet" onClick={() => openSection("chats")}>Back to Chats</button>}
        <button type="button" class="quiet home-sign-out" disabled={signingOut} onClick={signOut}>Sign out</button>
      </header>
      {signOutError && <p class="home-content" role="alert">{signOutError}</p>}
      <NewChat active={draft} loadParticipants={loadParticipants} openGroup={openGroup} sendMessage={sendMessage}
        onConnect={() => openSection("agents")} onCancel={() => {
          openSection("chats");
          heading.current?.focus();
        }} onSent={(chat) => {
          setChats((previous) => [chat, ...(previous ?? []).filter(({ id }) => id !== chat.id)]);
          setFailed(false);
          setAttempt((previous) => previous + 1);
          if (draftOpen.current) {
            openChat(chat.id);
            heading.current?.focus();
          }
        }} />
      {section === "agents" ? <ConnectorPane />
        : section === "friends" ? <p class="home-content">Friends aren’t available in Home yet.</p>
        : !draft && <>
          {failed && <p class="home-content" role="alert">{unavailable} <button type="button" class="quiet" onClick={() => {
            setFailed(false);
            setAttempt(attempt + 1);
          }}>Try again</button></p>}
          {failed || (chats && requested === welcome.id)
            ? <PonyWelcome intro="Connect an agent to get started in your private Home." onConnect={() => openSection("agents")} />
            : chats === null ? <p class="home-content" role="status">Opening your chats…</p>
            : selected ? <ChatHistory key={selected.id} chat={selected} />
            : <p class="home-content" role="alert">This conversation is unavailable. <button type="button" class="quiet" onClick={() => openChat(welcome.id)}>Open Pony welcome</button></p>}
        </>}
    </main>
  </div>;
}

const root = document.getElementById("home-root");
if (root) render(<HomeAccountGate>{({ accountId, ...session }) => <SignedInHome key={accountId} {...session} />}</HomeAccountGate>, root);
