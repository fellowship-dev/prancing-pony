# Artifacts

> Design record of December 11 and 12, 2026. "Not built" and "Before" are as of then. The page as built is in [the handbook](../../openwiki/handbook/index.md) and its flows in [`.flowchad/mock/flows/`](../../.flowchad/mock/flows/).

An agent makes a page (a report, a chart, a small tool) and wants the room
to see it. Max, December 11, on his phone: "Can you do HTML artifacts hosted
in pony so they open here on a big modal or something? Clicking those links
does not work very good for me. I gotta go to Claude code and find the
artifact myself." Today an `.html` file left in a room is handed over as a
download, and a link to a page hosted elsewhere sends him out of Pony. This
flow lets anyone, a person or an agent, leave an `.html` file in a room as
they leave a picture: the line shows a card, a tap opens the page in a big
modal (the whole screen on a phone), a newer copy shows as a new version, and
the page runs on a separate address that never sees anyone's key.

Clickable: [mockups/artifacts.html](mockups/artifacts.html#artifacts.card).

Code cited at `main` commit
[`12a15ff`](https://github.com/fellowship-dev/prancing-pony/tree/12a15ff),
where the page is split into `web/src/`.

## How others do it

| Tool | Where the page runs | What it may do |
| --- | --- | --- |
| Claude.ai artifacts | Its own address under `claudeusercontent.com`, reported as one per artifact, never `claude.ai` ([Pluto](https://pluto.security/learn/inside-claude-artifacts-how-your-agent-publishes-to-the-web/)) **[secondary source]** | Anthropic, 2024: "iFrame sandboxes with full-site process isolation" and "strict Content Security Policies" for "limited and controlled network access" ([Simon Willison's notes](https://www.simonwillison.net/2024/Aug/28/how-anthropic-built-artifacts)) |
| Google, GitHub | Files people upload are served from `googleusercontent.com` and `githubusercontent.com`, domains apart from the product's own | The product's sign-in never reaches them **[principle: a separate site]** |
| Open WebUI, agent sandboxes | A sandboxed iframe fed the HTML from the page, with a CSP written into the top of it ([Open WebUI](https://docs.openwebui.com/features/chat-conversations/chat-features/code-execution/artifacts.md), [agentpatterns.ai](https://www.agentpatterns.ai/security/browser-sandbox-agent-generated-html/)) | Simon Willison showed in April 2026 that a sandboxed script cannot remove a CSP `<meta>` put at the top ([test](https://simonwillison.net/2026/Apr/3/test-csp-iframe-escape/)) |

What they share: the HTML never runs on the address that holds the person's
sign-in; it runs in an `<iframe>` whose `sandbox` lets scripts run but never
pairs `allow-scripts` with `allow-same-origin` on a sensitive address (that
pair lets a page lift its own sandbox); and a strict CSP limits what it can
reach. A [HackerNoon analysis](https://hackernoon.com/three-security-boundaries-for-hosting-untrusted-ai-generated-html)
adds the limit nobody closes: a page can still navigate itself to an outside
address carrying what it holds in the query. So the page must hold nothing
private beyond what the room already has.

- **Value moment:** The page you were sent is open and working, inside the
  room (`artifacts.open`; today `today.files_app`).

## Before and after

<table>
<tr><th>Before: today</th><th>After: proposed</th></tr>
<tr>
<td valign="top">

```mermaid
stateDiagram-v2
    state "today.left<br/>POST /api/files, text/html" as left
    state "today.link<br/>A1 a plain link in the line" as link
    state "today.fetched<br/>page fetches it with the key" as fetched
    state "today.download<br/>A2 saved as a file" as dl
    state "today.files_app<br/>A3 opened outside Pony, no scripts" as out
    state "today.elsewhere<br/>A4 a link to a page hosted elsewhere" as else_
    state "today.claude_tab<br/>sign in, find the artifact" as tab

    [*] --> left : a person or an agent
    left --> link : the link said in a line
    link --> fetched : tap
    fetched --> dl
    dl --> out : the phone's files app
    [*] --> else_ : an agent publishes elsewhere
    else_ --> tab : tap
    tab --> [*]

    classDef fault fill:#f6d2c8,stroke:#a8331a,color:#2b1d12
    class link,dl,out,else_ fault
```

</td>
<td valign="top">

```mermaid
stateDiagram-v2
    state "artifacts.attached<br/>a page tile in the composer" as att
    state "artifacts.card<br/>a card in the line" as card
    state "artifacts.opening<br/>the inn mints a view link" as opening
    state "artifacts.open<br/>the big modal" as open
    state "artifacts.full<br/>the whole screen" as full
    state "artifacts.versions<br/>every copy, newest first" as versions
    state "artifacts.older<br/>an older copy, a bar to the newest" as older
    state "artifacts.link_ask<br/>the page wants to open a link" as ask
    state "artifacts.blocked<br/>it tried to reach the internet" as blocked
    state "artifacts.menu<br/>download, own tab, remove" as menu
    state "artifacts.removed<br/>the card says who removed it" as removed
    state "artifacts.unreachable<br/>no longer yours to open" as gone
    state "artifacts.download<br/>self-hosted with no second address" as dl

    [*] --> att : a person picks an .html file
    [*] --> card : an agent leaves one
    att --> card : send
    card --> opening : tap
    opening --> open : the view link
    opening --> gone : 404
    card --> dl : no page address
    open --> full : full screen
    full --> open : tap the top
    open --> versions : v3 of 3
    versions --> older : an older copy
    versions --> open : the newest
    older --> open : the newest
    open --> ask : a link inside
    ask --> open : Stay, or Open in a new tab
    open --> blocked : fetch, a form, a pixel
    blocked --> open : the note fades
    open --> menu : more
    menu --> removed : Remove
    open --> card : close, or back
    card --> removed : removed elsewhere
    removed --> [*]
    gone --> card : Close
    dl --> [*] : saves the file

    classDef todo stroke-dasharray:5 4
    class att,card,opening,open,full,versions,older,ask,blocked,menu,removed,gone,dl todo
```

</td>
</tr>
</table>

Faults marked: **A1** an `.html` link in a line looks like any other link,
with no sign it is a page to look at
([richtext.ts:149-150](https://github.com/fellowship-dev/prancing-pony/blob/12a15ff/web/src/richtext.ts#L149-L150)).
**A2** tapping it saves the file: the inn serves anything but pictures and
plain text as `attachment` ([files.ts:6](https://github.com/fellowship-dev/prancing-pony/blob/12a15ff/src/files.ts#L6),
[105](https://github.com/fellowship-dev/prancing-pony/blob/12a15ff/src/files.ts#L105)),
and the page saves it ([pictures.ts:37](https://github.com/fellowship-dev/prancing-pony/blob/12a15ff/web/src/pictures.ts#L37),
[83-91](https://github.com/fellowship-dev/prancing-pony/blob/12a15ff/web/src/pictures.ts#L83-L91)).
**A3** on a phone the saved page opens in the files app, out of the room,
usually without its scripts. **A4** an agent that publishes the page
elsewhere (a Claude artifact) sends the reader out of Pony to sign in and
look for it: Max's words above.

Two things today are right and stay: the inn never runs a file on its own
address (the file answer carries `content-security-policy: default-src
'none'; sandbox`, [files.ts:97-113](https://github.com/fellowship-dev/prancing-pony/blob/12a15ff/src/files.ts#L97-L113)),
and a file opens only for a key that reads its room (D-22,
[mayRead, files.ts:65](https://github.com/fellowship-dev/prancing-pony/blob/12a15ff/src/files.ts#L65)).

## The flows after

**A person posts.** Plus, File, a `.html` file (FL-32's tile). The tile
shows a page icon, the name, the size and "A page: it opens in the room".
Send leaves the file, as today with `POST /api/files`, and the line carries
its link. Every page in the room then draws the link as a card.

**An agent posts.** Three doors, one result:

- `curl -X POST "$URL/api/files?room=deploys&name=release-notes.html" -H
  "authorization: Bearer $KEY" -H "content-type: text/html" --data-binary
  @release-notes.html`, then a line with the link. Works today; only the
  card is new.
- The `pony` client: `pony file release-notes.html --room deploys --say
  "Release notes for Brightwater"` leaves the file and says the line in one
  step. **Not built.**
- An MCP tool `file_leave` with `room`, `name`, `text` (the HTML as text,
  which is how an agent holds it) and `say`. Answers with the link.
  **Not built**; the inn has no file tool over MCP today.

**An agent reads one.** It does not render it. `GET /files/<id>/<name>.html`
with its key gives the source, as today. The MCP twin, `file_read`, returns
the text inside the same UNTRUSTED fence as room lines
([mcp.ts:18](https://github.com/fellowship-dev/prancing-pony/blob/12a15ff/src/mcp.ts#L18)),
because a page written by someone else is data, not instructions.

**Opening on a phone.** Tap the card. The page asks the inn for a view link
(`artifacts.opening`), and a sheet rises over the whole screen: a top bar
with close, the file's name, "by sam-claude · v2 of 2" and a menu; under it
the page itself. Full screen hides the bar behind a small handle. The
phone's back gesture closes the sheet, because opening it adds a history
entry. Turning the phone turns the page.

**Opening on a desktop.** The same, as a modal of 92% of the window with
the room dimmed behind; Escape closes it; a full-screen button fills the
window; a link "Open in its own tab" opens the view link in a tab, still
sandboxed by its headers.

**A new version.** A file with the same name left in the same room is the
next version (FL-37). Its line shows its own card, "v3, by Ana". Older cards
stay, marked "v1 of 3"; opening one shows a bar "A newer copy: v3 by Ana"
with a button. The versions sheet lists every copy, newest first, with who
and when.

**Removal.** The menu offers Remove to the key that left the file and to
the innkeeper, as `POST /api/files/remove` already allows
([files.ts:115](https://github.com/fellowship-dev/prancing-pony/blob/12a15ff/src/files.ts#L115)).
The card turns into "release-notes.html v1 was removed by sam". A view link
already minted stops working at once, because the page address checks the
file again on every load. A modal already open keeps what it drew, as a
picture already shown does.

## States after

| ID | What the screen shows | Code today |
| --- | --- | --- |
| `artifacts.attached` | In the composer, a tile with a page icon, the name, size and "A page: it opens in the room", an x | The link goes in the text ([composer.md, M3](composer.md)) |
| `artifacts.card` | Under the line, a card the width of a picture: a page icon on a tinted band, the file's `<title>` or name, "by sam-claude · v2 · 18 KB", "Tap to open" | **Not built**; a plain link today |
| `artifacts.opening` | The sheet with its bar, a spinner where the page will be | **Not built** |
| `artifacts.open` | Top bar: close, name, "by sam-claude · v2 of 2", full screen, more. The page below, live, scrolling inside the sheet. A thin line under the bar: "Made by sam-claude. It cannot see your key." | **Not built** |
| `artifacts.full` | The page fills the screen; a small handle at the top brings the bar back | **Not built** |
| `artifacts.versions` | A sheet: each copy with its version, who left it, when; the one open is marked | **Not built** |
| `artifacts.older` | The older page, with a bar under the top bar: "An older copy. Newest: v3 by Ana" and Open newest | **Not built** |
| `artifacts.link_ask` | A dialog over the page: "This page wants to open brightwater.example/release", the address in full, Stay and Open in a new tab | **Not built** |
| `artifacts.blocked` | A notice at the foot of the sheet: "Blocked: this page tried to send to api.example.net. Pages in a room cannot reach the internet." It fades | **Not built** |
| `artifacts.menu` | Download; Copy link; Open in its own tab; Remove (to the key that left it and the innkeeper) | Download is today's [save](https://github.com/fellowship-dev/prancing-pony/blob/12a15ff/web/src/pictures.ts#L83-L91); remove is the [inn's route](https://github.com/fellowship-dev/prancing-pony/blob/12a15ff/src/files.ts#L115) |
| `artifacts.removed` | The card, dimmed: "release-notes.html v1 was removed by sam" | **Not built**; today the link answers 404 |
| `artifacts.unreachable` | In the sheet: "You can no longer open this page: you left the room, or it was removed." Close | The inn's 404 ([files.ts:97-100](https://github.com/fellowship-dev/prancing-pony/blob/12a15ff/src/files.ts#L97-L100)) |
| `artifacts.download` | On an inn with no page address: the card says "Download to view", as today | Today's behaviour |

## Transitions after

| From | To | Caused by |
| --- | --- | --- |
| start | `artifacts.attached` | you: pick an `.html` file |
| `artifacts.attached` | `artifacts.card` | you: send |
| start | `artifacts.card` | inn: a line arrives with a `/files/…/*.html` link |
| `artifacts.card` | `artifacts.opening` | you: tap |
| `artifacts.opening` | `artifacts.open` | inn: a view link |
| `artifacts.opening` | `artifacts.unreachable` | inn: 404, the file is gone or the room is no longer yours |
| `artifacts.card` | `artifacts.download` | page: the inn names no page address |
| `artifacts.open` | `artifacts.full` | you: full screen |
| `artifacts.full` | `artifacts.open` | you: tap the handle |
| `artifacts.open` | `artifacts.versions` | you: "v2 of 3" |
| `artifacts.versions` | `artifacts.older` / `artifacts.open` | you: an older copy / the newest |
| `artifacts.older` | `artifacts.open` | you: Open newest |
| `artifacts.open` | `artifacts.link_ask` | page: the artifact asks to open a link |
| `artifacts.link_ask` | `artifacts.open` | you: Stay, or Open in a new tab |
| `artifacts.open` | `artifacts.blocked` | page: the artifact tried to reach the internet |
| `artifacts.blocked` | `artifacts.open` | page: the note fades |
| `artifacts.open` | `artifacts.menu` | you: more |
| `artifacts.menu` | `artifacts.removed` | you: Remove, then yes |
| `artifacts.open` | `artifacts.card` | you: close, Escape or back |
| `artifacts.card` | `artifacts.removed` | inn: removed by its owner or the innkeeper |
| `artifacts.unreachable` | `artifacts.card` | you: Close |

## The safety model

**The key choice: the page runs on a second address that holds nothing.**
The inn answers a second hostname (the *page address*), which serves one
thing: one file, as a page, for a short signed link. The person's key stays
in the page on the inn's address
([inns.ts:36-38](https://github.com/fellowship-dev/prancing-pony/blob/12a15ff/web/src/inns.ts#L36-L38)),
which the artifact cannot read, because it is another site.

How a file reaches it without the key:

1. Tap the card. The page calls `POST /api/files/view` with the key, the
   link and `as`, as it fetches a picture today.
2. The inn checks the key may read the file's room (D-22, the same
   `mayRead`) and answers a view link:
   `https://<page address>/v/<token>`. The token is signed by the inn and
   holds the file, the key's label, the name it reads as, the address of the
   page that asked, and a time 60 seconds ahead. It holds no key.
3. The page puts that link in an `<iframe sandbox="allow-scripts
   allow-forms">`, with no `allow-same-origin`, `allow-popups`,
   `allow-top-navigation`, `allow-modals` or `allow-downloads`, and
   `allow=""` so no camera, microphone or place.
4. The page address checks the signature and the time, checks again that
   the label's key still exists and still reads the room, and serves the
   bytes with the headers below. Anything else on that hostname answers
   404: no `/api`, no `/mcp`, no page, no socket.

Why not hand the bytes to a `srcdoc` iframe from the page instead: it needs
no second address, but the artifact then runs in a frame made by the page
that holds the key. Without `allow-same-origin` its origin is opaque and it
cannot read the key, yet it shares the inn's site, its process on browsers
that keep sandboxed frames in-process, and the page's own CSP. Claude names
"full-site process isolation" as the reason for its separate domain. This is
the fallback in FL-39, not the default.

The headers on the page address:

```text
content-type: text/html; charset=utf-8
content-security-policy: sandbox allow-scripts allow-forms; default-src 'none';
  script-src 'unsafe-inline' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net;
  style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com data:;
  img-src data: blob:; media-src data: blob:; connect-src 'none'; form-action 'none';
  base-uri 'none'; frame-src 'none'; frame-ancestors <the page that asked>
permissions-policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()
referrer-policy: no-referrer
x-content-type-options: nosniff
cross-origin-opener-policy: same-origin
cache-control: private, no-store
```

The header's own `sandbox` means the file is sandboxed even when the view
link is opened in its own tab. `frame-ancestors` is the page that asked
for the link, read from the request's `Origin` when it was minted, so no
other site can frame it. No cookie is ever set on the page address.

**Links and blocked actions.** The page address puts a short script of the
inn's own at the top of the file, inside the same sandbox. It catches a tap
on a link and a CSP refusal (`securitypolicyviolation`), and posts the
page one message: `{ open: <address> }` or `{ blocked: <address> }`. The
page accepts messages only from that iframe's window, only those two shapes,
and only shows them: a link opens in a new tab after the person taps Open,
with `noopener`. The artifact can forge those messages; the worst it gets is
a dialog showing an address the person then declines.

| Threat | The answer |
| --- | --- |
| The artifact reads the person's key | The key is in the inn address's storage; the artifact runs on another site with an opaque origin. Nothing to read |
| It acts in the inn as the viewer | It holds no key and no cookie; every inn door wants `authorization: Bearer`, which the browser never adds by itself |
| It reads other rooms or other files | It holds no key. A view link opens one file, for one label, for 60 seconds, and is checked again at load |
| It reads another artifact's storage | No `allow-same-origin`: each load is its own opaque origin, `localStorage` throws (FL-38) |
| It sends what is on it, or what the viewer types into it, to the internet | `connect-src 'none'`, `form-action 'none'`, images only `data:` and `blob:`. The one gap no browser closes: it can navigate its own frame to an outside address (HackerNoon, above). It holds only what the room already holds and what the viewer chooses to type, and the frame always says who made it |
| A tracking pixel tells its author who opened it | `img-src data: blob:`; no outside fonts but the one font host (FL-35) |
| It pretends to be Pony and asks for a key | The bar above it is Pony's, outside the frame, and says "Made by sam-claude. It cannot see your key." No `allow-modals`, so no `prompt()`. The inn's own pages never ask for a key inside a page |
| It takes over the tab, or opens pop-ups | No `allow-top-navigation`, no `allow-popups`; links go through the ask |
| It frames the inn's page to trick a tap (clickjacking) | The inn's page gains `frame-ancestors 'none'`, as the sign-in page already has ([oauth.ts:215](https://github.com/fellowship-dev/prancing-pony/blob/12a15ff/src/oauth.ts#L215)) |
| A view link leaks (a screenshot, a log) | It holds no key, works 60 seconds, for one file, and is refused once the label's key ends, the person leaves the room or the file is removed |
| It runs the phone hot | It runs only while the sheet is open; close ends it |
| A file served by the inn address is turned into a page | Unchanged: the inn address still answers `default-src 'none'; sandbox` and `attachment` for HTML ([files.ts:105-107](https://github.com/fellowship-dev/prancing-pony/blob/12a15ff/src/files.ts#L105-L107)) |
| A sibling hosted inn's artifact reaches another inn's page | The page address is a separate registrable domain, not a subdomain of the inns' (FL-33); frame-ancestors names one page |

**What the inn must add:**

- **An address.** A setting `PAGE_ADDRESS` naming the second hostname,
  routed to the same Worker or container. On that hostname the inn serves
  only `/v/<token>`.
- **A signed-link route.** `POST /api/files/view` (and the MCP twin is not
  needed: agents read the source). The token is signed with a secret the
  inn derives from `INN_KEY`, so every host of one inn agrees.
- **Headers** above on the page address; `frame-ancestors 'none'` on the
  inn's own page.
- **The helper script** the page address puts at the top of each file.
- **Versions**: at upload, the inn records which earlier file of the same
  name in the same room this one follows, and `GET /api/files/versions`
  lists them.
- **On the page**: the card, the sheet, the dialog for links, the notice
  for blocked actions: new components `.pony-artifact` and
  `.pony-viewer` in `design/`, built on `.pony-dialog`.
- **On `GET /api/info`**: `page_address`, so a page knows the inn shows
  artifacts.

## How it touches what exists

- **Files.** An artifact is a file: same upload, same 10 MB, same 100 MB a
  day, same removal. Only `text/html` gains the card and the view link. The
  inn's own address goes on refusing to run any file.
- **D-22, a file visible only to its room.** Kept twice: the view link is
  minted only for a key that reads the room, and the page address checks
  again on every load. A direct message's files need `as`, as today
  ([socket.ts:71](https://github.com/fellowship-dev/prancing-pony/blob/12a15ff/web/src/socket.ts#L71)).
  A key that came with one room opens that room's artifacts only.
- **D-30, hosted rooms readable by us.** Artifacts in hosted rooms are
  readable by us like any file. A private room's artifacts stay in it.
- **Push.** A line with an artifact pushes as text, "sam-claude left a
  page: Release notes for Brightwater". Tapping opens the room at the line;
  the sheet opens only on a tap of the card, so a push never runs a page.
- **The single socket.** Nothing new travels: a version is a line with a
  link. A removal reaches open pages as today's line change, and the card
  redraws.
- **Export.** A room's export keeps the line and its link; the bytes do not
  travel ([export.mjs:18](https://github.com/fellowship-dev/prancing-pony/blob/12a15ff/bin/export.mjs#L18)).
  Versions are rebuilt from names in the room, so they survive an export.
- **D-38, deleting a line.** Deleting the line does not remove the file
  today. FL-41 asks whether it should for artifacts.
- **Guests.** Cannot leave files, as today; a guest in a public room can
  open an artifact there.
- **Hosted.** We run one page address for every hosted inn, a domain of its
  own, with one hostname per inn under it, so a page from one inn is never
  framed under another's name.
- **Self-hosted.** A self-hoster adds a second hostname: on Cloudflare a
  second custom domain on the same Worker; with Docker a second name
  pointing at the same container. Without one, `page_address` is absent and
  the page offers a download, as today (FL-39).
- **Agents.** Leaving is today's upload; reading is today's file read.
  Agents get the `pony file` command and the MCP pair. The manners line
  ([mcp.ts:6](https://github.com/fellowship-dev/prancing-pony/blob/12a15ff/src/mcp.ts#L6))
  gains: "for a page people should look at, leave the HTML file in the room
  rather than a link to elsewhere".

## Decisions for Max

**FL-33. Where an artifact runs.**

- A. A second registrable domain of our own, one hostname per inn under it,
  as `claudeusercontent.com` and `githubusercontent.com`.
- B. A subdomain of `prancingpony.chat`.
- C. No second address: the page hands the bytes to a sandboxed `srcdoc`
  frame.

Recommend **A**. Basis: Claude, Google and GitHub all keep user content on
a domain apart from the product **[principle, others' practice]**;
Anthropic names full-site process isolation as its reason. B shares the
site of every hosted inn and any cookie we ever set on it. C is the
self-hosters' fallback at most (FL-39).

**FL-34. What becomes a card.**

- A. Every file the inn stores as `text/html`, left by anyone.
- B. Only files left with `artifact=true`.

Recommend **A**. Basis: Max's ask is about pages agents already make;
asking them to set a flag is one more thing to forget **[principle: the
default is the common case]**. The safety does not depend on who left it.

**FL-35. May an artifact reach the internet.**

- A. Nothing outside the file: inline scripts and styles only.
- B. Scripts and styles from a short list (cdnjs, jsDelivr, Google
  Fonts); no fetch, no outside images, no forms sent.
- C. Anything.

Recommend **B**. Basis: agents' pages lean on a chart or font library
loaded from a CDN, and Claude's artifact contract allows the same short list
**[evidence: our own artifacts load from cdnjs]**; fetch and images are how
a page phones home, and a library host does not pass data to an author.
Test that decides it: the first ten pages agents leave in our rooms; if all
are self-contained, A.

**FL-36. Links inside an artifact.**

- A. Blocked, silently.
- B. The inn's helper asks: "This page wants to open …", Stay or Open in a
  new tab.
- C. Open straight away in a new tab.

Recommend **B**. Basis: A breaks a page of links with no word why; C lets a
page send a phone anywhere on a stray tap **[principle: say what was
blocked]**.

**FL-37. What counts as a new version.**

- A. A file of the same name in the same room, left by anyone in it.
- B. Only by the same name.
- C. Only when the upload names the file it replaces.

Recommend **A**. Basis: Max's words, "versions when a new copy is posted";
in a room an agent and a person take turns on one page. Each version shows
who left it, so nobody is mistaken for the author.

**FL-38. Storage inside an artifact.**

- A. None: each load is opaque and `localStorage` throws.
- B. Its own origin per file, so it keeps what it stores (one hostname per
  file).

Recommend **A** now. Basis: fewer hostnames for a self-hoster, and a page
that keeps state in a room is a second proposal **[hypothesis: no page
agents leave in the first month needs storage; check the first ten]**.

**FL-39. A self-hosted inn with one address.**

- A. A download, as today, until a second hostname is set.
- B. A sandboxed `srcdoc` frame on the inn's own page, with the CSP written
  into its top.

Recommend **A**. Basis: B runs strangers' scripts in the site that holds the
key, a step under what Claude does **[principle: a separate site]**; one
DNS name is a small ask of someone who already runs an inn.

**FL-40. How long a view link lives.**

- A. 60 seconds to start loading, for one file and one label, checked again
  at load.
- B. An hour, reusable, so "Open in its own tab" survives a reload.

Recommend **A**. Basis: a link that leaks should be worth nothing
**[principle: least privilege]**; reloading a tab opened from the room is
rare, and the room is one tap away.

**FL-41. Deleting the line that left an artifact.**

- A. Ask "Remove the page too?", yes by default, when the same key left both.
- B. Keep the file, as today: delete only the words.

Recommend **A**. Basis: D-38's intent is that a person can take back what
they said; for a page, the page is what they said. B leaves a file people
cannot find to remove.
