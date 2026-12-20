# A pass to one private room

> Design record of December 11 and 12, 2026. "Not built" and "Before" are as of then. The page as built is in [the handbook](../../openwiki/handbook/index.md) and its flows in [`.flowchad/mock/flows/`](../../.flowchad/mock/flows/).

Brightwater wants a customer, Ana at Acme, in one private room, `#with-acme`, and
nowhere else. The inn already has this: an invitation with `only` gives a
key that sees that one room and is refused everywhere else, until the
innkeeper ends it ([reference.md](../reference.md#invite-someone), "A pass to
one private room"). The page cannot make one (**C5**), only the innkeeper's
token may (**C1**), and Ana's page treats her like a full member: a rail, an
"Add an inn" button and, when the pass ends, F4's loop.

Clickable: [mockups/index.html#pass.make](mockups/index.html#pass.make).

- **Value moment:** The outsider is in the one room, and only there
  (`pass.landed`; today `today.in_room`).

## Before and after

<table>
<tr><th>Before: today</th><th>After: proposed</th></tr>
<tr>
<td valign="top">

```mermaid
stateDiagram-v2
    state "today.curl<br/>C1 C5 innkeeper runs curl<br/>with the master token" as curl
    state "today.link<br/>a link, sent by hand" as link
    state "today.splash<br/>F1 An invitation to Brightwater<br/>nothing says one room" as splash
    state "today.redeeming<br/>Coming in…" as red
    state "today.gate_flash<br/>F2 paste-your-key card" as flash
    state "today.in_room<br/>with-acme, plus rail and<br/>buttons that answer 403" as room
    state "today.gate_error<br/>C5 pass ended: refused,<br/>key kept, every reload" as ended

    [*] --> curl
    curl --> link : POST /api/invites with only
    link --> splash : Ana opens it
    splash --> red : Come in
    red --> flash : key given
    flash --> room : room drawn
    room --> ended : room deleted or key revoked
    ended --> ended : reload

    classDef fault fill:#f6d2c8,stroke:#a8331a,color:#2b1d12
    class curl,splash,flash,room,ended fault
```

</td>
<td valign="top">

```mermaid
stateDiagram-v2
    state "pass.make<br/>room menu: Invite to this room only" as make
    state "pass.link_shown<br/>the link, Copy" as shown
    state "pass.splash<br/>Brightwater invites you to<br/>one room: with-acme" as splash
    state "pass.name<br/>What should they call you?" as name
    state "pass.landed<br/>with-acme alone,<br/>no rail, no inn menus" as landed
    state "pass.ended<br/>This pass has ended,<br/>what was said stays" as ended

    [*] --> make : a keeper, in a private room
    make --> shown : Make the link
    shown --> splash : Ana opens it
    splash --> name : Come in
    name --> landed : inn gives a one-room key
    name --> [*] : spent, join.spent
    landed --> ended : room closed or pass ended
    ended --> [*] : Open your own inn

    classDef todo stroke-dasharray:5 4
    class make,shown,splash,name,landed,ended todo
```

</td>
</tr>
</table>

## States after

| ID | What the screen shows | Code today |
| --- | --- | --- |
| `pass.make` | In `#with-acme`'s menu: "Invite to this room only". A sheet: "Who is it for?", how long it lasts (a week by default), how many people (one by default), "They will see #with-acme and nothing else." Make the link | Inn: `only` in `createInvite` ([src/chat/keys.ts:216-232](../../src/chat/keys.ts#L216-L232)), owner only ([keys.ts:180-181](../../src/chat/keys.ts#L180-L181)). Page: **not built** ([index.html:2308-2312](../index.html#L2308-L2312) makes ordinary invitations only) |
| `pass.link_shown` | The link, Copy, "Works for one person, for a week." | Pattern exists: [index.html:2313-2318](../index.html#L2313-L2318) |
| `pass.splash` | Brightwater's mark and name; "Max invites you to one room in Brightwater"; `#with-acme` large, with its line; "You'll see this room only."; Come in | **Not built**; the inn's look gives the room and its counts ([reference.md](../reference.md#invite-someone)) |
| `pass.name` | As `join.name` | [index.html:282-285](../index.html#L282-L285) |
| `pass.landed` | `#with-acme` with its name in the header, Brightwater's mark small beside it, the composer, the people in the room. No rail, no room list, no Invite, no Add an inn | **Not built**: the page shows the full frame ([index.html:292-357](../index.html#L292-L357)); the inn answers `only` in `GET /api/rooms` |
| `pass.ended` | "Your pass to #with-acme has ended. What was said stays with Brightwater." One quiet card: "Want an inn of your own?" Open your own inn, which leads to prancingpony.chat | **Not built**, nor the sign-up it leads to; today a refused key (C5, F4) |

## Transitions after

| From | To | Caused by |
| --- | --- | --- |
| `pass.make` | `pass.link_shown` | you (keeper or innkeeper): Make the link; inn: invitation with `only` |
| `pass.link_shown` | `pass.splash` | the outsider: opens the link; inn: the look names one room |
| `pass.splash` | `pass.name` | you: Come in |
| `pass.name` | `pass.landed` | inn: a key that came with the room |
| `pass.name` | `join.spent` | inn: used or expired |
| `pass.landed` | `pass.ended` | inn: 401 `unknown key` after the room is deleted or the pass revoked |
| `pass.ended` | prancingpony.chat | you: Open your own inn (the sign-up there is **not built**) |

## Decisions for Max

**FL-14. Who may make a pass.**

- A. The keeper and moderators, for private rooms they are in.
- B. Anyone in the private room.
- C. The innkeeper's token only (today).

Recommend **A**. Basis: a hosted inn's keeper never holds the token
(`docs/hosting-workspaces.md`), so under C the customer can never invite
their own customer **[ours]**; the many-inns design already proposes the
"guest pass" as the answer to "invite a customer" (F-4 and F-8) **[ours]**.

**FL-15. What a pass holder's page shows.**

- A. The one room only: no rail, no room list, no inn menus.
- B. The full frame with everything but the room greyed out.

Recommend **A**. Basis: every hidden button is one the inn would refuse
with 403 ([reference.md](../reference.md#invite-someone)) **[ours]**; a
control that cannot work should not be shown **[principle]**.
