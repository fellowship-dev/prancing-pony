import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { homeRequest } from "./api.ts";
import { AgentConnections } from "./agent-connections.tsx";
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

const requestedChat = () => new URLSearchParams(location.search).get("chat") || welcome.id;
const requestedSection = (): HomeSection => new URLSearchParams(location.search).get("pane") === "agents" ? "agents" : "chats";

function ChatHistory({ chat }: { chat: HomeChat }) {
  const [lines, setLines] = useState<Line[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const load = new AbortController();
    void homeRequest<{ messages: Line[] }>("conversations/read", load.signal, { room: chat.id, peek: true }).then(({ messages }) => {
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

interface InvitedWorkspace {
  workspace: string;
  name: string;
  href: string;
}

function inviteOpener() {
  const origin = new URLSearchParams(location.search).get("workspace");
  const opener = window.opener as Window | null;
  if (!opener || !origin) return null;
  try {
    const url = new URL(origin);
    if (url.protocol === "https:" && url.origin === origin && origin !== location.origin) return { opener, origin };
  } catch {
    return null;
  }
  return null;
}

function useInvitedWorkspace(attempt: number) {
  const [workspace, setWorkspace] = useState<InvitedWorkspace | null>(null);
  const [inviteFailed, setInviteFailed] = useState(false);
  useEffect(() => {
    const source = inviteOpener();
    if (!source) return;
    const { opener, origin } = source;
    const active = new AbortController();
    let received = false;

    async function onInvite(event: MessageEvent) {
      if (received || event.origin !== origin || event.source !== opener || event.data?.type !== "pony-home-invite") return;
      const { receipt, attempt } = event.data;
      if (typeof receipt !== "string" || typeof attempt !== "string" ||
          !/^[0-9a-f]{64}$/.test(receipt) || !/^[0-9a-f]{64}$/.test(attempt)) return;
      received = true;
      window.clearTimeout(waiting);
      setInviteFailed(false);
      try {
        const response = await fetch("/api/home/invite", {
          method: "POST", mode: "same-origin", credentials: "same-origin", cache: "no-store", redirect: "error",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ origin, receipt, attempt }),
          signal: active.signal,
        });
        if (!response.ok) throw new Error(unavailable);
        const selected: InvitedWorkspace = await response.json();
        if (selected.href !== origin + "/" || typeof selected.name !== "string" ||
            !/^[a-z0-9][a-z0-9-]{0,39}$/.test(selected.workspace)) throw new Error(unavailable);
        if (!active.signal.aborted) setWorkspace(selected);
      } catch {
        if (!active.signal.aborted) setInviteFailed(true);
      }
    }

    const waiting = window.setTimeout(() => setInviteFailed(true), 5000);
    window.addEventListener("message", onInvite);
    try { opener.postMessage({ type: "pony-home-ready" }, origin); } catch { setInviteFailed(true); }
    return () => {
      active.abort();
      window.clearTimeout(waiting);
      window.removeEventListener("message", onInvite);
    };
  }, [attempt]);
  return { workspace, inviteFailed };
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
  const [section, setSection] = useState(requestedSection);
  const [agentEntry, setAgentEntry] = useState<"list" | "picker" | "resume">("resume");
  const [listOpen, setListOpen] = useState(false);
  const [draft, setDraft] = useState(false);
  const [inviteAttempt, setInviteAttempt] = useState(0);
  const { workspace, inviteFailed } = useInvitedWorkspace(inviteAttempt);

  useEffect(() => {
    const load = new AbortController();
    async function open() {
      const { nick } = await homeRequest<{ nick: string }>("conversations/hello", load.signal, {});
      if (typeof nick !== "string" || !nick) throw new Error(unavailable);
      const { rooms } = await homeRequest<{ rooms: Room[] }>("conversations/list_rooms", load.signal, {});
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
      showSection(requestedSection(), "resume");
    };
    window.addEventListener("popstate", onBack);
    return () => window.removeEventListener("popstate", onBack);
  }, []);

  function showSection(next: HomeSection, entry: typeof agentEntry) {
    setListOpen(false);
    setDraft(false);
    setAgentEntry(entry);
    setSection(next);
  }

  function openSection(next: HomeSection, entry: typeof agentEntry = "list") {
    const url = new URL(location.href);
    if (next === "agents") url.searchParams.set("pane", "agents");
    else url.searchParams.delete("pane");
    if (url.href !== location.href) history.pushState(null, "", url);
    showSection(next, entry);
  }

  function openChat(id: string) {
    const url = new URL(location.href);
    url.searchParams.delete("pane");
    if (id === welcome.id) url.searchParams.delete("chat");
    else url.searchParams.set("chat", id);
    if (url.href !== location.href) history.pushState(null, "", url);
    setRequested(id);
    showSection("chats", "list");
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
      {section === "agents" ? <AgentConnections key={agentEntry} entry={agentEntry} onChat={(id) => {
        setAttempt((previous) => previous + 1);
        openChat(id);
      }} />
        : section === "friends" ? <p class="home-content">Friends aren’t available in Home yet.</p>
        : draft ? <section class="home-content"><p>Connect an agent to start a private chat.</p>
          <button type="button" class="primary" onClick={() => openSection("agents", "picker")}>Connect my agent</button></section>
        : <>
          {failed && <p class="home-content" role="alert">{unavailable} <button type="button" class="quiet" onClick={() => {
            setFailed(false);
            setAttempt(attempt + 1);
          }}>Try again</button></p>}
          {inviteFailed && <p class="home-content" role="alert">The workspace invitation couldn’t open in Home. <button type="button" class="quiet" onClick={() => setInviteAttempt(inviteAttempt + 1)}>Try again</button></p>}
          {failed || (chats && requested === welcome.id)
            ? <PonyWelcome intro={workspace ? `You joined ${workspace.name}. Connect an agent when you’re ready.` : "Connect an agent to get started in your private Home."}
                onConnect={() => openSection("agents", "picker")}>
                {workspace && <p><a href={workspace.href} target="_blank" rel="noopener noreferrer">Open {workspace.name}</a></p>}
              </PonyWelcome>
            : chats === null ? <p class="home-content" role="status">Opening your chats…</p>
            : selected ? <ChatHistory key={selected.id} chat={selected} />
            : <p class="home-content" role="alert">This conversation is unavailable. <button type="button" class="quiet" onClick={() => openChat(welcome.id)}>Open Pony welcome</button></p>}
        </>}
    </main>
  </div>;
}

const root = document.getElementById("home-root");
if (root) render(<HomeAccountGate>{({ accountId, ...session }) => <SignedInHome key={accountId} {...session} />}</HomeAccountGate>, root);
