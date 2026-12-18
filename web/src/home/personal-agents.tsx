import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { PonyProfileSetup } from "./agent-profile.tsx";
import { homeRequest } from "./api.ts";
import { HomeRailButton, HomeSidebar, type HomeSection } from "./home.tsx";
import { AccountWorkspaces } from "./workspaces.tsx";

const connectionEndpoint = "/workspaces/agents";
const setup = {
  codex: {
    title: "Set up Codex",
    details: "Give this prompt to your agent. Codex starts sign-in and you approve in Pony.",
    value: "Open The Prancing Pony plugin in Codex. If needed, install it from Plugins. Start Pony sign-in and ask me to review and approve the connection in my browser.",
    label: "Codex setup prompt", copy: "Copy setup prompt",
  },
  custom: {
    title: "Connect to a workspace with MCP",
    details: "Add this server in a client that supports Streamable HTTP and OAuth Client ID Metadata Documents. Start sign-in in that client, then choose a Pony workspace and approve access. Use Codex to connect a personal agent.",
    value: new URL("/mcp", location.origin).href,
    label: "Pony MCP server URL", copy: "Copy MCP URL",
  },
};

type Runtime = keyof typeof setup;
type AgentView = "list" | "picker" | Runtime;
const viewFromHistory = (): AgentView => {
  const view = history.state?.personalAgentView;
  return view === "picker" || view === "codex" || view === "custom" ? view : "list";
};

export function resetPersonalAgentView() {
  if (viewFromHistory() !== "list") history.replaceState({ ...history.state, personalAgentView: "list" }, "");
}

type Profile = { handle: string; hasPicture: boolean };
type Connection = { installation: string; name: string; app: string; status: string; canDisconnect: boolean };

