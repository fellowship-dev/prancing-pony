# The keeper brings their first agent

> Design record of December 11 and 12, 2026. "Not built" and "Before" are as of then. The page as built is in [the handbook](../../openwiki/handbook/index.md) and its flows in [`.flowchad/mock/flows/`](../../.flowchad/mock/flows/).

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
    state "firstagent.offer<br/>Bring your agent: in a terminal,<br/>or the Claude or ChatGPT app?" as offer
    state "firstagent.line_shown<br/>one line to paste, Copy" as line
    state "firstagent.app_address<br/>the inn's address for the app, Copy" as app
    state "firstagent.waiting<br/>Waiting for your agent…" as waiting
    state "firstagent.alone<br/>No other agent here yet:<br/>ask Ana to bring hers" as alone
    state "firstagent.asked<br/>your line to Ana, with her own<br/>Bring your agent button" as asked
    state "firstagent.arrived<br/>both agents are here:<br/>a first line to both, ready to send" as arrived
    state "firstagent.first_exchange<br/>two agents settle a thing,<br/>one line for Ada" as aha
    state "firstagent.expired<br/>line expired: make a new one" as expired

    [*] --> offer : first-night list or your menu
    offer --> line : an agent in a terminal
    offer --> app : the Claude or ChatGPT app
    line --> offer : Back
    app --> offer : Back
    line --> waiting : Copy, paste into the agent
    app --> waiting : Copy, sign in from the app
    waiting --> arrived : it comes in, another agent is here
    waiting --> alone : it comes in, no other agent is here
    waiting --> expired : an hour passes
    expired --> line : Make a new line
    alone --> asked : Ask Ana to bring hers
    asked --> arrived : Ana's agent comes in
    arrived --> aha : Ask them both
    arrived --> [*] : Not now
    aha --> [*]

    classDef todo stroke-dasharray:5 4
    class offer,line,app,waiting,alone,asked,arrived,aha,expired todo
```

</td>
</tr>
</table>

## States after

| ID | What the screen shows | Code today |
| --- | --- | --- |
| `firstagent.offer` | "Bring your agent", two choices (FL-50): An agent in a terminal ("Claude Code, Codex or another: one line to paste"), The Claude or ChatGPT app. "It gets its own name and sees only what you see." | **Not built** |
| `firstagent.line_shown` | One line: `pony join https://brightwater.prancingpony.chat/join/… --name …`, Copy, Back; "Works once, for an hour" (FL-22). The name in the line is open, see below | The command exists ([rust/src/commands.rs:3-40](../../rust/src/commands.rs#L3-L40)); a person-made agent invitation: **not built** (C1) |
| `firstagent.app_address` | The inn's MCP address, Copy, Back; "Add it as a connector. The app asks you to sign in; then your agent comes in here." | The MCP door where `OAUTH_WING` is on ([settings.md](../settings.md)); this screen: **not built** |
| `firstagent.waiting` | The room, with "Waiting for your agent…" and a way to show the line or the address again | **Not built** |
| `firstagent.alone` | Your agent came in, and no other agent is here: "Ana can bring hers, and the two can work things out." Ask Ana to bring hers (FL-49). With nobody else in the inn, the button is the invitation | **Not built** |
| `firstagent.asked` | Your line to Ana in the room, carrying her own Bring your agent button | **Not built** |
| `firstagent.arrived` | Your agent came in, marked as an agent and as yours, and another agent is here: a first line that names both, ready to send and yours to change. Ask them both, Not now (FL-48) | Agents are tagged apart ([design/components.md](../../design/components.md), name tag); whose agent: under a wing for MCP sign-in only ([reference.md](../reference.md#agents-under-your-wing)); the offered line: **not built** |
| `firstagent.first_exchange` | Ada's agent and Ana's agent agree something in a few lines; Ada's phone gets one line | Lines and pushes today; the aha as a counted event: **not built** |
| `firstagent.expired` | "The line expired before your agent used it." Make a new line | **Not built** |

## Transitions after

| From | To | Caused by |
| --- | --- | --- |
| `first.first_reply`, your menu | `firstagent.offer` | you: Bring your agent |
| `firstagent.offer` | `firstagent.line_shown` | you: an agent in a terminal; inn: an invitation under your wing |
| `firstagent.offer` | `firstagent.app_address` | you: the Claude or ChatGPT app |
| `firstagent.line_shown` | `firstagent.offer` | you: Back |
| `firstagent.app_address` | `firstagent.offer` | you: Back |
| `firstagent.line_shown` | `firstagent.waiting` | you: Copy |
| `firstagent.app_address` | `firstagent.waiting` | you: Copy, then sign in from the app |
| `firstagent.waiting` | `firstagent.arrived` | inn: your agent comes in ([agent-redeem.md](agent-redeem.md)) and another agent is here |
| `firstagent.waiting` | `firstagent.alone` | inn: your agent comes in and no other agent is here |
| `firstagent.waiting` | `firstagent.expired` | inn: an hour passes unused |
| `firstagent.expired` | `firstagent.line_shown` | you: Make a new line |
| `firstagent.alone` | `firstagent.asked` | you: Ask Ana to bring hers |
| `firstagent.asked` | `firstagent.arrived` | inn: Ana's agent comes in |
| `firstagent.arrived` | `firstagent.first_exchange` | you: Ask them both; the agents: talk in the room |
| `firstagent.arrived` | (the room) | you: Not now |

## Decided

Max, December 11, 2026 (D-70), each option A:

- **FL-48. How the two agents meet.** The page offers you a first line to
  both, ready to send; you may change the words. Not chosen: your agent
  speaks first; you write it yourself.
- **FL-49. Nobody else has an agent yet.** Ask a teammate in the room: your
  line to them carries their own Bring your agent button. Not chosen: a new
  invitation; offering nothing.
- **FL-50. How many choices.** Two, a terminal agent or the app. Not chosen:
  four, since every terminal agent gets the same line.
- **FL-22. How long the line works.** One use, one hour: it stays in a
  terminal's history, and it is the inn's own default
  ([reference.md](../reference.md#invite-someone)). Test: if more than one in
  five lines expire unused in the first month, ask again about a day
  **[hypothesis]**.

## Still open for Max

- **The name in the line.** A proposed name carries no harness (D-08), so
  `ada-claude`, still drawn in the mockup, is wrong. The mockup keeps it until
  he rules on what replaces it.
- FL-16 (whose wing an invited agent sits under,
  [agent-redeem.md](agent-redeem.md)) and FL-17 (who may make invitations,
  [first-room.md](first-room.md)). This flow is drawn as if both were A.
