import inn, { Directory as InnDirectory, NameWatch, Room, WorkspaceHomeInvites } from "./index.js";

export { NameWatch, Room, WorkspaceHomeInvites };

export class Directory extends InnDirectory {
  expireWalkInvites() {
    this.sql.exec("DELETE FROM home_invite_receipts WHERE attempt_hash IS NOT NULL");
  }
}

export default {
  async fetch(request, env, context) {
    const path = new URL(request.url).pathname;
    if (path === "/__walk/expire" && request.method === "POST") {
      await env.DIRECTORY.get(env.DIRECTORY.idFromName("directory")).expireWalkInvites();
      return new Response(null, { status: 204 });
    }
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
