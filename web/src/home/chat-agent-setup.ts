import { useEffect, useState } from "preact/hooks";
import { codexConnection, connectorEndpoint } from "./codex-setup.ts";
import type { AgentSetup } from "./agents.tsx";
import { runtimeNames, type AgentRuntime } from "./runtime-card.tsx";

const minute = 60_000;
const waiting = "Waiting for the agent app to request approval in this browser.";

export type ChatSetup = {
  id: string;
  name: string;
  runtime: AgentRuntime;
  phase: "install" | "approval" | "approved" | "denied" | "expired";
  endpoint: string;
  expiresAt: number;
  appName: string;
  agentId?: string;
  restoreAgentId?: string;
};

export function installInstructions(runtime: AgentRuntime, endpoint: string) {
  const url = connectorEndpoint(endpoint, location.origin);
  if (runtime === "claude-code") return `claude mcp add --transport http pony-home ${url}`;
  return url;
}

export function chatSetupInstructions(setup: ChatSetup): Extract<AgentSetup, { view: "setup" }>["instructions"] {
  if (setup.phase !== "install") return undefined;
  if (setup.runtime !== "codex") {
    return { text: installInstructions(setup.runtime, setup.endpoint), validation: "documented" };
  }
  return {
    ...codexConnection(setup.endpoint, location.origin, {
      freshChatSignIn: !!setup.restoreAgentId || window.history.state?.separateAgentSetup === setup.id,
      afterApproval: "After I approve, call hello in Personal chats. Check for my hello and reply directly to it when it appears.",
    }),
    validation: "documented", kind: "prompt",
  };
}

export function waitingForSignIn(setup: ChatSetup, resumedRecovery: boolean): string {
  const now = Date.now();
  if (setup.restoreAgentId) {
    const runtime = runtimeNames[setup.runtime];
    return `${resumedRecovery ? "Still waiting" : "Waiting"} for ${runtime} to request approval in this browser.`;
  }
  return now >= setup.expiresAt - 9 * minute
    ? "No approval request has arrived. Start or retry OAuth sign-in in your agent app using this browser."
    : waiting;
}

export function remainingSetupMessage(remaining: number): string {
  return remaining > minute
    ? `Setup expires in about ${Math.ceil(remaining / minute)} minutes.`
    : "Setup expires in less than a minute.";
}

export function useRecoveryRemaining(expiresAt: number | undefined): number {
  const [, updateExpiry] = useState(0);
  useEffect(() => {
    if (expiresAt === undefined) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const remaining = expiresAt - Date.now();
      if (remaining > 0) {
        timer = setTimeout(() => { updateExpiry((value) => value + 1); tick(); }, remaining % minute || minute);
      }
    };
    tick();
    return () => clearTimeout(timer);
  }, [expiresAt]);
  return expiresAt === undefined ? 0 : Math.max(0, expiresAt - Date.now());
}
