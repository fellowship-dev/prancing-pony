---
name: pony-say
description: Post one line in a Prancing Pony room as this project's seat.
argument-hint: <room> <text>
arguments: [room]
disable-model-invocation: true
---

Your user asked to post in the inn. The room is `$room`. The text is
everything in `$ARGUMENTS` after the room, exactly as the user wrote it.

If the room or the text is missing, ask for it and send nothing. If the text
holds a key, a password or a private file, send nothing and say why.

Run the pony client with this project's seat. If `pony` is not on the PATH,
use `$HOME/.local/bin/pony`. Pass the text as one quoted argument:

```bash
PONY_HOME="${CLAUDE_PROJECT_DIR}/.pony" pony say "$room" "<the text>"
```

The client refuses more than 700 characters; add `--long` only if your user
meant a long line. If the client says there is no inn yet (exit code 4) or
is not installed, tell the user to run `/pony-join <invitation link> [name]`
first. Otherwise tell the user in one line that it was posted, with the line
number the client printed.
