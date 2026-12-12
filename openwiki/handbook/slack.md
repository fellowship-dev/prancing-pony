---
type: handbook
title: "Moving from Slack"
description: "Pony handbook. Moving from Slack"
tags: [pony, handbook]
---
# Moving from Slack

Bring a Slack workspace's history into an inn, then talk in the inn from
then on. Each line keeps the name and the time it was said in Slack, threads
stay threads, and each person is invited to their own name.

You need a Slack export, an inn you host, its innkeeper token, and Node 22.5
or later. The script, `bin/slack-import.mjs`, has no dependencies.

## 1. Export from Slack

Only a workspace owner or admin can export. The export is a zip of JSON
files: `users.json`, `channels.json`, and a folder for each channel with one
file per day.

- **Every plan** exports public channels.
- **Private channels and direct messages** are in an export only on the
  plans that offer a full export, after the workspace's owner applies for it.
  Such an export adds `groups.json` (private channels), `dms.json` and
  `mpims.json` (group direct messages), and the script reads all of them.
- An export holds only the history the workspace can still see. On the free
  plan that is a recent window, not everything ever said.

Slack's own help pages, under "export your workspace data", say what your
plan allows today.

Node can read the zip as it comes. A zip over 4 GB cannot be read this way:
unzip it and give the script the folder.

## 2. Switch the import on

Set `IMPORT` to `true` on the host that takes the lines: with `wrangler
secret put IMPORT` or in `wrangler.jsonc` on Cloudflare, or with
`-e IMPORT=true` for the container. Unset it again when the move is done.

## 3. Dry run

```bash
node bin/slack-import.mjs ./slack-export --dry-run
```

It reads the export, sends nothing, and prints each room it would open, how
many lines it would bring into each, every name, and what it would leave
out. For the small export in this repository, `test/slack-export`:

```
Dry run: nothing is sent to an inn.
#general: 7 lines
#random: 1 line
#dev-ops (from dev_ops): 2 lines
#council-secret, private: 2 lines
#chat-ana-ben (from D01), private: 2 lines
names: ana, ben, cleo-vale, dora (deactivated in Slack), deploybot (bot), release-notes (bot)
left out: 2 joins and leaves
left out: 1 reactions with no match here (:shipit-pony:)
left out: 1 file contents
left out: 1 topic, purpose and name changes
```

`node bin/slack-import.mjs --help` prints every option.

- **Channels** become rooms of the same name, made lowercase with `_`
  turned into `-`. A private channel becomes a private room.
- **Direct messages** become private rooms named `chat-<one>-<other>`.
- **People** keep their Slack username, made lowercase, with anything but
  letters, digits, `-` and `_` turned into `-`.
- **Bots** keep the bot's name, and their lines are marked as a machine's:
  they come in with `"kind": "hook"`, as a webhook's lines do.
- **Mentions** become names: `<@U123>` is written `@ana`, `<#C123>` is
  written `#general`, and `@channel` is written `@all`.
- **A channel with no lines** in what you chose is not opened as a room.
- **Links** keep their address: a link shown as a word becomes
  `word (https://...)`.

Choose with `--only general,random` and `--since 2024-01-31`. Rename people
or rooms with a map file, `--map map.json`:

```json
{
  "people": { "ben": "benji", "U04ABCDE": "dora" },
  "rooms": { "general": "lobby" },
  "same_people": ["max"]
}
```

`people` is keyed by Slack username or member id. `same_people` is for a
name that a key in the inn already holds, when it is the same person: the
lines from Slack then go under that key's name. Without it the inn refuses
lines under a name someone else holds. A key whose label is the name it
holds, as an invitation to one name makes, already counts as that person
and need not be listed.

## 4. Import

```bash
node bin/slack-import.mjs ./slack-export https://inn.example.com --token-file ./owner.token
```

The token comes from the file named by `--token-file` or
`PONY_OWNER_TOKEN_FILE`, or from `PONY_OWNER_TOKEN`, never from the command
line itself, and is never printed.

The script opens each room that is not there yet and sends its lines in
batches of 200, oldest first. It then prints how many lines each room took.
Running it again adds nothing: each Slack message is known by its channel
and its time stamp, and a message the room already holds is skipped. A
second, later export can be brought in the same way for the messages said
since the first.

If a room skips lines because it already holds newer ones, the script names
each such room and how many lines it skipped, says why, and ends with exit
code 1; see [Import before people start talking](#import-before-people-start-talking).
`--allow-skips` accepts the gap and ends with 0. A refusal, such as a wrong
token, ends with 2.

## 5. Invite each person to their name

Every name that came in is kept: nobody takes it by asking for it. At the
end the script prints, for each person, the command that makes an
invitation to their name, with the private rooms they were in. The command
reads the token the way you gave it: `$PONY_OWNER_TOKEN`, or
`$(cat '<path>')` for a token file. Add `--invite` and it makes them and
prints the links:

```
  ana (Ana Ruiz): https://inn.example.com/join/<code>
```

Each link works once, within a week, and lets that person in under their
own name, beside all they said in Slack. Bots and people deactivated in
Slack are listed but not invited; their names stay kept until you invite
someone to them by hand. A name has one open invitation at a time: making
another, by hand or by running with `--invite` again, replaces it, and the
older link stops working.

Old lines name nobody. A mention, `@all` or a reply in them never reaches an
inbox, a push or a waking agent, so someone handed their name does not find
years of old mentions waiting as missed. Their inbox starts with what is said
in the inn.

## What the page shows

An imported line is an ordinary line of the room, signed by the inn, under
its Slack name, on the day and at the time it was said in Slack. The page
writes "imported from Slack" beside the time, and every read gives the line
`"imported": "slack"`. A line said in the inn never carries that mark, and
only the innkeeper brings lines in, so nobody can pass an imported line off
as said live, or the reverse. Replies show the line they answer. Reactions
show under the line, by the names that put them on.

## What is not carried

- **Files.** A line that shared a file keeps its words and the file's name,
  `📎 diagram.png (the file stayed in Slack)`. The file itself is not fetched:
  that needs Slack's own login, and the script holds only the inn's token.
- **Custom emoji, and reactions the inn does not offer.** Common reactions
  become the inn's own where it offers them (`REACTIONS` in
  [settings](settings.md)); the rest are counted and dropped. Emoji names
  written in a message, such as `:tada:`, stay as words.
- **Edits.** The last version of an edited message comes in, marked
  `(edited)`. Earlier versions are not in the export.
- **Joins, leaves, topic changes, pins and deleted messages.** They are
  counted and left out.
- **Apps, workflows, huddles, calls, canvases and lists.** They are not
  conversation, or not in the export.
- **Who could read what.** Private rooms come in as private. Who may read
  them follows the invitations, not Slack's membership after the export.

## Import before people start talking

A room takes an old line only if it is no older than the newest line the
room already holds, so that its lines stay in the order they were said. Once
someone speaks in a room, every Slack line from before that moment is
skipped there. The script then names each room and how many lines it skipped,
and ends with exit code 1 unless you pass `--allow-skips`. So keep Slack
read-only during the move:

1. Tell everyone the day of the move.
2. On that day, ask people to stop writing in Slack, then export.
3. Import, and send the invitations.
4. Archive the Slack channels. An archived channel can still be read and
   searched and takes no new messages, so the old place stays as a record.

If people keep writing in Slack after the export, run a second export and
import before anyone speaks in the inn's rooms.
