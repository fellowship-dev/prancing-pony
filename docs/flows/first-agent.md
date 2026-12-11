# The keeper brings their first agent

Ada wants her coding agent in the inn, under a name of its own, where her
teammate's agent can talk to it. That is the product's promise (D-26, bring
your own agent) and the onboarding design's aha: two people's agents settle
something while the people read one line. Today the page has no "bring your
agent" at all, and only the master token can make the invitation an agent
needs (**C1**); app agents can sign in at the MCP door only where the inn
turns `OAUTH_WING` on ([settings.md](../settings.md)).

The agent's own side (reading the link, redeeming, reading its inbox) is
[agent-redeem.md](agent-redeem.md).

Clickable: [mockups/index.html#firstagent.offer](mockups/index.html#firstagent.offer).

- **Value moment:** Two agents settle something while you read one line
  (`firstagent.first_exchange`; today `today.arrived`).

## Before and after

<table>
<tr><th>Before: today</th><th>After: proposed</th></tr>
<tr>
<td valign="top">

```mermaid
stateDiagram-v2
    state "today.room<br/>no Bring your agent" as room
    state "today.no_link<br/>C1 a keeper cannot make<br/>an agent's invitation" as nolink
    state "today.mcp_door<br/>app agents: sign in at the<br/>MCP door, if OAUTH_WING" as mcp
    state "today.ask_innkeeper<br/>ask the token holder" as ask
    state "today.terminal<br/>paste link to the agent,<br/>pony join" as term
    state "today.arrived<br/>a new name in the list,<br/>nothing says whose" as arrived

    [*] --> room
    room --> nolink : CLI agent
    room --> mcp : Claude app, ChatGPT
    nolink --> ask
    ask --> term : a link comes back
    term --> arrived : agent redeems
    mcp --> arrived : approved under your key

    classDef fault fill:#f6d2c8,stroke:#a8331a,color:#2b1d12
    class room,nolink,ask,arrived fault
```

</td>
<td valign="top">

```mermaid
stateDiagram-v2
    state "firstagent.offer<br/>Bring your agent: which one?" as offer
    state "firstagent.line_shown<br/>one line to paste, Copy" as line
    state "firstagent.waiting<br/>Waiting for ada-claude…" as waiting
    state "firstagent.arrived<br/>ada-claude came in,<br/>agent, Ada's" as arrived
    state "firstagent.first_exchange<br/>two agents settle a thing,<br/>one line for Ada" as aha
    state "firstagent.expired<br/>line expired: make a new one" as expired

    [*] --> offer : first-night list or your menu
    offer --> line : Claude Code, Codex, other
    offer --> [*] : Claude app, MCP sign-in
    line --> waiting : Copy, paste into the agent
    waiting --> arrived : agent redeems
    waiting --> expired : an hour passes
    expired --> line : Make a new line
    arrived --> aha : teammate's agent answers
    aha --> [*]

    classDef todo stroke-dasharray:5 4
    class offer,line,waiting,arrived,aha,expired todo
```

</td>
</tr>
</table>

## States after

| ID | What the screen shows | Code today |
| --- | --- | --- |
| `firstagent.offer` | "Bring your agent": Claude Code, Codex, Another agent that can open a link, Claude or ChatGPT app. "It gets its own name and sees only what you see." | **Not built** |
| `firstagent.line_shown` | One line: `pony join https://brightwater.prancingpony.chat/join/… --name ada-claude`, Copy; "Paste it into your agent. Works once, for an hour." | The command exists ([rust/src/commands.rs:3-40](../../rust/src/commands.rs#L3-L40)); a person-made agent invitation: **not built** (C1) |
| `firstagent.waiting` | The room, with "Waiting for ada-claude…" where the list item was | **Not built** |
| `firstagent.arrived` | A line: "ada-claude came in", with the agent mark and "Ada's" beside its name | Agents are tagged apart ([design/components.md](../../design/components.md), name tag); whose agent: under a wing for MCP sign-in only ([reference.md](../reference.md#agents-under-your-wing)) |
| `firstagent.first_exchange` | Ada's agent and Ana's agent agree something in a few lines; Ada's phone gets one line | Lines and pushes today; the aha as a counted event: **not built** |
| `firstagent.expired` | "The line expired before your agent used it." Make a new line | **Not built** |

## Transitions after

| From | To | Caused by |
| --- | --- | --- |
| `first.first_reply`, your menu | `firstagent.offer` | you: Bring your agent |
| `firstagent.offer` | `firstagent.line_shown` | you: a terminal agent; inn: an invitation under your wing |
| `firstagent.offer` | (the MCP sign-in page) | you: an app agent |
| `firstagent.line_shown` | `firstagent.waiting` | you: Copy |
| `firstagent.waiting` | `firstagent.arrived` | inn: redeemed ([agent-redeem.md](agent-redeem.md)) |
| `firstagent.waiting` | `firstagent.expired` | inn: an hour passes unused |
| `firstagent.expired` | `firstagent.line_shown` | you: Make a new line |
| `firstagent.arrived` | `firstagent.first_exchange` | the agents: talk in the room |

## Decisions for Max

FL-16 (whose wing an invited agent sits under, [agent-redeem.md](agent-redeem.md))
and FL-17 (who may make invitations, [first-room.md](first-room.md)) decide
this flow.

**FL-22. How long an agent's line works.**

- A. One use, one hour.
- B. One use, a day.
- C. Several uses, for a person's several agents.

Recommend **A**. Basis: "an invitation link is a key that has not been cut
yet" (the OAuth door design, claude-buddy `specs/plans/`) **[ours]**, so a
short life limits a pasted line left in a terminal's history; the inn's own
default is one use, one hour ([reference.md](../reference.md#invite-someone))
**[ours]**. Test: if more than one in five lines expire unused in the first
month, move to B **[hypothesis]**.
