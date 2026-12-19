import type { Ref } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { Glyph } from "../glyph.tsx";
import { AsyncAction } from "./async-action.tsx";
import { AgentSetupDialog, Permissions } from "./agent-setup-dialog.tsx";
import { runtimeNames, type AgentRuntime } from "./runtime-card.tsx";
import { broughtBack, type AgentDestination } from "./home.tsx";
export { runtimeNames, type AgentRuntime } from "./runtime-card.tsx";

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
  reconnectFromOriginalBrowser?: boolean;
  connectionAction?: "sign-in" | "enable-chats" | "separate-chat";
  managementStatus?: string;
  canDisconnect?: boolean;
  grants: readonly AgentGrant[];
  workspaces?: readonly WorkspaceApproval[];
}

export type WorkspaceApproval = {
  id: string;
  origin: string;
  name: string;
} & ({ status: "confirmed"; rooms: readonly string[] } | { status: "unverified"; rooms: null });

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
  | { phase: "approval" | "denied" | "expired" | "approved" | "checked-in" | "managed"; attempt: AgentAttempt }
  | { phase: "replied"; attempt: AgentAttempt; chatId: string; reply: string };

export type AgentSetup =
  | { view: "list" }
  | { view: "picker"; workspace: AgentWorkspace; anotherRuntime?: true; excludeRuntime?: AgentRuntime }
  | {
      view: "setup";
      workspace: AgentWorkspace;
      runtime: AgentRuntime;
      existingAgent?: { id: string; name: string };
      expiresIn?: string;
      instructions?: { text: string; validation: "preview" | "verified" | "documented"; kind?: "prompt"; openCodex?: string; endpoint?: string; server?: string; plugin?: boolean; origin?: string };
      progress: AgentProgress;
    };

export function disconnectedAgentHelp(agent: OwnedAgent): string {
  if (agent.connectionAction === "enable-chats" || agent.connectionAction === "separate-chat")
    return `${agent.name} doesn’t have access to Personal chats. Open My Agents to review chat access.`;
  if (agent.canReconnect) return `Reconnect ${agent.name} from My Agents to chat again.`;
  if (agent.reconnectFromOriginalBrowser) return `Open My Agents in the browser where you approved ${runtimeNames[agent.runtime]}, then choose Reconnect to Personal chats.`;
  return `The ${runtimeNames[agent.runtime]} sign-in for ${agent.name} has ended. Choose Sign in again in My Agents to reconnect it.`;
}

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
  onStartChatAccess?(agent: OwnedAgent): void | Promise<void>;
  cardRecovery?: { agentId: string; expired: boolean; run(): void | Promise<void> };
  onDisconnect(target: GrantTarget): void | Promise<void>;
  onAddSecondRuntime(target: AttemptTarget): void;
  nameEditor?: { name: string; hint?: string; change(name: string): void; start(): Promise<void> };
  approvalInRuntime?: boolean;
  guidedSetup?: boolean;
  managementOnly?: boolean;
  availableRuntimes?: readonly AgentRuntime[];
  retryInventory?: () => void;
  loadingInventory?: boolean;
  inventoryKnown?: boolean;
  sendHello?: () => Promise<void>;
  chatReady?: boolean;
  retryStart?: () => Promise<void>;
  bringTo?: AgentDestination | null;
  bringStep?(agent: { id: string; name: string }): BringStep | null;
  recheckWorkspaces?: () => void;
}

export interface BringStep {
  href: string;
  supported: boolean;
  known: boolean;
  match: WorkspaceApproval | null;
  unverified: boolean;
  joined: boolean;
  inRoom: boolean;
  sameName: boolean;
}

const grantStatus = {
  connected: "Connected",
  "waiting-for-check-in": "Waiting for check-in",
  disconnected: "Disconnected",
} as const;

