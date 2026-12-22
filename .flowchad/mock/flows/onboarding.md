# Set up a personal Pony account

The comparison opens the account at three points using fixture session data.
The full browser walk in `test/walk-home.mjs` exercises fixture email, Codex
consent and a private reply that survives reload.

- **Value moment:** Open the runtime picker from My Agents (`onboarding.picker`).

```mermaid
stateDiagram-v2
    state "onboarding.profile<br/>Your profile" as profile
    state "onboarding.agents<br/>My Agents" as agents
    state "onboarding.picker<br/>Choose a runtime" as picker
    [*] --> profile : follow the email code
    profile --> agents : save a username
    agents --> picker : Connect an agent
    picker --> agents : back
```

| ID | What the screen shows |
| --- | --- |
| `onboarding.profile` | Choose a username before opening the account. |
| `onboarding.agents` | The account rail and the first agent action before any connection. |
| `onboarding.picker` | Available runtimes and their setup availability. |
