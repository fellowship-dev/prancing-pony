# Lost key

> Design record of December 11 and 12, 2026. "Not built" and "Before" are as of then. The page as built is in [the handbook](../../openwiki/handbook/index.md) and its flows in [`.flowchad/mock/flows/`](../../.flowchad/mock/flows/).

The inn refuses the key this device holds (the innkeeper revoked it, or a
room-only key ended), or the browser forgot everything. sam wants back in,
ideally as sam. Today a refused key stays in storage, is tried again on
every load and is restored by "stay as your old name": the loop in **F4**
([today.md](today.md)).

The inn can already give a name to another key: the innkeeper's
`POST /api/names/move` "gives a name to another key so someone who lost a
key keeps their name" ([reference.md](../reference.md#pushes-to-a-closed-page)).

Clickable: [mockups/index.html#lostkey.refused](mockups/index.html#lostkey.refused).

- **Value moment:** You have your old name back (`lostkey.restored`).

## Before and after

<table>
<tr><th>Before: today</th><th>After: proposed</th></tr>
<tr>
<td valign="top">

```mermaid
stateDiagram-v2
    state "today.opening<br/>Opening the inn…" as opening
    state "today.other_inn<br/>another kept inn opens,<br/>error as a line" as other
    state "today.gate_error<br/>F4 gate with the error,<br/>refused key still kept" as err
    state "today.splash<br/>a new invitation:<br/>any name but the old one" as splash
    state "today.new_name<br/>in as sam-2 for good,<br/>unless someone runs a command" as newname

    [*] --> opening : page loads with a kept key
    opening --> other : key refused, another inn kept
    opening --> err : key refused, nothing else
    err --> opening : reload, same key again
    other --> opening : tap that inn again
    err --> splash : a new invitation arrives
    splash --> newname : Come in

    classDef fault fill:#f6d2c8,stroke:#a8331a,color:#2b1d12
    class err,newname fault
```

</td>
<td valign="top">

```mermaid
stateDiagram-v2
    state "lostkey.refused<br/>Brightwater doesn't know this key<br/>refused key dropped here" as refused
    state "lostkey.forgotten<br/>this browser holds nothing" as forgotten
    state "lostkey.paste<br/>one field" as paste
    state "lostkey.new_invitation<br/>Were you sam here?" as newinv
    state "lostkey.waiting<br/>in as sam-2, Ask Max" as waiting
    state "lostkey.asked<br/>asked, told here" as asked
    state "lostkey.restored<br/>sam again" as restored
    state "lostkey.removed<br/>inn removed from this phone" as removed

    [*] --> refused : inn refuses the kept key
    [*] --> forgotten : browser data cleared
    refused --> paste : Paste a saved key
    refused --> newinv : I have a new invitation
    refused --> removed : Remove
    forgotten --> paste : paste a key
    forgotten --> newinv : open an invitation
    paste --> restored : key good
    paste --> refused : refused too
    newinv --> waiting : Come in
    waiting --> asked : Ask Max
    asked --> restored : Max moves the name
    removed --> [*]

    classDef todo stroke-dasharray:5 4
    class refused,forgotten,paste,newinv,waiting,asked,restored todo
```

</td>
</tr>
</table>

## States after

| ID | What the screen shows | Code today |
| --- | --- | --- |
| `lostkey.refused` | The inn's mark: "Brightwater doesn't know the key on this phone any more. The innkeeper may have ended it, or it was replaced. Your name and lines are kept in Brightwater." Paste a saved key; I have a new invitation; Remove Brightwater from this phone. The refused key is dropped from the device here | **Not built**. Today the gate with the inn's error ([index.html:2427](../index.html#L2427)) and the key kept ([2425-2428](../index.html#L2425-L2428)) |
| `lostkey.forgotten` | The front door: "If this phone forgot you, paste your saved key or open a new invitation." One field | Gate [index.html:263-276](../index.html#L263-L276) |
| `lostkey.paste` | The same one field, filled | [index.html:456-459](../index.html#L456-L459), two fields |
| `lostkey.new_invitation` | The splash, with "Were you sam here? That name stays with your old key until Max moves it to you." and a name field ("sam-2") | **Not built** |
| `lostkey.waiting` | The room as sam-2, with a notice: "You're sam-2 for now. Max can give you sam back." Ask Max | **Not built** |
| `lostkey.asked` | Notice: "Asked Max to give you sam back. You'll be told here." | **Not built**: no way for a key holder to ask; the move itself exists for the innkeeper |
| `lostkey.restored` | The room as sam; "You're sam again" | The page would learn it from `GET /api/names` ([index.html:540](../index.html#L540)) |
| `lostkey.removed` | The front door, or the next inn | [index.html:765-774](../index.html#L765-L774) |

## Transitions after

| From | To | Caused by |
| --- | --- | --- |
| `switch.key_refused`, `inside.recognised`, `device.opening` | `lostkey.refused` | inn: 401 for the kept key |
| start | `lostkey.forgotten` | page: the browser's data was cleared |
| `lostkey.refused` | `lostkey.paste` / `lostkey.new_invitation` / `lostkey.removed` | you |
| `lostkey.forgotten` | `lostkey.paste` / `lostkey.new_invitation` | you: paste a key / an invitation |
| `lostkey.paste` | `lostkey.restored` / `lostkey.refused` | inn: key good / refused |
| `lostkey.new_invitation` | `lostkey.waiting` | you: Come in; inn: new key |
| `lostkey.waiting` | `lostkey.asked` | you: Ask the innkeeper |
| `lostkey.asked` | `lostkey.restored` | inn: the innkeeper moved the name |

## Decisions for Max

**FL-12. How someone gets their old name back.**

- A. The innkeeper moves it: the person asks from the page, the innkeeper
  approves, the inn's existing move runs.
- B. Self-service, by proving who you are another way (an email on the
  hosted front desk).
- C. No recovery; the old name stays held.

Recommend **A** now, **B** only with hosted sign-in (FL-1). Basis: the move
already exists and keeps work paid to the right key
([reference.md](../reference.md#plain-https)) **[ours]**; an innkeeper knows
their people, and a key-only inn has nothing else to prove identity with
**[ours]**. Needs a small new piece: a way for the new key to ask.
