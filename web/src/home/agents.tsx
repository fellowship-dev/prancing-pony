import { useState } from "preact/hooks";

export type AgentRuntime = "codex" | "claude-code" | "other";

const runtimeNames = { codex: "Codex", "claude-code": "Claude Code", other: "Other" } as const;
const copyLabels = {
  codex: "Copy Codex command",
  "claude-code": "Copy Claude Code command",
  other: "Copy MCP URL",
} as const;

export interface AgentWorkspace {
  id: string;
  name: string;
}

export interface AgentGrant {
  id: string;
  workspace: AgentWorkspace;
  status: "connected" | "waiting-for-check-in" | "disconnected";
  permissions: readonly string[];
}

export interface OwnedAgent {
  id: string;
  name: string;
  runtime: AgentRuntime;
  chatId?: string;
  grants: readonly AgentGrant[];
}

export interface AgentAttempt {
  id: string;
  agent: { id: string; name: string };
  appName: string;
  permissions: readonly string[];
}

type AgentProgress =
  | { phase: "install" }
  | { phase: "approval" | "expired" | "approved" | "checked-in"; attempt: AgentAttempt }
  | { phase: "replied"; attempt: AgentAttempt; chatId: string; reply: string };

export type AgentSetup =
  | { view: "list" }
  | { view: "picker"; workspace: AgentWorkspace; anotherRuntime?: true }
  | {
      view: "setup";
      workspace: AgentWorkspace;
      runtime: AgentRuntime;
      copyText: string;
      progress: AgentProgress;
    };

interface AttemptTarget {
  attemptId: string;
  agentId: string;
  workspaceId: string;
}

interface GrantTarget {
  agentId: string;
  workspaceId: string;
  grantId: string;
}

export interface HomeAgentsProps {
  agents: readonly OwnedAgent[];
  setup: AgentSetup;
  onAddAgent(): void;
  onChooseRuntime(runtime: AgentRuntime, workspaceId: string): void;
  onCloseSetup(): void;
  onCopy(text: string): Promise<void>;
  onOpenApproval(target: AttemptTarget): void;
  onResume(target: AttemptTarget): void;
  onOpenChat(chatId: string): void;
  onReconnect(target: GrantTarget): void;
  onDisconnect(target: GrantTarget): void;
  onAddSecondRuntime(target: AttemptTarget): void;
}

const grantStatus = {
  connected: "Connected",
  "waiting-for-check-in": "Waiting for check-in",
  disconnected: "Disconnected",
} as const;

