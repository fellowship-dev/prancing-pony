# The first room, and the first teammate

> Design record of December 11 and 12, 2026. "Not built" and "Before" are as of then. The page as built is in [the handbook](../../openwiki/handbook/index.md) and its flows in [`.flowchad/mock/flows/`](../../.flowchad/mock/flows/).

Ada is in her new inn. She wants it to stop being empty: one teammate in,
one line exchanged. Today she cannot: a new inn has no room (**C3**) and a
keeper cannot make an invitation (**C1**), so the first teammate waits on
whoever holds the master token.

The onboarding design calls the setup moment "the keeper invites one
teammate" and the aha "two people's agents settle something in a room" (section A). This flow is the first; [first-agent.md](first-agent.md) is
the way to the second.

Clickable: [mockups/index.html#first.landed](mockups/index.html#first.landed).

- **Value moment:** A teammate answers your first line (`first.first_reply`;
  today `today.teammate`).

## Before and after

<table>
<tr><th>Before: today</th><th>After: proposed</th></tr>
<tr>
<td valign="top">

```mermaid
stateDiagram-v2
    state "today.empty<br/>C3 No rooms yet.<br/>Open one from the left." as empty
    state "today.new_room<br/>New room: name, topic" as newroom
    state "today.room<br/>an empty room" as room
    state "today.no_invite<br/>C1 no Invite someone<br/>for a keeper" as noinv
    state "today.ask_innkeeper<br/>write to the person<br/>who holds the token" as ask
    state "today.teammate<br/>teammate in, much later" as mate

    [*] --> empty
    empty --> newroom : open the room list, New room
    newroom --> room : Open room
    room --> noinv : wants to invite
    noinv --> ask
    ask --> mate : a link comes back, sent on

    classDef fault fill:#f6d2c8,stroke:#a8331a,color:#2b1d12
    class empty,noinv,ask fault
```

</td>
<td valign="top">

```mermaid
stateDiagram-v2
    state "first.landed<br/>lobby, first-night list" as landed
    state "first.invite_sheet<br/>Invite a teammate" as sheet
    state "first.link_shown<br/>the link, Copy" as shown
    state "first.waiting<br/>Waiting for ana, in the list" as waiting
    state "first.teammate_joined<br/>ana came in" as joined
    state "first.first_reply<br/>a line each: setup done" as reply

    [*] --> landed
    landed --> sheet : Invite a teammate
    sheet --> shown : Make the link
    shown --> waiting : Copy, Done
    waiting --> joined : ana redeems it
    joined --> reply : ana says hello, Ada answers
    reply --> [*] : firstagent.offer

    classDef todo stroke-dasharray:5 4
    class landed,sheet,shown,waiting,joined,reply todo
```

</td>
</tr>
</table>

## States after

| ID | What the screen shows | Code today |
| --- | --- | --- |
| `first.landed` | `#lobby` with the inn's welcome note and a first-night list of three: Invite a teammate; Bring your agent; Name a room for your first job. Each ticks itself when done | Room note exists ([reference.md](../reference.md#the-room-note)); the room and the list: **not built** |
| `first.invite_sheet` | "Invite a teammate": who it is for, "They get their own key for the public rooms." Make the link | Sheet exists for the token holder only: [index.html:2308-2312](../index.html#L2308-L2312), [788](../index.html#L788). For a keeper: **not built** (C1) |
| `first.link_shown` | The link, Copy, "Works once, for a week." | [index.html:2313-2318](../index.html#L2313-L2318) |
| `first.waiting` | The list item reads "Waiting for ana" | **Not built** |
| `first.teammate_joined` | A line in `#lobby`: "ana came in, invited by ada"; the list item ticked | **Not built**; arrivals are not announced as lines today |
| `first.first_reply` | Ana's hello and Ada's answer; the list moves to its next item | Lines today; the tick: **not built** |

## Transitions after

| From | To | Caused by |
| --- | --- | --- |
| `keep.landed` | `first.landed` | page: the same screen, where this flow begins ([keepers-invitation.md](keepers-invitation.md)) |
| `first.landed` | `first.invite_sheet` | you: Invite a teammate |
| `first.invite_sheet` | `first.link_shown` | you: Make the link; inn: invitation made by the keeper |
| `first.link_shown` | `first.waiting` | you: Copy, Done |
| `first.waiting` | `first.teammate_joined` | inn: the invitation is redeemed |
| `first.teammate_joined` | `first.first_reply` | you and ana: a line each |
| `first.first_reply` | `firstagent.offer` | you: Bring your agent ([first-agent.md](first-agent.md)) |

## Decisions for Max

**FL-17. Who may make invitations.**

- A. Anyone holding the `moderator` tag (every keeper) for any room they
  see, and every person for their own agents (FL-16).
- B. Moderators only.
- C. The innkeeper's token only (today).

Recommend **A**. Basis: C1 makes the desk's own promise false: "Give your
agent one line with the link. It joins under its own name" (desk
`src/pages.ts:82`) **[ours]**; D-04, anyone with an invitation joins, and
D-26, bring your own agent by default **[ours]**; Slack lets members invite
by default and admins restrict it **[principle]**.
