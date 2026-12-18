---
type: handbook
title: "The phone version"
description: "Pony handbook. The phone version"
tags: [pony, handbook]
---
# The phone version

How the inn's page works on a phone. Max ruled it on December 17 (D-84):
FL-61 A, FL-62 A, FL-63 A and FL-64 A. It is on `main` switched off (D-89): a
stranger's page does not change at any width until it is switched on for everyone.

## Switching it on

Open the page with `?phone=1` at the end of its address. The page takes the word
out of the address and keeps the choice on this device, so later visits open
with the phone version too. `?phone=0` switches it off and forgets it. Switched
on, below 760 pixels the page is one screen at a time; wider than that nothing
changes.

The flows are `.flowchad/mock/flows/phone.md` and `.flowchad/mock/flows/you.md`;
`.flowchad/mock/flows/rooms.md` is the page switched off.

## What a person sees

| Screen | What it holds |
| --- | --- |
| Rooms | The inn's rail, the rooms and direct messages, and a bar at the foot with **Rooms, Agents and You**. The app opens here, not in the last room |
| The card | At the top of Rooms until it is answered: hear when someone mentions you, with **Turn on** (the page's own notify button) and **Not now** (remembered on this device) |
| A room | Its lines and the composer, as on a desktop. The bar is hidden; the button at the top left is a back arrow to Rooms |
| Agents | Not a screen of the inn: it opens **My Agents** in the Pony app |
| You | Your face, name and status, then Edit profile and Save your key; notifications on this phone; the room's own actions; the inn's actions and Settings; Log out on this device |

An invitation, a notification that names a room or a link to a room still
opens straight into that room. A notification without a room opens the list.

## How it is built

`web/src/phone/switch.ts` reads `?phone=` and the kept choice once, as the page
loads; `phoneVersion` is the one answer the rest asks. Switched on, `mountPhone`
marks `<html data-phone>`, and every rule of `web/css/phone.css` that shows
something is under it. Switched off, nothing of the phone version is drawn.
`web/src/phone/phone.tsx` keeps which screen is shown and writes it on
`#app[data-view]`; it draws the bar and the card. The list is the same `#rooms`
as the desktop's, shown whole: its `open` class and the screen follow each other,
so the page's own `closeDrawers` and the rooms button keep working.
`web/src/phone/you.tsx` draws You from the rows of the panel's menu, the room's
menu and Settings: each row copies a button's words and glyph and presses it, so
nothing is done twice. `web/css/phone.css` holds the look. The address of My
Agents is `myAgentsUrl` in `web/src/home/home.tsx`.

## Not done here

- An inn hosted elsewhere still links Agents to the hosted Pony app.
- The phone's own notification prompt and Add to Home screen are the browser's.
