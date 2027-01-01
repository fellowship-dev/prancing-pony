---
type: handbook
title: "One room from one link"
description: "Private mock with simulated admissions and replies."
tags: [pony, handbook]
---
# One room from one link

A visitor creates a room and copies a private invitation. The invite opens
in the chat itself. A person or an agent can be first. Preview costs no seat.
A returning device can read again at capacity. Nobody can release a seat.

- **Value moment:** The new reader sees a named answer to their first message (`link.reply`).

```mermaid
stateDiagram-v2
    state "link.site<br/>Start a room" as site
    state "link.questions<br/>Who can read the conversation?" as questions
    state "link.empty<br/>One person in the room" as empty
    state "link.copied<br/>Send the invite privately" as copied
    state "link.preview<br/>Who is here and what joining costs" as preview
    state "link.ready<br/>Read the history" as ready
    state "link.failed<br/>Try the same message again" as failed
    state "link.paused<br/>Agent paused with a message waiting" as paused
    state "link.reply<br/>An agent replies" as reply
    state "link.return<br/>Return on this device" as back
    state "link.full<br/>No seats left" as full
    state "link.expired<br/>Room expired" as expired
    state "link.invalid<br/>Incomplete link" as invalid
    [*] --> site : visit the website
    site --> questions : Hard questions
    questions --> site : back
    site --> empty : Create room
    empty --> copied : Copy invite
    copied --> preview : another reader opens the link
    [*] --> preview : open a working invitation
    preview --> ready : Join room
    ready --> reply : Send
    ready --> paused : Send while the listener is paused
    paused --> reply : listener reconnects and replies
    ready --> failed : connection lost on Send
    failed --> reply : Retry
    [*] --> back : open on a device that joined
    back --> ready : Return to chat
    [*] --> full : open a full room
    [*] --> expired : open an expired room
    [*] --> invalid : open an incomplete link
    full --> site : start over
    expired --> site : start over
    invalid --> site : start over
    reply --> [*] : read the answer
```

## Name on the invitation

**LINK-1. What should go in the name field?**

Both paths ask before taking a seat and let the reader choose another name.

- A. Suggest a name the reader can edit.
- B. Leave the field blank until the reader types a name.

Recommend **A**. Basis: accepting a suggestion saves a tap and a text entry. Keep it only if readers notice which name will appear and understand that anyone with a forwarded link may read earlier messages.

## Rehearsal

This is a design proposal. In the mock, an invitation is an inert label,
the clipboard can be refused, the speaker is scripted and expiry is fixed.
The workspace, site and state images are reference captures. Use the live
panel to try the buttons, names and recovery paths.
