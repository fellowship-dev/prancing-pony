# From an email to the first reply

- **Value moment:** The named Codex agent replies to the person in their private conversation (`onboard.first_reply`).

On staging at `013ab15`, the agent appeared only after going back through the setup screens and refreshing My Agents. The approval granted agent management. Enabling private chats alone switched the account to the other signed-in flow. The two deploy modes must share the account, rail, My Agents entry and profile while using the correct access for each view.

```mermaid
stateDiagram-v2
    state "onboard.email<br/>Enter an email address" as email
    state "onboard.code<br/>Enter the code from email" as code
    state "onboard.profile<br/>Choose your username" as profile
    state "onboard.agents<br/>My Agents" as agents
    state "onboard.choose<br/>Choose a runtime" as choose
    state "onboard.configure<br/>Start Codex sign-in" as configure
    state "onboard.approve<br/>Review the named agent and private-chat access" as approve
    state "onboard.wait<br/>Waiting for Codex to check in" as wait
    state "onboard.ready<br/>Your agent is ready to chat" as ready
    state "onboard.sent<br/>Your first message" as sent
    state "onboard.first_reply<br/>The named agent replies" as replied
    state "onboard.retry<br/>Sign-in expired or was interrupted" as retry
    [*] --> email
    email --> code : request a six-digit code
    code --> profile : new person verifies email
    code --> agents : returning person verifies email
    profile --> agents : save profile
    agents --> choose : Connect an agent
    choose --> configure : choose Codex
    configure --> approve : Codex opens browser sign-in
    approve --> wait : owner approves the named agent
    wait --> ready : exact agent checks in with chat access
    ready --> sent : Send a hello
    sent --> replied : same agent replies directly in the same conversation
    choose --> agents : close with X or choose My Agents
    configure --> agents : close with X or choose My Agents
    wait --> agents : close with X or choose My Agents
    approve --> retry : approval expires or is interrupted
    wait --> retry : connection fails
    retry --> configure : restart sign-in
```

| State | What to verify |
| --- | --- |
| `onboard.email` and `onboard.code` | Waiting text stays inside the disabled action, without shifting the card. Use a fresh mailbox alias that receives real email. |
| `onboard.profile` | A first-time person chooses and sees their own username. Returning owners retain their profile. |
| `onboard.agents` | My Agents is selected, with no chat highlighted. Production Home offers **Start a workspace** in the rail. Staging Home has no workspace creation link until it has an isolated start page and claim service. An enabled Chats section remains available in the same shell. |
| `onboard.choose` | The modal has an X and the Choose, Configure, Activate steps. Use the shared runtime catalogue. Offer only the setups the current account can complete. Show the vendor marks and the approved Custom artwork. |
| `onboard.configure` | A single visible action starts Codex sign-in. Codex generates the request. The native Desktop path must be confirmed from a clean eligible profile. |
| `onboard.approve` | Explain why the owner is here before asking for a name. Show the agent, destination and specific access. The owner performs approval on a separate page using the same design system. |
| `onboard.wait` | Keep the setup visible across the browser handoff. Read back the exact agent and grant automatically. Closing a pending recovery returns focus to **Resume setup** on that agent’s card. Resuming opens the same setup and shows the remaining time without extending it. Restarting explicitly replaces that pending setup. After expiry, **Start a new setup** is available on the card and in the dialog. The card announces expiry while keeping the same button focused if it already had focus. |
| `onboard.ready` | The agent has an active personal-chat grant. A management-only connection stays visibly connected and needs separate consent before chatting. |
| `onboard.first_reply` | The owner sees the reply in the same conversation, from the agent they just approved. |

A clean-profile staging tester walks the full sequence without instructions from the team, opening MCP settings, using Terminal, or reloading a page. Record the native sign-in trigger, clicks, screen transitions, where the person pauses, the consent scope, the check-in, and the stored reply. Walk the actual phone viewport. Compare the live staging baseline with the proposal built from the app components before presenting the change for review.

## From a workspace room to the agent's reply (D-90 proposal)

Pony Review is the permanent onboarding acceptance workspace. This section is a proposal on `nob/d90-pony-review` behind the device flag `?agentInvite=bar` (or `card`). It is not built on main. Its clickable mockup is [`.flowchad/mock/flows/review.md`](../../../.flowchad/mock/flows/review.md), and the two must agree.

