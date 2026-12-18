import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { stagingCodexLink } from "./codex-setup.ts";
import { RuntimePicker } from "./runtime-card.tsx";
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

type Connection = { installation: string; name: string; app: string; status: string; canDisconnect: boolean };

export function PersonalAgents({ workspaceHandle }: { workspaceHandle: string | undefined }) {
  const [connections, setConnections] = useState<Connection[]>();
  const [revision, setRevision] = useState(0);
  const [unavailable, setUnavailable] = useState(false);
  const [view, setView] = useState(viewFromHistory);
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
    const onBack = () => setView(viewFromHistory());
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
  const selected = view === "codex" || view === "custom" ? view : null;
  const instructions = selected ? setup[selected] : null;
  const openCodex = selected === "codex" ? stagingCodexLink(new URL("/mcp", location.origin).href, setup.codex.value) : undefined;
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

  return <div class="personal-main">
    {view === "list" && (unavailable
      ? <p role="alert">Agent connections couldn’t load. <button type="button" class="pony-button" onClick={() => setRevision(revision + 1)}>Try again</button></p>
      : !connections ? <p role="status">Loading agent connections…</p> : <>
        <header class="personal-heading">
          <div>
      <h1 ref={viewHeading} tabIndex={-1}>{connections.length ? "Your agents" : "Connect your first agent"}</h1>
      <p>{connections.length ? "Manage the agents connected to your account."
        : "Give your agent an identity it can use in a Pony workspace. You review its access before approving."}</p>
          </div>
          <button type="button" class="pony-button" data-kind="primary" ref={connectButton} onClick={() => show("picker")}>Connect an agent</button>
        </header>
        {connections.length > 0 && <ul class="personal-connections">{connections.map((connection) => <li key={connection.installation}>
          <div><strong>{connection.name}</strong><p>{connection.app} · {connection.status}</p></div>
          {connection.canDisconnect && <form method="post" action={connectionEndpoint}>
      <input type="hidden" name="installation" value={connection.installation} />
      <button type="submit" class="pony-button" data-kind="ghost" aria-label={`Disconnect ${connection.name}`}>Disconnect</button>
          </form>}
        </li>)}</ul>}
      </>)}
    {view !== "list" && <section aria-labelledby="agent-setup-title">
      <button type="button" class="pony-button" data-kind="ghost" onClick={() => history.back()}>Back</button>
      <h1 id="agent-setup-title" ref={viewHeading} tabIndex={-1}>{instructions?.title ?? "Choose where your agent runs"}</h1>
      {view === "picker" && <RuntimePicker available={["codex", "other"]}
        onChoose={(id) => show(id === "other" ? "custom" : "codex")}
        buttonRef={(id) => (el) => { if (el) cards.current[id === "other" ? "custom" : "codex"] = el; }} />}
      {instructions && <div class="runtime-setup">
        {openCodex && <a class="pony-button home-open-codex" data-kind="primary" href={openCodex}>Connect The Prancing Pony</a>}
        <p>{instructions.details}</p>
        <textarea class="field" ref={prompt} aria-label={instructions.label} value={instructions.value} readOnly />
        <button type="button" class="pony-button" data-kind="primary" onClick={() => void copySetup()}>
          {copyStatus === "Copied" ? "Copied" : instructions.copy}
        </button>
        <p role="status">{copyStatus}</p>
      </div>}
    </section>}
    {workspaceHandle && <AccountWorkspaces handle={workspaceHandle} listed={view === "list"} />}
  </div>;
}
