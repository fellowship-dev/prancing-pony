# Second device as the same person

> Design record of December 11 and 12, 2026. "Not built" and "Before" are as of then. The page as built is in [the handbook](../../openwiki/handbook/index.md) and its flows in [`.flowchad/mock/flows/`](../../.flowchad/mock/flows/).

sam is in Brightwater on a phone and wants to be sam on a laptop too. Today the
only way is "Save your key": copy the address and the key, then on the
laptop choose "Use a key instead" and paste each into its own field
([index.html:2285-2296](../index.html#L2285-L2296),
[268-271](../index.html#L268-L271)). That is the two-input form of **F4**.

This flow keeps the key model the inn has: one key per inn, which may hold
several names (D-06, D-11; [reference.md](../reference.md#plain-https)).
FL-1 below asks whether that should change.

Clickable: [mockups/index.html#device.you_menu](mockups/index.html#device.you_menu).

- **Value moment:** You are the same person on the second device
  (`device.landed`; today `today.in_inn`).

## Before and after

<table>
<tr><th>Before: today</th><th>After: proposed</th></tr>
<tr>
<td valign="top">

```mermaid
stateDiagram-v2
    state "today.key_sheet<br/>phone: Save your key<br/>address and key, two boxes" as sheet
    state "today.gate<br/>laptop: paste your invitation" as gate
    state "today.gate_key<br/>F4 laptop: two fields" as gate_key
    state "today.opening<br/>Opening the inn…" as opening
    state "today.in_inn<br/>sam on the laptop" as inn
    state "today.gate_error<br/>error on the gate" as err

    [*] --> sheet : phone, tap Save your key
    sheet --> gate : copy both, open the page on the laptop
    gate --> gate_key : Use a key instead
    gate_key --> opening : paste address, paste key
    opening --> inn : inn says hello
    opening --> err : a typo in either

    classDef fault fill:#f6d2c8,stroke:#a8331a,color:#2b1d12
    class gate_key fault
```

</td>
<td valign="top">

```mermaid
stateDiagram-v2
    state "device.you_menu<br/>phone: sam in Brightwater" as you
    state "device.link_shown<br/>a one-time device link" as link
    state "device.key_shown<br/>the key as one line" as key
    state "device.front_door<br/>laptop: one field" as door
    state "device.not_understood<br/>says what it takes" as nu
    state "device.recognised<br/>Brightwater, Continue as sam" as rec
    state "device.opening<br/>Opening Brightwater…" as opening
    state "device.landed<br/>sam on the laptop" as landed
    state "device.link_spent<br/>used or expired" as spent

    [*] --> you : phone, tap your name
    you --> link : Add a device
    you --> key : Save your key
    link --> rec : open the link on the laptop
    link --> spent : too late or used
    key --> door : laptop, open the page
    door --> rec : paste, Continue
    door --> nu : neither link nor key
    nu --> rec : paste again
    rec --> opening : Continue as sam
    rec --> door : Not me
    opening --> landed : inn opens
    opening --> [*] : key refused, lostkey.refused
    spent --> [*] : a new link, made on the phone

    classDef todo stroke-dasharray:5 4
    class you,link,door,nu,rec,spent todo
```

</td>
</tr>
</table>

## States after

| ID | What the screen shows | Code today |
| --- | --- | --- |
| `device.you_menu` | Sheet "sam in Brightwater": Edit your name and status; Add a device; Save your key; Notifications; Log out on this phone | Separate buttons today: name [index.html:2183](../index.html#L2183), key [2285](../index.html#L2285), notifications [2275](../index.html#L2275). One menu: **not built** |
| `device.link_shown` | "Open this link on your laptop. It works once, for 10 minutes, and makes that browser sam in Brightwater." The link; Copy link | **Not built**, in the page or the inn |
| `device.key_shown` | "Keep this in your password manager. Paste it on another device to be sam there." Address and key as one line; Copy | Two separate fields today: [index.html:2285-2296](../index.html#L2285-L2296) |
| `device.front_door` | One field: "Invitation link, device link or key"; Continue | Two modes and three fields today: [index.html:263-276](../index.html#L263-L276) |
| `device.not_understood` | "That is not an invitation link, a device link or a key. An address alone is not enough: add the key after it." | [index.html:461](../index.html#L461), [459](../index.html#L459) |
| `device.recognised` | The inn's mark, name and address; "Continue as sam"; Not me | **Not built**; the names a key holds come from `GET /api/names` ([index.html:540](../index.html#L540)) |
| `device.opening` | "Opening Brightwater…" | [index.html:261](../index.html#L261) |
| `device.landed` | Brightwater's main room on first open, the last room after | [index.html:558-563](../index.html#L558-L563) |
| `device.link_spent` | "This device link was used or expired. Make a new one on your phone: You, then Add a device." | **Not built** |

## Transitions after

| From | To | Caused by |
| --- | --- | --- |
| `device.you_menu` | `device.link_shown` / `device.key_shown` | you: Add a device / Save your key |
| `device.link_shown` | `device.recognised` | you, on the laptop: open the link |
| `device.link_shown` | `device.link_spent` | inn: used or expired |
| `device.key_shown` | `device.front_door` | you: open the page on the laptop |
| `device.front_door` | `device.recognised` | you: paste, Continue |
| `device.front_door` | `device.not_understood` | page: neither a link nor a key |
| `device.not_understood` | `device.recognised` | you: paste again |
| `device.recognised` | `device.opening` / `device.front_door` | you: Continue as sam / Not me |
| `device.opening` | `device.landed` | inn: opened |
| `device.opening` | `lostkey.refused` | inn: key refused |

## Decisions for Max

**FL-1. One account across inns, or one key per inn.**

- A. One key per inn, as the inn works now. The page holds them all and
  shows them as "you on this device". Each inn stays self-contained,
  hosted or self-hosted.
- B. One account across inns, signed in once (the hosted sign-in, B-14,
  better-auth), with the account holding a key per inn.
- C. A now, B later for hosted inns only, at the front desk.

Recommend **C**. Basis: D-06 (the inn is its key) and D-11 **[ours]**; the
onboarding design keeps accounts out of the inn and at the front desk (section E)
**[ours]**; Max asked to talk hosted against self-hosted first (roadmap,
"Invitations and accounts") **[ours]**, so this is his call.

**FL-6. How a second device becomes the same person.**

- A. Copy the key, as now, but as one line pasted into one field.
- B. A device link: the inn makes a one-time, short-lived link that signs
  another browser in with the same key. Needs a new inn route.
- C. Wait for hosted sign-in (FL-1 B).

Recommend **A now, B next**. Basis: A is page work only and fixes F4's two
fields **[ours]**; linking a device by a short-lived code shown on a device
already signed in is how Signal and WhatsApp add devices **[principle]**.
Test for B: Sam adds a laptop without help in under a minute
**[hypothesis]**.
