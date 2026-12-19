import connector, { ConnectorDirectory as Directory } from "../../connector/src/index.ts";
import { sha256 } from "../../src/records.ts";
import { cases, connectorOrigin, innOrigin, installation, localAccess, oldOrigin, owner } from "./d90-alarm-values.ts";

export class ConnectorDirectory extends Directory {
  override async disconnectAgent(...args: Parameters<Directory["disconnectAgent"]>) {
    try {
      return await super.disconnectAgent(...args);
    } catch (error) {
      console.error("Synthetic disconnect boundary:", error);
      throw error;
    }
  }

  async fixtureSeed() {
    const now = Date.now();
    const expiry = now + 30 * 60_000;
    const resource = connectorOrigin + "/mcp";
    for (const which of cases) {
      const id = installation(which);
      const account = which === "unrelated" ? "other-owner" : owner;
      this.sql.exec("INSERT INTO connector_installations VALUES (?, ?, ?, ?)", id, "fixture-browser", "Fixture Codex", expiry);
      this.sql.exec(`INSERT INTO connector_agent_signins
        (request, browser, installation, app, back, expires, account, choice, approved, firstCheckInAt)
        VALUES (?, 'fixture-browser', ?, 'Fixture Codex', ?, ?, ?, ?, 1, ?)`,
        which, id, connectorOrigin, expiry, account, JSON.stringify({ agent: which, name: which }), now);
      this.sql.exec("INSERT INTO keys (hash, label, rooms, created_at) VALUES (?, ?, '[]', ?)", await sha256(localAccess(which)), id, now);
      this.keepGrant({ label: id, clientId: "https://client.example.test", resource, now });
      this.issueGrantTokens({ label: id, accessHash: await sha256(localAccess(which)), refreshHash: await sha256("local-" + which),
        accessExpiresAt: expiry, refreshExpiresAt: expiry, now });
      if (which !== "unrelated") {
        const migrated = which === "missing";
        this.sql.exec("INSERT INTO connector_links VALUES (?, ?, ?, ?, ?, ?, ?)",
          id, migrated ? "retired" : "fixture", migrated ? oldOrigin : innOrigin, which, "fixture-access-" + which, "fixture-refresh-" + which, expiry);
      }
    }
    // Exercise a previously armed sobriety clock during the run without waiting an hour.
    const sobrietyDue = Date.now() + 5000;
    this.sql.exec("INSERT INTO clock VALUES ('connector-sobriety-due', ?)", sobrietyDue);
    await this.keepTheSobrietyClock();
    return { sobrietyDue };
  }

  fixtureExhaustedAttempt() {
    this.sql.exec("UPDATE connector_agent_revocations SET attempts = 9 WHERE installation = ?", installation("exhausted"));
  }

  async fixtureState() {
    const clock = (name: string) => this.sql.exec("SELECT at FROM clock WHERE name = ?", name).toArray()[0]?.at ?? null;
    return {
      scheduledAt: await this.ctx.storage.getAlarm(),
      soberedAt: clock("sobered"),
      sobrietyDue: clock("connector-sobriety-due"),
      pending: this.sql.exec("SELECT installation, attempts, retry_at FROM connector_agent_revocations ORDER BY installation").toArray(),
      failed: this.sql.exec("SELECT * FROM connector_agent_revocation_failures ORDER BY installation").toArray(),
      retainedRemoteTokens: (this.sql.exec(`SELECT
        (SELECT count(*) FROM connector_agent_revocations WHERE refresh <> '') +
        (SELECT count(*) FROM connector_links WHERE refresh <> '') AS total`).one()).total,
    };
  }
}

export default {
  async fetch(request, env, context) {
    const path = new URL(request.url).pathname;
    if (!path.startsWith("/fixture/")) return connector.fetch(request, env, context);
    const store = env.DIRECTORY.get(env.DIRECTORY.idFromName("directory"));
    if (path === "/fixture/seed") return Response.json(await store.fixtureSeed());
    if (path === "/fixture/exhaust") {
      await store.fixtureExhaustedAttempt();
      return new Response(null, { status: 204 });
    }
    if (path === "/fixture/state") return Response.json(await store.fixtureState());
    return new Response(null, { status: 404 });
  },
};