function AgentList({ agents, onAddAgent, onOpenChat, onReconnect, onDisconnect }: HomeAgentsProps) {
  return (
    <>
      <button type="button" class="primary" onClick={onAddAgent}>Add agent</button>
      {agents.length === 0 ? <p>Connect an agent to start a private chat.</p> : (
        <ul class="home-agent-list">
          {agents.map((agent) => {
            const chatId = agent.chatId;
            return (
              <li key={agent.id} class="home-agent-card">
                <h3>{agent.name}</h3>
                <p>{runtimeNames[agent.runtime]}</p>
                {chatId !== undefined && <button type="button" onClick={() => onOpenChat(chatId)}>Open chat</button>}
                {agent.grants.length === 0 && <p>No workspace access</p>}
                <ul>
                  {agent.grants.map((grant) => {
                    const target = { agentId: agent.id, workspaceId: grant.workspace.id, grantId: grant.id };
                    return (
                      <li key={grant.id} class="home-agent-grant">
                        <h4>{grant.workspace.name}</h4>
                        <p>{grantStatus[grant.status]}</p>
                        {grant.status === "disconnected" ? (
                          <button type="button" onClick={() => onReconnect(target)}>Reconnect to {grant.workspace.name}</button>
                        ) : (
                          <>
                            <Permissions entries={grant.permissions} />
                            <button type="button" onClick={() => onDisconnect(target)}>Disconnect from {grant.workspace.name}</button>
                          </>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

function Permissions({ entries }: { entries: readonly string[] }) {
  return <p>Permissions: {entries.length ? entries.join(", ") : "None"}</p>;
}

function CopySetup({ runtime, copyText, onCopy }: {
  runtime: AgentRuntime;
  copyText: string;
  onCopy: HomeAgentsProps["onCopy"];
}) {
  const [feedback, setFeedback] = useState("");
  async function copy() {
    try {
      await onCopy(copyText);
      setFeedback("Copied.");
    } catch {
      setFeedback("Copy failed. Select the text to copy it manually.");
    }
  }
  return (
    <>
      <p>{runtime === "other"
        ? "Add this URL to a client that supports MCP Streamable HTTP with OAuth."
        : `Run this command in a terminal to add Pony to ${runtimeNames[runtime]}.`}</p>
      <pre><code>{copyText}</code></pre>
      <button type="button" onClick={copy}>{copyLabels[runtime]}</button>
      <p role="status">{feedback}</p>
    </>
  );
}

function SetupProgress({ setup, actions }: {
  setup: Extract<AgentSetup, { view: "setup" }>;
  actions: HomeAgentsProps;
}) {
  const { progress, runtime, workspace } = setup;
  const runtimeLabel = runtime === "other" ? "the MCP client" : runtimeNames[runtime];
  if (progress.phase === "install") return <p role="status">Waiting for {runtimeNames[runtime]} to request approval.</p>;
  const { attempt } = progress;
  const target = { attemptId: attempt.id, agentId: attempt.agent.id, workspaceId: workspace.id };
  const status = {
    approval: "Review this request before approving access.",
    expired: "Approval link expired.",
    approved: `Approved. Waiting for ${runtimeLabel} to check in.`,
    "checked-in": "Connected. Waiting for the first reply.",
    replied: "First reply received.",
  }[progress.phase];
  return (
    <>
      <p>Agent: {attempt.agent.name}</p>
      <p>App: {attempt.appName}</p>
      <Permissions entries={attempt.permissions} />
      <p role="status">{status}</p>
      {progress.phase === "approval" && (
        <button type="button" class="primary" onClick={() => actions.onOpenApproval(target)}>Open approval</button>
      )}
      {progress.phase === "expired" && (
        <button type="button" class="primary" onClick={() => actions.onResume(target)}>Resume setup</button>
      )}
      {progress.phase === "replied" && (
        <>
          <blockquote>{progress.reply}</blockquote>
          <div class="home-agent-actions">
            <button type="button" class="primary" onClick={() => actions.onOpenChat(progress.chatId)}>Open chat</button>
            <button type="button" onClick={() => actions.onAddSecondRuntime(target)}>Connect a second runtime</button>
          </div>
        </>
      )}
    </>
  );
}

export function HomeAgents(props: HomeAgentsProps) {
  const { setup } = props;
  return (
    <section class="home-agents" aria-label="My Agents">
      {setup.view === "list" ? <AgentList {...props} /> : (
        <div class="home-agent-setup home-agent-card">
          <button type="button" onClick={props.onCloseSetup}>Back to My Agents</button>
          {setup.view === "picker" ? (
            <>
              <h3>{setup.anotherRuntime ? "Choose a second runtime" : "Choose a runtime"}</h3>
              <p>Workspace: {setup.workspace.name}</p>
              <div class="home-agent-actions">
                {(Object.keys(runtimeNames) as AgentRuntime[]).map((runtime) => (
                  <button type="button" key={runtime} onClick={() => props.onChooseRuntime(runtime, setup.workspace.id)}>
                    {runtimeNames[runtime]}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <>
              <h3>Connect {runtimeNames[setup.runtime]}</h3>
              <p>Workspace: {setup.workspace.name}</p>
              <CopySetup key={JSON.stringify([setup.workspace.id, setup.runtime, setup.copyText])}
                runtime={setup.runtime} copyText={setup.copyText} onCopy={props.onCopy} />
              <SetupProgress setup={setup} actions={props} />
            </>
          )}
        </div>
      )}
    </section>
  );
}
