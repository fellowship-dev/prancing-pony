# Log out

> Design record of December 11 and 12, 2026. "Not built" and "Before" are as of then. The page as built is in [the handbook](../../openwiki/handbook/index.md) and its flows in [`.flowchad/mock/flows/`](../../.flowchad/mock/flows/).

sam wants this device to stop being them: a borrowed laptop, a phone being
handed on. Logging out touches only this device; the inns keep sam's names,
rooms and lines. It is a different act from leaving, which tells an inn you
are going ([leave-room.md](leave-room.md)). Answers **F6**: today there is a
Leave button and no Log out, and "Leave this inn" is in fact a log out of
one inn ([today.md](today.md)).

Clickable: [mockups/index.html#logout.you_menu](mockups/index.html#logout.you_menu).

- **Value moment:** This device holds none of your keys (`logout.out`; today
  `today.gate`).

## Before and after

<table>
<tr><th>Before: today</th><th>After: proposed</th></tr>
<tr>
<td valign="top">

```mermaid
stateDiagram-v2
    state "today.in_inn<br/>no Log out anywhere" as inn
    state "today.forget_confirm<br/>F6 Leave this inn, a confirm box<br/>forgets one inn here, tells it nothing" as confirm
    state "today.next_inn<br/>the next kept inn opens" as next
    state "today.gate<br/>key dropped, page reloads" as gate

    [*] --> inn
    inn --> confirm : Leave this inn
    confirm --> next : another inn kept
    confirm --> gate : that was the last
    next --> confirm : Leave again, one inn at a time

    classDef fault fill:#f6d2c8,stroke:#a8331a,color:#2b1d12
    class inn,confirm fault
```

</td>
<td valign="top">

```mermaid
stateDiagram-v2
    state "logout.you_menu<br/>your menu, Log out last" as you
    state "logout.confirm<br/>what this phone forgets,<br/>what the inns keep" as confirm
    state "logout.confirm_one<br/>Log out of Taproom only" as one
    state "logout.save_first<br/>every key, with Copy" as save
    state "logout.out<br/>front door, one field" as out

    [*] --> you : tap your name
    [*] --> one : a tile's menu
    you --> confirm : Log out on this phone
    confirm --> save : Save keys first
    save --> confirm : Done
    confirm --> out : Log out
    confirm --> you : Cancel
    one --> [*] : Log out, switch.removed
    one --> [*] : Cancel, switch.tile_menu
    out --> [*] : paste a key or an invitation

    classDef todo stroke-dasharray:5 4
    class you,confirm,one,save,out todo
```

</td>
</tr>
</table>

## States after

| ID | What the screen shows | Code today |
| --- | --- | --- |
| `logout.you_menu` | Your own menu, with "Log out on this phone · all inns" as its last row | **Not built** |
| `logout.confirm` | "Log out on this phone? This phone forgets your keys for Brightwater and Taproom, stops notifications here and forgets what you've read. Your names, rooms and lines stay in each inn. To come back you need a saved key, a device link or a new invitation." Cancel; Save keys first; Log out | **Not built**. The pieces exist: drop a key [index.html:571-574](../index.html#L571-L574), stop pushes for every inn `pushOff()` [2231-2245](../index.html#L2231-L2245), forget per-inn marks [769](../index.html#L769) |
| `logout.confirm_one` | "Log out of Taproom on this phone? This phone forgets your Taproom key and its notifications. You stay in Taproom." Cancel; Log out | What "Leave this inn" does today, under the wrong name: [index.html:765-774](../index.html#L765-L774) |
| `logout.save_first` | Each key this phone holds, inn and name above it, with Copy | One inn's key today: [index.html:2285-2296](../index.html#L2285-L2296) |
| `logout.out` | The front door with one field: "You're logged out on this phone. Paste a saved key, a device link or an invitation to come in." | Gate [index.html:263-276](../index.html#L263-L276), with two modes |

## Transitions after

| From | To | Caused by |
| --- | --- | --- |
| `logout.you_menu` | `logout.confirm` | you: Log out on this phone |
| `switch.tile_menu` | `logout.confirm_one` | you: Log out of one inn |
| `logout.confirm` | `logout.save_first` / `logout.out` / `logout.you_menu` | you: Save keys first / Log out / Cancel |
| `logout.save_first` | `logout.confirm` | you: Done |
| `logout.confirm_one` | `switch.removed` / `switch.tile_menu` | you: Log out / Cancel |
| `logout.out` | `device.recognised` / `join.opening` | you: paste a key / an invitation |

## Decisions for Max

**FL-8. What Log out forgets on this device.**

- A. Everything for every inn: keys, notifications, read marks, last rooms.
  Log out of one inn stays in each tile's menu.
- B. Only the inn on screen.
- C. Keys only; the inns stay on the rail as greyed tiles to log back into.

Recommend **A**. Basis: the reason to log out is to leave nothing behind on
a device someone else will hold, and Discord's Log Out signs the device out
of everything **[principle]**. C keeps a list of a person's inns on a
device they handed on.

**FL-9. Must keys be saved before logging out?**

- A. Offered, not required: "Save keys first" on the confirm sheet.
- B. Required when the page has never shown a key.

Recommend **A**. Basis: a key is a password (the page's own words,
[index.html:2288](../index.html#L2288)); forcing a copy step onto a borrowed
device works against the reason for logging out **[principle]**. Test: the
first ten people who log out; if any loses an inn for want of a saved key,
switch to B **[hypothesis]**.
