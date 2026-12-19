import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { cases, connectorOrigin, foreignCookie, innOrigin, oldOrigin, owner, ownerCookie, type Case } from "./d90-alarm-values.ts";

export class FixtureOwner extends WorkerEntrypoint {
  connectOwner(request: Request) {
    if (request.body !== null) throw new Error("Disconnect streamed the form to the owner binding");
    const cookie = request.headers.get("cookie");
    if (cookie === ownerCookie) return { accountId: owner, seatLinks: [] };
    if (cookie === foreignCookie) return { accountId: "other-owner", seatLinks: [] };
    return null;
  }
}

export class FixtureInn extends DurableObject {
  async record(which: Case) {
    const seen = await this.ctx.storage.get<{ which: Case; status: number; at: number }[]>("history") ?? [];
    const count = seen.filter((item) => item.which === which).length;
    const sequence = this.env.FIXTURE_ROLLBACK ? [503, 200] : [503, 429, 200];
    const status = which === "recovering" ? sequence[Math.min(count, sequence.length - 1)]
      : which === "exhausted" ? 503 : 400;
    seen.push({ which, status, at: Date.now() });
    await this.ctx.storage.put("history", seen);
    return status;
  }

  history() {
    return this.ctx.storage.get("history");
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const state = env.REVOKES.get(env.REVOKES.idFromName("fixture"));
    if (url.origin === innOrigin || url.origin === oldOrigin) {
      if (url.pathname === "/mcp") {
        const completed = (await state.history() ?? []).some((call) => call.which === "recovering" && call.status === 200);
        if (url.origin === innOrigin && !completed) return new Response(null, { status: 503 });
        return Response.json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: '{"rooms":[{"name":"stable"}]}' }] } });
      }
      if (url.pathname !== "/oauth/revoke") return new Response(null, { status: 404 });
      const token = (await request.formData()).get("token");
      const which = cases.find((id) => "fixture-refresh-" + id === token);
      return new Response(null, { status: which ? await state.record(which) : 400 });
    }
    if (url.pathname === "/ready") return new Response(null, { status: 204 });
    if (url.pathname === "/history") return Response.json(await state.history() ?? []);
    return env.CONNECTOR.fetch(new Request(connectorOrigin + url.pathname + url.search, request));
  },
};
