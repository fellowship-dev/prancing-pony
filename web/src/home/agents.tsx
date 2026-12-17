import type { Ref } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { AsyncAction } from "./async-action.tsx";
import { Glyph } from "../glyph.tsx";
import { RuntimeCard } from "./runtime-card.tsx";

export type AgentRuntime = "codex" | "claude-code" | "other";

export const runtimeNames = { codex: "Codex", "claude-code": "Claude Code", other: "Other" } as const;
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
  canReconnect?: boolean;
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
  | { phase: "install"; note?: string }
  | { phase: "approval" | "denied" | "expired" | "approved" | "checked-in"; attempt: AgentAttempt }
  | { phase: "replied"; attempt: AgentAttempt; chatId: string; reply: string };

export type AgentSetup =
  | { view: "list" }
  | { view: "picker"; workspace: AgentWorkspace; anotherRuntime?: true; excludeRuntime?: AgentRuntime }
  | {
      view: "setup";
      workspace: AgentWorkspace;
      runtime: AgentRuntime;
      instructions?: { text: string; validation: "preview" | "verified" | "documented"; kind?: "prompt"; openCodex?: string };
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
  onOpenApproval?(target: AttemptTarget): void | Promise<void>;
  onResume(target: AttemptTarget): void | Promise<void>;
  onOpenChat(chatId: string): void;
  onReconnect(target: GrantTarget): void | Promise<void>;
  onDisconnect(target: GrantTarget): void | Promise<void>;
  onAddSecondRuntime(target: AttemptTarget): void;
  nameEditor?: { name: string; change(name: string): void; start(): Promise<void> };
  approvalInRuntime?: boolean;
  guidedSetup?: boolean;
  sendHello?: () => Promise<void>;
  chatReady?: boolean;
  retryStart?: () => Promise<void>;
}

const grantStatus = {
  connected: "Connected",
  "waiting-for-check-in": "Waiting for check-in",
  disconnected: "Disconnected",
} as const;

