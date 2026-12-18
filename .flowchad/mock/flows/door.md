# Coming in on a phone

A person opens the inn's address on a phone for the first time, from an invitation
link or with a key they saved. The page has no account and no password: an
invitation gives a key, and a saved key opens the inn again.
The door is the same at every width.

- **Value moment:** The key goes in and the inn opens (`door.key`).

```mermaid
stateDiagram-v2
    state "door.invitation<br/>Paste your invitation link" as invitation
    state "door.key<br/>The inn's address and your key" as key
    [*] --> invitation : open the address with no key kept
    invitation --> key : Use a key instead
    key --> invitation : Use an invitation link instead
    invitation --> [*] : Enter, rooms.room
    key --> [*] : Enter, rooms.room
```

## States

| ID | What the screen shows | Code today |
| --- | --- | --- |
| `door.invitation` | The name, one line on what the inn is, a field for the invitation link, Enter | `web/src/splash/gate.tsx` |
| `door.key` | Fields for the inn's address and the key, Enter | `web/src/splash/gate.tsx` |

## Transitions

| From | To | Caused by |
| --- | --- | --- |
| `door.invitation` | `door.key` | you: Use a key instead |
| `door.key` | `door.invitation` | you: Use an invitation link instead |
| `door.invitation` | `rooms.room` | you: Enter, with a link the inn takes |
| `door.key` | `rooms.room` | you: Enter, with a key the inn knows |
