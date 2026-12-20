# Coming in with a key

> Design record of December 11 and 12, 2026. "Not built" and "Before" are as of then. The page as built is in [the handbook](../../openwiki/handbook/index.md) and its flows in [`.flowchad/mock/flows/`](../../.flowchad/mock/flows/).

sam saved their key (a password manager, a note) and opens the page on a
device that does not hold it. They want to paste it once and be sam in
Brightwater. Today the gate takes an invitation in one field; a key needs "Use a
key instead" and two more fields, the inn's address and the key: **F4**.

On an inn's own page the address is the page's own, so the key alone is
enough. On a page that holds several inns, the key travels with its address
as one line, as [second-device.md](second-device.md) shows it.

Clickable: [mockups/index.html#login.front_door](mockups/index.html#login.front_door).

- **Value moment:** You are in your last room, as yourself (`login.landed`;
  today `today.in_inn`).

## Before and after

<table>
<tr><th>Before: today</th><th>After: proposed</th></tr>
<tr>
<td valign="top">

```mermaid
stateDiagram-v2
    state "today.gate<br/>Paste your invitation link" as gate
    state "today.gate_key<br/>F4 Inn address, Key" as gate_key
    state "today.opening<br/>Opening the inn…" as opening
    state "today.in_inn<br/>F3 first room by name" as inn
    state "today.gate_error<br/>the inn's words, under Enter" as err

    [*] --> gate : open the page
    gate --> gate_key : Use a key instead
    gate_key --> gate : Use an invitation link instead
    gate_key --> err : key field empty
    gate_key --> opening : Enter
    opening --> inn : inn says hello
    opening --> err : key refused or address wrong
    err --> gate_key : fix a field

    classDef fault fill:#f6d2c8,stroke:#a8331a,color:#2b1d12
    class gate_key,inn fault
```

</td>
<td valign="top">

```mermaid
stateDiagram-v2
    state "login.front_door<br/>one field: link or key" as door
    state "login.not_understood<br/>says the three things it takes" as nu
    state "login.recognised<br/>Brightwater, Continue as sam" as rec
    state "login.choose_name<br/>this key holds two names" as choose
    state "login.opening<br/>Opening Brightwater…" as opening
    state "login.landed<br/>last room, else main room" as landed

    [*] --> door : open the page
    door --> rec : paste a key, Continue
    door --> nu : neither link nor key
    door --> [*] : an invitation, join.opening
    nu --> rec : paste again
    rec --> choose : key holds several names
    rec --> opening : Continue as sam
    rec --> door : Not me
    choose --> opening : pick one
    opening --> landed : inn opens
    opening --> [*] : key refused, lostkey.refused

    classDef todo stroke-dasharray:5 4
    class door,nu,rec,choose todo
```

</td>
</tr>
</table>

## States after

| ID | What the screen shows | Code today |
| --- | --- | --- |
| `login.front_door` | "Come in", one field labelled "Invitation link, device link or key", "Paste whichever you have. The page tells which it is.", Continue | Two modes, three fields: [index.html:263-276](../index.html#L263-L276), [2022-2028](../index.html#L2022-L2028). **Not built** |
| `login.not_understood` | "That is not an invitation link, a device link or a key. An address alone is not enough: add the key after it." | [index.html:459](../index.html#L459), [461](../index.html#L461) |
| `login.recognised` | The inn's mark, name and address, "Continue as sam", Not me | **Not built**. The names come from `GET /api/names` ([index.html:540](../index.html#L540)) |
| `login.choose_name` | "This key is sam and sam-qa in Brightwater. Which one?" | **Not built**; today the first name is taken silently ([index.html:540](../index.html#L540)) |
| `login.opening` | "Opening Brightwater…" | [index.html:261](../index.html#L261), `open()` [531-569](../index.html#L531-L569) |
| `login.landed` | The last room on this device, else the inn's main room | [index.html:558-563](../index.html#L558-L563) |

## Transitions after

| From | To | Caused by |
| --- | --- | --- |
| `login.front_door` | `login.recognised` | you: paste a key or key line; page: it reads as a key |
| `login.front_door` | `join.opening` | page: it reads as an invitation ([first-visit-invitation.md](first-visit-invitation.md)) |
| `login.front_door` | `login.not_understood` | page: neither |
| `login.not_understood` | `login.recognised` | you: paste again |
| `login.recognised` | `login.choose_name` | inn: the key holds more than one name |
| `login.recognised` | `login.opening` / `login.front_door` | you: Continue as sam / Not me |
| `login.choose_name` | `login.opening` | you: pick a name |
| `login.opening` | `login.landed` | inn: hello answered |
| `login.opening` | `lostkey.refused` | inn: 401 ([lost-key.md](lost-key.md)) |

## Decisions for Max

**FL-13. What a saved key looks like.**

- A. One line: the inn's address, a space, the key. One paste works on any
  page.
- B. The key alone, with the inn's address found from the key (the key
  would carry it, a change to the inn).
- C. Two separate things, as today.

Recommend **A**. Basis: F4, "one input would take a link or a key"
(roadmap) **[ours]**; A needs no change to the inn and reads plainly in a
password manager **[ours]**. B is neater but changes every key ever given.
