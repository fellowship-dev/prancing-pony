# You, on a phone

With the phone version switched on (see `phone`), everything about you on this
inn and this phone, on one page, under You in the bar (D-84): your name and
status, your key, notifications on this phone, the room's own actions, the inn's,
and logging out. Wider than 760 pixels these are the panel at the foot of the room
list, its Settings and the room's menu. Each row here presses the page's own
button, with its words and glyph, so what it opens is the same.

- **Value moment:** Your key, ready to save (`you.key`).

```mermaid
stateDiagram-v2
    state "you.page<br/>You: name, key, this phone, this room, this inn" as page
    state "you.key<br/>Save your key" as key
    state "you.logout<br/>Log out on this device?" as logout
    [*] --> page : You in the bar
    page --> key : Save your key
    key --> page : Done
    page --> logout : Log out on this device
    logout --> page : Cancel
    logout --> [*] : Log out, door.invitation
    page --> [*] : Rooms in the bar, phone.list_quiet
    page --> [*] : Rooms in the bar, notifications unanswered, phone.list
```

## States

| ID | What the screen shows | Code |
| --- | --- | --- |
| `you.page` | Your face, name and status; Edit profile, Save your key; notifications; the room's own rows (Room note, Archive, Close, as the page offers them); who may message you, Connect an agent, Invite someone, the inn's logo, Settings, Leave this inn; Log out on this device | `web/src/phone/you.tsx` |
| `you.key` | The inn's address and your key, Copy key, Done | `keyBtn` in `docs/index.html` |
| `you.logout` | What logging out forgets, Log out, Cancel | `logoutBtn` in `docs/index.html` |

## Transitions

| From | To | Caused by |
| --- | --- | --- |
| `you.page` | `you.key` | you: Save your key |
| `you.key` | `you.page` | you: Done |
| `you.page` | `you.logout` | you: Log out on this device |
| `you.logout` | `you.page` | you: Cancel |
| `you.logout` | `door.invitation` | you: Log out |
| `you.page` | `phone.list_quiet` | you: Rooms in the bar |
| `you.page` | `phone.list` | you: Rooms in the bar, notifications not answered yet |
