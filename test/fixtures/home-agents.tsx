import { render } from "preact";
import { useRef, useState } from "preact/hooks";
import { HomeAgents, type AgentAttempt, type AgentRuntime, type AgentSetup, type OwnedAgent } from "../../web/src/home/agents.tsx";
import { PonyWelcome } from "../../web/src/home/home.tsx";

const home = { id: "home", name: "Personal chats" };
const birch = { id: "birch", name: "Birch" };
const endpoint = "https://pony.example/mcp";
const copyText = {
  codex: "codex mcp add pony --url " + endpoint,
  "claude-code": "claude mcp add --transport http pony " + endpoint,
  other: endpoint,
};
const codexAttempt: AgentAttempt = {
  id: "try-codex", runtime: "codex", workspaceId: birch.id, agent: { id: "rowan", name: "Rowan" }, appName: "Fixture Codex", permissions: ["Read rooms"],
};
const claudeAttempt: AgentAttempt = {
  id: "try-claude", runtime: "claude-code", workspaceId: home.id, agent: { id: "beech", name: "Beech" }, appName: "Fixture Claude Code", permissions: ["Read private chats"],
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
  const [disconnectCalls, setDisconnectCalls] = useState(0);
  const [failDisconnect, setFailDisconnect] = useState(false);
  const rejectDisconnect = useRef<(() => void) | null>(null);
  const [owned, setOwned] = useState<readonly OwnedAgent[]>([]);

  function chooseRuntime(runtime: AgentRuntime, workspaceId: string) {
    const workspace = workspaceId === birch.id ? birch : home;
    const progress = runtime === "codex" ? { phase: "approval" as const, attempt: codexAttempt }
      : runtime === "claude-code" ? { phase: "expired" as const, attempt: claudeAttempt }
      : { phase: "install" as const };
    setSetup({ view: "setup", workspace, runtime, instructions: { text: copyText[runtime], validation: "preview" }, progress });
  }

  const visibleAgents = disconnected ? owned.map((agent): OwnedAgent => ({
    ...agent,
    grants: agent.grants.map((grant) => grant.workspace.id === birch.id
      ? { ...grant, status: "disconnected", permissions: [] }
      : grant),
  })) : owned;

  return (
    <main style={{ height: "100dvh", display: "flex", flexDirection: "column" }}>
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
              if (setup.view === "setup" && (setup.progress.phase === "expired" || setup.progress.phase === "denied")) {
                const attempt = { ...setup.progress.attempt, id: attemptId + "-retry" };
                setSetup({ ...setup, progress: { phase: "approval", attempt } });
              }
            }}
            onOpenChat={(id) => setAction("chat:" + id)}
            onDisconnect={async ({ agentId, workspaceId, grantId }) => {
              setAction(`disconnect:${agentId}:${workspaceId}:${grantId}`);
              setDisconnectCalls((calls) => calls + 1);
              if (disconnectCalls === 0) {
                await new Promise<void>((_resolve, reject) => {
                  rejectDisconnect.current = () => reject(new Error("Fixture rejection"));
                  setFailDisconnect(true);
                });
              }
              setDisconnected(true);
            }}
            onReconnect={async ({ agentId, workspaceId, grantId }) => {
              setAction(`reconnect:${agentId}:${workspaceId}:${grantId}`);
              setDisconnected(false);
            }}
            onAddSecondRuntime={() => setSetup({ view: "picker", workspace: home, anotherRuntime: true })}
          />
        </>
      )}
      <aside aria-label="Fixture controls" style={{ flexShrink: 0 }}>
        {setup.view === "setup" && setup.progress.phase === "approval" && setup.runtime === "codex" && (
          <>
            <button type="button" onClick={() => setSetup({ ...setup, workspace: setup.workspace.id === birch.id ? home : birch })}>
              Switch fixture workspace
            </button>
            <button type="button" onClick={() => setSetup({ ...setup, runtime: "other", instructions: { text: endpoint, validation: "preview" } })}>
              Switch fixture runtime
            </button>
          </>
        )}
        {failDisconnect && <button type="button" onClick={() => {
          rejectDisconnect.current?.();
          setFailDisconnect(false);
        }}>Reject fixture disconnect</button>}
        {approvalOpen && setup.view === "setup" && setup.progress.phase === "approval" && (
          <>
            {(["approved", "denied"] as const).map((phase) => (
              <button type="button" key={phase} onClick={() => {
                if (setup.progress.phase === "approval") {
                  setSetup({ ...setup, progress: { ...setup.progress, phase } });
                  setApprovalOpen(false);
                }
              }}>{phase === "approved" ? "Approve fixture request" : "Deny fixture request"}</button>
            ))}
          </>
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
        <output hidden data-disconnect-calls={disconnectCalls}>{action}</output>
      </aside>
    </main>
  );
}

render(<Fixture />, document.body);
