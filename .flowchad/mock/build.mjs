#!/usr/bin/env node
// build.mjs — build The Prancing Pony's chat page around the made-up inn, into one
// folder that needs no server of its own:
//
//   ESBUILD_DIR=<folder with the Pony's esbuild> node build.mjs --app <checkout of fellowship-dev/prancing-pony> --out <folder>
//
// --app may be any ref's worktree (flowchad's refs.mjs makes one per ref): this file,
// the made-up inn and flowchad's runtime are the ones beside it, so every ref is built alike.
//
// It does what the Pony's own web/build.mjs does, from the same files and with the
// same tool: docs/index.html with its script, web/src, web/css and the Preact and
// fonts they keep in the repository. Only here it all becomes one classic script and
// one style sheet, since a sandboxed frame without an origin loads neither modules
// nor fonts from a file. Writes app.html, app.js, app.css and NOTICES.txt.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const given = (name) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? null : process.argv[i + 1]; };
if (!given('app') || !given('out')) { process.stderr.write('usage: build.mjs --app <checkout> --out <folder>\n'); process.exit(2); }
const root = fs.realpathSync(given('app')); const out = path.resolve(given('out'));
const { build } = createRequire(path.join(process.env.ESBUILD_DIR || process.cwd(), 'noop.js'))('esbuild');

let page = fs.readFileSync(path.join(root, 'docs/index.html'), 'utf8');
// exactly one, or the page is no longer what this was written for
function cut(what, pattern, by = '') {
  const found = [...page.matchAll(new RegExp(pattern, 'g'))];
  if (found.length !== 1) throw new Error(`docs/index.html has ${found.length} of: ${what}`);
  page = page.replace(found[0][0], () => by); return found[0][1];
}
const script = cut('its script', '<script type="module">([\\s\\S]*?)</script>', '<script src="app.js"></script>');
const { imports } = JSON.parse(cut('an import map', '<script type="importmap">([\\s\\S]*?)</script>'));
cut('its style sheet', '<link rel="stylesheet" href="/app/page.css">', '<link rel="stylesheet" href="app.css">');
for (const rel of ['manifest', 'icon', 'apple-touch-icon', 'preload']) cut(rel, `<link rel="${rel}"[^>]*>\\n`);
cut('a character set', '<meta charset="utf-8">', '<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="connect-src \'none\'">');

// the page names its files as the inn serves them
const served = (name) => (name === '/app/main.js' ? path.join(root, 'web/src/main.ts') : name.startsWith('/app/vendor/') ? path.join(root, 'web', name.slice(5)) : null);
const asServed = {
  name: 'as the inn serves it',
  setup(b) {
    b.onResolve({ filter: /^pony:page$/ }, () => ({ path: 'docs/index.html', namespace: 'page' }));
    b.onLoad({ filter: /.*/, namespace: 'page' }, () => ({ contents: script, loader: 'js', resolveDir: root }));
    b.onResolve({ filter: /^pony:runtime-marks$/ }, () => ({ path: 'runtime-marks', namespace: 'runtime-marks' }));
    b.onLoad({ filter: /.*/, namespace: 'runtime-marks' }, () => {
      const dir = path.join(root, 'connector/assets/runtime-marks');
      const images = fs.existsSync(dir) ? fs.readdirSync(dir).filter((file) => file.endsWith('.png')) : [];
      const marks = Object.fromEntries(images.map((file) => [
        '/app/runtime-marks/' + file,
        'data:image/png;base64,' + fs.readFileSync(path.join(dir, file), 'base64'),
      ]));
      return { contents: 'export default ' + JSON.stringify(marks), loader: 'js' };
    });
    b.onResolve({ filter: /^pony:(home|account-mark|custom-runtime|icon)$/ }, ({ path: name }) => ({
      path: path.join(root, {
        'pony:home': 'web/src/home/landing.tsx',
        'pony:account-mark': 'docs/pony-horseshoe.svg',
        'pony:icon': 'docs/icon.svg',
        'pony:custom-runtime': 'connector/assets/custom-runtime.webp',
      }[name]),
    }));
    b.onResolve({ filter: /^(\/app\/|@?preact(\/|$))/ }, ({ path: name }) => { const file = served(imports[name] || name); return file ? { path: file } : null; });
  },
};
fs.rmSync(out, { recursive: true, force: true });
const { metafile } = await build({
  entryPoints: [{ in: path.join(here, 'entry.js'), out: 'app' }, { in: path.join(root, 'web/css/page.css'), out: 'app' }],
  bundle: true, format: 'iife', jsx: 'automatic', jsxImportSource: 'preact', loader: { '.woff2': 'dataurl', '.svg': 'dataurl', '.webp': 'dataurl' },
  plugins: [asServed], outdir: out, absWorkingDir: root, metafile: true, logLevel: 'warning',
});
fs.writeFileSync(path.join(out, 'app.html'), page);

// The licence of everything that went in. Code and fonts of others lie in folders of
// their own, each with its licence; one without it stops the build.
const others = [...new Set(Object.keys(metafile.inputs).map((f) => f.match(/^web\/vendor\/([^/]+)\//)?.[1]).filter(Boolean))].sort();
const parts = [['The Prancing Pony (AGPL-3.0-only)', fs.readFileSync(path.join(root, 'LICENSE'), 'utf8')]];
for (const name of others) {
  const dir = path.join(root, 'web/vendor', name); const { name: full, version, license } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  parts.push([`${full} ${version} (${license})`, ['LICENSE', 'OFL.txt'].filter((f, i) => !i || fs.existsSync(path.join(dir, f))).map((f) => fs.readFileSync(path.join(dir, f), 'utf8').trim()).join('\n\n')]);
}
parts.push(['flowchad: what drives the page (MIT)', fs.readFileSync(path.join(here, '../flowchad/LICENSE'), 'utf8')]);
fs.writeFileSync(path.join(out, 'NOTICES.txt'), `This page is a mockup. It holds the code below, each part under its own licence.

The source of the whole: https://github.com/fellowship-dev/prancing-pony at
${execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()}, with the made-up inn in its
.flowchad/mock/, and https://github.com/fellowship-dev/flowchad at
${execFileSync('git', ['-C', path.join(here, '../flowchad'), 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()}.

${parts.map(([name, text]) => `${'='.repeat(72)}\n${name}\n${'='.repeat(72)}\n\n${text.trim()}\n`).join('\n')}`);
process.stdout.write(`${out}: ${parts.length} licences\n`);
