---
type: handbook
title: "The Pony design system"
description: "Pony handbook. The Pony design system"
tags: [pony, handbook]
---
# The Pony design system

One set of tokens and building blocks for the site (prancingpony.chat) and the
chat room. Version 1. Open [`index.html`](../../../design/index.html) to see every token and
every block. Switch the palette, theme, density and motion at the top. It
needs no build step.

| File | What it holds |
| --- | --- |
| `tokens.css` | The single source: every token as a CSS custom property |
| `tokens.json` | The same values for tools (scripts, Figma, native clients) |
| `base.css` | Element defaults: body, headings, code, focus ring, icons, `.pony-tag`, `.pony-trim`, `.pony-night` |
| `components/*.css` | The building blocks, grouped as `actions`, `identity`, `chat`, `navigation` and `surfaces` |
| `pony.css` | Imports all of the above in order |
| `components.md` | What each block is for, its parts, the tokens it reads and its states |
| `assets/` | The mark and seven stock avatars from the brand kit |

`test/design-tokens.test.mjs` fails when `tokens.css` and `tokens.json`
disagree, when a palette misses a role, when text falls under 4.5:1 contrast
on any surface, when a block writes a raw colour or when a block reads a token
that does not exist. `test/no-comments.test.mjs` covers these files too.

## Three switches, independent of each other

All three are attributes. Set them on `<html>`, or on any element to scope
them to that element.

| Attribute | Values | Default |
| --- | --- | --- |
| `data-palette` | `great-hall`, `stone`, `dusk`, `moss`, `plum`, `ember` | `great-hall` |
| `data-theme` | `light`, `dark` | follows the system |
| `data-density` | `comfortable`, `compact` | `comfortable` |
| `data-motion` | `reduce` | follows the system |

A palette fills each colour role twice, once for light and once for dark,
with CSS `light-dark()`. The theme only sets `color-scheme`, so any palette
works in either theme without extra rules. Density changes sizes only and
never colour.

**The Great Hall** is the brand: parchment by day, dark wood by night, hearth
amber, a timber trim under headers and a hearth glow at the top of a room. It
is the site's look and one workspace theme among the others (D-32, D-33).
**Stone, Dusk, Moss, Plum and Ember** are calmer workspace palettes: plain
surfaces, layered like a chat app's rail, list and room, with one accent each.
Their glow is transparent and their trim is a 1px line.

## The rules

1. **Roles, never colours.** A block reads `--surface-raised`, `--text-muted`
   or `--accent`. It never writes `#e8912d`, `rgb()` or a `--pony-*` colour.
   The test refuses a raw colour in `base.css`, `components/` and the style
   page. If no role fits, add a role to every palette.
   Use `--border-control` for an input outline that identifies the control.
   It follows the active palette and is checked against the field and card surfaces.
2. **Brand constants are for the brand.** `--pony-*` colours and the night,
   parchment and code surfaces stay the same in every palette and theme. They
   are for illustration, avatar grounds and the site's scene bands. The
   `.pony-night` class and the `night` and `parchment` cards use them.
3. **States come from the platform.** Use `:hover`, `:focus-visible`,
   `:disabled`, `aria-pressed`, `aria-current="page"`, `aria-busy` and
   `aria-disabled` first. Use a `data-*` attribute only for what ARIA does not
   say: `data-kind`, `data-unread`, `data-continued` and `data-state`.
4. **One class per block, prefixed `pony-`.** Parts are `pony-block__part`.
   Variants are `data-kind`, sizes are `data-size`. Add-ons use the same
   classes and add none with the `pony-` prefix.
5. **Elevation is a shape plus a tint.** Write
   `box-shadow: var(--elevation-2) var(--shadow-tint)`. The shape tokens hold
   no colour, so a shadow follows the palette and the theme.
6. **Motion is short and stoppable.** Use the `--dur-*` and `--ease-*` tokens.
   A looping animation also sets `animation-play-state: var(--loop)`. With
   reduced motion every duration becomes `0.01ms` and `--loop` becomes
   `paused`.
7. **Compact is for pointer screens.** Compact rows are 32px tall, under the
   44px a finger needs. Offer it on desktop. On a phone keep comfortable.

## Token groups

| Group | Tokens |
| --- | --- |
| Colour roles (per palette) | `surface-page`, `-raised`, `-sunken`, `-sidebar`, `-rail`, `-note`, `-hover`, `-selected`, `-overlay`; `text`, `text-muted`, `text-link`, `text-on-accent`; `border`, `border-strong`; `accent`, `accent-hover`, `accent-edge`, `accent-soft`; `focus`, `positive`, `negative`; `glow`, `trim-start`, `trim-end`, `shadow-tint`; `trim-size` |
| Brand | `pony-*` colours; `surface-night`, `-night-raised`, `border-night`, `text-on-night`, `-muted`, `accent-on-night`; `surface-parchment`, `-parchment-deep`, `border-parchment`, `text-on-parchment`, `-muted`; `surface-code`, `text-code`, `-muted` |
| Type | `font-display` (Fraunces), `font-text` (Source Sans 3), `font-mono` (JetBrains Mono); site display sizes `text-h1` to `text-price`, `text-lede`, `text-body`; interface scale `text-2xs` 11 to `text-xl` 22; weights, leading, tracking, measure |
| Space | `space-1` 4px to `space-8` 64px; `section-y`, `gutter`, `container`, `header-h`; `rail-w`, `sidebar-w`, `panel-w` |
| Shape | `radius-xs` 3 to `radius-xl` 22, `radius-pill`, `radius-round`, `radius-device`; `line-*`; `focus-width`, `focus-offset` |
| Elevation | `elevation-1` to `elevation-3`, `elevation-glow` (shapes only) |
| Motion | `ease-reveal`, `-spring`, `-pop`, `-default`; `dur-hover`, `-panel`, `-line-in`, `-reveal`, `-firelight`; `loop` |
| Density | `density` (a multiplier), `control-h`, `control-pad-x`, `row-h`, `avatar-line`, `line-pad-y`, `line-gap`, `text-chat`, `rail-item`, `press-depth`, `pad-card` |

