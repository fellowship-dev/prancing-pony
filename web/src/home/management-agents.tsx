import { useEffect, useState } from "preact/hooks";
import { HomeAgents, verifiedWorkspace, type AgentAttempt, type AgentSetup, type BringStep, type OwnedAgent, type WorkspaceApproval } from "./agents.tsx";
import { codexConnection } from "./codex-setup.ts";
import { agentDestination } from "./home.tsx";
import { AccountWorkspaces } from "./workspaces.tsx";

const connectionEndpoint = "/workspaces/agents";
const workspace = { id: "home", name: "Pony account" };

type Progress = { id: string; app: string; name: string; phase: "approval" | "approved" | "denied" | "expired" | "managed" };
type Connection = { installation: string; name: string; app: string; status: string; canDisconnect: boolean; workspaces?: WorkspaceApproval[] };
type Inventory = { connections: Connection[]; setup: Progress | null };
type View = { runtime: "codex" | "other"; previous: string } | "picker" | "list";

export function clearManagementSetup() {
  if (history.state?.managementSetup) history.replaceState({ ...history.state, managementSetup: null }, "");
}

export function ManagementAgents({ workspaceHandle }: { workspaceHandle: string | undefined }) {
  const [view, setView] = useState<View>(() => history.state?.managementSetup ?? "list");
  const [inventory, setInventory] = useState<Inventory>();
  const [unavailable, setUnavailable] = useState(false);
  const [revision, setRevision] = useState(0);
  const codex = typeof view === "object" && view.runtime === "codex";
  const [bringTo] = useState(agentDestination);

  useEffect(() => {
    const active = new AbortController();
    let timer: number | undefined;
    let reading = false;
    const stopAt = Date.now() + 10 * 60_000;
    async function refresh() {
      if (reading || active.signal.aborted || document.hidden) return;
      reading = true;
      let waiting = codex;
      try {
        const response = await fetch(connectionEndpoint, {
          headers: { Accept: "application/json" }, credentials: "same-origin",
          cache: "no-store", signal: active.signal,
        });
        if (!response.ok) throw new Error();
        const found = await response.json() as Inventory;
        if (active.signal.aborted) return;
        const phase = found.setup?.id !== (codex ? view.previous : "") ? found.setup?.phase : undefined;
        waiting = codex && phase !== "managed" && phase !== "expired" && phase !== "denied";
        setInventory(found);
        setUnavailable(false);
      } catch {
        if (!active.signal.aborted) setUnavailable(true);
      } finally {
        reading = false;
        if (waiting && !active.signal.aborted && !document.hidden && Date.now() < stopAt) timer = window.setTimeout(refresh, 2000);
      }
    }
    const onReturn = () => { window.clearTimeout(timer); void refresh(); };
    document.addEventListener("visibilitychange", onReturn);
    void refresh();
    return () => { active.abort(); window.clearTimeout(timer); document.removeEventListener("visibilitychange", onReturn); };
  }, [codex, revision, typeof view === "object" ? view.previous : undefined]);

  function show(next: View) {
    if (next === "list") clearManagementSetup();
    else history.replaceState({ ...history.state, managementSetup: next }, "");
    setView(next);
  }

  const current = inventory?.setup;
  const progress = codex && current && current.id !== view.previous ? current : null;
  const tryCodex = () => show({ runtime: "codex", previous: current?.id ?? "" });
  const endpoint = location.origin + "/mcp";
  const instructions = codexConnection(endpoint, location.origin);
  const attempt: AgentAttempt | undefined = progress ? {
    id: progress.id, runtime: "codex", workspaceId: workspace.id,
    agent: { id: progress.id, name: progress.name }, appName: progress.app, permissions: [],
  } : undefined;
  const setup: AgentSetup = view === "list" ? { view }
    : view === "picker" ? { view, workspace }
    : {
        view: "setup", workspace, runtime: view.runtime,
        ...(!progress ? { instructions: view.runtime === "codex"
          ? { ...instructions, kind: "prompt", validation: "documented" }
          : { text: endpoint, validation: "verified" } } : {}),
        progress: attempt && progress ? { phase: progress.phase, attempt }
          : { phase: "install", ...(view.runtime === "other" ? { note: "" } : {}) },
      };
  const agents: OwnedAgent[] = (inventory?.connections ?? []).map((connection) => ({
    id: connection.installation, name: connection.name, runtime: "codex",
    managementStatus: connection.status, canDisconnect: connection.canDisconnect, ...(connection.workspaces ? { workspaces: connection.workspaces } : {}),
    grants: [{ id: "home-management", workspace, status: connection.status === "Connected" ? "connected"
      : connection.status === "Disconnected" ? "disconnected" : "waiting-for-check-in", permissions: [] }],
  }));

  function bringStep({ id }: { id: string; name: string }): BringStep | null {
    const connections = inventory?.connections ?? [];
    const connection = connections.find(({ installation }) => installation === id);
    if (!bringTo || !connection) return null;
    const origin = new URL(bringTo.back).origin;
    const known = !!connection.workspaces && !!bringTo.workspaceId;
    const match = known ? connection.workspaces?.find((workspace) => workspace.id === bringTo.workspaceId && workspace.origin === origin) ?? null : null;
    const approval = match && verifiedWorkspace(match) ? match : null;
    return {
      href: "/workspaces?" + new URLSearchParams({ installation: connection.installation, ...(bringTo.workspaceId ? { workspace: bringTo.workspaceId } : {}) }),
      supported: known,
      known,
      match,
      unverified: !!match && !approval,
      joined: !!approval,
      inRoom: !!approval?.rooms.includes(bringTo.room),
      sameName: !!connection.workspaces?.some((workspace) => workspace !== match && workspace.name === bringTo.workspace),
    };
  }

  async function disconnect({ agentId }: { agentId: string }) {
    const answer = await fetch(connectionEndpoint, {
      method: "POST", credentials: "same-origin", headers: { Accept: "application/json" },
      body: new URLSearchParams({ installation: agentId }),
    });
    if (answer.status !== 204) throw new Error();
    setRevision((value) => value + 1);
  }

  return <>
    <HomeAgents agents={agents} setup={setup} bringTo={bringTo} bringStep={bringStep} guidedSetup managementOnly loadingInventory={!inventory} availableRuntimes={["codex", "other"]}
      {...(unavailable ? { retryInventory: () => setRevision((value) => value + 1) } : {})}
      recheckWorkspaces={() => setRevision((value) => value + 1)}
      onAddAgent={() => show("picker")} onCloseSetup={() => show("list")}
      onChooseRuntime={(runtime) => {
        if (runtime === "codex") tryCodex();
        if (runtime === "other") show({ runtime, previous: "" });
      }}
      onCopy={(value) => navigator.clipboard.writeText(value)}
      approvalInRuntime onResume={tryCodex} onDisconnect={disconnect}
      onOpenChat={() => {}} onReconnect={() => {}} onAddSecondRuntime={() => {}} />
    {workspaceHandle && <div class="home-content"><AccountWorkspaces handle={workspaceHandle} listed={view === "list"} /></div>}
  </>;
}
