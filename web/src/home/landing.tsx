import { render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { HomeRequestError, homeRequest } from "./api.ts";
import { AgentConnections } from "./agent-connections.tsx";
import { runtimeNames, type OwnedAgent } from "./agents.tsx";
import { HomeAccountGate } from "./account.tsx";
import { PonyProfileSetup, ResumeAgentConnect } from "./agent-profile.tsx";
import { PersonalAgents, resetPersonalAgentView } from "./personal-agents.tsx";
import { ChatHistory, type Line } from "./chat-history.tsx";
import { HomeRailButton, HomeSidebar, PonyWelcome, StartWorkspaceRailLink, type HomeChat, type HomeSection } from "./home.tsx";
import { NewChat, type HomeParticipant } from "./new-chat.tsx";

const welcome = { id: "welcome", name: "Pony welcome" };
const unavailable = "The Prancing Pony couldn’t load. Try again.";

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
          return "This message couldn’t be sent. Shorten it and try again.";
        case 401:
          return "Your session expired. Sign in again to send your message.";
        case 403:
        case 404:
          return "You can’t send to this conversation right now.";
        case 429:
          return "Too many messages. Wait a moment before sending again.";
      }
    }
    throw error;
  }
}

const requestedChat = () => new URLSearchParams(location.search).get("chat") || welcome.id;
function requestedSection(preferAgents: boolean, signupOnly: boolean): HomeSection {
  const route = new URLSearchParams(location.search);
  if (route.get("pane") === "friends") return "friends";
  if (signupOnly || route.get("pane") === "agents") return "agents";
  if (route.has("chat") || route.has("workspace") || route.get("pane") === "chats") return "chats";
  return preferAgents ? "agents" : "chats";
}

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

function useInvitedWorkspace(attempt: number, enabled: boolean) {
  const [workspace, setWorkspace] = useState<InvitedWorkspace | null>(null);
  const [inviteFailed, setInviteFailed] = useState(false);
  useEffect(() => {
    if (!enabled) return;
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
  }, [attempt, enabled]);
  return { workspace, inviteFailed };
}

