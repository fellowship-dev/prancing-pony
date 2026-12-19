import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { openChrome, servePage } from "./browser.mjs";

const out = resolve(process.argv[2]);
mkdirSync(out, { recursive: true });
for (const ref of ["baseline", "proposal"]) {
  const page = await servePage(resolve("mock-" + ref, "app.html"));
  const chrome = await openChrome();
  try {
    const run = async (expression) => {
      const reply = await chrome.cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description || reply.exceptionDetails.text);
      return reply.result.value;
    };
    const until = async (expression) => {
      for (let count = 0; count < 100; count++) {
        if (await run(expression)) return;
        await new Promise(done => setTimeout(done, 50));
      }
      assert.fail(expression);
    };
    const shot = async (name) => {
      const { data } = await chrome.cdp("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(out, name + ".png"), Buffer.from(data, "base64"));
    };
    for (const [width, height] of [[360, 640], [390, 844]]) {
      await chrome.cdp("Emulation.setDeviceMetricsOverride", { width, height, mobile: true, deviceScaleFactor: 1 });
      const scenario = JSON.stringify({ scenario: "review-home", steps: [], auto: false });
      await chrome.cdp("Page.navigate", { url: page.address + "?" + encodeURIComponent(scenario) });
      await until('!!document.querySelector("#roomsBtn") && !!document.querySelector("#inns button img")');
      const menu = await run(`(() => {
        const {x,y,width,height} = document.querySelector("#roomsBtn").getBoundingClientRect();
        return {x:x+width/2,y:y+height/2};
      })()`);
      for (const type of ["mousePressed", "mouseReleased"]) {
        await chrome.cdp("Input.dispatchMouseEvent", { type, ...menu, button: "left", clickCount: 1 });
      }
      await until(`(() => {
        const img = document.querySelector('#inns button[aria-label="Home"] img');
        if (!img?.complete || !img.naturalWidth || !img.src.startsWith("data:image/svg+xml")) return false;
        const {x,y,width,height} = img.getBoundingClientRect();
        return x >= 0 && x + width <= innerWidth && !!document.elementFromPoint(x+width/2,y+height/2)?.closest('#inns button[aria-label="Home"]');
      })()`);
      await run(`Promise.allSettled(document.getAnimations()
        .filter(animation => Number.isFinite(animation.effect.getComputedTiming().endTime))
        .map(animation => animation.finished)).then(() => true)`);
      await shot(`${ref}-${width}-mock-home-menu`);
      console.log(`ok ${ref} ${width}px rendered Home rail logo after real menu click`);
    }
  } finally {
    await chrome.close();
    page.close();
  }
}
