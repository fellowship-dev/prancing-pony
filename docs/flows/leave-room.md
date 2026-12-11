# Leave a room, or the inn

sam wants out of a room, or out of an inn altogether. Leaving tells the
inn; logging out only touches this device ([log-out.md](log-out.md)).
Answers the second half of **F6**: today "Leave this inn" forgets the inn on
this device and tells the inn nothing ([index.html:765-774](../index.html#L765-L774)),
and only group direct messages can be left
([index.html:1694-1706](../index.html#L1694-L1706)).

Today `POST /api/rooms/<room>/leave` on a public room only marks you as no
longer present ([reference.md](../reference.md#plain-https); the page sends it
when hidden, [index.html:1374-1377](../index.html#L1374-L1377)). Leaving a
room's list is new inn work.

Clickable: [mockups/index.html#leave.room_menu](mockups/index.html#leave.room_menu).

- **Value moment:** The room or the inn is gone from your list, and the inn
  knows (`leave.left`, `leave.inn_left`).

## Before and after

<table>
<tr><th>Before: today</th><th>After: proposed</th></tr>
<tr>
<td valign="top">

```mermaid
stateDiagram-v2
    state "today.in_room<br/>a public or private room" as room
    state "today.no_leave<br/>no Leave for a room,<br/>only a notify level of none" as none
    state "today.dm_leave<br/>Leave these direct messages" as dm
    state "today.forget_confirm<br/>F6 Leave this inn:<br/>the inn is not told" as inn

    [*] --> room
    room --> none : want out of this room
    room --> dm : in a group direct message
    dm --> room : left, first room opens
    room --> inn : Leave this inn

    classDef fault fill:#f6d2c8,stroke:#a8331a,color:#2b1d12
    class none,inn fault
```

</td>
<td valign="top">

```mermaid
stateDiagram-v2
    state "leave.room_menu<br/>room header menu" as menu
    state "leave.confirm_public<br/>gone from your list,<br/>back from Browse rooms" as pub
    state "leave.confirm_private<br/>back only by invitation" as priv
    state "leave.left<br/>in the main room" as left
    state "leave.inn_confirm<br/>Leave Taproom, or Log out instead" as inn
    state "leave.inn_left<br/>next inn, or the front door" as innleft

    [*] --> menu : tap the room's menu
    [*] --> inn : a tile's menu
    menu --> pub : Leave, public room
    menu --> priv : Leave, private room
    pub --> left : Leave
    priv --> left : Leave
    pub --> menu : Stay
    priv --> menu : Stay
    inn --> innleft : Leave Taproom
    inn --> [*] : Log out instead, logout.confirm_one
    inn --> [*] : Stay, switch.tile_menu

    classDef todo stroke-dasharray:5 4
    class menu,pub,priv,left,inn,innleft todo
```

</td>
</tr>
</table>

## States after

| ID | What the screen shows | Code today |
| --- | --- | --- |
| `leave.room_menu` | Sheet from the room header: Notifications; Leave #deploys (in red). The main room has no Leave row | **Not built** for rooms; notify levels exist in the inn ([reference.md](../reference.md#which-lines-reach-you)) |
| `leave.confirm_public` | "Leave #deploys? It goes from your list and stops notifying you. You can come back from Browse rooms." Stay; Leave | **Not built** |
| `leave.confirm_private` | "Leave #with-acme? It's private. To come back you need a new invitation from someone inside." Stay; Leave (red) | **Not built**. The group direct message version exists: [index.html:1694-1706](../index.html#L1694-L1706) |
| `leave.left` | The inn's main room; "You left #deploys" | Today after leaving a direct message: `openFirstRoom()` [index.html:1704](../index.html#L1704) |
| `leave.inn_confirm` | "Leave Taproom? Taproom ends your key and you give up the name sam there. Your lines stay. To come back you need a new invitation. Only want this phone to forget Taproom? Log out instead." Stay; Log out instead; Leave Taproom (red) | **Not built**. Today's "Leave this inn" is the log out ([index.html:2071](../index.html#L2071)) |
| `leave.inn_left` | The next inn on the rail; with none, the front door | [index.html:771-773](../index.html#L771-L773) |

## Transitions after

| From | To | Caused by |
| --- | --- | --- |
| `leave.room_menu` | `leave.confirm_public` / `leave.confirm_private` | you: Leave, on a public / private room |
| `leave.confirm_public`, `leave.confirm_private` | `leave.left` / `leave.room_menu` | you: Leave / Stay |
| `switch.tile_menu` | `leave.inn_confirm` | you: Leave the inn |
| `leave.inn_confirm` | `leave.inn_left` | you: Leave; inn: key ended |
| `leave.inn_confirm` | `logout.confirm_one` / `switch.tile_menu` | you: Log out instead / Stay (FL-44) |

## Decisions for Max

**FL-10. What leaving a public room means.**

- A. It leaves your list and stops notifying you; Browse rooms brings it
  back. The main room cannot be left, only quietened.
- B. The same as setting its notify level to none, with the room still
  listed.
- C. No leaving public rooms.

Recommend **A**. Basis: Slack does not let anyone leave #general, and lets
them leave and rejoin other public channels **[principle]**. B already
exists in the inn as a notify level, so it is the cheap fallback.

**FL-11. Does leaving an inn tell the inn?**

- A. Yes: the inn ends your key, your names are held as when dropped, your
  lines stay; the device forgets the inn.
- B. No: leaving only forgets on this device (today's behaviour, renamed
  Log out).

Recommend **A**, with B available as "Log out of Taproom". Basis: Max asked
for Log out distinct from Leave (roadmap, F6) **[ours]**; dropping a name
already keeps it held and its work paid
([reference.md](../reference.md#plain-https)) **[ours]**. Needs a new inn
route: a key holder cannot end their own key today (`POST /api/keys/revoke`
is the innkeeper's).

**FL-44. A way back from Leave Taproom?**

- A. A Stay button, as Leave #deploys? has. Drawn above.
- B. Only Log out instead and Leave Taproom. Drawn until December 11.

Recommend **A**. Basis: leaving ends your key for good, and with B a person
who opened this by mistake has only two ways to lose their place; the two
room questions beside it already have Stay **[ours]**. People need a marked
way out of a state they did not want (Nielsen's third heuristic)
**[principle]**.