function SignedInHome({ signOut, signingOut, signOutError, pluginConnect, signupOnly, profile }: {
  signOut(): void;
  signingOut: boolean;
  signOutError: string;
  pluginConnect: boolean;
  signupOnly: boolean;
  profile?: { handle: string; hasPicture: boolean };
}) {
  const [chats, setChats] = useState<HomeChat[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [requested, setRequested] = useState(requestedChat);
  const [section, setSection] = useState(() => requestedSection(pluginConnect, signupOnly));
  const [agentEntry, setAgentEntry] = useState<"list" | "picker" | "resume">("resume");
  const [agentEntryVersion, setAgentEntryVersion] = useState(0);
  const [listOpen, setListOpen] = useState(false);
  const [draft, setDraft] = useState(false);
  const [inviteAttempt, setInviteAttempt] = useState(0);
  const { workspace, inviteFailed } = useInvitedWorkspace(inviteAttempt, !signupOnly);
  const draftOpen = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (signupOnly) return;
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
  }, [attempt, signupOnly]);

  useEffect(() => {
    const onBack = () => {
      setRequested(requestedChat());
      showSection(requestedSection(pluginConnect, signupOnly), "resume", false);
    };
    window.addEventListener("popstate", onBack);
    return () => window.removeEventListener("popstate", onBack);
  }, [pluginConnect, signupOnly]);

  function showSection(next: HomeSection, entry: typeof agentEntry, reset = true) {
    setListOpen(false);
    draftOpen.current = false;
    setDraft(false);
    setAgentEntry(entry);
    if (reset) {
      resetPersonalAgentView();
      setAgentEntryVersion((version) => version + 1);
    }
    setSection(next);
  }

  function openSection(next: HomeSection, entry: typeof agentEntry = "list") {
    const url = new URL(location.href);
    if (next === "agents" || pluginConnect) url.searchParams.set("pane", next);
    else url.searchParams.delete("pane");
    if (url.href !== location.href) history.pushState(null, "", url);
    showSection(next, entry);
  }

  function openChat(id: string) {
    const url = new URL(location.href);
    url.searchParams.delete("pane");
    if (id === welcome.id) {
      url.searchParams.delete("chat");
      if (pluginConnect) url.searchParams.set("pane", "chats");
    }
    else url.searchParams.set("chat", id);
    if (url.href !== location.href) history.pushState(null, "", url);
    setRequested(id);
    showSection("chats", "list");
  }

  const selected = chats?.find(({ id }) => id === requested);
  const title = section === "friends" ? "Friends" : section === "agents" ? "My Agents" : draft ? "New chat" : selected?.name ?? "Chats";
  return <div id="app" class="home-app">
    <nav id="rooms" aria-label="Pony navigation" class={listOpen ? "open" : undefined}>
      <HomeSidebar section={section} chats={signupOnly ? [] : chats ? [welcome, ...chats] : null} selectedChat={draft ? null : selected?.id ?? requested}
        onSection={openSection} workspaceInRail={pluginConnect} {...(signupOnly ? {} : { onChat: openChat,
          onNewChat: () => { openSection("chats"); draftOpen.current = true; setDraft(true); } })} />
    </nav>
    <nav id="inns" aria-label="Workspaces">
      <HomeRailButton active label={pluginConnect ? "Home" : "The Prancing Pony"} onOpen={() => openSection(pluginConnect ? "agents" : "chats")} />
      {pluginConnect && <StartWorkspaceRailLink />}
    </nav>
    <main>
      <header class="head">
        <button type="button" class="icon" id="roomsBtn" aria-label="Menu" aria-expanded={listOpen} aria-controls="rooms" onClick={() => setListOpen(!listOpen)}>☰</button>
        <h2 ref={heading} tabIndex={-1}>{title}</h2>
        {section === "agents" && !pluginConnect && <button type="button" class="quiet" onClick={() => openSection("chats")}>Back to Chats</button>}
        {profile && <span class="personal-profile">
          {profile.hasPicture && <img src="/api/home/account/avatar" alt="" width="28" height="28" />}
          @{profile.handle}
        </span>}
        <button type="button" class="quiet home-sign-out" disabled={signingOut} onClick={signOut}>Sign out</button>
      </header>
      {signOutError && <p class="home-content" role="alert">{signOutError}</p>}
      {signupOnly && new URLSearchParams(location.search).has("workspace") &&
        <p class="home-content" role="status">Invitations can’t be opened from this account. Open the link the workspace sent you.</p>}
      {!signupOnly && <NewChat active={draft} loadParticipants={loadParticipants} openGroup={openGroup} sendMessage={sendMessage}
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
        }} />}
      {section === "agents" ? signupOnly ? <PersonalAgents key={agentEntryVersion} /> : <AgentConnections key={agentEntryVersion} entry={agentEntry} guidedSetup={pluginConnect} invitedWorkspace={workspace} onChat={(id) => {
        setAttempt((previous) => previous + 1);
        openChat(id);
      }} />
        : section === "friends" ? <p class="home-content">Friends aren’t available yet.</p>
        : !draft && <>
          {failed && <p class="home-content" role="alert">{unavailable} <button type="button" class="quiet" onClick={() => {
            setFailed(false);
            setAttempt(attempt + 1);
          }}>Try again</button></p>}
          {inviteFailed && <p class="home-content" role="alert">The workspace invitation couldn’t open. <button type="button" class="quiet" onClick={() => setInviteAttempt(inviteAttempt + 1)}>Try again</button></p>}
          {failed || (chats && requested === welcome.id)
            ? <PonyWelcome intro={workspace ? `You joined ${workspace.name}. Connect an agent when you’re ready.` : "Connect an agent to get started."}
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

function ProfiledHome(props: Parameters<typeof SignedInHome>[0]) {
  const [profile, setProfile] = useState<{ handle: string; hasPicture: boolean } | null>();
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    setFailed(false);
    void homeRequest<{ profile: { handle: string; hasPicture: boolean } | null }>("account/profile", request.signal)
      .then(({ profile }) => { if (!request.signal.aborted) setProfile(profile); })
      .catch(() => { if (!request.signal.aborted) setFailed(true); });
    return () => request.abort();
  }, [revision]);
  if (failed) return <main class="home-account"><section class="doorCard">
    <p role="alert">Your profile couldn’t load.</p>
    <button type="button" class="primary" onClick={() => setRevision((value) => value + 1)}>Try again</button>
  </section></main>;
  if (profile === undefined) return <main class="home-account"><p role="status">Opening your account…</p></main>;
  if (!profile) return <PonyProfileSetup {...props} finish={() => {
    setProfile(undefined);
    setRevision((value) => value + 1);
  }} />;
  return <SignedInHome {...props} profile={profile} />;
}

const root = document.getElementById("home-root");
const entry = new URLSearchParams(location.search);
const connect = entry.get("connect") ?? "";
const connecting = /^[a-f0-9]{64}$/.test(connect);

if (root) render(<HomeAccountGate accountOnly={connecting} onSignedOut={resetPersonalAgentView}>{({ accountId, ...session }) => connecting
  ? <ResumeAgentConnect key={accountId} request={connect} {...session} />
  : session.pluginConnect ? <ProfiledHome key={accountId} {...session} />
  : <SignedInHome key={accountId} {...session} />}</HomeAccountGate>, root);
