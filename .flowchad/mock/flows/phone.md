# The phone version

Switched off unless the address says `?phone=1`, which this device then keeps until
`?phone=0` (D-89); switched off, a phone sees `rooms` as it was. Switched on, below
760 pixels the page is one screen at a time with a bar at the foot: Rooms, Agents,
You (D-84). Rooms is the list of rooms; a room is the log and the composer as they
are, with a back arrow in place of the menu and no bar. The app opens on the list,
and a card at the top of it asks once to notify you of mentions. Agents opens My
Agents in the Pony app. Wider than 760 pixels nothing changes.

- **Value moment:** A room open, replying to a line (`phone.replying`).

```mermaid
stateDiagram-v2
    state "phone.list<br/>Rooms, and once: hear when someone mentions you" as list
    state "phone.list_quiet<br/>Rooms" as quiet
    state "phone.room<br/>A room: its lines and the composer" as room
    state "phone.replying<br/>Replying to a line" as replying
    [*] --> list : open the app with a key, switched on
    list --> quiet : Turn on, or Not now
    list --> room : tap a room
    quiet --> room : tap a room
    room --> list : Back, notifications not answered yet
    room --> quiet : Back
    room --> replying : Reply to this line
    replying --> room : Stop replying, or Send
    list --> [*] : Agents, opens My Agents in the Pony app
    list --> [*] : You, you.page
    quiet --> [*] : You, you.page
```

## States

| ID | What the screen shows | Code |
| --- | --- | --- |
| `phone.list` | The inn's rail, a card to turn on notifications for mentions (Turn on, Not now), the rooms and direct messages, the bar | `web/src/phone/phone.tsx`, `web/src/rooms/list.tsx` |
| `phone.list_quiet` | The same list without the card | `web/src/phone/phone.tsx` |
| `phone.room` | The room's title with a back arrow, its lines, the composer; no bar | `docs/index.html`, `web/src/lines` |
| `phone.replying` | The line replied to above the composer | `replyTo` in `docs/index.html` |

## Transitions

| From | To | Caused by |
| --- | --- | --- |
| `phone.list` | `phone.list_quiet` | you: Turn on, or Not now |
| `phone.list` / `phone.list_quiet` | `phone.room` | you: tap a room |
| `phone.room` | `phone.list` / `phone.list_quiet` | you: Back |
| `phone.room` | `phone.replying` | you: Reply to this line |
| `phone.replying` | `phone.room` | you: Stop replying, or Send |
| `phone.list` / `phone.list_quiet` | My Agents in the Pony app | you: Agents |
| `phone.list` / `phone.list_quiet` | `you.page` | you: You |

An invitation, a notification or a link to a room still opens straight into
its room.
