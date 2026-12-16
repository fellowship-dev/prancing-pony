import { render } from "preact";
import { useState } from "preact/hooks";
import { HomeAgents, type AgentAttempt, type AgentRuntime, type AgentSetup, type OwnedAgent } from "../../web/src/home/agents.tsx";
import { PonyWelcome } from "../../web/src/home/home.tsx";

const home = { id: "home", name: "Home" };
const birch = { id: "birch", name: "Birch" };
const endpoint = "https://pony.example/mcp";
const copyText = {
  codex: "codex mcp add pony --url " + endpoint,
  "claude-code": "claude mcp add --transport http pony " + endpoint,
  other: endpoint,
};
const codexAttempt: AgentAttempt = {
  id: "try-codex", agent: { id: "rowan", name: "Rowan" }, appName: "Fixture Codex", permissions: ["Read rooms"],
};
const claudeAttempt: AgentAttempt = {
  id: "try-claude", agent: { id: "beech", name: "Beech" }, appName: "Fixture Claude Code", permissions: ["Read private chats"],
};
const reply = "I’m here, and this is our private chat.";
const agents: readonly OwnedAgent[] = [{
  id: "rowan", name: "Rowan", runtime: "codex", chatId: "rowan-dm",
  grants: [
    { id: "birch-grant", workspace: birch, status: "connected", permissions: ["Read rooms"] },
    { id: "home-grant", workspace: home, status: "connected", permissions: ["Read private chats"] },
  ],
}];

function Fixture() {
  const [welcome, setWelcome] = useState(true);
  const [setup, setSetup] = useState<AgentSetup>({ view: "list" });
  const [action, setAction] = useState("");
  const [approvalOpen, setApprovalOpen] = useState(false);
  const [disconnected, setDisconnected] = useState(false);
  const [owned, setOwned] = useState<readonly OwnedAgent[]>([]);

  function chooseRuntime(runtime: AgentRuntime, workspaceId: string) {
    const workspace = workspaceId === birch.id ? birch : home;
    const progress = runtime === "codex" ? { phase: "approval" as const, attempt: codexAttempt }
      : runtime === "claude-code" ? { phase: "expired" as const, attempt: claudeAttempt }
      : { phase: "install" as const };
    setSetup({ view: "setup", workspace, runtime, copyText: copyText[runtime], progress });
  }

  const visibleAgents = disconnected ? owned.map((agent): OwnedAgent => ({
    ...agent,
    grants: agent.grants.map((grant) => grant.workspace.id === birch.id
      ? { ...grant, status: "disconnected", permissions: [] }
      : grant),
  })) : owned;

  return (
    <main style={{ height: "100dvh" }}>
      {welcome ? <PonyWelcome onConnect={() => { setWelcome(false); setSetup({ view: "picker", workspace: birch }); }} /> : (
        <>
          <header class="head"><h2>My Agents</h2></header>
          <HomeAgents
            agents={visibleAgents}
            setup={setup}
            onAddAgent={() => setSetup({ view: "picker", workspace: home })}
            onChooseRuntime={chooseRuntime}
            onCloseSetup={() => setSetup({ view: "list" })}
            onCopy={async (text) => setAction("copy:" + text)}
            onOpenApproval={({ attemptId, workspaceId, agentId }) => {
              setAction(`approval:${attemptId}:${workspaceId}:${agentId}`);
              setApprovalOpen(true);
            }}
            onResume={({ attemptId, workspaceId, agentId }) => {
              setAction(`resume:${attemptId}:${workspaceId}:${agentId}`);
              if (setup.view === "setup" && setup.progress.phase === "expired") {
                setSetup({ ...setup, progress: { ...setup.progress, phase: "approval" } });
              }
            }}
            onOpenChat={(id) => setAction("chat:" + id)}
            onDisconnect={({ agentId, workspaceId, grantId }) => {
              setAction(`disconnect:${agentId}:${workspaceId}:${grantId}`);
              setDisconnected(true);
            }}
            onReconnect={({ agentId, workspaceId, grantId }) => {
              setAction(`reconnect:${agentId}:${workspaceId}:${grantId}`);
              setDisconnected(false);
            }}
            onAddSecondRuntime={() => setSetup({ view: "picker", workspace: home, anotherRuntime: true })}
          />
        </>
      )}
      <aside aria-label="Fixture controls">
        {approvalOpen && setup.view === "setup" && setup.progress.phase === "approval" && (
          <button type="button" onClick={() => {
            if (setup.progress.phase === "approval") {
              setSetup({ ...setup, progress: { ...setup.progress, phase: "approved" } });
              setApprovalOpen(false);
            }
          }}>Approve fixture request</button>
        )}
        {setup.view === "setup" && setup.progress.phase === "approved" && (
          <button type="button" onClick={() => {
            if (setup.progress.phase === "approved") {
              setSetup({ ...setup, progress: { ...setup.progress, phase: "checked-in" } });
            }
          }}>Observe check-in</button>
        )}
        {setup.view === "setup" && setup.progress.phase === "checked-in" && (
          <button type="button" onClick={() => {
            if (setup.progress.phase === "checked-in") {
              setOwned(agents);
              setSetup({ ...setup, progress: { ...setup.progress, phase: "replied", chatId: "rowan-dm", reply } });
            }
          }}>Observe reply</button>
        )}
        <output hidden>{action}</output>
      </aside>
    </main>
  );
}

render(<Fixture />, document.body);
