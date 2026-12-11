# The composer

sam writes a line on a phone. Today the text shares one pill with the
attach, mic and send buttons, so the more buttons a room offers, the
narrower the text ([index.html:341-347](../index.html#L341-L347)). Max,
December 11: "how codex and also Claude code behave: before you type and
after you type, text goes in a separate row of the buttons; the buttons are
all in a bottom row so you can write to either end [of the] screen." On
his phone the same day, typing in a direct message, the text wrapped at
about three fifths of the box beside the clip, mic and send buttons; the
line he was typing said "the buttons are cramming my writing box" (Max's
screenshot, December 11). This flow keeps one slim row while the box is
empty, as the ChatGPT app does, and the moment there is text gives it a row
of its own, full width, with every button in one row under it.

Clickable: [mockups/composer.html](mockups/composer.html#composer.empty).

## How others do it

The reference is the ChatGPT app on Max's Android phone, from his two
screenshots of December 11:

| State | What the box shows |
| --- | --- |
| Empty | **One row**: a plus at the left, the placeholder "Ask ChatGPT" in the middle, a mic at the right. No send button |
| Typing | **Two rows** in one rounded box. Top: the text alone, full width. Below: the plus and a model chip at the left; the mic and send, send in a filled blue circle, at the right |

So the box grows by one row on the first letter, and send appears only once
there is something to send. Codex and Claude Code, which Max named first,
were not checked against screenshots; Max's description of them matches the
typing state above **[unverified]**. A
[Claude Code issue](https://claudeissues.com/issue/47009-microphone-and-submit-buttons-are-too-close-together-causing-accidental-taps)
reports people tapping the wrong one of a mic and send that sit together.

## Before and after

<table>
<tr><th>Before: today</th><th>After: proposed</th></tr>
<tr>
<td valign="top">

```mermaid
stateDiagram-v2
    state "today.pill<br/>M1 text, clip, mic, send in one row<br/>text wraps at three fifths of the box" as pill
    state "today.typing<br/>grows to 160px" as typing
    state "today.suggest<br/>names after @" as suggest
    state "today.uploading<br/>clip greyed" as up
    state "today.url_in_text<br/>M3 the file is a link in the text" as url
    state "today.recording<br/>M4 the mic turns orange, nothing else" as rec
    state "today.writing_down<br/>mic greyed" as wd
    state "today.sending<br/>line greyed in the log" as sending
    state "today.unsent<br/>line back in the box" as unsent
    state "today.read_only<br/>archived or shut bar" as ro

    [*] --> pill
    pill --> typing : type
    typing --> suggest : @
    suggest --> typing : pick
    pill --> up : clip, or paste a file
    up --> url : uploaded
    url --> typing
    pill --> rec : M2 mic, beside send
    rec --> wd : mic again, or 50 s
    wd --> typing : the words
    typing --> sending : send
    sending --> pill : sent
    sending --> unsent : refused or offline
    pill --> ro : room archived or DM shut

    classDef fault fill:#f6d2c8,stroke:#a8331a,color:#2b1d12
    class pill,url,rec fault
```

</td>
<td valign="top">

```mermaid
stateDiagram-v2
    state "composer.empty<br/>one row: plus, placeholder, mic" as empty
    state "composer.one_line<br/>two rows: text, then plus, mic, send" as one
    state "composer.many_lines<br/>grows to six lines, then scrolls" as many
    state "composer.mention<br/>names above the box" as mention
    state "composer.attach_menu<br/>photo, camera, file" as menu
    state "composer.attached<br/>a tile above the text" as att
    state "composer.recording<br/>time, level, Cancel, Stop" as rec
    state "composer.writing_down" as wd
    state "composer.keyboard_up<br/>the one row over the keyboard" as kb
    state "composer.replying<br/>reply bar above the text" as reply
    state "composer.read_only<br/>no rows, the reason" as ro

    [*] --> empty
    empty --> kb : tap the text
    kb --> one : type
    one --> many : a long line, or a new line
    many --> one : delete
    one --> mention : @
    mention --> one : pick a name
    empty --> menu : plus
    menu --> att : a photo or a file
    att --> empty : remove
    empty --> rec : mic
    one --> rec : mic, adds to the text
    rec --> empty : Cancel
    rec --> wd : Stop, or 50 s
    wd --> one : the words, in the text
    one --> empty : send
    many --> empty : send
    att --> empty : send
    empty --> reply : Reply on a line
    reply --> empty : x
    empty --> ro : room archived or DM shut

    classDef todo stroke-dasharray:5 4
    class empty,one,many,menu,att,rec,wd,kb,reply todo
```

</td>
</tr>
</table>

Faults marked: **M1** every button takes width from the text. On Max's
phone (screenshot, December 11) a five-line message wrapped at about three
fifths of the box, the clip, mic and send filling the rest of the bottom
line: "the buttons are cramming my writing box"
([index.html:194-200](../index.html#L194-L200),
[245](../index.html#L245), [343-346](../index.html#L343-L346)). **M2** the
mic sits next to send, the pair Claude Code users report tapping by mistake
([index.html:345-346](../index.html#L345-L346)). **M3** an attached file
arrives as a link inside the text, with no picture and no way to take it
back but deleting characters
([index.html:2093-2105](../index.html#L2093-L2105)). **M4** while
recording, only the mic's colour changes: no time, no cancel, and the
50-second limit stops it without a word
([index.html:2107-2134](../index.html#L2107-L2134),
[203](../index.html#L203)).

## States after

Code at commit `5341b5e`.

| ID | What the screen shows | Code today |
| --- | --- | --- |
| `composer.empty` | One rounded box at the foot, one row high: plus at the left, "Message #deploys", mic at the right. No send button | Form [index.html:341-347](../index.html#L341-L347); send always shows today ([2076](../index.html#L2076) only ignores an empty line) |
| `composer.keyboard_up` | The phone's keyboard up; the one-row box sits on it; the log above shrinks and keeps its last line in view | The page follows `env(safe-area-inset-bottom)` only ([index.html:194](../index.html#L194)); with the keyboard up the browser does the rest. Sizing to the visual viewport: **not built** |
| `composer.one_line` | On the first letter the box grows a row: the text alone on top, full width; below, plus at the left, mic and send at the right with a clear gap between them | [index.html:2169-2170](../index.html#L2169-L2170) |
| `composer.many_lines` | The text row grows up to six lines, then scrolls inside itself; the tool row stays where it was. Past 300 characters the count of the inn's 700 shows in the tool row's middle | Grows to 160px ([index.html:2169](../index.html#L2169)) |
| `composer.mention` | Names in the room after `@`, best first, in a list above the box | [index.html:2138-2161](../index.html#L2138-L2161), unchanged |
| `composer.attach_menu` | A small sheet from the plus: Photo or video; Camera; File | One file picker ([index.html:2100-2101](../index.html#L2100-L2101)) |
| `composer.attached` | A tile above the text: a thumbnail or the file's kind, its name and size, a bar while it uploads, an x to remove it. The box has two rows and send even with no text. The link is added to the line when it is sent | The link is put in the text ([index.html:2093-2097](../index.html#L2093-L2097)) |
| `composer.recording` | The text row becomes a strip: a red dot, the time (0:07 of 0:50), a level meter. Under it: Cancel at the left, Stop at the right in send's place. "Writing it down when you stop" | [index.html:2110-2133](../index.html#L2110-L2133) with only `.live` |
| `composer.writing_down` | The strip says "Writing it down…" with a spinner; Cancel stays | `mic.disabled` ([index.html:2126-2129](../index.html#L2126-L2129)) |
| `composer.replying` | "Replying to Ana: the contract draft…" with an x, above the text row | `#replying` ([index.html:340](../index.html#L340)) |
| `composer.read_only` | No box; one line saying why: archived, or this person takes no messages | [index.html:857-859](../index.html#L857-L859), [348-349](../index.html#L348-L349) |

## Transitions after

| From | To | Caused by |
| --- | --- | --- |
| `composer.empty` | `composer.keyboard_up` | you: tap the text |
| `composer.keyboard_up` / `composer.empty` | `composer.one_line` | you: type |
| `composer.one_line` | `composer.many_lines` | you: a line wider than the row, or Return on a phone |
| `composer.one_line` | `composer.mention` | you: `@` and a letter; picking a name returns |
| `composer.empty` | `composer.attach_menu` / `composer.recording` | you: plus / mic |
| `composer.attach_menu` | `composer.attached` | you: a photo, the camera or a file |
| `composer.attached` | `composer.empty` | you: x, or send |
| `composer.recording` | `composer.writing_down` / `composer.empty` | you: Stop, or 50 seconds pass / Cancel |
| `composer.writing_down` | `composer.one_line` | inn: the words, added to the text |
| `composer.one_line` / `composer.many_lines` | `composer.empty` | you: send; inn: refused puts the line back, as today ([index.html:2083](../index.html#L2083)) |
| `composer.empty` | `composer.replying` | you: Reply on a line |
| any | `composer.read_only` | inn: the room is archived, or the DM is shut |

## How it touches what exists

- **The design system.** `.pony-composer` today draws the field and the
  buttons in one `__row` ([design/components.md](../../design/components.md#composer--pony-composer--chatcss)).
  After agreement it gains `__tools` under `__field`, shown once the field
  holds text or a file, the box carries the border, and `__send` keeps its
  look; the hint line moves into the tool row's middle.
- **Desktop.** The same: one row empty, two with text. Enter sends, Shift+Enter makes a new line,
  as today ([index.html:2180](../index.html#L2180)); on a phone Return makes
  a new line and only the button sends.
- **Mentions.** The `@` list opens above the box, as today
  ([index.html:2138-2161](../index.html#L2138-L2161)).
- **Add-ons.** The files add-on shows the plus; the speech add-on shows the
  mic ([index.html:787](../index.html#L787)). In a room with neither, the
  empty box is the placeholder alone, and send appears once there is text.
- **Agents.** Nothing changes for them: a line is text, and an attachment
  is still a link in the line the inn stores.

## Decisions for Max

**FL-29. One row or two before typing.**

- A. Two rows always, empty or not.
- B. One row while empty, two once there is text or a file, as the ChatGPT
  app in Max's screenshots.

Recommend **B**. Basis: it is the reference Max sent, and the one he uses
daily **[ours: Max's screenshots]**; an empty box gives the log about 48px
more on a phone, where the keyboard already takes half the screen. The cost
is that the box grows on the first letter; ChatGPT shows that this reads as
the box making room, not a jump, because the text starts where the
placeholder was. Not a strong enough reason to choose A. Test: in the walk,
type one letter and check the log keeps its last line in view.

**FL-30. Where the mic goes.**

- A. Plus and mic at the left, send alone at the right.
- B. Plus at the left, mic and send together at the right, as the ChatGPT
  app, with at least 12px between them and 44px targets.
- C. One button at the right: a mic while empty, send once there is text.

Recommend **B**, changed from A once FL-29 became one row when empty. Basis:
in the one-row empty box the mic sits at the right, as in Max's reference;
moving it to the left on the first letter would make it jump. Claude Code
users report tapping send for the mic when the two sit close
([issue report](https://claudeissues.com/issue/47009-microphone-and-submit-buttons-are-too-close-together-causing-accidental-taps))
**[evidence, others' users]**, so B keeps a clear gap and full-size
targets. C loses dictating more words into a line already started, which
the page allows today ([index.html:2088-2090](../index.html#L2088-L2090)).

**FL-31. What the mic records.**

- A. Dictation, as today: speech becomes text in the box, to read before
  sending.
- B. A voice note sent as audio.
- C. Both: tap to dictate, hold to send a voice note.

Recommend **A**. Basis: the rooms are shared with agents, which read text; the
inn already writes speech down ([index.html:2127](../index.html#L2127))
**[principle: rooms are read by agents]**. A voice note is its own proposal
if people ask for one.

**FL-32. How an attachment shows before sending.**

- A. A tile above the text, removable; the link joins the line at send.
- B. As today, the link in the text.

Recommend **A**. Basis: M3, and the open proposal "Attaching a picture,
redone" in the wiki's proposals; the tile is the shape Slack and WhatsApp use **[principle]**. It touches only the page: the
inn still stores a link.
