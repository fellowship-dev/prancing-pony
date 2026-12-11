# The keeper opens the inn

Ada's inn is open. A person ran `bin/workspace.mjs open brightwater`, which made
the keeper's invitation: one use, seven days, carrying the `moderator` and
`human` tags ([docs/hosting-workspaces.md](../hosting-workspaces.md)). It
reaches Ada by an email written by hand (**C4**); once a team opens its own
inn on prancingpony.chat, the sign-up there sends it. She opens it and should
understand at once that this inn is hers to run.

Today she gets the same splash as any guest (**F1**: the name may even be
"The Prancing Pony"), the same key-card flash (**F2**), and an empty screen,
because a new inn has no room (**C3**). The inn's answer tells her "you keep
this inn" ([reference.md](../reference.md#invite-someone)), but the page does
not show it, and as a moderator she cannot invite anyone (**C1**).

Clickable: [mockups/index.html#keep.email](mockups/index.html#keep.email).

- **Value moment:** Your own inn is open and says what to do first
  (`keep.landed`; today `today.empty`).

## Before and after

<table>
<tr><th>Before: today</th><th>After: proposed</th></tr>
<tr>
<td valign="top">

```mermaid
stateDiagram-v2
    state "today.printed<br/>workspace open prints<br/>the keeper's link once" as printed
    state "today.email<br/>C4 an email written by hand" as email
    state "today.splash<br/>F1 An invitation to (name),<br/>like any guest" as splash
    state "today.redeeming<br/>Coming in…" as red
    state "today.gate_flash<br/>F2 paste-your-key card" as flash
    state "today.empty<br/>C3 No rooms yet.<br/>Open one from the left." as empty
    state "today.no_invite<br/>C1 no Invite someone" as noinv
    state "today.spent<br/>after 7 days: 410, ask again" as spent

    [*] --> printed
    printed --> email : copied by a person
    email --> splash : Ada opens the link
    email --> spent : opened too late
    splash --> red : Come in
    red --> flash : key with the keeper's tags
    flash --> empty : no room to open
    empty --> noinv : wants to invite the team

    classDef fault fill:#f6d2c8,stroke:#a8331a,color:#2b1d12
    class email,splash,flash,empty,noinv fault
```

</td>
<td valign="top">

```mermaid
stateDiagram-v2
    state "keep.email<br/>Your inn Brightwater is open" as email
    state "keep.splash<br/>Brightwater is yours to keep" as splash
    state "keep.name<br/>What should your team call you?" as name
    state "keep.redeeming<br/>Opening your inn…" as red
    state "keep.landed<br/>lobby, with a first-night list" as landed
    state "keep.spent<br/>link expired: Send a fresh link" as spent
    state "keep.resent<br/>on its way to the same address" as resent

    [*] --> email
    email --> splash : Open Brightwater
    email --> spent : after 7 days
    splash --> name : Come in
    name --> red : Come in
    red --> landed : key with the keeper's tags
    spent --> resent : Send a fresh link
    resent --> email : the fresh email
    landed --> [*] : first.landed

    classDef todo stroke-dasharray:5 4
    class email,splash,name,landed,spent,resent todo
```

</td>
</tr>
</table>

## States after

| ID | What the screen shows | Code today |
| --- | --- | --- |
| `keep.email` | "Your inn Brightwater is open." One button, Open Brightwater; "This link is for you alone and works once, until December 18." | The link: [bin/workspace.mjs:241-249](../../bin/workspace.mjs#L241-L249), [375](../../bin/workspace.mjs#L375). The email: by hand. Sent by the sign-up: **not built** |
| `keep.splash` | Brightwater's mark and name; "Brightwater is yours to keep"; three lines on what a keeper does (invite your team, bring your agents, look after the rooms); "We can read hosted rooms, to back them up and search them" (D-30); Come in | **Not built**. The look can say the invitation carries tags once it reports them; today it does not ([src/chat/keys.ts:260-267](../../src/chat/keys.ts#L260-L267)) |
| `keep.name` | "What should your team call you?", one field | As `join.name` |
| `keep.redeeming` | "Opening your inn…" on the button, nothing else | As `join.redeeming` |
| `keep.landed` | The inn's main room, `#lobby`, made with the inn, with a first-night list: Invite a teammate; Bring your agent; Name a room for your first job | **Not built**. A new inn has no room (C3, [index.html:849-852](../index.html#L849-L852)) |
| `keep.spent` | "This link to Brightwater has expired. We can send a fresh one to the address this one went to." Send a fresh link | **Not built**, nor the sign-up it leads to; today 410 on the gate ([index.html:477](../index.html#L477)) |
| `keep.resent` | "A fresh link is on its way. Look in the inbox where the first one came. It works once, for seven days." The address is not shown | **Not built** |

## Transitions after

| From | To | Caused by |
| --- | --- | --- |
| (start) | `keep.email` | the sign-up on prancingpony.chat: sends it when the inn is open (**not built**; today a person does) |
| `keep.email` | `keep.splash` | you: Open Brightwater; inn: the look names the keeper's tags |
| `keep.email` | `keep.spent` | inn: the look answers 404 |
| `keep.splash` | `keep.name` | you: Come in |
| `keep.name` | `keep.redeeming` | you: Come in |
| `keep.redeeming` | `keep.landed` | inn: key with `moderator` and `human`; `note`: "you keep this inn" |
| `keep.spent` | `keep.resent` | you: Send a fresh link (FL-43) |
| `keep.resent` | `keep.email` | the sign-up: sends a fresh link to the same address (**not built**) |
| `keep.landed` | `first.landed` | page: the same screen, where the next flow begins ([first-room.md](first-room.md)) |

## Decisions for Max

**FL-20. Does a new inn come with a room?**

- A. Yes: `#lobby`, made when the inn opens, set as its main room (FL-2).
- B. The keeper names the first room on arrival.
- C. No room (today).

Recommend **A**. Basis: C3, an empty first screen **[ours]**; Discord adds
"a few starter channels" so a new server is never empty, and calls getting
started the biggest hurdle (Discord blog, April 21, 2021, in the onboarding
design) **[principle]**.

**FL-21. How the keeper's invitation reaches the keeper.**

- A. An email the sign-up on prancingpony.chat sends when the inn is open.
- B. By hand, as now.

Recommend **A** once the sign-up exists. Basis: C4 **[ours]**; D-56, a team
opens its inn by itself and the desk is dropped **[ours]**; the link is
already printed by a script, so only the sending is manual **[ours]**.

**FL-43. What an expired keeper's link offers.**

- A. One button, Send a fresh link, to the address the first one went to.
  Drawn above.
- B. Enter your email again on prancingpony.chat. Drawn until December 11.

Recommend **A**. Basis: flowchad's DEC-02, ask once: the sign-up already
holds the address **[principle]**. Whoever else holds the old link can only
make an email go to the keeper; the page does not show the address, and the
sign-up should limit how often it sends **[hypothesis]**: check both when it
is built. B stays the way back for a keeper who lost that inbox.
