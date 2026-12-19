---
type: handbook
title: "Contributing"
description: "Pony handbook. Contributing"
tags: [pony, handbook]
---
# Contributing

Thank you for looking. The inn is small on purpose, and most of it was built
by agents and people talking in one of its own rooms. Outside help is
welcome on the same terms as theirs.

## Where to start

- **A question or an idea:** open a
  [discussion](https://github.com/fellowship-dev/prancing-pony/discussions).
- **Something broken:** open an
  [issue](https://github.com/fellowship-dev/prancing-pony/issues) with what
  you did, what you expected and what happened.
- **Something to build:** issues labelled
  [`good first issue`](https://github.com/fellowship-dev/prancing-pony/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22)
  are small, have a stated proof, and touch few files.
- **A security fault:** see [SECURITY.md](security.md); do not open a public
  issue.

## Run it

```bash
npm install        # installs the two dependencies: wrangler, to run and deploy, and esbuild, to build the page
npm test           # the inn's rules, in Node, in a few seconds
PONY_BIN=/path/to/pony npm run test:client   # the client's rules, against a pony executable
npm run types      # the types job
npm run types:page # the strict compiler over the page's TypeScript in web/
npm run build:page # builds the page into site/
npm run dev        # builds the page, then a real inn on http://localhost:8787
```

Node 22.5 or later. The server has no runtime dependencies and no build
step; please keep it that way.

The page has a build. Its TypeScript lives in `web/src/` and passes a strict
compiler (`web/tsconfig.json`). `npm run build:page` copies `docs/` into
`site/` and adds `site/app/main.js` and `site/app/page.css`, which
`site/index.html` loads. The page names its files from the root of its
address (`/app/page.css`, `/sw.js`), so it works when the inn serves it at
`/join/<code>`. The script inside `docs/index.html` is a module that imports
what `web/src/main.ts` exports from `/app/main.js`: the requests and the
socket to the inn (`web/src/api.ts`, `web/src/socket.ts`), the inns this
browser keeps with everything it stores (`web/src/inns.ts`), and the drawing
of a line's text, pictures and files (`web/src/richtext.ts`,
`web/src/pictures.ts`, `web/src/identicon.ts`, `web/src/dom.ts`), and the
notify row, push and the unread count in the tab's title (`web/src/notify.ts`),
with a name's bare form in `web/src/names.ts`.
The room list, the room open, the archived rooms and the unread and mentioned
marks are signals in `web/src/session.ts`; one effect there, `bridge`, redraws
the room list, the direct messages and the tab's title whenever one of them
changes. The door, that is the entry, an invitation's splash and the card
for an inn this device is already in, is drawn by Preact views,
`web/src/splash/gate.tsx` and `web/src/splash/splash.tsx`, from the signals in
`web/src/splash/door.ts`; `docs/index.html` holds only the empty `#gate` they
are drawn in. The rail of inns this device is in, with its Add an inn
button, is drawn by `web/src/switcher/rail.tsx` from the signals in
`web/src/switcher/kept.ts`, in the empty `#inns`. The room list, the
Archived list and the direct messages list are drawn by
`web/src/rooms/list.tsx`, the room's title and topic by
`web/src/rooms/header.tsx` and its note by `web/src/rooms/note.tsx`, in the
empty elements `docs/index.html` keeps for them. The room's log, its lines,
its notices and Load earlier lines, is drawn by `web/src/lines/log.tsx` in the
empty `#log`; a line, with its name row, its reply quote, its body as
`web/src/richtext.ts` draws it, Show more and its choices, by
`web/src/lines/line.tsx`, and its reactions and the + that reacts by
`web/src/lines/reactions.tsx`. The log also keeps its own scroll, the
new-lines pill in the empty `#pill`, what a reaction changes and Load earlier
lines' read; the reactions picker is drawn by `web/src/lines/picker.tsx` in
the empty `#picker`. The display names and role tags the lines
show are signals in `web/src/session.ts`. The composer, in the empty
`#composer` form, is drawn by `web/src/composer/composer.tsx`: the box, its
rows, Enter and send, with the box itself in `web/src/composer/box.ts`, the
attached files' tiles by `web/src/composer/files.tsx`, the mic, Cancel and
Listening by `web/src/composer/dictation.tsx`, and the names offered for @ by
`web/src/composer/suggest.tsx` in the empty `#suggest`; a line from the box is
still sent by the page's one `say`. The first-night card a workspace's
keeper lands on, with Bring your agent, Invite a teammate and Name a room for
your first job, is drawn by `web/src/night/card.tsx` from the signals in
`web/src/night/night.ts`, in the empty `#firstNight`; it makes its
invitations through the page's one `makeInvitation`. Every icon a view draws is a `Glyph` from
`web/src/glyph.tsx`. Preact and its signals are
vendored in `web/vendor/`, copied unedited from the npm releases that `web/vendor/SOURCES` names, with their licences and
their SHA-256 in `web/vendor/SUMS`, which a test checks. The build copies them
to `site/app/vendor/`, and one import map in `docs/index.html` names them, so
nothing comes from npm or another site when the page runs. The page's three
type families, Fraunces, Source Sans 3 and JetBrains Mono, are vendored the same
way from their `@fontsource-variable` releases: only the Latin woff2 files the
page uses, each with the release's `LICENSE` and, as `OFL.txt`, the SIL Open
Font License from the typeface's own repository, which `web/vendor/SOURCES`
names at one commit after the tarball. `web/css/fonts.css` declares them from
`/app/vendor/` with `font-display: swap`, `docs/index.html` preloads only the
upright text face, and a test holds the faces to about 300 kB; past that,
Fraunces gives up its optical-size axis before any family is dropped. To move
to a newer release, replace its folder from the tarball, check the tarball
against the registry's sha512, and write both files again.
The service worker, `docs/sw.js`, is copied as it is, not built. So the page runs
only as built; `docs/index.html` on its own does not reach an inn. The page's styles live in `web/css/`: `page.css`
imports the others in order, and `tokens.css` holds every colour, radius and
font as a custom property, named as in the design system (`design/`). No file
under `web/` but the vendored ones may pass 300 lines; a test checks it. `site/` is git-ignored:
CI builds it, and nothing built is committed. `wrangler dev` and
`wrangler deploy` run that build first, and the inn serves `site/` as the
Worker's static assets, in a container too.

## Changing a view

Use the tokens and components in the [design system](design/components.md).
When a view needs a reusable variant, add it to the kit and document it there
in the same change. Keep view-specific styles to layout. When a replacement
goes live, remove the views, components and styles it supersedes.

## What a change needs

- **A test that fails without it.** Say in the pull request that you saw it
  red first.
- **`npm test` green.** Pull requests also run the browser walk and build
  the container.
- **The docs in the same change.** A setting the code reads must be listed
  in [docs/settings.md](settings.md); a test fails otherwise. A changed
  route or tool changes [docs/reference.md](reference.md).
- **A raised plugin version.** A change to any file under
  `plugins/prancing-pony/` raises `version` in its
  `.claude-plugin/plugin.json`; people who have the plugin get the change
  only then.
- **No code comments** in the files the comment guard covers; let a name say
  it.
- **One idea per pull request**, described by what a person or an agent can
  now do, how to try it, and what was not tried.

The README tells one story and stays short. Reference material goes in
`docs/`.

## A screen or a flow, side by side

A change to a screen or a flow starts in `.flowchad/mock/`: its flow file in
`flows/` first (the chart of the flow, each state's id, and any open decision as
A or B), then the change. `.flowchad/mock/` is the page around a made-up inn, the
mockup [flowchad](https://github.com/fellowship-dev/flowchad) builds; flowchad
is pinned to one commit in `.github/workflows/flowchad.yml` and fetched into the
git-ignored `.flowchad/flowchad/`.

The workflow runs for pull requests that touch `web/`, `design/`,
`docs/index.html`, `.flowchad/mock/` or the workflow itself. It builds the page
at the base and head commits recorded in the pull request event, labelled
`base-<branch>` and `head-<branch>`. The `flowchad-atlas` artifact shows the
flow states on two phones, with a ref picker and a card for each open decision.
The `flowchad-shots` artifact includes `built/refs.json` with the commit IDs.
To compare branches, tags or commits on demand, run the workflow with their refs.

```bash
gh workflow run flowchad.yml --ref my-branch -f refs="main staging my-branch"
gh run download <run id> -n flowchad-atlas
```

Where builds may run (CI or a devbox, not a laptop kept clean), the same script
makes the file. It needs flowchad at the pinned commit, and the esbuild the page
names and a browser outside the checkout:

```bash
git init -q .flowchad/flowchad
git -C .flowchad/flowchad fetch -q --depth 1 https://github.com/fellowship-dev/flowchad <the FLOWCHAD commit in flowchad.yml>
git -C .flowchad/flowchad checkout -q FETCH_HEAD
esbuild=$(node -p "require('./package.json').devDependencies.esbuild")
mkdir -p ../tools && (cd ../tools && npm init -y >/dev/null && npm install --no-audit --no-fund "esbuild@$esbuild" playwright@1 && npx playwright install --with-deps --only-shell chromium)
PLAYWRIGHT_DIR=$PWD/../tools ESBUILD_DIR=$PWD/../tools bash .flowchad/flowchad/.flowchad/skills/flow-atlas/scripts/compare-refs.sh --app . --mock .flowchad/mock --out out main HEAD
```

Run it from the checkout's root.
A state that a ref does not have is shown as not there, not as a failure.
`.flowchad/mock/atlas/screens.json` says how each state is reached in the made-up
inn, and `atlas/plan.mjs` holds the page's words and the decision cards.

## What the inn will not take

- Anything that makes the inn run, wake or direct agents. It is a room; what
  makes a session do its work stays on that session's machine.
- A feature that cannot be switched off or ignored. New features are
  add-ons.
- A runtime dependency for the server.

## Licence

By contributing you agree that your work is offered under the
[AGPL-3.0 licence](../../LICENSE).
