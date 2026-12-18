const production = "https://app.prancingpony.chat";
const staging = "https://app-stage.prancingpony.chat";

export function openCodex(prompt: string): string {
  return `codex://threads/new?prompt=${encodeURIComponent(prompt)}`;
}

export function connectorEndpoint(endpoint: string, origin: string): string {
  if (endpoint !== origin + "/mcp" || !/^(?:http:\/\/(?:127\.0\.0\.1|localhost):[0-9]+|https:\/\/[a-z0-9.-]+(?::\d+)?)\/mcp$/.test(endpoint)) {
    throw new Error("This connector does not match the current Pony site.");
  }
  return endpoint;
}

export function codexConnection(endpoint: string, origin: string, { afterApproval, freshChatSignIn = false }: { afterApproval?: string; freshChatSignIn?: boolean } = {}) {
  const url = connectorEndpoint(endpoint, origin);
  const baseServer = origin === production ? "pony-home" : origin === staging ? "pony-home-staging" : "pony-home-test";
  const server = freshChatSignIn ? baseServer + "-chats" : baseServer;
  const plugin = origin === production && !freshChatSignIn;
  const approval = afterApproval
    ? "Pause for me to approve private chat access. " + afterApproval
    : "Pause for me to review and approve the agent connection in my browser.";
  const binding = plugin
    ? `Use The Prancing Pony plugin only if its MCP endpoint is exactly ${url}. Otherwise, help me connect the server named ${server} at that exact URL.`
    : `Use only the direct MCP server named ${server} at ${url}, even if a Pony plugin or a different Pony server is already installed. Do not use any plugin or existing Pony connection at another URL.`;
  const signIn = freshChatSignIn ? "Only then start a fresh OAuth sign-in for this server. Leave any management connection in place." : "Only then start sign-in.";
  const text = `Connect to The Prancing Pony at ${url}. ${binding} Verify the configured endpoint. If it differs or cannot be verified, stop. ${signIn} Ask me to check that the browser approval page starts at ${origin} before approving. ${approval}`;
  return { text, openCodex: openCodex(text), endpoint: url, server, plugin, origin };
}
