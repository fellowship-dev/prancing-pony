# Asking for an inn at the desk

> Design record of December 11 and 12, 2026. "Not built" and "Before" are as of then. The page as built is in [the handbook](../../openwiki/handbook/index.md) and its flows in [`.flowchad/mock/flows/`](../../.flowchad/mock/flows/).

**Dropped, December 11, 2026 (D-56).** A team opens its inn by itself on
prancingpony.chat. This file stays as history; no other flow leads here.

A team lead, Ada, wants a hosted inn for her team and their agents. She asks
at `desk.prancingpony.chat`, by a form or through her agent. Then she waits
for an email from a person with her keeper's invitation
([keepers-invitation.md](keepers-invitation.md)).

The desk is its own Worker in the private repository
`fellowship-dev/prancing-pony-desk` (cited below at commit `6e3f169`, paths
without links). It takes the request, stores it and announces it in our
room; nothing else is automatic (**C4**). Between "Your request is in" and
the email, Ada sees nothing: no status, no estimate, no way to tell it was
read.

Clickable: [mockups/index.html#desk.home](mockups/index.html#desk.home).

- **Value moment:** The email that says your inn is open (`desk.email`).

## Before and after

<table>
<tr><th>Before: today</th><th>After: proposed</th></tr>
<tr>
<td valign="top">

```mermaid
stateDiagram-v2
    state "desk.home (today)<br/>Open your inn, three paths" as home
    state "desk.ask (today)<br/>name, team, email, counts,<br/>what for, which path" as ask
    state "desk.invalid (today)<br/>the form, fields marked" as invalid
    state "desk.asked (today)<br/>Your request is in, its id" as asked
    state "desk.silence (today)<br/>C4 nothing to see until<br/>a person writes" as silence
    state "desk.busy (today)<br/>too many from this network" as busy
    state "desk.by_hand (today)<br/>C4 a person runs<br/>workspace open, emails a link" as hand

    [*] --> home
    home --> ask : Ask for your inn
    home --> [*] : agent, POST api/requests
    ask --> invalid : a field wrong
    invalid --> ask : fix it
    ask --> asked : sent, or same email today
    ask --> busy : five an hour
    asked --> silence
    silence --> hand : a person reads the room line
    hand --> [*] : email with the keeper's invitation

    classDef fault fill:#f6d2c8,stroke:#a8331a,color:#2b1d12
    class silence,hand fault
```

</td>
<td valign="top">

```mermaid
stateDiagram-v2
    state "desk.home<br/>Open your inn" as home
    state "desk.ask<br/>the same form" as ask
    state "desk.asked<br/>Your request is in,<br/>a link to follow it" as asked
    state "desk.status<br/>Received, Read, Opening,<br/>Open: check your email" as status
    state "desk.declined<br/>Not this time, and why" as declined
    state "desk.email<br/>Your inn Brightwater is open" as email

    [*] --> home
    home --> ask : Ask for your inn
    home --> [*] : agent asks, same request
    ask --> asked : sent
    asked --> status : Follow your request
    status --> status : a person reads it, opens it
    status --> email : inn opened
    status --> declined : declined
    email --> [*] : keep.email

    classDef todo stroke-dasharray:5 4
    class status,declined,email todo
```

</td>
</tr>
</table>

## States after

| ID | What the screen shows | Code today |
| --- | --- | --- |
| `desk.home` | "Open your inn", how it opens in three steps, the three ways to start, "Ask from your agent" | `homePage()` `src/pages.ts:65-122`; route `src/index.ts:86` |
| `desk.ask` | The form: name, team, work email, how many people and agents, what they should do, which way to start | `askPage()` `src/pages.ts:124-157`; checks `parseRequest()` `src/request.ts`; spam guard `src/store.ts:25-42` |
| `desk.asked` | "Your request is in", its id, "While you wait", and **Follow your request**, a private link to its status | `askedPage()` `src/pages.ts:159-180`; the status link: **not built** |
| `desk.status` | One line per step with its time: Received; Read by a person; Opening your inn; Open: check your email. A declined request says so and why | **Not built**. The desk already keeps `state` (`new`, `opened`, `declined`) per request (`migrations/0001_requests.sql`) |
| `desk.declined` | "We can't open this one", the reason a person wrote, hello@ to talk | **Not built** |
| `desk.email` | The email: "Your inn Brightwater is open", the keeper's invitation as one button, how long it lasts, the request id | Written by hand today; the link is printed by [bin/workspace.mjs:241-249](../../bin/workspace.mjs#L241-L249). A template: **not built** |

## Transitions after

| From | To | Caused by |
| --- | --- | --- |
| `desk.home` | `desk.ask` | you: Ask for your inn |
| `desk.home` | (request stored) | your agent: `POST /api/requests` (`src/index.ts:97-108`), told the same next step |
| `desk.ask` | `desk.asked` | you: send; desk: stored and announced (`take()`, `src/desk.ts:33-47`) |
| `desk.asked` | `desk.status` | you: Follow your request |
| `desk.status` | `desk.status` | desk: a person marks it read, then opening |
| `desk.status` | `desk.email` | desk: marked opened after `workspace open` |
| `desk.status` | `desk.declined` | desk: marked declined |
| `desk.email` | `keep.email` | the email arrives ([keepers-invitation.md](keepers-invitation.md)) |

## Decisions for Max

**FL-18. What Ada sees while she waits.**

- A. A private status link on the confirmation and in a short email: each
  step with its time, no promised duration.
- B. Nothing until the inn's email (today).
- C. A promised time ("within a working day").

Recommend **A**. Basis: the desk already stores each request's state
**[ours]**; the latest desk ruling is to promise no time (desk commit
`e88938a`) **[ours]**, which rules out C. Test: of the first ten requests,
how many write to hello@ asking where their inn is; more than two keeps this
open **[hypothesis]**.

**FL-19. Who opens the inn.**

- A. A person, by hand, as now, with the desk showing each step.
- B. The desk opens it as soon as a request passes its checks.

Recommend **A** until the price is agreed. Basis: D-20, deploys by script
and by hand **[ours]**; the onboarding design leaves automatic opening as
Max's open question ("What Max must decide" 2) **[ours]**.
