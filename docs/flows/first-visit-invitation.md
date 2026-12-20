# First visit with an invitation

> Design record of December 11 and 12, 2026. "Not built" and "Before" are as of then. The page as built is in [the handbook](../../openwiki/handbook/index.md) and its flows in [`.flowchad/mock/flows/`](../../.flowchad/mock/flows/).

Someone opens an invitation link on a device that holds no key for that inn.
They want to know whose inn it is and who asked them, come in under a name,
and be in the room they were invited to. Answers **F1** (which inn?),
**F2** (the key card flashing) and **F3** (the wrong first room), and uses
what **C2** found: the inn can already describe an invitation; the page
never asks.

Clickable: [mockups/index.html#join.opening](mockups/index.html#join.opening).

- **Value moment:** You are in the room you were invited to, under your name
  (`join.landed`; today `today.in_inn`).

## Before and after

<table>
<tr><th>Before: today</th><th>After: proposed</th></tr>
<tr>
<td valign="top">

```mermaid
stateDiagram-v2
    state "today.opening<br/>Opening the inn…" as boot
    state "today.splash<br/>F1 An invitation to (name)<br/>name field, Come in" as splash
    state "today.password_prompt<br/>browser prompt box" as pw
    state "today.redeeming<br/>Coming in…" as red
    state "today.gate_flash<br/>F2 paste-your-key card" as flash
    state "today.in_inn<br/>F3 first room by alphabet" as inn
    state "today.gate_error<br/>error on the gate" as err

    [*] --> boot : open the link
    boot --> splash : inn signature checked
    boot --> err : inn unreachable
    splash --> pw : inn wants a password
    pw --> red : typed
    splash --> red : Come in
    splash --> splash : name refused
    red --> flash : key given
    flash --> inn : room drawn
    red --> err : invitation spent

    classDef fault fill:#f6d2c8,stroke:#a8331a,color:#2b1d12
    class splash,flash,inn fault
```

</td>
<td valign="top">

```mermaid
stateDiagram-v2
    state "join.opening<br/>Reading the invitation…" as opening
    state "join.splash<br/>Max invited you to Brightwater<br/>you'll join with-sam" as splash
    state "join.password<br/>password field on the splash" as password
    state "join.name<br/>What should they call you?" as name
    state "join.name_refused<br/>taken, invitation unused" as refused
    state "join.redeeming<br/>Coming in…, nothing else" as redeeming
    state "join.landed<br/>in the invitation's room" as landed
    state "join.spent<br/>used or expired, ask again" as spent
    state "join.unreachable<br/>Can't reach, Try again" as unreachable
    state "join.address_changed<br/>this address is another inn" as changed

    [*] --> opening : open the link
    opening --> splash : inn describes it
    opening --> password : needs a password
    opening --> spent : used or expired
    opening --> unreachable : no answer
    opening --> changed : address was another inn
    opening --> [*] : already hold a key here, inside.recognised
    changed --> splash : Continue anyway
    unreachable --> opening : Try again
    password --> name : right
    splash --> name : Come in
    name --> redeeming : Come in
    name --> refused : name taken
    refused --> redeeming : another name
    redeeming --> landed : key given
    redeeming --> spent : used up meanwhile
    spent --> [*] : Open your inns, switch.in_inn

    classDef todo stroke-dasharray:5 4
    class opening,splash,password,name,landed,changed todo
```

</td>
</tr>
</table>

## States after

| ID | What the screen shows | Code today |
| --- | --- | --- |
| `join.opening` | A spinner and "Reading the invitation…". The page asks the inn about the invitation without using it, and checks the inn's signature. No gate card, no key field | Signature check: `meetInn()` [index.html:419-435](../index.html#L419-L435). The inn's look at an invitation exists ([src/chat/keys.ts:260-267](../../src/chat/keys.ts#L260-L267)); the page does not call it: **not built** |
| `join.splash` | The inn's mark and name, largest on screen; its address; "Max invited you to"; the invitation's own line; "You'll join #with-sam and the public rooms"; "#with-sam: 2 here now, 40 lines"; one button, Come in; "You get a key of your own, kept on this phone. No account, no password." | Name and host only: [index.html:490-491](../index.html#L490-L491). Inviter (`by`), line (`about`) and room counts come from the inn's look; the page: **not built** |
| `join.password` | A password field on the splash, never a browser prompt | Today `prompt()`: [index.html:478](../index.html#L478); the look says `password: true` up front |
| `join.name` | "What should they call you in Brightwater?", one field, Come in. Left empty, the inn proposes a name | Field on the splash: [index.html:282-285](../index.html#L282-L285); a screen of its own: **not built** |
| `join.name_refused` | "sam is taken in Brightwater. Try another; your invitation is still unused." | [index.html:508](../index.html#L508); the inn refuses before using it ([reference.md](../reference.md#invite-someone), "A name at the door") |
| `join.redeeming` | The same screen, the button busy with "Coming in…", until the room is drawn | [index.html:503](../index.html#L503); holding the screen until the room is drawn: **not built** (F2 is [index.html:514](../index.html#L514)) |
| `join.landed` | The invitation's room, or the inn's main room when it names none; a notice "You're in Brightwater as sam" saying the key is on this phone | Room choice [index.html:558-563](../index.html#L558-L563), [847](../index.html#L847). Invitation's room as landing and an inn main room: **not built** |
| `join.spent` | "This invitation to Brightwater was already used. Or it expired. Ask Max for a new link." Open your inns, when the device holds any | Message only, on the gate: [index.html:477](../index.html#L477); the look answers 404 for any dead code |
| `join.unreachable` | "Can't reach brightwater.prancingpony.chat", Try again | Error on the gate: [index.html:421](../index.html#L421) |
| `join.address_changed` | "This address is a different inn now", Stop first, Continue anyway | Today `confirm()`: [index.html:431](../index.html#L431) |

## Transitions after

| From | To | Caused by |
| --- | --- | --- |
| (start) | `join.opening` | you: open or paste a link holding `/join/` |
| `join.opening` | `join.splash` | inn: the look describes a live invitation |
| `join.opening` | `join.password` | inn: the look says it needs a password |
| `join.opening` | `join.spent` | inn: the look answers 404 |
| `join.opening` | `join.unreachable` | inn: no answer |
| `join.opening` | `join.address_changed` | page: this address was another inn before |
| `join.opening` | `inside.recognised` | page: it holds a key for this inn's id ([already-inside-invitation.md](already-inside-invitation.md)) |
| `join.address_changed` | `join.splash` | you: Continue anyway |
| `join.unreachable` | `join.opening` | you: Try again |
| `join.password` | `join.name` | you: password; checked at redemption |
| `join.splash` | `join.name` | you: Come in |
| `join.name` | `join.redeeming` | you: Come in |
| `join.name` | `join.name_refused` | inn: name taken or malformed (400, 409) |
| `join.name_refused` | `join.redeeming` | you: another name |
| `join.redeeming` | `join.landed` | inn: key given; page: room drawn |
| `join.redeeming` | `join.spent` | inn: used up meanwhile (410) |
| `join.spent` | `switch.in_inn` | you: Open your inns, when this device holds any ([switch-inn.md](switch-inn.md)) |

## Decisions for Max

**FL-2. Where a new arrival lands.**

- A. The invitation's room; else the inn's main room, a new setting the
  innkeeper or keeper chooses; later visits open the last room.
- B. The last room, else the first by name (today).
- C. Always the main room.

Recommend **A**. Basis: F3 **[ours]**; an invitation that names a room
promises to be there, and Discord and Slack open a new member in a default
channel **[principle]**. Needs the inn to hold a main room.

**FL-3. What the splash shows of who is inside.**

- A. Counts only, as the inn's look already gives per room: "#with-sam:
  2 here now, 40 lines".
- B. Up to three names, as a setting.
- C. Every name.

Recommend **A**. Basis: the look deliberately gives counts "and never who"
([reference.md](../reference.md#invite-someone)) **[ours]**; the onboarding
design's test decides whether to add B: ask the first five people who join a
Brightwater room what told them it was safe; if two or more name the people, add
it
**[hypothesis]**.
