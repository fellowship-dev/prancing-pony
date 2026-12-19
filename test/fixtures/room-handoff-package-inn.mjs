import inn, { Directory, NameWatch, Room, WorkspaceHomeInvites } from "./index.js";

export { Directory, NameWatch, Room, WorkspaceHomeInvites };

export default {
  async fetch(request, env, context) {
    const path = new URL(request.url).pathname;
    if (path === "/__walk/client" && request.method === "POST") {
      const client = await request.json();
      await env.DIRECTORY.get(env.DIRECTORY.idFromName("directory")).keepClient({
        ...client, freshUntil: Date.now() + 10 * 60_000,
      });
      return new Response(null, { status: 204 });
    }
    return inn.fetch(request, env, context);
  },
};
