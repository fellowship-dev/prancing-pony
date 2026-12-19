import { useEffect, useRef, useState } from "preact/hooks";
import { HomeAgents, type AgentRuntime, type AgentSetup, type HomeAgentsProps, type OwnedAgent } from "./agents.tsx";
import { homeRequest, startExistingHomeAgent } from "./api.ts";
import { connectorEndpoint } from "./codex-setup.ts";
import { chatSetupInstructions, installInstructions, remainingSetupMessage, useRecoveryRemaining, waitingForSignIn, type ChatSetup as Setup } from "./chat-agent-setup.ts";

const workspace = { id: "home", name: "Personal chats" };
const permissions = ["Read and reply in private conversations you join"];
const names = { codex: "Codex", "claude-code": "Claude Code", other: "" };
const minute = 60_000;
const hello = "Hello! Please reply directly to this message.";
const helloKey = "pony-home-first-hello";
type Target = Parameters<HomeAgentsProps["onDisconnect"]>[0];
type Agent = OwnedAgent & { firstReplyAt: number | null };
type Room = { name: string; visibility: string; dm?: { names: string[] } };
type Line = { seq: number; nick: string; body: string; re?: number; re_nick?: string; hidden?: unknown; deleted?: unknown };
type Reconnect = { attempt: string; appName: string; permissions: string[] };
type Exchange = { chatId: string; prompt?: Line; reply?: Line };

function directRoom(rooms: Room[], agentId: string) {
  return rooms.find(({ dm, visibility }) => visibility === "private" && dm?.names.length === 2 && dm.names.includes(agentId));
}

async function firstExchange(agent: Agent, chatId: string, signal: AbortSignal): Promise<Exchange> {
  const { messages } = await homeRequest<{ messages: Line[] }>("conversations/search", signal, { room: chatId, q: hello });
  const prompt = messages.find(({ nick, body, hidden, deleted }) => nick !== agent.id && body === hello && !hidden && !deleted);
  if (!prompt) return { chatId };
  if (!agent.firstReplyAt) return { chatId, prompt };
  const thread = await homeRequest<{ messages: Line[] }>("conversations/read", signal, { room: chatId, re: prompt.seq, peek: true });
  const reply = thread.messages.find(({ nick, body, re, re_nick, hidden, deleted }) =>
    nick === agent.id && re === prompt.seq && re_nick === prompt.nick && body && !hidden && !deleted);
  return { chatId, prompt, ...(reply ? { reply } : {}) };
}

