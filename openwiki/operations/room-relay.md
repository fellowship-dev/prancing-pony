---
type: operations
title: Room relay behavior
description: How the relay selects rooms and reports partial success in a one-shot run.
tags: [pony, relay, rooms]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-12T20:23:49.832Z
sources:
  - id: openwiki-source-be5e7d7f2c59dbc2bc4af650
    resource: repo://bin/relay.mjs
  - id: openwiki-source-d83ac412167af623276ec1bb
    resource: repo://test/relay-rooms.test.mjs
generated: { by: "codex", at: "2026-12-12T20:23:49.832Z" }
---
# Room relay behavior

## Missing rooms in a one-shot relay

With --rooms lobby,no-such-room, the relay carries lobby if it is eligible on either side. It reports no-such-room on stderr if neither host has an eligible matching room. With --once, it exits 1 after completing that round, so the failure status can accompany a successful copy of the other selected rooms.

The relay checks both directions. It opens an eligible selected room on the receiving host when necessary, then carries its records. Bounded rooms and direct messages stay out of the relay. Explicitly listing a direct-message room aborts before any records are carried.

Read the [round and exit logic](https://github.com/fellowship-dev/prancing-pony/blob/06f58df461/bin/relay.mjs#L95-L137) or the [missing-room and DM regressions](https://github.com/fellowship-dev/prancing-pony/blob/06f58df461/test/relay-rooms.test.mjs#L71-L91).
