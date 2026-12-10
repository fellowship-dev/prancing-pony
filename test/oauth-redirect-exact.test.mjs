import test from "node:test";
import assert from "node:assert/strict";
import { redirectIsListed } from "../src/oauth.ts";

const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const HOSTED = [CALLBACK, "https://chatgpt.com/connector_platform_oauth_redirect"];
const ON_THIS_COMPUTER = ["http://localhost/callback", "http://127.0.0.1/callback"];

test("the address an app lists is where the inn sends a person back to", () => {
  for (const listed of HOSTED) assert.equal(redirectIsListed(HOSTED, listed), true, listed);
});

const NOT_THE_LISTED_ADDRESS = {
  "a slash after it": CALLBACK + "/",
  "a query added": CALLBACK + "?next=https://evil.example",
  "an empty query added": CALLBACK + "?",
  "a fragment": CALLBACK + "#code",
  "a capital in the path": "https://claude.ai/api/mcp/Auth_callback",
  "a capital in the host": "https://Claude.ai/api/mcp/auth_callback",
  "the port https has anyway, written out": "https://claude.ai:443/api/mcp/auth_callback",
  "another port": "https://claude.ai:8443/api/mcp/auth_callback",
  "plain http": "http://claude.ai/api/mcp/auth_callback",
  "a longer path": CALLBACK + "/more",
  "a shorter path": "https://claude.ai/api/mcp",
  "dots that walk back to it": "https://claude.ai/api/mcp/x/../auth_callback",
  "a host that begins the same": "https://claude.ai.evil.example/api/mcp/auth_callback",
  "a host that ends the same": "https://evilclaude.ai/api/mcp/auth_callback",
  "the listed host as a name before another host": "https://claude.ai@evil.example/api/mcp/auth_callback",
  "a space after it": CALLBACK + " ",
  "a line end after it": CALLBACK + "\n",
  "a percent-encoded letter": "https://claude.ai/api/mcp/auth%5Fcallback",
  "nothing": "",
  "what is no address": "auth_callback",
};

for (const [what, asked] of Object.entries(NOT_THE_LISTED_ADDRESS)) {
  test(`the listed address with ${what} is not the listed address`, () => {
    assert.equal(redirectIsListed(HOSTED, asked), false, asked);
  });
}

test("an address listed on this computer is matched whatever its port, on localhost and on 127.0.0.1", () => {
  for (const asked of ["http://localhost/callback", "http://localhost:49152/callback", "http://localhost:1/callback", "http://localhost:65535/callback", "http://127.0.0.1/callback", "http://127.0.0.1:8123/callback"]) {
    assert.equal(redirectIsListed(ON_THIS_COMPUTER, asked), true, asked);
  }
  assert.equal(redirectIsListed(["http://localhost:3000/cb?from=inn"], "http://localhost:51000/cb?from=inn"), true, "a listed port stands for any port, and a listed query is kept to the letter");
  assert.equal(redirectIsListed(["http://localhost"], "http://localhost:51000"), true);
});

const NOT_ON_THIS_COMPUTER_AS_LISTED = {
  "another path": "http://localhost:49152/other",
  "a slash after the path": "http://localhost:49152/callback/",
  "a query added": "http://localhost:49152/callback?x=1",
  "a fragment": "http://localhost:49152/callback#x",
  "a capital in the path": "http://localhost:49152/Callback",
  "a capital in the host": "http://LOCALHOST:49152/callback",
  "https": "https://localhost:49152/callback",
  "the IPv6 loopback": "http://[::1]:49152/callback",
  "another address of this computer": "http://127.0.0.2:49152/callback",
  "every address of this computer": "http://0.0.0.0:49152/callback",
  "a host that begins with localhost": "http://localhost.evil.example:49152/callback",
  "a host that begins with 127.0.0.1": "http://127.0.0.1.evil.example/callback",
  "localhost as a name before another host": "http://localhost@evil.example/callback",
  "localhost and a port as a name and password before another host": "http://localhost:49152@evil.example/callback",
  "a port no computer has": "http://localhost:99999/callback",
  "a port that is no number": "http://localhost:http/callback",
  "an empty port": "http://localhost:/callback",
  "another host on the listed path": "http://evil.example/callback",
  "a private address on the listed path": "http://192.168.1.5:49152/callback",
};

for (const [what, asked] of Object.entries(NOT_ON_THIS_COMPUTER_AS_LISTED)) {
  test(`an address on this computer with ${what} is not the one listed`, () => {
    assert.equal(redirectIsListed(ON_THIS_COMPUTER, asked), false, asked);
  });
}

test("localhost and 127.0.0.1 are two hosts: one listed does not stand for the other", () => {
  assert.equal(redirectIsListed(["http://localhost/callback"], "http://127.0.0.1:49152/callback"), false);
  assert.equal(redirectIsListed(["http://127.0.0.1/callback"], "http://localhost:49152/callback"), false);
});

test("any port is for this computer only: an https address is matched to the letter, port and all", () => {
  assert.equal(redirectIsListed(["https://app.example/callback"], "https://app.example:8443/callback"), false);
  assert.equal(redirectIsListed(["https://localhost/callback"], "https://localhost:8443/callback"), false);
  assert.equal(redirectIsListed(["http://app.example/callback"], "http://app.example/callback"), false, "an http address elsewhere is refused even if a list holds it");
  assert.equal(redirectIsListed([], CALLBACK), false);
});
