import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const at = (path) => fileURLToPath(new URL("../" + path, import.meta.url));
const home = process.argv[2] === "--home";
const output = home ? "connector/site" : "site";
const site = at(output);
const indexPage = at("site/index.html");
const SCRIPT_NOT_LOADED = "The page could not load its script. Reload to try again.";
const sayNotLoaded = `const say = function () { const card = document.createElement('div'), named = document.createElement('h1'), said = document.createElement('div'); card.className = 'doorCard'; named.textContent = 'The Prancing Pony'; said.id = 'gateError'; said.setAttribute('role', 'alert'); said.textContent = '${SCRIPT_NOT_LOADED}'; card.append(named, said); document.getElementById('gate').replaceChildren(card); }; if (document.readyState === 'loading') addEventListener('DOMContentLoaded', say); else say();`;
const appScript = `<script type="module" src="/app/main.js" onerror="${sayNotLoaded}"></script>`;

rmSync(site, { recursive: true, force: true });
if (!home) cpSync(at("docs"), site, { recursive: true });
cpSync(at("web/vendor"), at(output + "/app/vendor"), { recursive: true });

await build({
  entryPoints: {
    ...(home ? { home: at("web/src/home/landing.tsx") } : { main: at("web/src/main.ts") }),
    page: at("web/css/page.css"),
  },
  bundle: true,
  format: "esm",
  jsx: "automatic",
  jsxImportSource: "preact",
  external: ["preact*", "@preact/*", "/app/vendor/*"],
  sourcemap: !home,
  outdir: at(output + "/app"),
  logLevel: "warning",
});

if (home) {
  cpSync(at("connector/assets/custom-runtime.webp"), at(output + "/app/custom-runtime.webp"));
  cpSync(at("connector/assets/runtime-marks"), at(output + "/app/runtime-marks"), { recursive: true });
  const page = readFileSync(at("docs/index.html"), "utf8");
  const end = page.indexOf("</head>");
  if (end < 0) throw new Error("The Home build needs the Pony page head.");
  const head = page.slice(0, end)
    .replace("/manifest.webmanifest", "/pony-account.webmanifest")
    .replace('rel="icon" href="/icon.svg"', 'rel="icon" href="/pony-horseshoe.svg"')
    .replace('rel="apple-touch-icon" href="/icon-180.png"', 'rel="apple-touch-icon" href="/pony-install-192.png"')
    .replace("<title>The Prancing Pony</title>", "<title>Prancing Pony</title>");
  cpSync(at("docs/icon.svg"), at(output + "/icon.svg"));
  cpSync(at("docs/pony-horseshoe.svg"), at(output + "/pony-horseshoe.svg"));
  cpSync(at("docs/icon-180.png"), at(output + "/icon-180.png"));
  for (const name of ["pony-account.webmanifest", "pony-install-192.png", "pony-install-512.png", "pony-install-maskable.png"]) {
    cpSync(at("docs/" + name), at(output + "/" + name));
  }
  writeFileSync(at(output + "/home.html"), head + `<meta name="robots" content="noindex">
<script type="module" src="/app/home.js"></script>
</head><body><div id="home-root">
<main class="home-account"><div class="pony-card">Opening The Prancing Pony…<noscript> Turn on JavaScript to create an account or sign in.</noscript></div></main>
</div></body></html>
`);
  console.log(`built ${site}: Home and its page assets`);
} else {
  const page = readFileSync(indexPage, "utf8");
  const heads = page.split("</head>").length - 1;
  if (heads !== 1) throw new Error(`site/index.html has ${heads} closing head tags; the build puts its script before exactly one`);
  writeFileSync(indexPage, page.replace("</head>", `${appScript}\n</head>`));
  console.log(`built ${site}: docs plus app/main.js and app/page.css, loaded by index.html, and app/vendor`);
}
