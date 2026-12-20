# Today: how the page behaves now

> Design record of December 11 and 12, 2026. "Not built" and "Before" are as of then. The page as built is in [the handbook](../../openwiki/handbook/index.md) and its flows in [`.flowchad/mock/flows/`](../../.flowchad/mock/flows/).

What `docs/index.html` does at commit `841171c`, read from the code. Max hit
six faults on his phone on December 11, 2026; each is marked **F1** to
**F6** where it happens. Nob reproduced the cause of F4's loop on both
addresses and in the page stack (roadmap, "Join, switch and leave").

Mockups of the proposed flows: [mockups/index.html](mockups/index.html).

## The six faults

| Fault | What Max saw | Where it happens | Why |
| --- | --- | --- | --- |
| **F1** | The splash does not make clear which inn you join | `today.splash` | The splash's heading is the inn's name from its signed statement ([index.html:490](../index.html#L490)), and `INN_NAME` defaults to "The Prancing Pony" ([settings.md](../settings.md)), the product's own name. The gate card before it is also headed "The Prancing Pony" ([index.html:265](../index.html#L265)). Only the host in small type ([index.html:491](../index.html#L491)) says which inn it is. Nothing says who invited you or where you will land |
| **F2** | The "paste your key" card flashes during a redemption | `today.gate_flash` | After Come in succeeds, the splash's `finally` shows the gate card again ([index.html:514](../index.html#L514)) while `open()` still runs ([index.html:463](../index.html#L463)). The "Opening the inn…" cover was hidden at [index.html:489](../index.html#L489), so the gate card, with "Use a key instead", is on screen until the room appears |
| **F3** | You land in the alphabetically first room, not a main room | `today.in_inn` | With no `?room=` and no remembered room, `open()` calls `openFirstRoom()` ([index.html:561-563](../index.html#L561-L563)), which takes the first room that is not a direct message, in the order the inn lists them ([index.html:847](../index.html#L847)). The inn has no main-room setting |
| **F4** | The inn selector has two inputs where one would do, and staying as your old name loops back to it | `today.gate_key`, `today.add_inn`, `today.stay_loop` | "Use a key instead" swaps in two fields, address and key ([index.html:268-271](../index.html#L268-L271), [2022-2028](../index.html#L2022-L2028)); "Add an inn" asks for a link or address and a key separately ([index.html:733-747](../index.html#L733-L747)). The loop: "Stay as …" ([index.html:493-494](../index.html#L493-L494), [500](../index.html#L500)) rejects the splash, the page goes back to the key it held ([index.html:451-454](../index.html#L451-L454)) and opens with it ([index.html:463](../index.html#L463)). If the inn refuses that key, the error lands on the gate ([index.html:465](../index.html#L465)), but the key is never dropped: `open()` only writes it on success ([index.html:547](../index.html#L547)) and the start-up failure path keeps it ([index.html:2425-2428](../index.html#L2425-L2428)). The next load reads it again ([index.html:2412](../index.html#L2412)) and fails the same way |
| **F5** | An invitation to an inn you are already in is where it went wrong | `today.splash` with "Stay as" | The page does not ask the inn whether it already holds a key there. It shows the splash with a name field and "Stay as …" ([index.html:493-494](../index.html#L493-L494)). Come in redeems a new key ([index.html:505](../index.html#L505)) and `keepRedeemed()` adds a second entry for the same inn because entries are told apart by address and key ([index.html:579](../index.html#L579), [644-649](../index.html#L644-L649)). Max: "I accepted yours, created a new user" |
| **F6** | A Leave button but no Log out | `today.forget_confirm` | The only way out is "Leave this inn" ([index.html:319](../index.html#L319), [2071](../index.html#L2071)), which forgets the inn on this device and tells the inn nothing ([index.html:765-774](../index.html#L765-L774)); with no inn left it drops the key and reloads ([index.html:571-574](../index.html#L571-L574)). So "Leave" means "log out of one inn", and there is no way to log out of all of them. It asks with the browser's `confirm()` ([index.html:766](../index.html#L766)) |

## Diagram

Red states are where a fault happens. Read from the top: the page loads, and
either opens an inn with a key it kept, shows an invitation, or shows the
gate where you paste one.

```mermaid
stateDiagram-v2
    state "today.boot<br/>page loads, reads what it kept" as boot
    state "today.opening<br/>Opening the inn…" as opening
    state "today.gate<br/>The Prancing Pony, paste your invitation" as gate
    state "today.gate_key<br/>F4 two fields, address and key" as gate_key
    state "today.splash<br/>F1 F5 An invitation to (inn name)" as splash
    state "today.password_prompt<br/>browser prompt box" as password_prompt
    state "today.redeeming<br/>Coming in…" as redeeming
    state "today.gate_flash<br/>F2 gate card shown while the room loads" as gate_flash
    state "today.in_inn<br/>F3 first room by alphabet" as in_inn
    state "today.add_inn<br/>F4 two fields again" as add_inn
    state "today.stay_loop<br/>F4 back to a key the inn refused" as stay_loop
    state "today.forget_confirm<br/>F6 Leave, which only forgets here" as forget_confirm
    state "today.gate_error<br/>gate with the inn's error" as gate_error

    [*] --> boot
    boot --> splash : link holds an invitation
    boot --> opening : a key was kept
    boot --> gate : nothing kept
    opening --> in_inn : inn says hello
    opening --> gate_error : key refused, no other inn opens
    gate --> splash : paste invitation
    gate --> gate_key : Use a key instead
    gate_key --> opening : address and key
    splash --> password_prompt : inn wants a password
    password_prompt --> redeeming : typed
    splash --> redeeming : Come in
    splash --> splash : name refused
    splash --> stay_loop : Stay as old name
    redeeming --> gate_flash : key given
    gate_flash --> in_inn : room drawn
    redeeming --> gate_error : invitation spent
    stay_loop --> in_inn : old key still good
    stay_loop --> gate_error : old key refused, still kept
    gate_error --> opening : reload tries the same key
    in_inn --> add_inn : tap plus
    add_inn --> splash : an invitation
    add_inn --> opening : address and key
    in_inn --> splash : invitation opened in this tab
    in_inn --> forget_confirm : Leave this inn
    forget_confirm --> in_inn : another inn kept
    forget_confirm --> gate : none kept, key dropped

    classDef fault fill:#f6d2c8,stroke:#a8331a,color:#2b1d12
    class gate_key,splash,gate_flash,in_inn,add_inn,stay_loop,forget_confirm fault
```

## States

| ID | What the screen shows | Code today |
| --- | --- | --- |
| `today.boot` | Nothing yet; moves an older single key into the list of inns, picks the inn a notification named, or the first kept inn | [index.html:2409-2420](../index.html#L2409-L2420), [588-607](../index.html#L588-L607) |
| `today.opening` | "Opening the inn…" | [index.html:261](../index.html#L261), [2421-2428](../index.html#L2421-L2428), `open()` [531-569](../index.html#L531-L569) |
| `today.gate` | "The Prancing Pony", one field for an invitation link, Enter, "Use a key instead"; "Walk in as a guest" on an open inn | [index.html:263-276](../index.html#L263-L276), [2430-2435](../index.html#L2430-L2435) |
| `today.gate_key` | Two fields: inn address and key | [index.html:268-271](../index.html#L268-L271), [2022-2028](../index.html#L2022-L2028), [456-459](../index.html#L456-L459) |
| `today.splash` | "An invitation to", the inn's name, its host, "1 public room · 2 here now" on an open inn, a name field, Come in, "Stay as …" when a key is held | [index.html:277-289](../index.html#L277-L289), `invitedIn()` [486-516](../index.html#L486-L516), [520-529](../index.html#L520-L529) |
| `today.password_prompt` | The browser's own prompt box | [index.html:478](../index.html#L478) |
| `today.redeeming` | "Coming in…" on the button | [index.html:501-512](../index.html#L501-L512), `redeem()` [471-481](../index.html#L471-L481) |
| `today.gate_flash` | The gate card, while the room loads | [index.html:514](../index.html#L514) |
| `today.in_inn` | Rail, rooms, the first or remembered room | [index.html:292-357](../index.html#L292-L357), [558-563](../index.html#L558-L563), [847](../index.html#L847), rail [651-670](../index.html#L651-L670) |
| `today.add_inn` | Sheet "Add an inn" with two fields | [index.html:733-747](../index.html#L733-L747) |
| `today.stay_loop` | Back to the previous inn with its old key, or the gate with an error | [index.html:451-454](../index.html#L451-L454), [465](../index.html#L465), [749-752](../index.html#L749-L752) |
| `today.forget_confirm` | Browser `confirm()`: "Forget … on this device? The inn is not told." | [index.html:765-774](../index.html#L765-L774), [2071](../index.html#L2071), [662](../index.html#L662) |
| `today.gate_error` | The gate with the inn's error under the button | [index.html:465](../index.html#L465), [2427](../index.html#L2427), [717](../index.html#L717) |

Also today, and kept by the proposals: switching inns (`switchInn()`
[index.html:725-731](../index.html#L725-L731), falling back to the inn you
were in, [707-723](../index.html#L707-L723)); "Save your key", which shows
address and key to copy ([index.html:2285-2296](../index.html#L2285-L2296));
leaving a group direct message ([index.html:1694-1706](../index.html#L1694-L1706));
and the address check that asks with `confirm()` when an address answers as
another inn ([index.html:419-435](../index.html#L419-L435)).

## Faults found in the code while drawing the flows

| Fault | What | Where |
| --- | --- | --- |
| **C1** | Only the innkeeper's master token may make an invitation. A hosted inn's keeper, a moderator, cannot invite a teammate or their own agent, and the page hides "Invite someone" from everyone but the token holder | Inn: `ownerOnly` in `createInvite` ([src/chat/keys.ts:222](../../src/chat/keys.ts#L222)); page: [index.html:788](../index.html#L788) |
| **C2** | The inn can already describe an invitation before it is used (who made it, its line about itself, its rooms, how many are there), but the page never asks, so the splash shows only the inn's name and host | Inn: `GET /api/invites/<code>` ([src/actions.ts:476-480](../../src/actions.ts#L476-L480), [src/chat/keys.ts:260-267](../../src/chat/keys.ts#L260-L267), [reference.md](../reference.md#invite-someone)); page: [index.html:486-516](../index.html#L486-L516) |
| **C3** | A new inn has no room. The keeper's first screen is "No rooms yet. Open one from the left." | [index.html:849-852](../index.html#L849-L852); rooms are only ever made by someone ([src/directory.ts:400](../../src/directory.ts#L400) lists what exists) |
| **C4** | Between the desk and the inn everything is by hand and invisible: the request is stored and announced in a room; a person opens the inn, copies the keeper's invitation into an email. The invitation lasts seven days | Desk `take()` (`src/desk.ts:33-47` in prancing-pony-desk); [bin/workspace.mjs:241-249](../../bin/workspace.mjs#L241-L249), [docs/hosting-workspaces.md](../hosting-workspaces.md) |
| **C5** | The page cannot make a pass to one room; its invite sheet only grants private rooms beside every public room. A pass that ends leaves its key kept, and F4's loop follows | [index.html:2308-2312](../index.html#L2308-L2312); passes: [reference.md](../reference.md#invite-someone) |

## What the code could not tell

- Which name Max's splash showed. If his inn left `INN_NAME` unset it read
  "The Prancing Pony", which alone would explain F1.
- The exact words "Continue as". `main` says "Stay as …"
  ([index.html:494](../index.html#L494)); "Continue as" may be from the held
  `trial/splash-fixes` branch.

Rooms are listed by name ([src/directory.ts:400](../../src/directory.ts#L400)),
so F3's "first room" is the alphabetically first, as Max saw.
