export const codexClient = "https://chatgpt.com/oauth/codex/client.json";

export const codexMetadata = {
  client_id: codexClient,
  client_name: "Codex",
  redirect_uris: ["http://127.0.0.1/callback", "http://localhost/callback"],
};

export const codexCallback = (hostname, port) => `http://${hostname}:${port}/callback`;
