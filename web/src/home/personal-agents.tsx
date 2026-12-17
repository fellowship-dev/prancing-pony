import { useEffect, useRef, useState } from "preact/hooks";
import { PonyProfileSetup } from "./agent-profile.tsx";
import { homeRequest } from "./api.ts";

const agentPage = "/home?view=agents";
const connectionEndpoint = "/workspaces/agents";
const setup = {
  codex: {
    title: "Set up Codex",
    details: "Give this prompt to your agent. Codex starts sign-in and you approve in Pony.",
    value: "Open The Prancing Pony plugin in Codex. If needed, install it from Plugins. Start Pony sign-in and ask me to review and approve the connection in my browser.",
    label: "Codex setup prompt", copy: "Copy setup prompt", copied: "Setup prompt copied.",
  },
  custom: {
    title: "Connect to a workspace with MCP",
    details: "Add this server in a client that supports Streamable HTTP and OAuth Client ID Metadata Documents. Start sign-in in that client, then choose a Pony workspace and approve access. Use Codex to connect a personal agent.",
    value: new URL("/mcp", location.origin).href,
    label: "Pony MCP server URL", copy: "Copy MCP URL", copied: "MCP URL copied.",
  },
};

type Profile = { handle: string; hasPicture: boolean };
type Connection = { installation: string; name: string; app: string; status: string; canDisconnect: boolean };

export function PersonalAgents({ signOut, busy, signOutError }: { signOut(): void; busy: boolean; signOutError: string }) {
  const [connections, setConnections] = useState<Connection[]>();
  const [revision, setRevision] = useState(0);
  const [unavailable, setUnavailable] = useState(false);
  const [profile, setProfile] = useState<Profile | null>();
  const [selected, setSelected] = useState<keyof typeof setup>();
  const [copyStatus, setCopyStatus] = useState("");
  const picker = useRef<HTMLDialogElement>(null);
  const setupSection = useRef<HTMLElement>(null);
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
    if (selected) setupSection.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const selectRuntime = (runtime?: keyof typeof setup) => {
    setSelected(runtime);
    setCopyStatus("");
  };
  const openPicker = () => {
    selectRuntime();
    picker.current?.showModal();
  };
  const instructions = selected && setup[selected];
  const copySetup = async () => {
    const field = prompt.current;
    if (!instructions || !field) return;
    try {
      await navigator.clipboard.writeText(instructions.value);
      if (picker.current?.open && field.value === instructions.value) setCopyStatus(instructions.copied);
    } catch {
      if (!picker.current?.open || field.value !== instructions.value) return;
      field.focus();
      field.select();
      setCopyStatus("Selected. Use your device’s copy command.");
    }
  };

  if (profile === null) return <PonyProfileSetup finish={() => {
    setProfile(undefined);
    setRevision(revision + 1);
  }} signOut={signOut} signingOut={busy} signOutError={signOutError} />;

  return <div class="personal-app">
    <nav class="personal-rail" aria-label="Pony navigation">
      <p class="home-brand"><img src="/pony-horseshoe.svg" alt="" width="56" height="56" />Prancing Pony</p>
      <a href={agentPage} aria-current="page">My Agents</a>
      <a href="/home">Account</a>
      {profile && <div class="personal-profile">
        {profile.hasPicture && <img src="/api/home/account/avatar" alt="" width="36" height="36" />}
        <strong>@{profile.handle}</strong>
      </div>}
      <button type="button" class="quiet" disabled={busy} onClick={signOut}>Sign out</button>
    </nav>
    <main class="personal-main" aria-labelledby="personal-agents-title">
      <header class="personal-heading">
        <div><h1 id="personal-agents-title">My Agents</h1><p>Connect and manage your agents.</p></div>
        <button type="button" class="primary" disabled={!profile} onClick={openPicker}>Connect an agent</button>
      </header>
      {signOutError && <p role="alert">{signOutError}</p>}
      {unavailable ? <p role="alert">Agent connections couldn’t load. <button type="button" onClick={() => setRevision(revision + 1)}>Try again</button></p>
        : !connections ? <p role="status">Loading agent connections…</p>
          : !connections.length ? <h2>No agents yet</h2>
            : <ul class="personal-connections">{connections.map((connection) => <li key={connection.installation}>
              <div><strong>{connection.name}</strong><p>{connection.app} · {connection.status}</p></div>
              {connection.canDisconnect && <form method="post" action={connectionEndpoint}>
                <input type="hidden" name="installation" value={connection.installation} />
                <button type="submit" class="quiet" aria-label={`Disconnect ${connection.name}`}>Disconnect</button>
              </form>}
            </li>)}</ul>}
      <dialog class="runtime-picker" ref={picker} aria-labelledby="runtime-picker-title">
        <header class="personal-heading">
          <div><h2 id="runtime-picker-title">Choose where your agent runs</h2></div>
          <button type="button" class="quiet" onClick={() => picker.current?.close()}>Close</button>
        </header>
        <div class="runtime-cards" role="group" aria-label="Agent runtimes">
          <button type="button" class="runtime-card" aria-pressed={selected === "codex"} onClick={() => selectRuntime("codex")}>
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
          <button type="button" class="runtime-card" aria-pressed={selected === "custom"} onClick={() => selectRuntime("custom")}>
            <img class="runtime-picture runtime-custom" src="/app/custom-runtime.webp" alt="" width="576" height="384" />
            <strong>Custom runtime</strong><small>Workspace MCP</small>
          </button>
        </div>
        {instructions && <section class="runtime-setup" ref={setupSection} aria-labelledby="runtime-setup-title">
          <h3 id="runtime-setup-title">{instructions.title}</h3>
          <p>{instructions.details}</p>
          <textarea class="field" ref={prompt} aria-label={instructions.label} value={instructions.value} readOnly />
          <button type="button" class="primary" onClick={() => void copySetup()}>{instructions.copy}</button>
          <p role="status">{copyStatus}</p>
        </section>}
      </dialog>
    </main>
  </div>;
}
