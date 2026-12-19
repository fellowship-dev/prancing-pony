import assert from "node:assert/strict";
import connector from "../../connector/src/index.ts";
import { HomeBrowserService, HomeAccountDirectory } from "../../home/worker.ts";
import { makeEnv, namespace } from "../inn.mjs";

export const origin = "https://app.prancingpony.chat";
const cookieOf = (response) => response.headers.get("set-cookie").split(";")[0];

export function homeServiceFixture({ origin: accountOrigin = origin } = {}) {
  const origin = accountOrigin;
  const base = origin + "/api/home/";
  const letters = [];
  const env = makeEnv({
    HOME_ENABLED: "true", HOME_STORAGE: "true", HOME_ORIGIN: origin, HOME_ACCOUNT_KEY: "21".repeat(32),
    HOME_EMAIL: { async send(letter) { letters.push(letter); return { messageId: "fixture" }; } },
    HOME_MAIL_FROM: "codes@example.test", HOME_MAIL_REPLY_TO: "help@example.test", OWNER_TOKEN: undefined,
  });
  env.HOME_ACCOUNTS = namespace(HomeAccountDirectory, env);
  const edge = {
    CONNECTOR_ORIGIN: origin, CONNECTOR_WORKSPACES: {}, HOME_ENABLED: "true",
    HOME_BROWSER: new HomeBrowserService({}, env),
  };
  const request = (path, cookie, body, headers = {}, url = base) => new Request(url + path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      origin, "content-type": "application/json", "cf-connecting-ip": "203.0.113.9",
      ...(cookie ? { cookie } : {}), ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const call = (path, cookie, body, headers) => connector.fetch(request(path, cookie, body, headers), edge);
  async function signIn(email, network = "203.0.113.9") {
    const headers = { "cf-connecting-ip": network };
    const sent = await call("account/code", undefined, { email }, headers);
    assert.equal(sent.status, 202);
    const { challengeId } = await sent.json();
    const letter = letters.findLast(({ to }) => to === email.toLowerCase());
    assert.match(letter.text, /It works for 10 minutes\./);
    const code = /\b\d{6}\b/.exec(letter.text)[0];
    const verified = await call("account/verify", cookieOf(sent), { challengeId, code }, headers);
    assert.equal(verified.status, 200);
    return { cookie: cookieOf(verified), ...(await verified.json()) };
  }
  return { edge, env, request, call, signIn, letters, directory: env.DIRECTORY.get("directory") };
}
