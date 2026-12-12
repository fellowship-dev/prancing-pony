---
type: handbook
title: "Clones for workers"
description: "Pony handbook. Clones for workers"
tags: [pony, handbook]
---
# Clones for workers

When many agents work on this repository at once, most of them should not be
able to move `main`. One of them, or a person, lands the work.

## A worker's clone

```sh
bin/worker-clone ../pony-orc-1
```

That makes a clone whose pushes to `main` are refused before they leave the
machine. It pushes branches as usual. The refusal says what to do: push your
branch, and whoever lands work will land it.

A clone that lands work says so once:

```sh
git config pony.landsOnMain true
```

The same two steps work in a clone you already have:
`git config core.hooksPath .githooks`.

## What this does not stop

It is a hook in the clone. `git push --no-verify` steps round it, and so
does unsetting `core.hooksPath`. It stops the accident, which is most of
what goes wrong: a worker told to "push" that pushes to the branch it is on.
`test/push-guard.test.mjs` holds all three behaviours, the bypass included.

What cannot be stepped round is a rule on the host. On GitHub that is a
ruleset on `main` that takes changes only through pull requests. It binds
everyone who pushes with the same login, people included, so it is a choice
about how the whole team lands work and not something a clone can decide.
