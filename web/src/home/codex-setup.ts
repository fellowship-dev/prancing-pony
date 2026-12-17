const stagingEndpoint = "https://app-stage.prancingpony.chat/mcp";
const stagingPlugin = "[@The Prancing Pony (Staging)](plugin://prancing-pony-staging@created-by-me-remote)";

export function stagingCodexLink(endpoint: string, prompt: string): string | undefined {
  if (endpoint !== stagingEndpoint) return undefined;
  return `codex://new?prompt=${encodeURIComponent(stagingPlugin + " " + prompt)}`;
}
