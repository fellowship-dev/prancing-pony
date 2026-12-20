# An invitation to an inn you are already in

> Design record of December 11 and 12, 2026. "Not built" and "Before" are as of then. The page as built is in [the handbook](../../openwiki/handbook/index.md) and its flows in [`.flowchad/mock/flows/`](../../.flowchad/mock/flows/).

Someone opens an invitation to an inn this device already holds a key for.
They almost always want to open that inn as themselves; rarely, a second
name. Answers **F5** and the loop in **F4** ([today.md](today.md)): today the
page shows the splash as if they were new, Come in makes a second key and a
second tile, and "Stay as" can loop back to a refused key.

The page knows the inn by the id in its signed statement, not by address or
key, so a second address for the same inn is still recognised
(D-11: an address only points at an inn).

Clickable: [mockups/index.html#inside.recognised](mockups/index.html#inside.recognised).

- **Value moment:** Your inn opens as you, and no second key is made
  (`inside.opened`).

## Before and after

<table>
<tr><th>Before: today</th><th>After: proposed</th></tr>
<tr>
<td valign="top">

```mermaid
stateDiagram-v2
    state "today.in_inn<br/>in Taproom, sam in Brightwater too" as inn
    state "today.splash<br/>F5 An invitation to Brightwater<br/>name field, Stay as sam" as splash
    state "today.redeeming<br/>Coming in…" as red
    state "today.second_key<br/>F5 a second Brightwater tile,<br/>a new name, same look" as second
    state "today.stay_loop<br/>F4 back to the kept key" as stay
    state "today.gate_error<br/>F4 kept key refused, still kept" as err

    [*] --> inn
    inn --> splash : open Max's invitation
    splash --> red : Come in
    red --> second : a new key, kept beside the old
    splash --> stay : Stay as sam
    stay --> inn : old key good
    stay --> err : old key refused
    err --> err : every reload

    classDef fault fill:#f6d2c8,stroke:#a8331a,color:#2b1d12
    class splash,second,stay,err fault
```

</td>
<td valign="top">

```mermaid
stateDiagram-v2
    state "inside.recognised<br/>You're already in Brightwater as sam" as recognised
    state "inside.adds_room<br/>Add with-acme to sam?" as adds
    state "inside.opened<br/>Brightwater as sam, link unused" as opened
    state "inside.opened_room<br/>in the added room" as opened_room
    state "inside.new_name<br/>A second name, said plainly" as new_name
    state "inside.redeeming<br/>Coming in…" as red
    state "inside.landed_new<br/>two tiles, each named" as landed_new
    state "inside.stayed<br/>where you were, nothing spent" as stayed

    [*] --> recognised : page knows this inn's id
    recognised --> opened : Open Brightwater as sam
    recognised --> adds : invitation brings a room sam lacks
    recognised --> new_name : Join as someone new
    recognised --> stayed : Stay
    recognised --> [*] : sam's key refused, lostkey.refused
    adds --> opened_room : Add it
    adds --> opened : Just open Brightwater
    new_name --> red : Come in
    new_name --> recognised : Back
    red --> landed_new : second key given
    stayed --> [*]
    opened_room --> [*]
    landed_new --> [*]

    classDef todo stroke-dasharray:5 4
    class recognised,adds,opened,opened_room,new_name,landed_new,stayed todo
```

</td>
</tr>
</table>

## States after

| ID | What the screen shows | Code today |
| --- | --- | --- |
| `inside.recognised` | A sheet over where you were: "You're already in Brightwater. This phone is in Brightwater as sam. Max's invitation was not used." Rows: Open Brightwater as sam; Join as someone new. Button: Stay in Taproom | **Not built**. Today: the splash with "Stay as …" ([index.html:493-494](../index.html#L493-L494)) |
| `inside.adds_room` | "Add #with-acme to sam? Max's invitation lets you into #with-acme, a private room in Brightwater." Just open Brightwater; Add it | **Not built**, in the page or the inn: the inn has no way to redeem an invitation into a key that already exists |
| `inside.opened` | Brightwater, in the invitation's room if sam sees it, else the last room. Notice: "Opened Brightwater as sam. The invitation is still unused." | Switching exists: `switchInn()` [index.html:725-731](../index.html#L725-L731) |
| `inside.opened_room` | Brightwater, in the added room | **Not built** |
| `inside.new_name` | "A second name in Brightwater. It gets a key of its own and its own tile. sam stays as it is." Name field; Come in as …; Back | **Not built** as a choice; today it is what Come in does without saying so ([index.html:644-649](../index.html#L644-L649)) |
| `inside.redeeming` | As `join.redeeming` | [index.html:501-512](../index.html#L501-L512) |
| `inside.landed_new` | Two tiles for Brightwater, each with its name under it | Two tiles happen today ([index.html:651-670](../index.html#L651-L670)), without names, so they look the same |
| `inside.stayed` | Where you were, with "Stayed in Taproom. Max's invitation is unused." | Today an error path: [index.html:500](../index.html#L500), [451-454](../index.html#L451-L454) |

## Transitions after

| From | To | Caused by |
| --- | --- | --- |
| `join.opening` | `inside.recognised` | page: the inn's id matches a kept inn |
| `inside.recognised` | `inside.opened` | you: Open Brightwater as sam |
| `inside.recognised` | `inside.adds_room` | inn: the invitation names a room sam cannot see |
| `inside.recognised` | `inside.new_name` | you: Join as someone new |
| `inside.recognised` | `inside.stayed` | you: Stay |
| `inside.recognised` | `lostkey.refused` | inn: sam's key refused ([lost-key.md](lost-key.md)) |
| `inside.adds_room` | `inside.opened_room` / `inside.opened` | you: Add it / Just open Brightwater |
| `inside.new_name` | `inside.redeeming` / `inside.recognised` | you: Come in / Back |
| `inside.redeeming` | `inside.landed_new` | inn: second key given |

## Decisions for Max

**FL-4. What an invitation to an inn you are in does by default.**

- A. Recognise it and open the inn as you; the invitation stays unused.
  "Join as someone new" is a second, labelled choice.
- B. Always ask, with both choices equal.
- C. Always make a new name (today).

Recommend **A**. Basis: Max's own report, "I accepted yours, created a new
user" (roadmap, December 11) **[ours]**; Discord opens a server you are
already in rather than joining it again **[principle]**.

**FL-5. May an invitation add its rooms to a key you already hold?**

- A. Yes: the inn redeems the invitation into the existing key, so one
  person keeps one name. Needs a new inn route.
- B. No: the invitation is for new people; to see a new private room,
  ask its opener to add you.

Recommend **A**, built after FL-4 A. Basis: without it, the only way to
accept a private-room invitation while inside is a second name, which is
the F5 fault again **[ours]**.
