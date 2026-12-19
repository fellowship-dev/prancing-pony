# Pony Review: bring your agent to the conversation

A proposal for D-90, on `nob/d90-pony-review`, not built on main. Pony Review is the
permanent onboarding acceptance workspace. A person who opens a room without an agent of
theirs there is invited to bring one, in the room and without covering it. The invitation
goes to the existing My Agents setup in Home, which names this workspace and this room. Two
approvals follow, and the screens keep them apart: Codex asks to manage the agent on the
Pony account, then the workspace asks for its own approval of the agent. Only the second
lets the agent in, and only after the workspace confirms it does Home offer the way back. Home stays on the rail of every inn.
Switched off unless this device was given `?agentInvite=bar` (or `card`, option A), as the
phone version is (D-89). The made-up inn is Brightwater, the room #releases, the person sam
and the agent rowan-codex.
Three steps are simulated by the made-up inn, and nothing is granted: Codex's management
approval (shown asking, declined and finished; no Codex runs), the workspace's approval
(Brightwater's confirmation is a made-up inventory field; no approval page opens), and the
agent's reply (the inn writes rowan-codex's answer to the mention; no agent runs).

- **Value moment:** The agent answers a mention in the room it was brought to, without a reload (`review.replied`).

```mermaid
stateDiagram-v2
    state "review.room<br/>The room, and an invitation above the composer" as room
    state "review.rail<br/>Home on the rail of the inn" as rail
    state "review.loading<br/>My Agents, still asking for your agents" as loading
    state "review.retry<br/>My Agents could not load your agents" as retry
    state "review.agents<br/>My Agents, naming the workspace and the room" as agents
    state "review.existing<br/>An agent of yours, no workspace approved" as existing
    state "review.today_card<br/>The inventory as it is today: no workspace access to show" as today_card
    state "review.unrelated<br/>An agent approved for another workspace only (simulated)" as unrelated
    state "review.same_name<br/>Approved for another workspace with the same name (simulated)" as same_name
    state "review.joined_card<br/>The card: management, and this workspace approved (simulated)" as joined_card
    state "review.unverified_card<br/>Brightwater did not answer: couldn’t verify access, Check again (simulated)" as unverified_card
    state "review.recovered_card<br/>Checked again: Brightwater answered, approved (simulated)" as recovered_card
    state "review.picker<br/>Where does your agent run?" as picker
    state "review.approve<br/>Codex asks to manage the agent (simulated)" as approve
    state "review.declined<br/>Codex approval declined, try again (simulated)" as declined
    state "review.managed<br/>Managed by Codex, not in the workspace yet" as managed
    state "review.today<br/>Managed by Codex; workspace access not available yet" as today
    state "review.joined<br/>The workspace approved the agent, the room among its rooms (simulated)" as joined
    state "review.unverified<br/>Managed by Codex; Brightwater did not answer, Try again (simulated)" as unverified
    state "review.recovered<br/>Tried again: Brightwater answered, the room among its rooms (simulated)" as recovered
    state "review.back<br/>Back in the room the person came from" as back
    state "review.replied<br/>The agent answers a mention (simulated reply)" as replied
    state "review.reopened<br/>Opened again: the reply stays, no invitation" as reopened
    [*] --> room : open a room with no agent of yours there
    room --> rail : open the list of rooms
    room --> loading : Set up in My Agents
    rail --> loading : Home, then My Agents
    loading --> agents : your agents arrive, none yet
    loading --> existing : your agents arrive
    loading --> unrelated : your agents arrive, approved elsewhere
    loading --> joined_card : your agents arrive, approved here
    loading --> retry : they do not
    retry --> loading : Try again
    agents --> picker : Connect an agent
    existing --> joined_card : Let the agent into the workspace, approve on its page
    existing --> existing : decline on the workspace's page
    unrelated --> joined_card : Let the agent into the workspace, approve on its page
    loading --> same_name : your agents arrive, approved for a namesake
    same_name --> joined_card : Let the agent into the workspace, approve on its page
    joined_card --> back : Back to the room
    picker --> approve : Codex, then Send in Codex
    picker --> agents : Close setup
    approve --> declined : decline in Codex's approval page
    declined --> approve : Try again
    approve --> managed : approve in Codex's approval page
    managed --> joined : Let the agent into the workspace, approve on its page
    managed --> managed : decline on the workspace's page
    managed --> room : Back to the room without it
    joined --> back : Back to the room
    agents --> room : Back to the room, without an agent
    back --> replied : mention the agent and send
    replied --> reopened : open the room again
    room --> [*] : Not now, and keep reading
    reopened --> [*]
    loading --> today_card : your agents arrive, the inventory as it is today
    today_card --> back : Back to the room
    approve --> today : approve, the inventory as it is today
    today --> back : Back to the room
    loading --> unverified_card : your agents arrive, the workspace does not answer
    unverified_card --> recovered_card : Check again, it answers
    unverified_card --> room : Back to the room, not as brought
    recovered_card --> back : Back to the room
    approve --> unverified : approve, the workspace does not answer
    unverified --> recovered : Try again, it answers
    unverified --> room : Back to the room without it
    recovered --> back : Back to the room
```

