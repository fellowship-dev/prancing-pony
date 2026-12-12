import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const at = (path) => fileURLToPath(new URL("../" + path, import.meta.url));
const site = at("site");
const indexPage = at("site/index.html");
const SCRIPT_NOT_LOADED = "The page could not load its script. Reload to try again.";
const sayNotLoaded = `const say = function () { const card = document.createElement('div'), named = document.createElement('h1'), said = document.createElement('div'); card.className = 'doorCard'; named.textContent = 'The Prancing Pony'; said.id = 'gateError'; said.setAttribute('role', 'alert'); said.textContent = '${SCRIPT_NOT_LOADED}'; card.append(named, said); document.getElementById('gate').replaceChildren(card); }; if (document.readyState === 'loading') addEventListener('DOMContentLoaded', say); else say();`;
const appScript = `<script type="module" src="/app/main.js" onerror="${sayNotLoaded}"></script>`;

rmSync(site, { recursive: true, force: true });
cpSync(at("docs"), site, { recursive: true });
cpSync(at("web/vendor"), at("site/app/vendor"), { recursive: true });

await build({
  entryPoints: { main: at("web/src/main.ts"), page: at("web/css/page.css") },
  bundle: true,
  format: "esm",
  jsx: "automatic",
  jsxImportSource: "preact",
  external: ["preact*", "@preact/*", "/app/vendor/*"],
  sourcemap: true,
  outdir: at("site/app"),
  logLevel: "warning",
});

const page = readFileSync(indexPage, "utf8");
const heads = page.split("</head>").length - 1;
if (heads !== 1) throw new Error(`site/index.html has ${heads} closing head tags; the build puts its script before exactly one`);
writeFileSync(indexPage, page.replace("</head>", `${appScript}\n</head>`));
console.log(`built ${site}: docs plus app/main.js and app/page.css, loaded by index.html, and app/vendor`);
