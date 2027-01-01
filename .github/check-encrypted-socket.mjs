import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";

// Pony's connector has no room socket. Its 404 (or 401 if authentication
// comes first) reaches watch only after the executable has verified TLS.
const home = mkdtempSync(join(tmpdir(), "pony-socket-"));
try {
  const db = new DatabaseSync(join(home, "pony.db"));
  db.exec(`
    CREATE TABLE inns (name TEXT PRIMARY KEY, url TEXT NOT NULL, inn_id TEXT NOT NULL, key TEXT NOT NULL, open INTEGER NOT NULL);
    CREATE TABLE seats (inn TEXT, seat TEXT, nick TEXT NOT NULL, as_token TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (inn, seat));
    INSERT INTO inns VALUES ('connector', 'https://app.prancingpony.chat', 'inn_x', 'not-a-key', 0);
    INSERT INTO seats VALUES ('connector', 'default', 'nobody', 'nobody.0', 0);
  `);
  db.close();

  const watch = spawn(process.argv[2], ["watch", "first-round"], {
    env: { ...process.env, PONY_HOME: home },
    timeout: 15000, killSignal: "SIGKILL",
  });
  // watch keeps polling after a refusal. Stop it on the first socket result.
  let result;
  let panicked = false;
  createInterface({ input: watch.stderr }).on("line", line => {
    console.error(line);
    if (line.includes("panicked")) panicked = true;
    if (!result && line.startsWith("pony: the socket to the room could not open (")) {
      result = line;
      watch.kill("SIGTERM");
    }
  });
  const [code, signal] = await once(watch, "close");
  assert.equal(signal, "SIGTERM", `watch exited with ${signal ?? code} before the check stopped it`);
  assert.ok(!panicked);
  assert.match(result, /could not open \(HTTP error: 40[14]\b/);
} finally {
  rmSync(home, { recursive: true, force: true });
}
