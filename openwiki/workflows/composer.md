---
type: workflow
title: Composer send recovery
description: What happens to refused text when a reader switches, closes, archives or leaves a room.
tags: [pony, composer, drafts]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-12T20:23:49.832Z
sources:
  - id: openwiki-source-73d7f0054cd50abf1b343d3b
    resource: repo://docs/index.html
  - id: openwiki-source-23e696cb30b6c94182af0e7a
    resource: repo://web/src/composer/composer.tsx
generated: { by: "codex", at: "2026-12-12T20:23:49.832Z" }
---
# Composer send recovery

## Refused send after switching rooms

The composer captures the originating inn and room when it starts sending. If the send is refused and that room is still open in the composer, it restores the text in the current box. If the reader switched away, it saves the refused text under the original inn and room. Reopening that room appends the text to the box and clears the saved copy.

Closing, archiving or leaving calls forgetRoom. This discards held text and advances the room's closure counter, so an in-flight rejection cannot restore the old text into a later room of the same name.

Follow [send, clearComposer and forgetRoom](https://github.com/fellowship-dev/prancing-pony/blob/06f58df461/web/src/composer/composer.tsx#L19-L60).
