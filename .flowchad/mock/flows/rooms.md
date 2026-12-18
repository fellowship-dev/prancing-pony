# Rooms on a phone

Below 760 pixels the page opens straight into the last room, with a menu button
at the top left. The list of rooms slides in from the left over the room, with
every setting at its foot: who you are, your key, notifications, the room's and
the inn's actions.

- **Value moment:** A room open, replying to a line (`rooms.replying`).

```mermaid
stateDiagram-v2
    state "rooms.list<br/>The list of rooms, slid in over the room" as list
    state "rooms.room<br/>A room: its lines and the composer" as room
    state "rooms.replying<br/>Replying to a line" as replying
    [*] --> room : open the page with a key
    room --> list : the menu button
    list --> room : tap a room, or outside the list
    room --> replying : Reply to this line
    replying --> room : Stop replying, or Send
```

## States

| ID | What the screen shows | Code today |
| --- | --- | --- |
| `rooms.list` | The inn's rail, its rooms and direct messages, and the settings at the foot, over the room | `web/src/rooms/list.tsx`, `docs/index.html` |
| `rooms.room` | The room's title with the menu button, its lines, the composer | `docs/index.html`, `web/src/lines` |
| `rooms.replying` | The line replied to above the composer | `replyTo` in `docs/index.html` |

## Transitions

| From | To | Caused by |
| --- | --- | --- |
| `rooms.room` | `rooms.list` | you: the menu button |
| `rooms.list` | `rooms.room` | you: tap a room, or outside the list |
| `rooms.room` | `rooms.replying` | you: Reply to this line |
| `rooms.replying` | `rooms.room` | you: Stop replying, or Send |
