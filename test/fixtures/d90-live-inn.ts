import worker, { Directory as InnDirectory, NameWatch, Room } from "../../src/index.ts";

export { NameWatch, Room };

const eastOrigin = "https://brightwater-east.pony.test";
const clientId = "https://raw.githubusercontent.com/fellowship-dev/prancing-pony/main/.github/connector-client.json";

export class Directory extends InnDirectory {}

export default {
  async fetch(request: Request, env: Env) {
    const { pathname, search } = new URL(request.url);
    if (pathname === "/__d90/seed-client" && request.method === "POST") {
      const store = env.DIRECTORY.get(env.DIRECTORY.idFromName("directory"));
      await store.keepClient({
        clientId, name: "Fixture connector", redirectUris: ["https://app.pony.test/workspaces/callback"],
        freshUntil: Date.now() + 60 * 60_000,
      });
      return new Response(null, { status: 204 });
    }
    return worker.fetch(new Request(eastOrigin + pathname + search, request), env);
  },
};