**Q-1. Where the invitation sits in the room.**
The room has to stay readable and writable while the invitation waits; both options are the
same component with the same words and links, put in two places.

- A. A card above the lines, the "Your first night" card's surface (`review.room_card`).
- B. A one-line bar above the composer, the archived room's bar (`review.room`).

Recommend **B**. Basis: the room has to stay usable while the invitation waits (Pony Review
step 1, "Keep reading and participating available"). The first-night card is allowed up to
55% of the room's height (`web/css/night.css`). On a 390×844 phone that is up to 460 pixels
above the lines, and on 360×640 up to 350. The bar takes one line, next to where the person
writes. This is a labelled hypothesis. The Pony Review rehearsal tests it: on both phones, a
first-time person reads a line, replies, and then starts setup without closing anything.

## States

| ID | What the screen shows | Code |
| --- | --- | --- |
| `review.room` | The room's lines and composer, and above the composer: Bring your agent to the conversation, Set up in My Agents, Not now | `web/src/agent-invite/invite.tsx`, `docs/index.html` |
| `review.rail` | The list of rooms with the inn's rail, Home at its top | `web/src/switcher/rail.tsx` |
| `review.loading` | My Agents while your agents are asked for | `web/src/home/agents.tsx` |
| `review.retry` | Agent connections couldn’t load, Try again | `web/src/home/agents.tsx` |
| `review.agents` | Bring an agent to Brightwater, Connect an agent, Back to #releases | `web/src/home/agents.tsx`, `web/src/home/management-agents.tsx` |
| `review.existing` | An agent of yours. Agent management: Codex can manage it on your Pony account, which alone lets it into no workspace or room. Workspace access: none approved, Not in Brightwater yet, Let rowan-codex into Brightwater (Manage workspaces, in a new tab) | `web/src/home/agents.tsx` |
| `review.unrelated` | Simulated: Workspace access lists Northwind, northwind.example: approved (its rooms are not listed); Not in Brightwater yet, Let rowan-codex into Brightwater | `web/src/home/agents.tsx` |
| `review.same_name` | Simulated: another workspace also named Brightwater (brightwater-west.example) approved the agent with a #releases room; the card says Not in this Brightwater, brightwater.example, yet, and offers no way back as approved | `web/src/home/agents.tsx` |
| `review.joined_card` | Simulated: Workspace access, first on the card, lists Brightwater, brightwater.example: approved, Can reach #releases (only the destination room's reachability); Agent management stays its own section below; the page's one Back to #releases now returns as brought | `web/src/home/agents.tsx` |
| `review.unverified_card` | Simulated: Brightwater's inn did not answer the inventory. Couldn’t verify access to Brightwater, brightwater.example, Check again; no Not in Brightwater, no Let link, and the page's Back to #releases is not as brought. This is not the no-approval card | `web/src/home/agents.tsx`, `web/src/home/management-agents.tsx` |
| `review.recovered_card` | Simulated: after Check again Brightwater answers; approved, Can reach #releases, and the page's Back to #releases returns as brought | `web/src/home/agents.tsx` |
| `review.picker` | The runtime picker of the existing setup | `web/src/home/agent-setup-dialog.tsx` |
| `review.approve` | Simulated: Codex opens a page that asks to let it manage rowan-codex on your Pony account; this does not let it into Brightwater | `web/src/home/agent-setup-dialog.tsx` |
| `review.declined` | Simulated decline of Codex's approval: Approval declined, Try again | `web/src/home/agent-setup-dialog.tsx` |
| `review.today_card` | The inventory as it is today, with no `workspaces`: Agent management, then Workspace access is not available yet, with no Let link; the page's Back to #releases | `web/src/home/agents.tsx` |
| `review.today` | The inventory as it is today: rowan-codex is connected to Codex; Workspace access is not available yet; Back to #releases | `web/src/home/agent-setup-dialog.tsx` |
| `review.managed` | rowan-codex is connected to Codex and is not in Brightwater yet: Let rowan-codex into Brightwater, Back to #releases without it | `web/src/home/agent-setup-dialog.tsx`, `web/src/home/management-agents.tsx` |
| `review.joined` | Simulated confirmation: Brightwater approved rowan-codex, with #releases among its rooms, Back to #releases | `web/src/home/agent-setup-dialog.tsx` |
| `review.unverified` | Simulated: rowan-codex is connected to Codex; Couldn’t verify access to Brightwater, brightwater.example, this is not a refusal; Try again, Back to #releases without it | `web/src/home/agent-setup-dialog.tsx` |
| `review.recovered` | Simulated: after Try again, Brightwater approved rowan-codex, with #releases among its rooms, Back to #releases | `web/src/home/agent-setup-dialog.tsx` |
| `review.back` | #releases again: your agent can join, mention it with @ | `web/src/agent-invite/invite.tsx` |
| `review.replied` | The mention and rowan-codex's simulated reply, written by the made-up inn and heard on the open socket | `docs/index.html` |
| `review.reopened` | The room opened again: the reply is there, the invitation is not | `web/src/agent-invite/invite.tsx` |

