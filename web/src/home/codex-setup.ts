export function openCodex(prompt: string): string {
  return `codex://threads/new?prompt=${encodeURIComponent(prompt)}`;
}

export function codexConnectPrompt(endpoint: string, afterApproval?: string): string {
  const approval = afterApproval
    ? "Pause for me to approve private chat access. " + afterApproval
    : "Pause for me to review and approve the agent connection in my browser.";
  return `Connect to The Prancing Pony at ${endpoint}. If The Prancing Pony plugin is available, use it and start sign-in. Otherwise, help me connect the server named pony-home at that URL and start sign-in. ${approval}`;
}
