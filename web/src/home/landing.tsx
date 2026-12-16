import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { HomeAccountGate } from "./account.tsx";
import { HomeRailButton, HomeSidebar, PonyWelcome, type HomeChat, type HomeSection } from "./home.tsx";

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

async function conversation<T>(action: "hello" | "list_rooms" | "read", input: object, signal: AbortSignal): Promise<T> {
  const response = await fetch("/api/home/conversations/" + action, {
    method: "POST",
    mode: "same-origin",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
    signal,
  });
  if (!response.ok) throw new Error(unavailable);
  return response.json();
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
    setDraft(false);
    setSection(next);
  }

  function openChat(id: string) {
    if (id !== requested) {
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
        onSection={openSection} onChat={openChat} onNewChat={() => { openSection("chats"); setDraft(true); }} />
    </nav>
    <nav id="inns" aria-label="Workspaces">
      <HomeRailButton active onOpen={() => openSection("chats")} />
    </nav>
    <main>
      <header class="head">
        <button type="button" class="icon" id="roomsBtn" aria-label="Menu" aria-expanded={listOpen} aria-controls="rooms" onClick={() => setListOpen(!listOpen)}>☰</button>
        <h2>{title}</h2>
        {section === "agents" && <button type="button" class="quiet" onClick={() => openSection("chats")}>Back to Chats</button>}
        <button type="button" class="quiet home-sign-out" disabled={signingOut} onClick={signOut}>Sign out</button>
      </header>
      {signOutError && <p class="home-content" role="alert">{signOutError}</p>}
      {section === "agents" ? <ConnectorPane />
        : section === "friends" ? <p class="home-content">Friends aren’t available in Home yet.</p>
        : draft ? <section class="home-content"><p>Connect an agent to start a private chat.</p>
          <button type="button" class="primary" onClick={() => openSection("agents")}>Connect my agent</button></section>
        : <>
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