## Transitions

| From | To | Caused by |
| --- | --- | --- |
| `review.room` | `review.rail` | you: open the list of rooms |
| `review.room` | `review.loading` | you: Set up in My Agents |
| `review.rail` | `review.loading` | you: Home, then My Agents |
| `review.loading` | `review.agents` | Home: your agents arrive, none yet |
| `review.loading` | `review.existing` | Home: your agents arrive |
| `review.loading` | `review.unrelated` | Home: your agents arrive, approved for another workspace (simulated) |
| `review.loading` | `review.joined_card` | Home: your agents arrive, approved here (simulated) |
| `review.loading` | `review.retry` | Home: they do not |
| `review.retry` | `review.loading` | you: Try again |
| `review.agents` | `review.picker` | you: Connect an agent |
| `review.existing` | `review.joined_card` | you: Let the agent into the workspace, approve on its page (simulated) |
| `review.existing` | `review.existing` | you: decline on the workspace's page; nothing changes |
| `review.loading` | `review.same_name` | Home: your agents arrive, approved for another workspace with the same name (simulated) |
| `review.same_name` | `review.joined_card` | you: Let the agent into the workspace, approve on its page (simulated) |
| `review.unrelated` | `review.joined_card` | you: Let the agent into the workspace, approve on its page (simulated) |
| `review.joined_card` | `review.back` | you: Back to the room |
| `review.picker` | `review.approve` | you: Codex, then Send in Codex |
| `review.picker` | `review.agents` | you: Close setup |
| `review.approve` | `review.declined` | you: decline in Codex's approval page |
| `review.declined` | `review.approve` | you: Try again |
| `review.loading` | `review.today_card` | Home: your agents arrive, the inventory as it is today |
| `review.today_card` | `review.back` | you: Back to the room |
| `review.approve` | `review.today` | you: approve, the inventory as it is today |
| `review.today` | `review.back` | you: Back to the room |
| `review.approve` | `review.managed` | you: approve in Codex's approval page |
| `review.managed` | `review.joined` | you: Let the agent into the workspace, approve on its page (simulated) |
| `review.managed` | `review.managed` | you: decline on the workspace's page; nothing changes |
| `review.managed` | `review.room` | you: Back to the room without it; the invitation is still there |
| `review.joined` | `review.back` | you: Back to the room |
| `review.agents` | `review.room` | you: Back to the room, without an agent |
| `review.loading` | `review.unverified_card` | Home: your agents arrive; the workspace's inn does not answer (simulated) |
| `review.unverified_card` | `review.recovered_card` | you: Check again; it answers (simulated) |
| `review.unverified_card` | `review.room` | you: Back to the room, not as brought |
| `review.recovered_card` | `review.back` | you: Back to the room |
| `review.approve` | `review.unverified` | you: approve; the workspace's inn does not answer (simulated) |
| `review.unverified` | `review.recovered` | you: Try again; it answers (simulated) |
| `review.unverified` | `review.room` | you: Back to the room without it |
| `review.recovered` | `review.back` | you: Back to the room |
| `review.back` | `review.replied` | you: mention the agent and send |
| `review.replied` | `review.reopened` | you: open the room again |

The workspace approval runs on pages outside the mockup: the connector's Manage workspaces
page (`/workspaces?installation=…`, "Approve Brightwater") hands over to the inn's own
approval page (`docs/authorize.html`, "Let an agent into Brightwater?"). Home reads the
result only for the exact installation, and only when an approval's connector workspace id
and origin both equal the destination's (`bring_id` from the room, the origin of its way
back); then the room must be among the approval's confirmed rooms. An approval whose workspace did not answer is marked unavailable: Home says it couldn’t verify access and offers to check again, never Not in or No workspace has approved. Names are never matched.
Neither side exists yet: the inventory does not send `workspaces` (id, origin, name, rooms)
and the room does not send `bring_id`; without either, Home claims no workspace or room. Account management and
workspace access stay separate sections of the card: management alone gives no room. Cancel at any step leaves My Agents as it was: no agent and no
setup are added (the D-90 synthetic walk, `test/walk-invite-account.mjs --d90`).
