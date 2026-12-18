import assert from "node:assert/strict";
import test from "node:test";
import { BrowserCommandTimeout, withBrowserCommandDeadline } from "./browser.mjs";

test("the artifact walk stops a stalled CDP command and names the active check", async () => {
  let activeCheck = "phone: Escape with focus in the artifact frame";
  const send = () => new Promise(() => {});
  const cdp = withBrowserCommandDeadline(send, 5, () => activeCheck);
  const waiting = cdp("Input.dispatchMouseEvent", { type: "mousePressed" });
  activeCheck = "a different check";
  await assert.rejects(waiting, (error) => error instanceof BrowserCommandTimeout &&
    error.message === "Input.dispatchMouseEvent (mousePressed) timed out after 5ms during phone: Escape with focus in the artifact frame");
});

test("the CDP deadline keeps replies and immediate command errors", async () => {
  const error = new Error("Chrome rejected the command");
  const cdp = withBrowserCommandDeadline(async (method, params) => {
    if (method === "Runtime.evaluate") return params;
    throw error;
  }, 1000, () => "desktop: open the room");
  assert.deepEqual(await cdp("Runtime.evaluate", { expression: "1" }), { expression: "1" });
  await assert.rejects(cdp("Page.navigate"), (failure) => failure === error);
});