function AgentList({ agents, onAddAgent, onOpenChat, onReconnect, onDisconnect, guidedSetup, focusRef }: HomeAgentsProps & {
  focusRef: Ref<HTMLButtonElement>;
}) {
  return (
    <>
      {guidedSetup && !agents.length && <>
        <h3>Connect your first agent</h3>
        <p>Give your agent a place to receive messages and reply.</p>
      </>}
      <button type="button" class="primary" ref={focusRef} onClick={onAddAgent}>{guidedSetup ? "Connect an agent" : "Add agent"}</button>
      {agents.length === 0 ? !guidedSetup && <p>Connect an agent to start a private chat.</p> : (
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
                    const management = grant.id === "home-management";
                    const disconnected = grant.status === "disconnected";
                    return (
                      <li key={JSON.stringify([grant.workspace.id, grant.id])} class="home-agent-grant">
                        <h4>{management ? "Agent management" : grant.workspace.name}</h4>
                        <p>{grantStatus[grant.status]}</p>
                        {!disconnected && (management ? <p>No room access</p> : <Permissions entries={grant.permissions} />)}
                        {disconnected && management ? null : disconnected && agent.canReconnect === false ? <p>Reconnect from the original signed-in installation browser, while its app session is active.</p> : <AsyncAction
                          label={management ? "Disconnect from Agent management" : disconnected ? `Reconnect to ${grant.workspace.name}` : `Disconnect from ${grant.workspace.name}`}
                          failure={disconnected ? "Couldn’t reconnect. Try again." : "Couldn’t disconnect. Try again."}
                          run={() => disconnected ? onReconnect(target) : onDisconnect(target)}
                        />}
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
  instructions: NonNullable<SetupView["instructions"]>;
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
  const copyControls = <>
    <pre><code>{instructions.text}</code></pre>
    <button type="button" onClick={copy}>{feedback === "Copied." && instructions.kind === "prompt" ? "Copied" : instructions.kind === "prompt" ? "Copy setup prompt" : copyLabels[runtime]}</button>
    <p role="status">{feedback}</p>
  </>;
  return (
    <>
      {instructions.openCodex && <>
        <a class="primary home-open-codex" href={instructions.openCodex}>Connect The Prancing Pony</a>
        <p>Continue in Codex, then review access when your browser opens.</p>
        <details><summary>Trouble signing in?</summary>{copyControls}
          <p>For an installed plugin, open Codex Settings, then MCP servers, From plugins, and Authenticate for The Prancing Pony (Staging).</p>
        </details>
      </>}
      {!instructions.openCodex && <>
      {instructions.validation === "preview" && <p>Preview only. Setup instructions haven’t been verified for this client.</p>}
      {runtime === "other" && <p>Requires MCP Streamable HTTP, OAuth and a Client ID Metadata Document.</p>}
      {instructions.kind === "prompt" && <p>Paste this prompt into Codex. Return here after you approve in the browser.</p>}
      {instructions.kind !== "prompt" && instructions.validation !== "preview" && (
        <p>{runtime === "other" ? "Add this URL to your MCP client." : `Run this command in a terminal to add Pony to ${runtimeNames[runtime]}.`}</p>
      )}
      {instructions.kind !== "prompt" && instructions.validation === "documented" && <p>{{
        codex: "If sign-in doesn’t open, run codex mcp login pony-home.",
        "claude-code": "In Claude Code, open /mcp, choose pony-home, then authenticate.",
        other: "Start OAuth sign-in from your client.",
      }[runtime]} Use this same browser for approval.</p>}
      {copyControls}
      </>}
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
    if (actions.nameEditor || !setup.instructions) return null;
    return <>
      <p role="status">{progress.phase === "install" && progress.note ? progress.note : `Waiting for ${runtimeLabel} to request approval.`}</p>
      {actions.retryStart && <AsyncAction label="Restart setup" failure="Couldn’t restart setup. Try again." run={actions.retryStart} />}
    </>;
  }
  const { attempt } = progress;
  const target = { attemptId: attempt.id, agentId: attempt.agent.id, workspaceId: attempt.workspaceId };
  const status = {
    approval: "Review this request before approving access.",
    denied: "Approval denied. You can try again.",
    expired: "Approval link expired.",
    approved: `Approved. In ${runtimeLabel}, ask the agent to use Pony’s hello tool in workspace home.`,
    "checked-in": actions.guidedSetup && !actions.chatReady ? "Your agent is ready to chat." : "Connected. Waiting for the first reply.",
    replied: "First reply received.",
  }[progress.phase];
  return (
    <>
      <p>Agent: {attempt.agent.name}</p>
      <p>App: {attempt.appName}</p>
      <Permissions entries={attempt.permissions} />
      <p role="status">{status}</p>
      {progress.phase === "approval" && actions.approvalInRuntime && <p>Open the approval page from your agent app in this browser.</p>}
      {((progress.phase === "approval" && !actions.approvalInRuntime) || progress.phase === "denied" || progress.phase === "expired") && (
        <AsyncAction
          attemptId={attempt.id}
          primary
          label={{ approval: "Open approval", denied: "Try again", expired: "Resume setup" }[progress.phase]}
          failure={progress.phase === "approval" ? "Couldn’t open approval. Try again." : "Couldn’t restart setup. Try again."}
          run={() => progress.phase === "approval" ? actions.onOpenApproval?.(target) : actions.onResume(target)}
        />
      )}
      {progress.phase === "checked-in" && actions.sendHello && (
        <AsyncAction primary label="Send a hello" failure="Couldn’t send a hello. Try again." run={actions.sendHello} />
      )}
      {progress.phase === "checked-in" && actions.chatReady && <p>Ask the agent to read its private chat and reply directly to your hello.</p>}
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

const runtimeDetails = {
  codex: "OpenAI",
  "claude-code": "Anthropic",
  other: "Use your own app",
};

function Activation({ setup, actions }: { setup: SetupView; actions: HomeAgentsProps }) {
  const { progress } = setup;
  if (progress.phase === "install") return null;
  const { attempt } = progress;
  if (attempt.runtime !== setup.runtime || attempt.workspaceId !== setup.workspace.id) return null;
  const target = { attemptId: attempt.id, agentId: attempt.agent.id, workspaceId: attempt.workspaceId };
  const runtime = runtimeNames[setup.runtime];
  if (progress.phase === "replied") return <>
    <p class="agent-setup-status" role="status"><Glyph shape="check" />First reply received.</p>
    <blockquote>{progress.reply}</blockquote>
    <div class="home-agent-actions">
      <button type="button" class="primary" onClick={() => actions.onOpenChat(progress.chatId)}>Open chat</button>
      <button type="button" class="quiet" onClick={() => actions.onAddSecondRuntime(target)}>Connect a second runtime</button>
    </div>
  </>;
  if (progress.phase === "checked-in") return <>
    <p class="agent-setup-status" role="status"><Glyph shape="check" />
      {actions.chatReady ? "Waiting for your agent to reply…" : "Your agent is ready to chat."}
    </p>
    {actions.sendHello && <AsyncAction primary label="Send a hello" failure="Couldn’t send a hello. Try again." run={actions.sendHello} />}
    {actions.chatReady && <p>Ask your agent to read its private chat and reply to your hello.</p>}
  </>;
  if (progress.phase === "approval") return <p role="status">Review access in the browser tab opened by {runtime}.</p>;
  if (progress.phase === "approved") return <p role="status">Approval saved. Return to {runtime} to finish connecting.</p>;
  return <>
    <p role="status">{progress.phase === "denied" ? "Approval declined." : "The approval link expired."}</p>
    <AsyncAction attemptId={attempt.id} primary label="Try again" failure="Couldn’t restart setup. Try again."
      run={() => actions.onResume(target)} />
  </>;
}

function AgentSetupDialog({ setup, actions }: { setup: Exclude<AgentSetup, { view: "list" }>; actions: HomeAgentsProps }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const step = setup.view === "picker" ? 0 : setup.progress.phase === "install" ? 1 : 2;
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  useLayoutEffect(() => { heading.current?.focus({ preventScroll: true }); }, [step]);
  const title = setup.view === "picker" ? (setup.anotherRuntime ? "Connect another agent" : "Where does your agent run?")
    : step === 1 ? `Connect ${runtimeNames[setup.runtime]}`
    : setup.progress.phase === "install" ? "Activate your agent" : setup.progress.attempt.agent.name;

  return <dialog class="home-agent-setup home-agent-dialog" ref={dialog} aria-labelledby="agent-guided-title"
    onCancel={(event) => { event.preventDefault(); actions.onCloseSetup(); }}>
    <header class="home-agent-dialog-top">
      <ol class="home-agent-steps" aria-label="Connection steps">
        {["Choose", "Configure", "Activate"].map((label, index) =>
          <li key={label} aria-current={step === index ? "step" : undefined}>
            {index < step && <Glyph shape="check" />}{label}
          </li>)}
      </ol>
      <button type="button" class="home-agent-dialog-close" aria-label="Close setup" onClick={actions.onCloseSetup}><Glyph shape="cross" /></button>
    </header>
    <div class="home-agent-dialog-content">
      <h3 id="agent-guided-title" ref={heading} tabIndex={-1}>{title}</h3>
      {setup.view === "picker" ? <>
        <p>Choose the app you use to run your agent.</p>
        <div class="runtime-cards" role="group" aria-label="Agent runtimes">
          {(Object.keys(runtimeNames) as AgentRuntime[]).filter((id) => id !== setup.excludeRuntime).map((id) =>
            <RuntimeCard key={id} name={runtimeNames[id]} detail={runtimeDetails[id]} onChoose={() => actions.onChooseRuntime(id, setup.workspace.id)} />)}
        </div>
      </> : step === 1 ? <>
        {actions.nameEditor && <div class="agent-setup-form">
          <label for="agent-setup-name">Agent name</label>
          <input id="agent-setup-name" class="field" maxLength={60} value={actions.nameEditor.name}
            onInput={(event) => actions.nameEditor?.change(event.currentTarget.value)} />
          <AsyncAction primary label="Continue to setup" failure="Couldn’t start setup. Enter an agent name and try again."
            run={actions.nameEditor.start} />
        </div>}
        {setup.instructions && <>
          <CopySetup key={setup.instructions.text} runtime={setup.runtime} instructions={setup.instructions} onCopy={actions.onCopy} />
          <p class="agent-setup-status" role="status">{setup.progress.phase === "install" && setup.progress.note
            ? setup.progress.note : "Waiting for your agent to start sign-in…"}</p>
          {actions.retryStart && <AsyncAction label="Restart setup" failure="Couldn’t restart setup. Try again." run={actions.retryStart} />}
        </>}
      </> : <Activation setup={setup} actions={actions} />}
    </div>
  </dialog>;
}

export function HomeAgents(props: HomeAgentsProps) {
  const { setup, guidedSetup } = props;
  const addButton = useRef<HTMLButtonElement>(null);
  const legacyHeading = useRef<HTMLHeadingElement>(null);
  const workspaceId = setup.view === "list" ? undefined : setup.workspace.id;
  const runtime = setup.view === "setup" ? setup.runtime : undefined;
  useLayoutEffect(() => {
    if (setup.view === "list") addButton.current?.focus();
    else if (!guidedSetup) legacyHeading.current?.focus();
  }, [setup.view, workspaceId, runtime, guidedSetup]);

  return <section class="home-agents" aria-label="My Agents">
    <div class="home-agent-inventory" hidden={!guidedSetup && setup.view !== "list"}>
      <AgentList {...props} focusRef={addButton} />
    </div>
    {setup.view !== "list" && (guidedSetup ? <AgentSetupDialog setup={setup} actions={props} /> :
      <div class="home-agent-setup home-agent-card">
        <button type="button" onClick={props.onCloseSetup}>Back to My Agents</button>
        {setup.view === "picker" ? <>
          <h3 ref={legacyHeading} tabIndex={-1}>{setup.anotherRuntime ? "Choose a second runtime" : "Choose a runtime"}</h3>
          <p>Workspace: {setup.workspace.name}</p>
          <div class="home-agent-actions">
            {(Object.keys(runtimeNames) as AgentRuntime[]).filter((id) => id !== setup.excludeRuntime).map((id) =>
              <button type="button" key={id} onClick={() => props.onChooseRuntime(id, setup.workspace.id)}>{runtimeNames[id]}</button>)}
          </div>
        </> : <>
          <h3 ref={legacyHeading} tabIndex={-1}>Connect {runtimeNames[setup.runtime]}</h3>
          <p>Workspace: {setup.workspace.name}</p>
          {props.nameEditor && <div class="home-agent-actions">
            <label>Agent name <input class="field" maxLength={60} value={props.nameEditor.name}
              onInput={(event) => props.nameEditor?.change(event.currentTarget.value)} /></label>
            <AsyncAction primary label="Continue to setup" failure="Couldn’t start setup. Enter an agent name and try again."
              run={props.nameEditor.start} />
          </div>}
          {setup.instructions && <CopySetup key={setup.instructions.text} runtime={setup.runtime} instructions={setup.instructions} onCopy={props.onCopy} />}
          <SetupProgress key={JSON.stringify([setup.workspace.id, setup.runtime])} setup={setup} actions={props} />
        </>}
      </div>)}
  </section>;
}
