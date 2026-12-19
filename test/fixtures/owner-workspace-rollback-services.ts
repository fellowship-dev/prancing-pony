import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";

import { east, fixtureRefresh, owner, ownerCookie, stage } from "./owner-workspace-rollback-values.mjs";

export class FixtureHome extends WorkerEntrypoint {
  async connectOwner(request: Request) {
    if (!request.headers.get("cookie")?.split("; ").includes(ownerCookie)) return null;
    return { accountId: owner, seatLinks: [] };
  }

  async browser(request: Request) {
    const identity = await this.connectOwner(request);
    return identity ? Response.json(identity) : new Response(null, { status: 401 });
  }
}

export class FixtureInn extends DurableObject {
  async record(path: string) {
    const history = await this.history();
    const status = path === "/oauth/revoke" && !history.some((call) => call.path === path) ? 503 : 200;
    history.push({ path, status, at: Date.now() });
    await this.ctx.storage.put("history", history);
    return status;
  }

  async history(): Promise<{ path: string; status: number; at: number }[]> {
    return await this.ctx.storage.get("history") ?? [];
  }
}

export default {
  async fetch(request, env) {
    const { origin, pathname, search } = new URL(request.url);
    const inn = env.INN.get(env.INN.idFromName("fixture"));
    if (origin === east) {
      if (pathname === "/oauth/token") {
        await inn.record(pathname);
        throw new Error("A rollback/cancel callback attempted a token exchange");
      }
      if (pathname !== "/oauth/revoke") return new Response(null, { status: 404 });
      const form = await request.formData();
      if (form.get("token") !== fixtureRefresh || form.get("resource") !== east + "/mcp") {
        throw new Error("Cleanup targeted a different fixture grant");
      }
      return new Response(null, { status: await inn.record(pathname) });
    }
    if (pathname === "/ready") return new Response(null, { status: 204 });
    if (pathname === "/history") return Response.json(await inn.history());
    return env.CONNECTOR.fetch(new Request(stage + pathname + search, request));
  },
};