export function AgentConnections({ entry, invitedWorkspace, onChat, knownAgents, onInventory, workspaceReview = false }: {
  entry: "list" | "picker" | "resume";
  workspaceReview?: boolean;
  knownAgents?: readonly OwnedAgent[] | null;
  onInventory?: (agents: OwnedAgent[]) => void;
  invitedWorkspace: { workspace: string; name: string; href: string; room?: string } | null;
  onChat(id: string): void;
}) {
  const [view, setView] = useState<"list" | "picker" | "name" | "resume">(entry);
  const [runtime, setRuntime] = useState<AgentRuntime>("codex");
  const [excludeRuntime, setExcludeRuntime] = useState<AgentRuntime>();
  const [name, setName] = useState("");
  const [separate, setSeparate] = useState(false);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [agents, setAgents] = useState<Agent[] | null>(null);
  const [history, setHistory] = useState<Exchange | null>(null);
  const [reconnect, setReconnect] = useState<(Reconnect & { target: Target; name: string }) | null>(null);
  const [error, setError] = useState(false);
  const [reconnectError, setReconnectError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [resumedRecovery, setResumedRecovery] = useState(false);
  const [cycle, setCycle] = useState(0);
  const active = useRef<AbortController | null>(null);
  const expected = useRef<string | undefined>(undefined);
  const reconnecting = useRef(false);
  const starting = useRef(false);

  useEffect(() => {
    const run = new AbortController();
    active.current = run;
    return () => { active.current?.abort(); active.current = null; };
  }, []);

  useEffect(() => {
    const run = new AbortController();
    let next: ReturnType<typeof setTimeout>;
    let reading = false;
    const stopAt = Date.now() + 10 * minute;
    async function refresh() {
      if (reading || run.signal.aborted || document.hidden) return;
      reading = true;
      let waiting = view === "resume";
      try {
        const [{ setup: current }, { agents: inventory }, { rooms }] = await Promise.all([
          homeRequest<{ setup: Setup | null }>("agents/setup", run.signal),
          homeRequest<{ agents: Agent[] }>("agents", run.signal),
          homeRequest<{ rooms: Room[] }>("conversations/list_rooms", run.signal, {}),
        ]);
        if (run.signal.aborted || starting.current) return;
        const scoped = expected.current && current?.id !== expected.current ? null : current;
        if (scoped) connectorEndpoint(scoped.endpoint, location.origin);
        if (view === "resume" && scoped?.restoreAgentId && scoped.phase !== "expired") expected.current = scoped.id;
        const owned = inventory.map((agent) => {
          const room = directRoom(rooms, agent.id);
          return room ? { ...agent, chatId: room.name } : agent;
        });
        setSetup(scoped);
        setAgents(owned);
        onInventory?.(owned);
        const agent = view === "resume" && scoped?.agentId ? owned.find(({ id }) => id === scoped.agentId) : undefined;
        const chatId = agent?.chatId && agent.grants.some(({ id, status }) => id === workspace.id && status === "connected") ? agent.chatId : undefined;
        const history = agent && chatId ? await firstExchange(agent, chatId, run.signal) : null;
        waiting = view === "resume" && !!scoped && scoped.phase !== "denied" && scoped.phase !== "expired" && !history?.reply;
        if (!run.signal.aborted) {
          setHistory(history);
          setError(false);
        }
      } catch {
        if (!run.signal.aborted) setError(true);
      } finally {
        reading = false;
        if (!run.signal.aborted) {
          setLoading(false);
          if (waiting && !document.hidden && Date.now() < stopAt) next = setTimeout(refresh, 2000);
        }
      }
    }
    if (view !== "list" && view !== "resume") return () => run.abort();
    const onReturn = () => { clearTimeout(next); void refresh(); };
    document.addEventListener("visibilitychange", onReturn);
    void refresh();
    return () => { run.abort(); clearTimeout(next); document.removeEventListener("visibilitychange", onReturn); };
  }, [view, cycle, onInventory]);

  const recoveryRemaining = useRecoveryRemaining(setup?.restoreAgentId ? setup.expiresAt : undefined);

  const signal = () => {
    if (!active.current || active.current.signal.aborted) throw new Error("Setup closed");
    return active.current.signal;
  };
  const refresh = () => setCycle((previous) => previous + 1);

  function leaveSetup() {
    active.current?.abort();
    active.current = new AbortController();
    expected.current = undefined;
    setHistory(null);
  }

  function picker(exclude?: AgentRuntime) {
    leaveSetup();
    setSeparate(false);
    setExcludeRuntime(exclude);
    setView("picker");
  }

  async function start(chosen: AgentRuntime, agentName: string, restoreAgentId?: string, separateInstall = separate, replaceSetup?: string) {
    if (starting.current) return;
    if (!agentName.trim()) throw new Error("Enter an agent name");
    const request = signal();
    starting.current = true;
    try {
      const result = restoreAgentId ? await startExistingHomeAgent<Setup>(restoreAgentId, request, replaceSetup)
        : { ...await homeRequest<Pick<Setup, "id" | "endpoint" | "expiresAt">>("agents/start", request, { runtime: chosen, name: agentName }),
          phase: "install" as const, runtime: chosen, name: agentName.trim(), appName: "" };
      if (request.aborted) return;
      installInstructions(chosen, result.endpoint);
      expected.current = result.id;
      if (separateInstall || window.history.state?.separateAgentSetup === result.id) {
        window.history.replaceState({ ...window.history.state, separateAgentSetup: separateInstall ? result.id : null }, "");
      }
      setSetup(result);
      setResumedRecovery(false);
      setHistory(null);
      setView("resume");
      refresh();
    } finally {
      starting.current = false;
    }
  }

  async function startChatAccess(agent: OwnedAgent) {
    if (agent.connectionAction === "separate-chat") {
      setRuntime(agent.runtime);
      setName(agent.name);
      setSeparate(true);
      setView("name");
    } else {
      await start(agent.runtime, agent.name, agent.id);
    }
  }

  function validateGrant({ workspaceId, grantId }: Target) {
    if (workspaceId !== workspace.id || grantId !== workspace.id) throw new Error("This grant is outside personal chats");
  }

  async function prepare(target: Target) {
    validateGrant(target);
    const agent = (agents ?? knownAgents)?.find(({ id }) => id === target.agentId);
    if (!agent?.canReconnect) throw new Error("This app session is unavailable");
    const request = signal();
    const prepared = await homeRequest<Reconnect>("agents/prepare", request, { id: agent.id });
    if (request.aborted) return;
    setReconnect({ ...prepared, target, name: agent.name });
    setReconnectError(false);
  }

  async function approveReconnect() {
    if (!reconnect || reconnecting.current) return;
    reconnecting.current = true;
    const request = signal();
    try {
      await homeRequest("agents/approve", request, { id: reconnect.target.agentId, attempt: reconnect.attempt, consent: "home" });
      if (request.aborted) return;
      setReconnect(null);
      refresh();
    } catch {
      if (!request.aborted) setReconnectError(true);
    } finally {
      reconnecting.current = false;
    }
  }

  const expiredAgentSetup = setup?.phase === "expired" && !!(setup.agentId || setup.restoreAgentId);
  const openRecovery = !!setup?.restoreAgentId && expected.current === setup.id;
  const linked = setup?.agentId ? agents?.find(({ id }) => id === setup.agentId) : undefined;
  const connected = linked?.grants.some(({ id, status }) => id === workspace.id && status === "connected");
  const chatId = linked?.chatId;
  const recoveryAgentId = setup && recoveryRemaining > 0 && !connected &&
    (setup.phase === "install" || setup.phase === "approval" || setup.phase === "approved") ? setup.restoreAgentId : undefined;
  const expiredRecovery = !!setup?.restoreAgentId && (setup.phase === "expired" ||
    (!setup.agentId && setup.phase !== "denied" && recoveryRemaining <= 0));
  const cardRecoveryId = recoveryAgentId ?? (expiredRecovery ? setup?.restoreAgentId : undefined);
  const exchange = connected && history?.chatId === chatId ? history : null;
  const { prompt, reply } = exchange ?? {};
  const attempt = setup && { id: setup.id, runtime: setup.runtime, agent: { id: linked?.id ?? setup.id, name: setup.name },
    appName: setup.appName, workspaceId: workspace.id, permissions };

  let displayed: AgentSetup = { view: "list" };
  if (view === "picker") displayed = { view, workspace, ...(excludeRuntime ? { anotherRuntime: true, excludeRuntime } : {}) };
  if (view === "name") displayed = { view: "setup", workspace, runtime, progress: { phase: "install" } };
  if (view === "resume" && setup && attempt && (!expiredAgentSetup || openRecovery)) {
    const note = waitingForSignIn(setup, resumedRecovery);
    const expiresIn = recoveryAgentId ? remainingSetupMessage(recoveryRemaining) : undefined;
    const instructions = expiredRecovery ? undefined : chatSetupInstructions(setup);
    displayed = {
      view: "setup", workspace, runtime: setup.runtime, ...(setup.restoreAgentId ? { existingAgent: { id: setup.restoreAgentId, name: setup.name } } : {}),
      ...(expiresIn ? { expiresIn } : {}), ...(instructions ? { instructions } : {}),
      progress: reply && chatId ? { phase: "replied", attempt, chatId, reply: reply.body }
        : connected ? { phase: "checked-in", attempt }
        : expiredRecovery ? { phase: "expired", attempt }
        : setup.phase === "install" ? { phase: "install", note }
        : { phase: setup.phase, attempt },
    };
  }

  async function sendHello() {
    if (!connected || !linked) throw new Error("The agent hasn’t checked in");
    const request = signal();
    const { room } = await homeRequest<{ room: string }>("conversations/dm", request, { names: [linked.id] });
    await homeRequest("conversations/say", request, { room, body: hello, once: helloKey });
    if (!request.aborted) refresh();
  }

  function resumeRecovery() {
    if (!setup || !recoveryAgentId || Date.now() >= setup.expiresAt) return;
    expected.current = setup.id;
    setResumedRecovery(true);
    setView("resume");
  }

  const restart = async () => {
    if (setup) await start(setup.runtime, setup.name, setup.restoreAgentId,
      window.history.state?.separateAgentSetup === setup.id, setup.restoreAgentId ? setup.id : undefined);
  };
  return <>
    {loading && (view === "list" || view === "resume") && <p class="home-content" role="status">Loading agent connections…</p>}
    {error && <p class="home-content" role="alert">Agent connections couldn’t load. <button type="button" onClick={refresh}>Try again</button></p>}
    {view === "list" && setup && !setup.restoreAgentId && !expiredAgentSetup && <button class="home-content quiet" type="button" onClick={() => setView("resume")}>Resume setup for {setup.name}</button>}
    {view === "list" && reconnect && <section class="home-content home-agent-card" aria-label="Reconnect to Personal chats">
      <h3>Reconnect to Personal chats</h3>
      <p>Agent: {reconnect.name}</p><p>App: {reconnect.appName}</p><p>Workspace: Personal chats</p>
      <p>Permissions: {reconnect.permissions.join(", ")}</p>
      <button class="primary" type="button" onClick={approveReconnect}>Allow private chats</button>
      <button type="button" onClick={() => setReconnect(null)}>Cancel</button>
      {reconnectError && <p role="alert">Approval couldn’t finish. Reopen Reconnect to Personal chats to try again.</p>}
    </section>}
    {invitedWorkspace && <section class="home-content" aria-label="Invited workspace">
      <p>Selected workspace <strong>{invitedWorkspace.name}</strong></p>
      <p>Connect your agent to The Prancing Pony first, then choose the connection to review {invitedWorkspace.name} access.</p>
      <p><a href={invitedWorkspace.room ? "/workspaces/owner-review/room"
        : "/workspaces?" + new URLSearchParams({ workspace: invitedWorkspace.workspace })}>Review {invitedWorkspace.name} access</a></p>
      {invitedWorkspace.room && <p><a href={invitedWorkspace.href}>Back to #{invitedWorkspace.room}</a></p>}
    </section>}
    <HomeAgents agents={agents ?? knownAgents ?? []} workspaceReview={workspaceReview} inventoryKnown={agents !== null || knownAgents != null} setup={displayed} approvalInRuntime guidedSetup onAddAgent={() => picker()}
      onChooseRuntime={(chosen) => { setRuntime(chosen); setName(names[chosen]); setView("name"); }}
      onCloseSetup={() => { leaveSetup(); setView("list"); }}
      onCopy={(value) => navigator.clipboard.writeText(value)}
      onResume={restart} onOpenChat={onChat}
      {...(cardRecoveryId ? { cardRecovery: { agentId: cardRecoveryId, expired: expiredRecovery, run: expiredRecovery ? restart : resumeRecovery } } : {})}
      onReconnect={prepare} onStartChatAccess={startChatAccess} onDisconnect={async (target) => {
        const owned = (agents ?? knownAgents)?.find(({ id }) => id === target.agentId);
        if (!owned?.grants.some(({ id, workspace }) => id === target.grantId && workspace.id === target.workspaceId)) {
          throw new Error("This connection is unavailable");
        }
        const request = signal();
        await homeRequest("agents/disconnect", request, { id: target.agentId });
        if (!request.aborted) refresh();
      }}
      onAddSecondRuntime={() => picker(setup?.runtime)}
      {...(view === "name" ? { nameEditor: { name, change: setName, ...(separate ? { hint: "This creates a separate connection for Personal chats. The existing management connection keeps its current access." } : {}), start: () => start(runtime, name) } } : {})}
      {...(view === "resume" && setup?.phase === "install" ? { retryStart: restart } : {})}
      {...(connected && !prompt && (!chatId || history?.chatId === chatId) ? { sendHello } : {})}
      chatReady={!!prompt}
    />
  </>;
}