function BringAgent({ agent, bringTo, step }: { agent: OwnedAgent; bringTo: AgentDestination; step: BringStep | null }) {
  if (!step) return null;
  if (!step.supported) return <p>Workspace access is not available yet.</p>;
  if (step.unverified || (step.joined && step.inRoom)) return null;
  if (step.joined) return <a class="pony-link" href={step.href} target="_blank" rel="noopener">Review {bringTo.workspace} access</a>;
  return <>
    {step.known && <p>Not in {step.sameName ? `this ${bringTo.workspace}, ${new URL(bringTo.back).host},` : bringTo.workspace} yet.</p>}
    <a class="pony-button" data-kind="primary" href={step.href} target="_blank" rel="noopener">Let {agent.name} into {bringTo.workspace}</a>
  </>;
}

export function verifiedWorkspace(workspace: WorkspaceApproval): workspace is WorkspaceApproval & { status: "confirmed" } {
  return workspace.status === "confirmed" && Array.isArray(workspace.rooms);
}

function WorkspaceAccess({ agent, bringTo, step, recheck }: { agent: OwnedAgent; bringTo: AgentDestination | null | undefined; step: BringStep | null; recheck: (() => void) | undefined }) {
  if (!agent.workspaces && !bringTo) return null;
  return (
    <div class="home-agent-grant">
      <h4>Workspace access</h4>
      {agent.workspaces && (agent.workspaces.length ? <ul>
        {agent.workspaces.map((workspace) => <li key={workspace.id + workspace.origin}>
          {!verifiedWorkspace(workspace)
            ? <p role="status">Couldn’t verify access to {workspace.name}, {new URL(workspace.origin).host}.</p>
            : <p><Glyph shape="check" />{workspace.name}, {new URL(workspace.origin).host}: approved</p>}
          {bringTo && step?.joined && workspace === step.match && <p>{step.inRoom ? `Can reach #${bringTo.room}` : `#${bringTo.room} is not among its rooms yet`}</p>}
        </li>)}
      </ul> : <p>No workspace has approved {agent.name}.</p>)}
      {recheck && agent.workspaces?.some((workspace) => !verifiedWorkspace(workspace)) &&
        <button type="button" class="pony-button" data-kind="ghost" onClick={recheck}>Check again</button>}
      {bringTo && <BringAgent agent={agent} bringTo={bringTo} step={step} />}
    </div>
  );
}