export function PersonalAgents({ signOut, busy, signOutError, workspaceLink }: { signOut(): void; busy: boolean; signOutError: string; workspaceLink: boolean }) {
  const [connections, setConnections] = useState<Connection[]>();
  const [revision, setRevision] = useState(0);
  const [unavailable, setUnavailable] = useState(false);
  const [profile, setProfile] = useState<Profile | null>();
  const [section, setSection] = useState<HomeSection>("agents");
  const [view, setView] = useState(viewFromHistory);
  const [menuOpen, setMenuOpen] = useState(false);
  const inviteUnavailable = !workspaceLink && new URLSearchParams(location.search).has("workspace");
  const [copyStatus, setCopyStatus] = useState("");
  const viewHeading = useRef<HTMLHeadingElement>(null);
  const connectButton = useRef<HTMLButtonElement>(null);
  const cards = useRef<Partial<Record<Runtime, HTMLButtonElement>>>({});
  const copyTimer = useRef<number | undefined>(undefined);
  const previousView = useRef(view);
  const prompt = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const request = new AbortController();
    setUnavailable(false);
    void (async () => {
      const { profile } = await homeRequest<{ profile: Profile | null }>("account/profile", request.signal);
      if (request.signal.aborted) return;
      setProfile(profile);
      if (!profile) return;
      const response = await fetch(connectionEndpoint, {
        headers: { Accept: "application/json" }, mode: "same-origin", credentials: "same-origin",
        cache: "no-store", signal: request.signal,
      });
      if (!response.ok) throw new Error("Agent connections are unavailable.");
      const next = await response.json() as { connections: Connection[] };
      if (!request.signal.aborted) setConnections(next.connections);
    })().catch(() => {
      if (!request.signal.aborted) setUnavailable(true);
    });
    return () => request.abort();
  }, [revision]);

  useEffect(() => {
    const onBack = () => { setSection("agents"); setView(viewFromHistory()); };
    window.addEventListener("popstate", onBack);
    return () => {
      window.removeEventListener("popstate", onBack);
      window.clearTimeout(copyTimer.current);
    };
  }, []);

  useLayoutEffect(() => {
    const prior = previousView.current;
    previousView.current = view;
    setCopyStatus("");
    window.clearTimeout(copyTimer.current);
    if (view === prior) return;
    const card = view === "picker" && (prior === "codex" || prior === "custom") ? cards.current[prior] : null;
    const target = view === "list" ? connectButton.current : card ?? viewHeading.current;
    target?.scrollIntoView({ block: "nearest" });
    target?.focus({ preventScroll: true });
  }, [view]);

  const show = (next: AgentView) => {
    history.pushState({ ...history.state, personalAgentView: next }, "");
    setView(next);
  };
  const openSection = (next: HomeSection) => {
    setMenuOpen(false);
    setSection(next);
  };
  const selected = view === "codex" || view === "custom" ? view : null;
  const instructions = selected ? setup[selected] : null;
  const copySetup = async () => {
    const field = prompt.current;
    if (!instructions || !field) return;
    try {
      await navigator.clipboard.writeText(instructions.value);
      if (prompt.current !== field) return;
      setCopyStatus("Copied");
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopyStatus(""), 1800);
    } catch {
      if (prompt.current !== field) return;
      field.focus();
      field.select();
      setCopyStatus("Selected. Use your device’s copy command.");
    }
  };

  if (profile === null) return <PonyProfileSetup finish={() => {
    setProfile(undefined);
    setRevision(revision + 1);
  }} signOut={signOut} signingOut={busy} signOutError={signOutError} />;

  return <div id="app" class="home-app">
    <nav id="rooms" aria-label="Pony navigation" class={menuOpen ? "open" : undefined}>
      <HomeSidebar section={section} chats={[]} selectedChat={null} onSection={openSection} />
    </nav>
    <nav id="inns" aria-label="Workspaces">
      <HomeRailButton label="Home" active onOpen={() => openSection("agents")} />
    </nav>
    <main>
      <header class="head">
        <button type="button" class="icon" id="roomsBtn" aria-label="Menu" aria-expanded={menuOpen}
          aria-controls="rooms" onClick={() => setMenuOpen(!menuOpen)}>☰</button>
        <span class="personal-section-title">{section === "friends" ? "Friends" : "My Agents"}</span>
        {profile && <span class="personal-profile">
          {profile.hasPicture && <img src="/api/home/account/avatar" alt="" width="28" height="28" />}
          @{profile.handle}
        </span>}
        <button type="button" class="quiet home-sign-out" disabled={busy} onClick={signOut}>Sign out</button>
      </header>
      {signOutError && <p class="home-content" role="alert">{signOutError}</p>}
      {inviteUnavailable && <p class="home-content" role="status">Invitations can’t be opened from this account. Open the link the workspace sent you.</p>}
      {section === "friends" ? <p class="home-content">Friends aren’t available yet.</p>
        : <div class="personal-main">
          {view === "list" && (unavailable
            ? <p role="alert">Agent connections couldn’t load. <button type="button" onClick={() => setRevision(revision + 1)}>Try again</button></p>
            : !connections ? <p role="status">Loading agent connections…</p> : <>
              <header class="personal-heading">
                <div>
                  <h1 ref={viewHeading} tabIndex={-1}>{connections.length ? "Your agents" : "Connect your first agent"}</h1>
                  <p>{connections.length ? "Manage the agents connected to your account."
                    : "Give your agent an identity it can use in a Pony workspace. You review its access before approving."}</p>
                </div>
                <button type="button" class="primary" ref={connectButton} onClick={() => show("picker")}>Connect an agent</button>
              </header>
              {connections.length > 0 && <ul class="personal-connections">{connections.map((connection) => <li key={connection.installation}>
                <div><strong>{connection.name}</strong><p>{connection.app} · {connection.status}</p></div>
                {connection.canDisconnect && <form method="post" action={connectionEndpoint}>
                  <input type="hidden" name="installation" value={connection.installation} />
                  <button type="submit" class="quiet" aria-label={`Disconnect ${connection.name}`}>Disconnect</button>
                </form>}
              </li>)}</ul>}
            </>)}
          {view !== "list" && <section aria-labelledby="agent-setup-title">
            <button type="button" class="quiet" onClick={() => history.back()}>Back</button>
            <h1 id="agent-setup-title" ref={viewHeading} tabIndex={-1}>{instructions?.title ?? "Choose where your agent runs"}</h1>
            {view === "picker" && <div class="runtime-cards" role="group" aria-label="Agent runtimes">
                <button type="button" class="runtime-card" ref={(el) => { if (el) cards.current.codex = el; }} onClick={() => show("codex")}>
                  <span class="runtime-picture runtime-terminal" aria-hidden="true"><span>›_</span></span>
                  <strong>Codex</strong><small>OpenAI</small>
                </button>
                <div class="runtime-card runtime-pending">
                  <span class="runtime-picture runtime-claude" aria-hidden="true">✳</span>
                  <strong>Claude Code</strong><small>Setup unavailable</small>
                </div>
                <div class="runtime-card runtime-pending">
                  <span class="runtime-picture runtime-dot" aria-hidden="true">●</span>
                  <strong>Dot</strong><small>Setup unavailable</small>
                </div>
                <div class="runtime-card runtime-pending">
                  <span class="runtime-picture runtime-duet" aria-hidden="true">◒</span>
                  <strong>Duet</strong><small>Setup unavailable</small>
                </div>
                <button type="button" class="runtime-card" ref={(el) => { if (el) cards.current.custom = el; }} onClick={() => show("custom")}>
                  <img class="runtime-picture runtime-custom" src="/app/custom-runtime.webp" alt="" width="576" height="384" />
                  <strong>Custom runtime</strong><small>Workspace MCP</small>
                </button>
              </div>}
            {instructions && <div class="runtime-setup">
              <p>{instructions.details}</p>
              <textarea class="field" ref={prompt} aria-label={instructions.label} value={instructions.value} readOnly />
              <button type="button" class="primary" onClick={() => void copySetup()}>
                {copyStatus === "Copied" ? "Copied" : instructions.copy}
              </button>
              <p role="status">{copyStatus}</p>
            </div>}
          </section>}
          {workspaceLink && profile && <AccountWorkspaces handle={profile.handle} listed={view === "list"} />}
        </div>}
    </main>
  </div>;
}