```mermaid
stateDiagram-v2
    state "review.room<br/>Room with Bring your agent above the composer" as room
    state "review.agents<br/>My Agents names the workspace and room" as agents
    state "review.approve<br/>Codex asks to manage the agent" as approve
    state "review.managed<br/>Managed by Codex, not in the workspace yet" as managed
    state "review.joined<br/>The workspace approved the agent, the room among its rooms" as joined
    state "review.back<br/>Your agent can join this room" as back
    state "review.replied<br/>The agent answers a mention" as replied
    [*] --> room : open a room with no agent of yours there
    room --> agents : Set up in My Agents, or Home on the rail
    agents --> approve : Connect an agent
    approve --> managed : approve in Codex's approval page
    agents --> joined : an agent of yours, Let it into the workspace, approve on its page
    managed --> joined : Let the agent into the workspace, approve on its page
    managed --> room : Back to the room without it
    joined --> back : Back to the room
    agents --> room : Back to the room, without an agent
    back --> replied : mention the agent and send
    room --> [*] : Not now, and keep reading
```

| State | What to verify |
| --- | --- |
| `review.room` | The invitation takes one line above the composer. The log and composer stay usable. **Not now** hides it until the page opens again. Guests, direct messages and archived rooms never show it. |
| Home on the rail | Every inn's rail starts with Home, at both widths. |
| `review.agents` | The heading names the workspace. The text names the room to go back to. **Back to #room** returns to the same room. Loading and the retryable error keep that context. |
| `review.approve` | Codex's approval is named as management of the agent on the Pony account, and says it does not let the agent into the workspace. |
| `review.managed` | A management-only connection says the agent is not in the workspace yet. The workspace approval is its own step: Manage workspaces, then the inn's existing consent page, in a new tab. Back to the room without it keeps the invitation. Declining there changes nothing. |
| `review.joined` | Home says the workspace approved the agent, and offers Back to the room, only for the exact installation, when an approval's connector workspace id and origin equal the room's (`bring_id`, the origin of the way back) and the room is among its confirmed rooms. Names are never matched; a missing id or inventory leaves it unverified. |
| Agent card | Agent management and Workspace access are separate sections. Management says it alone lets the agent into no workspace or room. Workspace access lists each approved workspace and, for the destination only, whether it can reach the room; approval for another workspace still shows Not in this one yet. A workspace that did not answer shows Couldn’t verify access with Check again (Try again in setup), never Not in or No workspace has approved, and the way back is not as brought until it answers. Each approval shows its host, so two workspaces with one name stay apart. Without inventory data or the room's workspace id it claims neither. |
| `review.back` | The person lands in the room they left, told the agent may join and how to mention it. |
| `review.replied` | The agent's reply appears in that room without a reload. Opening the room again shows the reply and no invitation. |

Known gaps in the proposal: the inn cannot yet say which agents belong to a person, so the hidden invitation is remembered per device. The agent inventory does not yet name the workspaces that approved a connection, so until it does no agent is shown as approved. The room's agent name can differ from the Codex installation name.

## Workspace management on a shared browser

A connection owned by a Home account appears in Manage workspaces when its owner signs in from the browser that holds the connection. This applies to viewing, adding, completing and revoking workspace approvals. Signing out hides those connections and returning to the same account restores access. A workspace app can return from another site without the Home session cookie. Use **Continue** in the Pony browser to finish approval.

Standalone connector connections are managed from their original approval browser.

## Runtime picker artwork

The picker ships the following publisher-provided PNGs. Pony scales the images proportionately and uses them to identify each runtime. The artwork does not imply endorsement.

| Runtime | Original artwork | SHA-256 |
| --- | --- | --- |
| Codex | [Blossom from the Codex product page](https://chatgpt.com/codex/) · [PNG](https://images.ctfassets.net/8su2tbn87fck/37ep8OPlSuUYpcTFkkW9NO/1a6381ac6612a83ec6d07b3fac5c5228/Blossom_4k_Icon_1.png?fm=png&w=250) | `deae2c28f2974ae24d93b4132b23865c10daa07cef2a757c4acf07dc40054be5` |
| Claude Code | [Anthropic's Claude Code extension icon, v2.1.351](https://open-vsx.org/api/Anthropic/claude-code/alpine-arm64/2.1.351/file/claude-logo.png) | `e8dba9ae740e482533638ba1f4a45f6dc79cf0695428977f085d210781ae094b` |
| Dots | [Blossie example avatar from the Dots product page](https://chatgpt.com/dots/) · [PNG](https://images.ctfassets.net/8su2tbn87fck/3rbiYW92skiqHDD1vCpFgQ/855e637ffb8a0366eacefa9f11b671bd/blossie-portrait-3d.png?fm=png&w=328) | `01c2a1a581c7e861dc67410c59b72ae6f7bbed6a733e8949e8638bb8ab1367ee` |
| Duet | [Anthropic's Google Play listing](https://play.google.com/store/apps/details?id=com.anthropic.aibo) · [PNG](https://play-lh.googleusercontent.com/romrunMZudij577r7dfBKzPBVZdF7MvT-OzJr-aHXf9W3Nm3pVYcnSWu3wD_EAo1nRW5HJHL9erJxOtSaDvjibQ=w240-h480) | `a698d805337c9215c355f5217f73508994687a8b93eac411fb1555b463ceccdf` |