function AgentList({ agents, bringTo, bringStep, recheckWorkspaces, onAddAgent, onOpenChat, onReconnect, onStartChatAccess, onDisconnect, guidedSetup, managementOnly, retryInventory, loadingInventory, inventoryKnown = !loadingInventory, cardRecovery, focusRef, recoveryRef }: HomeAgentsProps & {
  focusRef: Ref<HTMLButtonElement>;
  recoveryRef: Ref<HTMLButtonElement>;
}) {
  return (
    <>
      {guidedSetup && <header class="home-agent-heading">
        <h1>{bringTo ? `Bring an agent to ${bringTo.workspace}` : !inventoryKnown ? "My Agents" : agents.length ? "Your agents" : "Connect your first agent"}</h1>
        {inventoryKnown && (bringTo ? <p>{agents.length ? `Choose an agent to let into ${bringTo.workspace}, or connect another.` : `Connect Codex, then let your agent into ${bringTo.workspace}: two approvals.`} Then go back to #{bringTo.room} and mention it.</p>
          : !agents.length && <p>{managementOnly ? "Connect Codex so it can manage an agent on your account." : "Give your agent a place to receive messages and reply."}</p>)}
      </header>}
      <button type="button" class="pony-button" data-kind="primary" ref={focusRef} disabled={loadingInventory} onClick={onAddAgent}>{guidedSetup ? "Connect an agent" : "Add agent"}</button>
      {loadingInventory && !retryInventory && <p role="status">Loading agent connections…</p>}
      {retryInventory && <p role="alert">Agent connections couldn’t load. <button type="button" class="pony-button" onClick={retryInventory}>Try again</button></p>}
      {agents.length === 0 ? !guidedSetup && <p>Connect an agent to start a private chat.</p> : (
        <ul class="home-agent-list">
          {agents.map((agent) => {
            const chatId = agent.chatId;
            const recovery = cardRecovery?.agentId === agent.id ? cardRecovery : undefined;
            return (
              <li key={agent.id} class="home-agent-card">
                <h3>{agent.name}</h3>
                <p>{runtimeNames[agent.runtime]}</p>
                {chatId !== undefined && <button type="button" onClick={() => onOpenChat(chatId)}>Open chat</button>}
                {agent.grants.length === 0 && !agent.workspaces && <p>No workspace access</p>}
                <WorkspaceAccess agent={agent} bringTo={bringTo} step={bringStep?.(agent) ?? null} recheck={recheckWorkspaces} />
                <ul>
                  {agent.grants.map((grant) => {
                    const target = { agentId: agent.id, workspaceId: grant.workspace.id, grantId: grant.id };
                    const management = grant.id === "home-management";
                    const disconnected = grant.status === "disconnected";
                    return (
                      <li key={JSON.stringify([grant.workspace.id, grant.id])} class="home-agent-grant">
                        <h4>{management ? "Agent management" : grant.workspace.name}</h4>
                        <p>{management ? agent.managementStatus ?? grantStatus[grant.status] : grantStatus[grant.status]}</p>
                        {!disconnected && (management ? <p>Codex can manage {agent.name} on your Pony account. This alone lets it into no workspace or room.</p> : <Permissions entries={grant.permissions} />)}
                        {management && (disconnected || agent.canDisconnect === false) ? null : disconnected && agent.canReconnect === false ? <p>{disconnectedAgentHelp(agent)}</p> : <AsyncAction
                          label={management ? "Disconnect from Agent management" : disconnected ? `Reconnect to ${grant.workspace.name}` : `Disconnect from ${grant.workspace.name}`}
                          failure={disconnected ? "Couldn’t reconnect. Try again." : "Couldn’t disconnect. Try again."}
                          run={() => disconnected ? onReconnect(target) : onDisconnect(target)}
                        />}
                      </li>
                    );
                  })}
                </ul>
                {recovery ? <>
                  <div role="status">{recovery.expired && "This setup has expired."}</div>
                  <AsyncAction buttonRef={recoveryRef} label={recovery.expired ? "Start a new setup" : "Resume setup"}
                    failure="Couldn’t start a new setup. Reopen My Agents to continue." run={recovery.run} />
                </> : onStartChatAccess && agent.connectionAction && <AsyncAction
                  label={agent.connectionAction === "sign-in" ? "Sign in again"
                    : agent.connectionAction === "enable-chats" ? "Set up Personal chats" : "Connect separately for Personal chats"}
                  failure="Personal chats setup is unavailable right now. Try again later."
                  run={() => onStartChatAccess(agent)}
                />}
              </li>
            );
          })}
        </ul>
      )}
      {bringTo && <p><a class="pony-link" href={agents.some((agent) => { const step = bringStep?.(agent); return step?.joined && step.inRoom; }) ? broughtBack(bringTo) : bringTo.back}>Back to #{bringTo.room}</a></p>}
    </>
  );
}

export function HomeAgents(props: HomeAgentsProps) {
  const { setup } = props;
  const addButton = useRef<HTMLButtonElement>(null);
  const recoveryButton = useRef<HTMLButtonElement>(null);
  const previousRecovery = useRef<string | undefined>(undefined);
  const recoveryId = setup.view === "setup" ? setup.existingAgent?.id : undefined;
  useLayoutEffect(() => {
    if (setup.view === "list") {
      const resume = previousRecovery.current === props.cardRecovery?.agentId ? recoveryButton.current : null;
      (resume ?? addButton.current)?.focus();
    }
    previousRecovery.current = recoveryId;
  }, [setup.view, recoveryId]);

  return <section class="home-agents" aria-label="My Agents">
    <div class="home-agent-inventory">
      <AgentList {...props} focusRef={addButton} recoveryRef={recoveryButton} />
    </div>
    {setup.view !== "list" && <AgentSetupDialog setup={setup} actions={props} />}
  </section>;
}
