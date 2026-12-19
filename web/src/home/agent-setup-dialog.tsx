import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { Glyph } from "../glyph.tsx";
import { AsyncAction } from "./async-action.tsx";
import { RuntimePicker, runtimeNames, type AgentRuntime } from "./runtime-card.tsx";
import type { AgentSetup, HomeAgentsProps } from "./agents.tsx";
import { broughtBack } from "./home.tsx";

const copyLabels = {
  codex: "Copy Codex command",
  "claude-code": "Copy Claude Code command",
  other: "Copy MCP URL",
} as const;

export function Permissions({ entries }: { entries: readonly string[] }) {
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
    <button type="button" class="pony-button" onClick={copy}>{feedback === "Copied." && instructions.kind === "prompt" ? "Copied" : instructions.kind === "prompt" ? "Copy setup prompt" : copyLabels[runtime]}</button>
    <p role="status">{feedback}</p>
  </>;
  return (
    <>
      {instructions.openCodex && <>
        <a class="pony-button home-open-codex" data-kind="primary" href={instructions.openCodex}>Open Codex to connect</a>
        <p>Press Send in Codex. Approve access only if the Pony approval page is on {instructions.origin}, then return to this tab.</p>
        <details><summary>Trouble signing in?</summary>{copyControls}
          {instructions.endpoint && <p>For Codex CLI, run <code>codex mcp add {instructions.server} --url {instructions.endpoint}</code>, then <code>codex mcp login {instructions.server}</code> if needed. Verify the saved URL before signing in.</p>}
          {instructions.plugin && <p>In Codex Settings → MCP servers → From plugins, authenticate The Prancing Pony only if its URL is {instructions.endpoint}.</p>}
        </details>
      </>}
      {!instructions.openCodex && <>
      {instructions.validation === "preview" && <p>Preview only. Setup instructions haven’t been verified for this client.</p>}
      {runtime === "other" && <p>{instructions.validation === "verified"
        ? "Add the server to your app, start sign-in, then choose a Pony workspace to approve."
        : "Requires MCP Streamable HTTP, OAuth and a Client ID Metadata Document."}</p>}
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
      <button type="button" class="pony-button" data-kind="primary" onClick={() => actions.onOpenChat(progress.chatId)}>Open chat</button>
      <button type="button" class="pony-button" data-kind="ghost" onClick={() => actions.onAddSecondRuntime(target)}>Connect a second runtime</button>
    </div>
  </>;
  const bringTo = actions.bringTo;
  const step = bringTo && actions.bringStep?.(attempt.agent);
  if (progress.phase === "managed") return !bringTo || !step
    ? <p class="agent-setup-status" role="status"><Glyph shape="check" />{attempt.agent.name} is connected to Codex.</p>
    : step.joined && step.inRoom ? <>
      <p class="agent-setup-status" role="status"><Glyph shape="check" />{bringTo.workspace} approved {attempt.agent.name}, with #{bringTo.room} among its rooms.</p>
      <a class="pony-button" data-kind="primary" href={broughtBack(bringTo)}>Back to #{bringTo.room}</a>
      <p>Mention @{attempt.agent.name} there. Its reply appears in the room.</p>
    </> : step.joined ? <>
      <p class="agent-setup-status" role="status"><Glyph shape="check" />{bringTo.workspace} approved {attempt.agent.name}. #{bringTo.room} is not among its rooms yet.</p>
      <a class="pony-button" data-kind="primary" href={step.href} target="_blank" rel="noopener">Review {bringTo.workspace} access</a>
      <p><a class="pony-link" href={bringTo.back}>Back to #{bringTo.room} without it</a></p>
    </> : step.unverified ? <>
      <p class="agent-setup-status" role="status"><Glyph shape="check" />{attempt.agent.name} is connected to Codex. Codex can manage it on your Pony account.</p>
      <p>Couldn’t verify access to {bringTo.workspace}, {new URL(bringTo.back).host}. This is not a refusal; {bringTo.workspace} did not answer.</p>
      {actions.recheckWorkspaces && <button type="button" class="pony-button" data-kind="primary" onClick={actions.recheckWorkspaces}>Try again</button>}
      <p><a class="pony-link" href={bringTo.back}>Back to #{bringTo.room} without it</a></p>
    </> : !step.supported ? <>
      <p class="agent-setup-status" role="status"><Glyph shape="check" />{attempt.agent.name} is connected to Codex. Codex can manage it on your Pony account.</p>
      <p>Workspace access is not available yet.</p>
      <a class="pony-button" data-kind="primary" href={bringTo.back}>Back to #{bringTo.room}</a>
    </> : <>
      <p class="agent-setup-status" role="status"><Glyph shape="check" />{attempt.agent.name} is connected to Codex. Codex can manage it on your Pony account.</p>
      <p>{step.known && <strong>{attempt.agent.name} is not in {step.sameName ? `this ${bringTo.workspace}, ${new URL(bringTo.back).host},` : bringTo.workspace} yet. </strong>}{bringTo.workspace} asks for its own approval, in a new tab.</p>
      <a class="pony-button" data-kind="primary" href={step.href} target="_blank" rel="noopener">Let {attempt.agent.name} into {bringTo.workspace}</a>
      <p><a class="pony-link" href={bringTo.back}>Back to #{bringTo.room} without it</a></p>
    </>;
  if (progress.phase === "checked-in") return <>
    <p class="agent-setup-status" role="status"><Glyph shape="check" />
      {actions.chatReady ? "Waiting for your agent to reply…" : "Your agent is ready to chat."}
    </p>
    {actions.sendHello && <AsyncAction primary label="Send a hello" failure="Couldn’t send a hello. Try again." run={actions.sendHello} />}
    {actions.chatReady && <p>If a reply hasn’t arrived, return to your agent app and ask it to read Personal chats and reply to your hello.</p>}
  </>;
  if (progress.phase === "approved") return <p role="status">Approval saved. Return to {runtime} to finish connecting.</p>;
  const readyToApprove = progress.phase === "approval";
  if (readyToApprove && actions.approvalInRuntime) return bringTo ? <>
    <p>{runtime} opens a page that asks to let it manage <strong>{attempt.agent.name}</strong> on your Pony account.</p>
    <p role="status">This does not let {attempt.agent.name} into {bringTo.workspace}. That is the next step, with its own approval.</p>
  </> : <p role="status">Review access in the browser tab opened by {runtime}.</p>;
  if (progress.phase === "expired" && setup.existingAgent) return <>
    <p role="status">This setup has expired. Start a new setup, then open {runtime} to request approval in this browser.</p>
    <AsyncAction attemptId={attempt.id} primary label="Start a new setup"
      failure="Couldn’t start a new setup. Reopen My Agents to continue." run={() => actions.onResume(target)} />
  </>;
  return <>
    <div key="approval-context">
      {readyToApprove ? <>
        <p>App: {attempt.appName}</p>
        <Permissions entries={attempt.permissions} />
      </> : <p role="status">{progress.phase === "denied" ? "Approval declined." : "Approval link expired."}</p>}
    </div>
    <AsyncAction key="approval-action" attemptId={attempt.id} primary label={readyToApprove ? "Open approval" : "Try again"}
      failure={readyToApprove ? "Couldn’t open approval. Try again." : "Couldn’t restart setup. Try again."}
      run={() => readyToApprove ? actions.onOpenApproval?.(target) : actions.onResume(target)} />
  </>;
}

export function AgentSetupDialog({ setup, actions }: { setup: Exclude<AgentSetup, { view: "list" }>; actions: HomeAgentsProps }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const attempt = setup.view === "setup" && setup.progress.phase !== "install" &&
    setup.progress.attempt.runtime === setup.runtime && setup.progress.attempt.workspaceId === setup.workspace.id
    ? setup.progress.attempt : undefined;
  const step = setup.view === "picker" ? 0 : attempt ? 2 : 1;
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  useLayoutEffect(() => { heading.current?.focus({ preventScroll: true }); }, [step]);
  const title = setup.view === "picker" ? (setup.anotherRuntime ? "Connect another agent" : "Where does your agent run?")
    : attempt?.agent.name || `Connect ${setup.existingAgent?.name ?? runtimeNames[setup.runtime]}`;

  return <dialog class="pony-dialog home-agent-setup" ref={dialog} aria-labelledby="agent-guided-title"
    onCancel={(event) => { event.preventDefault(); actions.onCloseSetup(); }}>
    <header class="pony-dialog__head home-agent-dialog-top">
      <ol class="home-agent-steps" aria-label="Connection steps">
        {["Choose", "Configure", "Activate"].map((label, index) =>
          <li key={label} aria-current={step === index ? "step" : undefined}>
            {index < step && <Glyph shape="check" />}{label}
          </li>)}
      </ol>
      <button type="button" class="pony-button home-agent-dialog-close" data-kind="icon" aria-label="Close setup" onClick={actions.onCloseSetup}><Glyph shape="cross" /></button>
    </header>
    <div class="pony-dialog__body home-agent-dialog-content" key={step}>
      <h3 class="pony-dialog__title" id="agent-guided-title" ref={heading} tabIndex={-1}>{title}</h3>
      {setup.view === "picker" ? <>
        <p>Choose the app you use to run your agent.</p>
        <RuntimePicker excluded={setup.excludeRuntime} onChoose={(id) => actions.onChooseRuntime(id, setup.workspace.id)}
          available={actions.availableRuntimes ?? ["codex", "claude-code", "other"]} />
      </> : step === 1 ? <>
        {actions.nameEditor && <div class="agent-setup-form">
          {actions.nameEditor.hint && <p>{actions.nameEditor.hint}</p>}
          <label for="agent-setup-name">Agent name</label>
          <input id="agent-setup-name" class="field" maxLength={60} value={actions.nameEditor.name}
            onInput={(event) => actions.nameEditor?.change(event.currentTarget.value)} />
          <AsyncAction primary label="Continue to setup" failure="Couldn’t start setup. Enter an agent name and try again."
            run={actions.nameEditor.start} />
        </div>}
        {setup.instructions && <>
          <CopySetup key={setup.instructions.text} runtime={setup.runtime} instructions={setup.instructions} onCopy={actions.onCopy} />
          <p class="agent-setup-status" role="status">{setup.progress.phase === "install" && setup.progress.note !== undefined
            ? setup.progress.note : "Waiting for your agent to start sign-in…"}</p>
          {setup.expiresIn && <p>{setup.expiresIn}</p>}
          {actions.retryStart && setup.existingAgent &&
            <p>Restarting replaces this pending setup. Start sign-in again in {runtimeNames[setup.runtime]} after restarting.</p>}
          {actions.retryStart && <AsyncAction label="Restart setup" failure="Couldn’t restart setup. Try again." run={actions.retryStart} />}
        </>}
      </> : <>
        {setup.instructions && <CopySetup key={setup.instructions.text} runtime={setup.runtime} instructions={setup.instructions} onCopy={actions.onCopy} />}
        <Activation setup={setup} actions={actions} />
        {setup.expiresIn && <p>{setup.expiresIn}</p>}
      </>}
    </div>
  </dialog>;
}