## Using it

**A plain page outside the inn** (an add-on screen in the chat page links no fonts; see below):

```html
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Fraunces:ital,opsz,wght@0,9..144,400..800;1,9..144,400..700&family=JetBrains+Mono:wght@400;600&family=Source+Sans+3:wght@400;600;700&display=swap">
<link rel="stylesheet" href="design/pony.css">
<button class="pony-button" data-kind="primary">Open an inn</button>
```

An add-on inside the chat page reads the page's tokens and classes. It loads
no copy of its own, so it follows the reader's palette, theme and density. The
chat page serves the three families itself, from `/app/vendor/` (see
`CONTRIBUTING.md`), and asks no other address for them, so an add-on there
links no fonts either.

**The site (Next.js):** import `tokens.css` once in the root layout, and
`base.css` and the component files where the blocks are used. With
`next/font`, set the three font tokens on the element that carries the font
variables, for example
`--font-display: var(--font-fraunces), Georgia, serif`.

**Preact (the chat page):** a component renders the block's markup and maps
its props to the attributes:
`<Button kind="primary">` renders `<button class="pony-button" data-kind="primary">`.
The Appearance view writes `data-palette`, `data-theme` and `data-density` on
`<html>`.

**Tools:** read `tokens.json`. Colour roles are under
`palettes.<name>.roles.<role>.light` and `.dark`. Everything else is under
`constants`, `density`, `narrow` and `reduced_motion`, named as in the CSS
without the leading `--`.

## Adding a palette

1. In `tokens.css`, copy the `[data-palette="dusk"]` rule, rename it and give
   every role a `light-dark(light, dark)` value. Keep the order of the roles.
2. Add the same palette to `palettes` in `tokens.json`, with a `label` and one
   line of `about`.
3. Add it to `PALETTES` in `index.html`, and to the table above.
4. Push. The test checks the two files match, that no role is missing and
   that text, muted text, links, positive and negative reach 4.5:1 on every
   surface, in light and dark.

Name a palette for something in the inn or its stock (stone, dusk, moss,
plum, ember). Never use a book or film name.

## Moving the site's tokens over

The site's `frontend/design/tokens.css` uses the same values under older names.
Rename them once, then delete the site's copy:

| Site | Here |
| --- | --- |
| `--bg`, `--card`, `--wash` | `--surface-page`, `--surface-raised`, `--surface-hover` |
| `--ink`, `--ink-2`, `--line`, `--link`, `--focus` | `--text`, `--text-muted`, `--border`, `--text-link`, `--focus` |
| `--amber`, `--glow` | `--accent` (the glow on night bands is `--accent-on-night`, and `--accent-hover` on buttons) |
| `--ember`, `--moss` | `--pony-ember`, `--pony-moss` (`--positive` for a state) |
| `--night`, `--night-2`, `--night-line`, `--on-dark`, `--on-dark-2` | `--surface-night`, `--surface-night-raised`, `--border-night`, `--text-on-night`, `--text-on-night-muted` |
| `--parch`, `--parch-2`, `--parch-ink`, `--parch-mute`, `--parch-line` | `--surface-parchment`, `--surface-parchment-deep`, `--text-on-parchment`, `--text-on-parchment-muted`, `--border-parchment` |
| `--code-bg`, `--code-ink`, `--code-mute` | `--surface-code`, `--text-code`, `--text-code-muted` |
| `--shadow`, `--shadow-deep`, `--shadow-tag` | `var(--elevation-2) var(--shadow-tint)`, `var(--elevation-3) …`, `var(--elevation-1) …` |
| `--shadow-button`, `--shadow-button-hover` | `.pony-button[data-kind="primary"]` |
| `--text-small`, `--text-tiny`, `--text-tag` | `--text-md`, `--text-sm`, `--text-xs` (within half a pixel) |
| `--weight-body`, `--weight-strong`, `--weight-h1`, `--weight-h2`, `--weight-h3`, `--weight-mono` | `--weight-regular`, `--weight-bold`, `--weight-bold`, `--weight-display`, `--weight-display`, `--weight-semibold` |
| `--radius-card`, `--radius-code`, `--radius-parchment`, `--radius-note`, `--radius-phone` | `--radius-lg`, `--radius-md`, `--radius-sm`, `--radius-xs`, `--radius-device` |

Every other site token keeps its name and value.
