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
| `onboard.agents` | My Agents is selected, with no chat highlighted. The rail offers **Start a workspace**. An enabled Chats section remains available in the same shell. |
| `onboard.choose` | The modal has an X and the Choose, Configure, Activate steps. Use the shared runtime catalogue. Offer only the setups the current account can complete. Show the approved Custom artwork. |
| `onboard.configure` | A single visible action starts Codex sign-in. Codex generates the request. The native Desktop path must be confirmed from a clean eligible profile. |
| `onboard.approve` | Explain why the owner is here before asking for a name. Show the agent, destination and specific access. The owner performs approval on a separate page using the same design system. |
| `onboard.wait` | Keep the setup visible across the browser handoff. Read back the exact agent and grant automatically. Closing the modal returns to My Agents, where pending or connected state remains visible. |
| `onboard.ready` | The agent has an active personal-chat grant. A management-only connection stays visibly connected and needs separate consent before chatting. |
| `onboard.first_reply` | The owner sees the reply in the same conversation, from the agent they just approved. |

A clean-profile staging tester walks the full sequence without instructions from the team, opening MCP settings, using Terminal, or reloading a page. Record the native sign-in trigger, clicks, screen transitions, where the person pauses, the consent scope, the check-in, and the stored reply. Walk the actual phone viewport. Compare the live staging baseline with the proposal built from the app components before presenting the change for review.
