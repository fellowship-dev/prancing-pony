import type { Ref } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";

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
  runtime: AgentRuntime;
  workspaceId: string;
  agent: { id: string; name: string };
  appName: string;
  permissions: readonly string[];
}

type AgentProgress =
  | { phase: "install" }
  | { phase: "approval" | "denied" | "expired" | "approved" | "checked-in"; attempt: AgentAttempt }
  | { phase: "replied"; attempt: AgentAttempt; chatId: string; reply: string };

export type AgentSetup =
  | { view: "list" }
  | { view: "picker"; workspace: AgentWorkspace; anotherRuntime?: true }
  | {
      view: "setup";
      workspace: AgentWorkspace;
      runtime: AgentRuntime;
      instructions: { text: string; validation: "preview" | "verified" };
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
  onOpenApproval(target: AttemptTarget): void | Promise<void>;
  onResume(target: AttemptTarget): void | Promise<void>;
  onOpenChat(chatId: string): void;
  onReconnect(target: GrantTarget): void | Promise<void>;
  onDisconnect(target: GrantTarget): void | Promise<void>;
  onAddSecondRuntime(target: AttemptTarget): void;
}

const grantStatus = {
  connected: "Connected",
  "waiting-for-check-in": "Waiting for check-in",
  disconnected: "Disconnected",
} as const;

function AsyncAction({ label, failure, run, primary, attemptId }: {
  label: string;
  failure: string;
  run(): void | Promise<void>;
  primary?: boolean;
  attemptId?: string;
}) {
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [failureKey, setFailureKey] = useState<string | undefined>(undefined);
  const actionKey = JSON.stringify([attemptId, label]);

  async function invoke() {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setFailureKey(undefined);
    try {
      await run();
    } catch {
      setFailureKey(actionKey);
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return (
    <>
      <button type="button" class={primary ? "primary" : undefined} aria-disabled={pending || undefined} onClick={invoke}>
        {label}
      </button>
      {pending && <p role="status">Working…</p>}
      {failureKey === actionKey && <p role="alert">{failure}</p>}
    </>
  );
}

function AgentList({ agents, onAddAgent, onOpenChat, onReconnect, onDisconnect, focusRef }: HomeAgentsProps & {
  focusRef: Ref<HTMLButtonElement>;
}) {
  return (
    <>
      <button type="button" class="primary" ref={focusRef} onClick={onAddAgent}>Add agent</button>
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
                    const disconnected = grant.status === "disconnected";
                    return (
                      <li key={JSON.stringify([grant.workspace.id, grant.id])} class="home-agent-grant">
                        <h4>{grant.workspace.name}</h4>
                        <p>{grantStatus[grant.status]}</p>
                        {!disconnected && <Permissions entries={grant.permissions} />}
                        <AsyncAction
                          label={disconnected ? `Reconnect to ${grant.workspace.name}` : `Disconnect from ${grant.workspace.name}`}
                          failure={disconnected ? "Couldn’t reconnect. Try again." : "Couldn’t disconnect. Try again."}
                          run={() => disconnected ? onReconnect(target) : onDisconnect(target)}
                        />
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

type SetupView = Extract<AgentSetup, { view: "setup" }>;

function CopySetup({ runtime, instructions, onCopy }: {
  runtime: AgentRuntime;
  instructions: SetupView["instructions"];
  onCopy: HomeAgentsProps["onCopy"];
}) {
  const [feedback, setFeedback] = useState("");
  async function copy() {
    try {
      await onCopy(instructions.text);
      setFeedback("Copied.");
    } catch {
      setFeedback("Copy failed. Select the text to copy it manually.");
    }
  }
  return (
    <>
      {instructions.validation === "preview" && <p>Preview only. Setup instructions haven’t been verified for this client.</p>}
      {runtime === "other" && <p>Requires a client that supports MCP Streamable HTTP with OAuth.</p>}
      {instructions.validation === "verified" && (
        <p>{runtime === "other" ? "Add this URL to your MCP client." : `Run this command in a terminal to add Pony to ${runtimeNames[runtime]}.`}</p>
      )}
      <pre><code>{instructions.text}</code></pre>
      <button type="button" onClick={copy}>{copyLabels[runtime]}</button>
      <p role="status">{feedback}</p>
    </>
  );
}

function SetupProgress({ setup, actions }: {
  setup: SetupView;
  actions: HomeAgentsProps;
}) {
  const { progress, runtime, workspace } = setup;
  const runtimeLabel = runtime === "other" ? "the MCP client" : runtimeNames[runtime];
  if (progress.phase === "install" || progress.attempt.runtime !== runtime || progress.attempt.workspaceId !== workspace.id) {
    return <p role="status">Waiting for {runtimeLabel} to request approval.</p>;
  }
  const { attempt } = progress;
  const target = { attemptId: attempt.id, agentId: attempt.agent.id, workspaceId: attempt.workspaceId };
  const status = {
    approval: "Review this request before approving access.",
    denied: "Approval denied. You can try again.",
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
      {(progress.phase === "approval" || progress.phase === "denied" || progress.phase === "expired") && (
        <AsyncAction
          attemptId={attempt.id}
          primary
          label={{ approval: "Open approval", denied: "Try again", expired: "Resume setup" }[progress.phase]}
          failure={progress.phase === "approval" ? "Couldn’t open approval. Try again." : "Couldn’t restart setup. Try again."}
          run={() => progress.phase === "approval" ? actions.onOpenApproval(target) : actions.onResume(target)}
        />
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
  const addButton = useRef<HTMLButtonElement>(null);
  const setupHeading = useRef<HTMLHeadingElement>(null);
  const workspaceId = setup.view === "list" ? undefined : setup.workspace.id;
  const runtime = setup.view === "setup" ? setup.runtime : undefined;
  useLayoutEffect(() => {
    (setup.view === "list" ? addButton.current : setupHeading.current)?.focus();
  }, [setup.view, workspaceId, runtime]);
  return (
    <section class="home-agents" aria-label="My Agents">
      <div class="home-agent-inventory" hidden={setup.view !== "list"}>
        <AgentList {...props} focusRef={addButton} />
      </div>
      {setup.view !== "list" && (
        <div class="home-agent-setup home-agent-card">
          <button type="button" onClick={props.onCloseSetup}>Back to My Agents</button>
          {setup.view === "picker" ? (
            <>
              <h3 ref={setupHeading} tabIndex={-1}>{setup.anotherRuntime ? "Choose a second runtime" : "Choose a runtime"}</h3>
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
              <h3 ref={setupHeading} tabIndex={-1}>Connect {runtimeNames[setup.runtime]}</h3>
              <p>Workspace: {setup.workspace.name}</p>
              <CopySetup key={JSON.stringify([setup.workspace.id, setup.runtime, setup.instructions.text, setup.instructions.validation])}
                runtime={setup.runtime} instructions={setup.instructions} onCopy={props.onCopy} />
              <SetupProgress key={JSON.stringify([setup.workspace.id, setup.runtime])} setup={setup} actions={props} />
            </>
          )}
        </div>
      )}
    </section>
  );
}
