# Settings behind your avatar

sam wants to change how they appear, what reaches their phone and who may
write to them, without reading a list of eleven rows every time they open
the room list. Max, December 11, on his phone: "the settings are getting out
of control. See how others do it. I have my own avatar and name at the
button. Upon click a context menu comes up with the settings. If they are
too many settings, you open a modal or even a dedicated page. I'd like to
see prototypes."

Today the bottom of the room list holds personal settings, room actions and
a log out under the wrong name, all in one column
([index.html:309-320](../index.html#L309-L320)), and the friends list sits
in the room list above it ([index.html:301-307](../index.html#L301-L307)).
This flow replaces that column with one panel: your avatar, name and status.
A tap opens a short menu; everything else is on a settings page with six
sections. Room actions move to the room's own menu. The log out and leave
rows follow [log-out.md](log-out.md) and [leave-room.md](leave-room.md).

Clickable: [mockups/settings.html](mockups/settings.html#settings.sidebar).

## How others do it

| App | Where you are | What a tap opens | Where the rest lives |
| --- | --- | --- | --- |
| Discord, desktop | Bottom left of the channel list: avatar, name, status, then mute, deafen and a cog | Avatar: a small card with status (online, idle, do not disturb, invisible) and switch accounts. Cog: User Settings | User Settings, a full-window overlay with a section list on the left (My Account, Profiles, Notifications, Appearance, Devices…) and Log Out at the end of that list. Sources: [Drexel help](https://support.cci.drexel.edu/getting-connected/discord/discord-user-profile-and-status/), [Computer Hope](https://computerhope.com/issues/ch002191.htm) |
| Discord, phone | The "You" tab in the bottom bar | Your profile, with a cog at its top right | Settings as a pushed page of sections. Source: [Discord, You Bar FAQ](https://support.discord.com/hc/en-us/articles/40953848660759-You-Bar-FAQ) |
| Slack | Your profile picture in the sidebar | A menu: status, set yourself away, pause notifications, Profile, Preferences, sign out | Preferences, a modal with sections (Notifications, Appearance, Messages and media…). Source: [Slack help, status and availability](https://slack.com/help/articles/201864558) |
| Linear | The workspace name, top left | A menu: Settings, invite, switch workspace, log out | Settings as a page with its own sidebar: Account (Profile, Preferences, Notifications) above the workspace's own sections. Sources: [Linear, workspaces](https://linear.app/docs/workspaces), [Linear, profile](https://linear.app/docs/profile) |

What the three share: one entry point that shows who you are; a menu of
four to seven rows for what changes daily (status, pausing notifications,
your profile) with Settings and Log out at its end; a page or modal of
named sections for the rest; and anything about a room or a server in that
room's or server's own menu, never in the personal one. Exact menu rows on
today's builds were not checked against the live apps; the table is from
the help pages linked and from use **[unverified in detail]**.

- **Value moment:** The change shows where you made it, and you are back
  where you were (`settings.saved`).

## Before and after

<table>
<tr><th>Before: today</th><th>After: proposed</th></tr>
<tr>
<td valign="top">

```mermaid
stateDiagram-v2
    state "today.sidebar<br/>S2 up to eleven rows at the foot<br/>S3 friends in the room list" as side
    state "today.edit_sheet<br/>Edit who you are" as edit
    state "today.notify_toggle<br/>S1 a label that is a switch" as notify
    state "today.dm_sheet<br/>Who may message you" as dms
    state "today.key_sheet<br/>Save your key" as key
    state "today.room_rows<br/>note, invite, archive, close<br/>appear as rooms change" as room
    state "today.forget_confirm<br/>F6 Leave this inn, a confirm box" as forget
    state "today.no_appearance<br/>S4 no palette, theme, density" as look
    state "today.no_room_level<br/>S5 the inn keeps a level per room<br/>the page has no picker" as level

    [*] --> side
    side --> edit : Edit
    side --> notify : tap, on or off at once
    side --> dms : Who may message you
    side --> key : Save your key
    side --> room : a room row
    side --> forget : Leave this inn
    side --> look
    side --> level

    classDef fault fill:#f6d2c8,stroke:#a8331a,color:#2b1d12
    class side,notify,forget,look,level fault
```

</td>
<td valign="top">

```mermaid
stateDiagram-v2
    state "settings.sidebar<br/>one panel: avatar, name, status, cog" as side
    state "settings.user_menu<br/>status, profile, notifications,<br/>settings, log out" as menu
    state "settings.status<br/>set a status" as status
    state "settings.page<br/>six sections" as page
    state "settings.profile" as profile
    state "settings.notifications" as notes
    state "settings.messages<br/>who may write, friends" as msgs
    state "settings.appearance<br/>palette, theme, density" as look
    state "settings.keys<br/>save your key, add a device" as keys
    state "settings.inns<br/>log out or leave each inn" as inns
    state "settings.room_menu<br/>the room's own rows" as room
    state "settings.room_notify<br/>all, mentions, friends, none" as level
    state "settings.saved<br/>the change shows where you made it" as saved

    [*] --> side
    side --> menu : tap the panel
    side --> page : tap the cog
    menu --> status : Set a status
    menu --> profile : Edit profile
    menu --> notes : Notifications
    menu --> msgs : Friend asks
    menu --> page : Settings
    status --> saved : Save or Clear
    menu --> [*] : Log out, logout.confirm
    page --> profile
    page --> notes
    page --> msgs
    page --> look
    page --> keys
    page --> inns
    inns --> [*] : Log out of one, logout.confirm_one
    inns --> [*] : Leave, leave.inn_confirm
    inns --> [*] : Log out of all, logout.confirm
    keys --> [*] : Add a device, device.link_shown
    [*] --> room : the room's name
    room --> level : Notifications
    notes --> level : a room's level
    profile --> saved : Save
    notes --> saved : a switch
    msgs --> saved : a choice
    look --> saved : a palette, theme or density
    level --> saved : a level
    saved --> side : Back, from the short menu
    saved --> page : Back, from a section

    classDef todo stroke-dasharray:5 4
    class side,menu,status,page,profile,notes,msgs,look,keys,inns,room,level,saved todo
```

</td>
</tr>
</table>

Faults marked: **S1** "Notifying you, even when closed" reads as a fact,
yet one tap turns notifications off with no question
([index.html:2275-2276](../index.html#L2275-L2276)). **S2** the foot mixes
you, this room and this inn, and rows come and go as rooms change
([index.html:788](../index.html#L788), [875-876](../index.html#L875-L876),
[1213-1217](../index.html#L1213-L1217)); on Max's phone it took the bottom
third of the drawer. **S3** the friends list, with Remove beside each
friend, takes room-list space every time the drawer opens
([index.html:1759-1766](../index.html#L1759-L1766)). **S4** no Appearance:
D-33 asks for many colours, and the design system's palettes, theme and
density switches exist ([design/README.md](../../design/README.md)) with no
control on the page. **S5** the inn keeps a notify level per room since
`841171c` and the page cannot set it.

## Every setting today, and where it goes

Code at commit `5341b5e`. "Menu" is the short menu the panel opens; "Page"
is a section of the settings page.

| Today | Code | Goes to | Why |
| --- | --- | --- | --- |
| Name with Edit: username, display name, status in one sheet | [index.html:310](../index.html#L310), [2183-2206](../index.html#L2183-L2206) | The panel shows them. Menu: **Set a status** (status only). Page: **Profile** (all three) | Status changes daily; a username rarely. Slack and Discord both put status first in the menu |
| Notify me of mentions / Notifying you while this page is open / even when closed | [311](../index.html#L311), [2269-2281](../index.html#L2269-L2281) | Menu: **Notifications** with its state beside it, opening the section. Page: **Notifications**, "On this phone" | It is a device setting; the menu row says what it is and goes to a switch with words, ending S1 |
| Who may message you: Anyone, Friends only, Nobody | [312](../index.html#L312), [1803-1820](../index.html#L1803-L1820) | Page: **Messages and friends** | Set once. Slack keeps the like under Preferences |
| Room note | [313](../index.html#L313), [1213](../index.html#L1213) | **Room menu** | About the room, not you (S2) |
| Save your key | [314](../index.html#L314), [2285-2297](../index.html#L2285-L2297) | Page: **Keys and devices**. Also offered by Log out's "Save keys first" ([log-out.md](log-out.md)) | Done once per device; a key is a password and wants a calm screen, not a menu row |
| Invite someone (innkeeper) | [315](../index.html#L315), [788](../index.html#L788), [2308-2321](../index.html#L2308-L2321) | **Inn menu**: the inn's name at the top of the room list, as Discord's server menu. FL-17 decides who may | About the inn, not you |
| Archive this room / Bring this room back | [316](../index.html#L316), [1214-1217](../index.html#L1214-L1217) | **Room menu** | About the room (S2) |
| Leave these direct messages | [317](../index.html#L317), [1694-1706](../index.html#L1694-L1706) | **Room menu**, as Leave ([leave-room.md](leave-room.md)) | About the room |
| Close this room (innkeeper) | [318](../index.html#L318), [2323](../index.html#L2323) | **Room menu**, last, in red | About the room |
| Leave this inn (in fact forgets one inn here) | [319](../index.html#L319), [2071](../index.html#L2071), [765-774](../index.html#L765-L774) | **Removed** from the foot. Menu: **Log out on this phone** (all inns, FL-8). Page: **Inns**, each inn with "Log out of Brightwater on this phone" and "Leave Brightwater" | F6: two different acts under one wrong name |
| Friends list: friends with Remove, asks with Accept and Decline, your asks with Take back | [304-305](../index.html#L304-L305), [1759-1766](../index.html#L1759-L1766) | Page: **Messages and friends**. A count on your avatar and a "Friend asks" row in the menu while someone waits | Managing friends is occasional; an ask waiting is not, so it shows on the avatar (S3, FL-26) |
| Ask someone to be friends | [306](../index.html#L306), [1774-1779](../index.html#L1774-L1779) | Page: **Messages and friends**; and from a person's card, as today ([index.html:1787-1800](../index.html#L1787-L1800)) | One way in where you are, one where you manage |
| Forget an inn by right click on its tile | [662](../index.html#L662) | The tile's menu ([switch-inn.md](switch-inn.md)) and Page: **Inns** | Nothing on a phone today |
| Palette, theme, density | **Not built** (D-33) | Page: **Appearance** | S4 |
| Notify level per room: all, mentions, friends, none | Inn only, since `841171c` | **Room menu**: Notifications, with its level. Page: **Notifications** lists rooms set apart from the default | Where you are when a room is too loud; the page shows them all (S5) |
| New room, Archived | [298-299](../index.html#L298-L299) | **Stay** in the room list | Navigation, not settings |

## States after

| ID | What the screen shows | Code today |
| --- | --- | --- |
| `settings.sidebar` | The room list as today, minus the foot's rows and the friends list. At its foot one panel: avatar with a presence dot, display name over `@sam` and the status, a cog at the right. A count on the avatar while a friend ask waits | Foot [index.html:309-320](../index.html#L309-L320), replaced: **not built** |
| `settings.user_menu` | A sheet rising from the panel on a phone, a popover above it on a desktop. Head: avatar, "Sam", "@sam in Brightwater", status. Rows: Set a status; Edit profile; Notifications · On; Friend asks · 1 (only while one waits); Settings; Log out on this phone · all inns | **Not built**. Supersedes the you menus drawn in [log-out.md](log-out.md) and [second-device.md](second-device.md) (FL-24) |
| `settings.status` | One field, four suggestions (In a meeting, Heads down, Out sick, Away until tomorrow), "Clear after" and Save | Status is one field of today's Edit sheet ([index.html:2185](../index.html#L2185)) |
| `settings.page` | Full screen on a phone, back arrow at top left. Title "Settings", under it "sam in Brightwater · on this phone". Six rows, each with its current value: Profile; Notifications; Messages and friends; Appearance; Keys and devices; Inns. Log out on this phone at the end | **Not built** |
| `settings.profile` | "For sam in Brightwater". Avatar from the brand kit's seven figures, username, display name, status. Save | Edit sheet [index.html:2183-2206](../index.html#L2183-L2206); the avatar choice is **not built** |
| `settings.notifications` | "On this phone": a switch with words, "Notify me on this phone, even when the page is closed", and a line on what the browser allows. "Rooms": default for rooms (Mentions) and for direct messages (All), then each room set apart, with its level | Switch [index.html:2269-2281](../index.html#L2269-L2281). Levels on the inn, `GET/PUT /api/rooms/:room/notify`; on the page **not built** |
| `settings.messages` | "For sam in Brightwater". Who may message you: three choices. Friends: asks waiting with Accept and Decline, friends with Message and Remove, your asks with Take back. Ask someone to be friends | [index.html:1759-1820](../index.html#L1759-L1820), moved |
| `settings.appearance` | "On this phone". Palette: six swatches (Great Hall, Stone, Dusk, Moss, Plum, Ember). Theme: System, Light, Dark. Density: Comfortable, Compact, with "Compact is for a mouse" under it. The page changes as you tap | Tokens exist ([design/tokens.css](../../design/tokens.css)); control **not built** |
| `settings.keys` | Your key for Brightwater: Show and copy. Add a device: a link for another device ([second-device.md](second-device.md)). Devices holding this name: **not built**, shown greyed | Key sheet [index.html:2285-2297](../index.html#L2285-L2297) |
| `settings.inns` | Each inn on this phone with its tint and the name you use there; under each "Log out of Brightwater on this phone" and "Leave Brightwater" in red. At the end "Log out on this phone · all inns" | [index.html:765-774](../index.html#L765-L774) under its right name; Leave is inn work ([leave-room.md](leave-room.md)) |
| `settings.room_menu` | From the room's name in its header: Notifications · Mentions; Room note; Archive this room; Leave #deploys; Close this room (innkeeper, red). Rows the reader may not use are absent, as today | The rows of [index.html:313-318](../index.html#L313-L318), moved |
| `settings.room_notify` | Four choices with a line each: All lines; Mentions of you (default); Friends' lines and mentions; Nothing | Inn side built at `841171c`; page **not built** |
| `settings.saved` | The new value, where you changed it: the status under your name, the level beside the room, the palette on the page. No box to close | **Not built** as one behaviour |

## Transitions after

| From | To | Caused by |
| --- | --- | --- |
| `settings.sidebar` | `settings.user_menu` / `settings.page` | you: tap the panel / tap the cog |
| `settings.user_menu` | `settings.status` / `settings.profile` / `settings.notifications` / `settings.messages` / `settings.page` | you: a row |
| `settings.user_menu` | `logout.confirm` | you: Log out on this phone |
| `settings.status` | `settings.saved` | you: Save or Clear |
| `settings.profile` | `settings.saved` | you: Save |
| `settings.notifications` / `settings.messages` / `settings.appearance` / `settings.room_notify` | `settings.saved` | you: a switch, a choice, a palette or a level; it holds at once |
| `settings.saved` | `settings.sidebar` / `settings.page` | you: Back, from the short menu / Back, from a section |
| `settings.page` | each section | you: a row; Back returns |
| `settings.inns` | `logout.confirm_one` / `leave.inn_confirm` / `logout.confirm` | you: Log out of one inn / Leave it / Log out of all |
| `settings.keys` | `device.link_shown` | you: Add a device (FL-42) |
| a room's header | `settings.room_menu` | you: tap the room's name |
| `settings.room_menu` / `settings.notifications` | `settings.room_notify` | you: Notifications / a room's level |

## How it touches what exists

- **Names and keys.** One key may hold several names, and a person may hold
  keys for several inns. Profile and Messages and friends belong to one name
  in one inn; Notifications on this phone and Appearance belong to the
  device. Each section says which in its first line (FL-27).
- **Desktop.** The same panel and menu; the settings page opens as a large
  modal with the six sections down its left, as Discord's User Settings
  and Slack's Preferences, with its own address (`#settings/appearance`) so
  Back closes it.
- **Guests and pass holders.** Today a guest sees only the username field
  and no key row ([index.html:788](../index.html#L788),
  [2184-2185](../index.html#L2184-L2185)). The menu then shows Set a status
  and Log out; the page hides Messages and friends and Keys and devices.
- **Push and the socket.** Nothing changes on the inn. The menu's
  Notifications row reads the same `store.get("notify")` as today.
- **Add-ons and self-hosting.** An add-on that wants a setting adds a
  section under the six, never a row in the menu.
- **Walk.** Each state sets `data-flow-state` as the README proposes; the
  foot's ids (`meBtn`, `notifyBtn`, `dmsBtn`, `keyBtn`, `leaveBtn`) that
  `test/walk.mjs` presses would move with the build.

## Decisions for Max

**FL-23. Where the panel sits.**

- A. Bottom of the room list, as Discord.
- B. Top of the room list, as Slack and Linear.

Recommend **A**. Basis: Max's own words, "my own avatar and name at the
button"; on a phone the bottom of the drawer is where the thumb is
(Hoober's phone-grip studies) **[principle]**.

**FL-24. What the short menu holds.**

- A. Set a status, Edit profile, Notifications, Friend asks (only while
  one waits), Settings, Log out on this phone.
- B. A, plus Add a device and Save your key, as the you menus already drawn
  in [second-device.md](second-device.md) and [log-out.md](log-out.md).
- C. Only Settings and Log out.

Recommend **A**, and move Add a device and Save your key to Keys and
devices. Where Add a device leads from there is FL-42. Basis: the menu is for what
changes often; a key is saved and a device added once per device. Slack's
and Discord's menus keep both out **[principle]**. Six rows fit a phone
sheet without scrolling; B makes eight.

**FL-25. A page or a modal.**

- A. A full page on a phone, a large modal on a desktop, the same sections
  and addresses.
- B. A modal everywhere.
- C. A page everywhere.

Recommend **A**. Basis: Discord does exactly this (pushed pages on the
phone, a full-window overlay on the desktop) **[principle]**; a modal on a
390px screen is a page with a frame.

**FL-26. Where friends live.**

- A. On the settings page (Messages and friends); a count on the avatar and
  a menu row while an ask waits.
- B. One "Friends" row at the top of Direct messages, opening a friends
  view, as Discord's Friends.
- C. As today, a section of the room list.

Recommend **A** now, **B** if friends grow past a list. Basis: S3 and Max's
screenshot, where one friend with Remove took a section; Discord's Friends
view earns its place with presence and activity, which the inn does not
send yet **[hypothesis]**. Test: when ten people each hold three friends,
count weekly opens of the section; if most weeks see an open, give it B.

**FL-27. Saying whose setting it is.**

- A. Each section opens with one line: "For sam in Brightwater" or "On this
  phone".
- B. Two groups on the page: "You in Brightwater" and "This phone".
- C. Nothing said.

Recommend **A**. Basis: one key holds several names
([README.md](README.md#words-used-in-the-charts)), so the same switch can
mean the name or the device; saying so where it is set beats a heading
read once **[principle]**. B is a fair second if the page grows past six.

**FL-28. Where Appearance is kept.**

- A. On the device, in the browser, as notifications are.
- B. With the name, on the inn, so every device shows the same.

Recommend **A** now. Basis: nothing on the inn holds it today and a phone
and a laptop often want different density (design README rule 7)
**[principle]**. Test: if three people ask why their laptop forgot their
palette, add B.

**FL-42. Where Add a device leads from Keys and devices.**

- A. Straight to the device link (`device.link_shown`). Drawn above.
- B. To the short menu (`device.you_menu`), where you tap Add a device a
  second time. Drawn until December 11.

Recommend **A**. Basis: flowchad's DEC-02, ask once: a choice already made is
not asked for again **[principle]**.
