import { render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { HomeRequestError, homeRequest } from "./api.ts";
import { AgentConnections } from "./agent-connections.tsx";
import { runtimeNames, type OwnedAgent } from "./agents.tsx";
import { HomeAccountGate } from "./account.tsx";
import { ChatHistory, type Line } from "./chat-history.tsx";
import { HomeRailButton, HomeSidebar, PonyWelcome, type HomeChat, type HomeSection } from "./home.tsx";
import { NewChat, type HomeParticipant } from "./new-chat.tsx";

const welcome = { id: "welcome", name: "Pony welcome" };
const unavailable = "Home couldn’t load. Try again.";

interface Room {
  name: string;
  visibility: string;
  dm?: { names: string[] };
}

async function homeAgents(signal: AbortSignal): Promise<OwnedAgent[]> {
  const { agents } = await homeRequest<{ agents: OwnedAgent[] }>("agents", signal);
  return agents;
}

async function loadParticipants(signal: AbortSignal): Promise<HomeParticipant[]> {
  const [{ members }, agents] = await Promise.all([
    homeRequest<{ members: { nick: string }[] }>("conversations/workspace_members", signal, {}),
    homeAgents(signal),
  ]);
  const eligible = new Set(members.map(({ nick }) => nick));
  return agents.filter(({ id, grants }) => eligible.has(id) &&
      grants.some(({ id: grant, status }) => grant === "home" && status === "connected"))
    .map(({ id, name, runtime }) => ({ id, name, kind: "agent", runtimeLabel: runtimeNames[runtime] }));
}

async function openGroup(names: string[]): Promise<string> {
  const { room, may_say } = await homeRequest<{ room: string; may_say: boolean }>("conversations/dm", undefined, { names });
  if (typeof room !== "string" || !room || may_say !== true) throw new Error(unavailable);
  return room;
}

async function sendMessage(room: string, body: string, once: string): Promise<string | void> {
  try {
    const { seq } = await homeRequest<{ seq: number }>("conversations/say", undefined, { room, body, once });
    if (!Number.isSafeInteger(seq) || seq < 1) throw new Error(unavailable);
  } catch (error) {
    if (error instanceof HomeRequestError) {
      switch (error.status) {
        case 400:
        case 413:
          return "Home didn’t accept this message. Shorten it and try again.";
        case 401:
          return "Your Home session expired. Sign in again before sending.";
        case 403:
        case 404:
          return "You can’t send to this conversation right now.";
        case 429:
          return "Home is receiving too many messages. Wait a moment before sending again.";
      }
    }
    throw error;
  }
}

const requestedChat = () => new URLSearchParams(location.search).get("chat") || welcome.id;
const requestedSection = (): HomeSection => new URLSearchParams(location.search).get("pane") === "agents" ? "agents" : "chats";

async function readMessages(room: string, signal: AbortSignal): Promise<Line[]> {
  const { messages } = await homeRequest<{ messages: Line[] }>("conversations/read", signal, { room, peek: true });
  if (!Array.isArray(messages)) throw new Error(unavailable);
  return messages;
}

interface InvitedWorkspace {
  workspace: string;
  name: string;
  href: string;
}

function inviteOpener() {
  const origin = new URLSearchParams(location.search).get("workspace");
  const opener = window.opener as Window | null;
  if (!opener || opener.closed || !origin) return null;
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
    const active = new AbortController();
    const source = inviteOpener();
    function keepSelection(selected: InvitedWorkspace | null) {
      if (active.signal.aborted) return;
      const url = new URL(location.href);
      const origin = url.searchParams.get("workspace");
      const matched = selected && (!origin || selected.href === origin + "/") ? selected : null;
      if (matched && origin) {
        url.searchParams.delete("workspace");
        history.replaceState(history.state, "", url);
      }
      setWorkspace(matched);
      setInviteFailed(!!origin && !matched);
    }
    if (!source) {
      void homeRequest<{ selection: InvitedWorkspace | null }>("invite", active.signal)
        .then(({ selection }) => keepSelection(selection))
        .catch(() => keepSelection(null));
      return () => active.abort();
    }
    const { opener, origin } = source;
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
        const selected = await homeRequest<InvitedWorkspace>("invite", active.signal, { origin, receipt, attempt });
        if (selected.href !== origin + "/" || typeof selected.name !== "string" ||
            !/^[a-z0-9][a-z0-9-]{0,39}$/.test(selected.workspace)) throw new Error(unavailable);
        keepSelection(selected);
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
  const draftOpen = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const load = new AbortController();
    async function open() {
      const { nick } = await homeRequest<{ nick: string }>("conversations/hello", load.signal, {});
      if (typeof nick !== "string" || !nick) throw new Error(unavailable);
      const [{ rooms }, agents] = await Promise.all([
        homeRequest<{ rooms: Room[] }>("conversations/list_rooms", load.signal, {}),
        homeAgents(load.signal).catch(() => []),
      ]);
      const names = new Map(agents.map(({ id, name }) => [id, name]));
      const conversations = rooms.filter(({ visibility, dm }) => visibility === "private" && dm?.names.includes(nick))
        .map(({ name, dm }) => ({ id: name, name: dm?.names.filter((person) => person !== nick)
          .map((person) => names.get(person) ?? person).join(", ") || "Private chat" }));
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
    draftOpen.current = false;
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
        onConnect={() => openSection("agents", "picker")} onCancel={() => {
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
      {section === "agents" ? <AgentConnections key={agentEntry} entry={agentEntry} invitedWorkspace={workspace} onChat={(id) => {
        setAttempt((previous) => previous + 1);
        openChat(id);
      }} />
        : section === "friends" ? <p class="home-content">Friends aren’t available in Home yet.</p>
        : !draft && <>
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
            : selected ? <ChatHistory key={selected.id} chat={selected} readMessages={readMessages} sendMessage={sendMessage} />
            : <p class="home-content" role="alert">This conversation is unavailable. <button type="button" class="quiet" onClick={() => openChat(welcome.id)}>Open Pony welcome</button></p>}
        </>}
    </main>
  </div>;
}

const root = document.getElementById("home-root");
const entry = new URLSearchParams(location.search);
const connect = entry.get("connect") ?? "";
const connecting = /^[a-f0-9]{64}$/.test(connect);

async function pictureForPony(photo: File): Promise<string> {
  if (!["image/jpeg", "image/png", "image/webp"].includes(photo.type) || photo.size > 10 * 1024 * 1024) {
    throw new Error("Choose a JPEG, PNG, or WebP picture up to 10 MB.");
  }
  const image = await createImageBitmap(photo);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 96;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("We couldn’t open that picture.");
    const side = Math.min(image.width, image.height);
    context.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, 96, 96);
    const encoded = canvas.toDataURL("image/webp", 0.8);
    if (!encoded.startsWith("data:image/webp;base64,")) throw new Error("This browser couldn’t prepare the picture.");
    return encoded.slice("data:image/webp;base64,".length);
  } finally {
    image.close();
  }
}

function ResumeAgentConnect({ request, signOut, signingOut, signOutError }: {
  request: string; signOut(): void; signingOut: boolean; signOutError: string;
}) {
  const setupProfile = new URLSearchParams(location.search).get("profile") === "1";
  const next = "/workspaces/agent?request=" + request;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { if (!setupProfile) window.location.replace(next); }, [next]);
  if (setupProfile) return <main class="home-account"><section class="doorCard" aria-labelledby="pony-profile-heading">
    <img class="home-account-mark" src="/pony-horseshoe.svg" alt="" width="48" height="48" />
    <h1 id="pony-profile-heading">Your Pony profile</h1>
    <form onSubmit={async (event) => {
      event.preventDefault();
      if (busy || signingOut) return;
      const values = new FormData(event.currentTarget);
      const photo = values.get("picture");
      setBusy(true);
      setError("");
      try {
        const picture = photo instanceof File && photo.size ? await pictureForPony(photo) : undefined;
        const response = await fetch("/api/home/account/profile", { method: "POST", credentials: "same-origin",
          headers: { "content-type": "application/json" }, body: JSON.stringify({ handle: values.get("handle"), picture }) });
        if (!response.ok) {
          const result = await response.json().catch(() => null);
          throw new Error(result?.error ?? "We couldn’t save your profile. Try again.");
        }
        window.location.replace(next);
      } catch (problem) {
        setError(problem instanceof Error ? problem.message : "We couldn’t save your profile. Try again.");
      } finally {
        setBusy(false);
      }
    }}>
      <label for="pony-profile-handle">Pony username</label>
      <input class="field" id="pony-profile-handle" name="handle" maxlength={32} required autocomplete="username" />
      <label for="pony-profile-picture">Profile picture (optional)</label>
      <input id="pony-profile-picture" name="picture" type="file" accept="image/jpeg,image/png,image/webp" />
      <button class="primary" type="submit" disabled={busy || signingOut}>Save profile</button>
    </form>
    <button class="quiet" type="button" disabled={busy || signingOut} onClick={() => {
      history.replaceState(null, "", "/home?connect=" + request);
      signOut();
    }}>Switch account</button>
    {(error || signOutError) && <p role="alert">{error || signOutError}</p>}
  </section></main>;
  return <main class="home-account"><section class="doorCard">
    <p role="status">Opening agent setup…</p>
  </section></main>;
}

if (root) render(<HomeAccountGate accountOnly={connecting}>{({ accountId, ...session }) => connecting
  ? <ResumeAgentConnect key={accountId} request={connect} {...session} />
  : <SignedInHome key={accountId} {...session} />}</HomeAccountGate>, root);
