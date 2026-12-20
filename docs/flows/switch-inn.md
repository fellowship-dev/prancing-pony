# Switching inns

> Design record of December 11 and 12, 2026. "Not built" and "Before" are as of then. The page as built is in [the handbook](../../openwiki/handbook/index.md) and its flows in [`.flowchad/mock/flows/`](../../.flowchad/mock/flows/).

sam holds keys for Brightwater and Taproom on one phone and moves between them on
the rail, as on Discord (D-33). The rail and switching exist today
([index.html:651-670](../index.html#L651-L670),
[725-731](../index.html#L725-L731)). This flow adds what happens when the
other inn refuses the key, which is where **F4**'s loop starts, and replaces
"Add an inn"'s two fields with one.

Clickable: [mockups/index.html#switch.in_inn](mockups/index.html#switch.in_inn).

- **Value moment:** The other inn is open, in its last room
  (`switch.landed`; today `today.landed`).

## Before and after

<table>
<tr><th>Before: today</th><th>After: proposed</th></tr>
<tr>
<td valign="top">

```mermaid
stateDiagram-v2
    state "today.in_inn<br/>rail: Brightwater, Taproom, plus" as inn
    state "today.switching<br/>current inn torn down first" as sw
    state "today.landed<br/>Taproom, last room" as landed
    state "today.fallback<br/>F4 back in Brightwater, error as a line<br/>Taproom's refused key kept" as back
    state "today.add_inn<br/>F4 link or address, and key" as add
    state "today.forget<br/>F6 right click forgets at once<br/>nothing on a phone" as forget

    [*] --> inn
    inn --> sw : tap Taproom
    sw --> landed : inn opens
    sw --> back : refused or no answer
    back --> sw : tap Taproom again, same key
    inn --> add : tap plus
    inn --> forget : right click a tile

    classDef fault fill:#f6d2c8,stroke:#a8331a,color:#2b1d12
    class back,add,forget fault
```

</td>
<td valign="top">

```mermaid
stateDiagram-v2
    state "switch.in_inn<br/>rail with unread dots" as inn
    state "switch.opening<br/>Brightwater stays, dimmed" as opening
    state "switch.landed<br/>Taproom, last room" as landed
    state "switch.key_refused<br/>Taproom no longer knows this key" as refused
    state "switch.unreachable<br/>Can't reach, still in Brightwater" as unreach
    state "switch.removed<br/>tile gone" as removed
    state "switch.add<br/>one field: link or key" as add
    state "switch.tile_menu<br/>Open, Log out, Leave" as menu

    [*] --> inn
    inn --> opening : tap Taproom
    inn --> add : tap plus
    inn --> menu : long press a tile
    opening --> landed : inn opens
    opening --> refused : key refused
    opening --> unreach : no answer
    refused --> removed : Remove from this phone
    refused --> add : Paste a key or link
    refused --> [*] : I lost my key, lostkey.refused
    unreach --> opening : Try again
    add --> inn : Cancel
    add --> [*] : invitation, join.opening
    add --> [*] : key, device.recognised
    menu --> opening : Open
    menu --> [*] : Log out, logout.confirm_one
    menu --> [*] : Leave, leave.inn_confirm
    landed --> inn : tap Brightwater
    removed --> [*]

    classDef todo stroke-dasharray:5 4
    class refused,unreach,add,menu todo
```

</td>
</tr>
</table>

## States after

| ID | What the screen shows | Code today |
| --- | --- | --- |
| `switch.in_inn` | The rail across the top on a phone: a tile per inn in its colour, a dot for unread lines there, a plus at the end. Two tiles for one inn carry their names | Rail [index.html:651-670](../index.html#L651-L670), unread [672-691](../index.html#L672-L691). Names under tiles: **not built** |
| `switch.opening` | The current inn stays on screen, dimmed; the tapped tile shows it is busy | Today the current inn is torn down first ([index.html:707-710](../index.html#L707-L710)) and rebuilt on failure |
| `switch.landed` | The other inn, in its last room, under its own name | `open()` [index.html:531-569](../index.html#L531-L569) |
| `switch.key_refused` | Still in Brightwater, with a notice: "Taproom no longer knows the key on this phone. The innkeeper may have ended it. Your lines there are kept." Remove Taproom; Paste a key or link | **Not built**. Today: back to the previous inn with the error as a line ([index.html:719-721](../index.html#L719-L721), [730](../index.html#L730)); the refused key stays kept |
| `switch.unreachable` | Notice: "Can't reach Taproom. You're still in Brightwater." Try again | Same fallback as above, without the distinction |
| `switch.removed` | The tile gone; "Taproom removed from this phone" | `forgetInn()` [index.html:765-774](../index.html#L765-L774) |
| `switch.add` | Sheet "Add an inn" with one field, "Invitation link, device link or key" | Two fields today: [index.html:733-747](../index.html#L733-L747) |
| `switch.tile_menu` | Sheet for a tile: Open; Notifications; Log out of Taproom on this phone; Leave Taproom (in red) | Right click forgets the inn at once ([index.html:662](../index.html#L662)); no menu, nothing on a phone: **not built** |

## Transitions after

| From | To | Caused by |
| --- | --- | --- |
| `switch.in_inn` | `switch.opening` | you: tap another tile |
| `switch.in_inn` | `switch.add` / `switch.tile_menu` | you: tap plus / long press a tile |
| `switch.opening` | `switch.landed` | inn: opened |
| `switch.landed` | `switch.in_inn` | you: tap Brightwater |
| `switch.opening` | `switch.key_refused` | inn: 401 for the kept key |
| `switch.opening` | `switch.unreachable` | inn: no answer |
| `switch.key_refused` | `switch.removed` / `switch.add` / `lostkey.refused` | you: Remove / Paste a key or link / I lost my key |
| `switch.unreachable` | `switch.opening` | you: Try again |
| `switch.add` | `join.opening` / `device.recognised` / `switch.in_inn` | you: an invitation / a key or device link / Cancel |
| `switch.tile_menu` | `switch.opening` / `logout.confirm_one` / `leave.inn_confirm` | you: Open / Log out / Leave |

## Decisions for Max

**FL-7. What the page does with a key the inn refuses.**

- A. Mark it refused at once: never sent again, never restored by "stay as
  your old name"; the person chooses Remove or Paste a key or link.
- B. Remove it from the device without asking.
- C. Keep retrying it (today).

Recommend **A**. Basis: Nob reproduced F4's loop: "a key the inn refuses
stays in storage and is never dropped, and staying as the old name restores
it" (roadmap) **[ours]**. B loses the person's chance to read which inn it
was and paste a saved key.
