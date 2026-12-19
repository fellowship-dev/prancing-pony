// plan.mjs — the words of the Pony's atlas of mockups (flowchad's flow-atlas, --mockups):
// its page at any git refs, side by side on two phones, made of its own components
// around the made-up inn of ../server.js. The builds are the refs compare-refs.sh is given.

export const title = 'The Prancing Pony on a phone';
export const intro = 'Each screen is the Pony’s own page, built from its Preact components and style sheets at the ref named above it, around a made-up inn with made-up people. Pick any two refs to see side by side.';
export const source = 'Made from The Prancing Pony’s own page and components (AGPL-3.0) and flowchad’s runtime (MIT). Source: github.com/fellowship-dev/prancing-pony, .flowchad/mock/.';

export const order = ['review', 'door', 'rooms', 'onboarding', 'phone', 'you'];

export const catchup = [
  'D-90 Pony Review (proposal, nob/d90-pony-review): a room without your agent invites you to bring one; My Agents names the workspace and room, and setup ends back in that room. The approval and the agent’s reply are simulated: the made-up inn plays Codex finishing and rowan-codex answering; no approval page, Codex or agent runs.',
  'The phone version is on main switched off (D-89): a stranger’s page is as it was, and rooms shows it. ?phone=1 switches it on for one device, ?phone=0 off again.',
  'Switched on, D-84 is built as decided: below 760 pixels the page is one screen at a time, with Rooms, Agents and You in a bar at the foot.',
  'The app opens on the room list; in a room the bar hides and the top-left button goes back to the list.',
];

// Built as refs named baseline and proposal (gh workflow run flowchad.yml -f refs="baseline=<sha> proposal=<branch>").
export const cards = {
  'Q-1': { A: { build: 'proposal', state: 'review.room_card' }, B: { build: 'proposal', state: 'review.room' } },
};

export const gaps = [
  'My Agents, which Agents in the bar opens: it is the Pony app’s, another page than this one.',
  'Installing from the browser (Add to Home screen) and the phone’s own notification prompt: the browser’s, not the page’s.',
  'Opening an invitation link, and a refused key: the made-up inn answers only for the inn that is kept.',
  'Pony Review: the approval page (docs/authorize.html) and Codex itself are outside the mockup. The workspace approval is simulated: Codex is shown starting and finishing. The reply in the room is simulated too: the made-up inn writes rowan-codex’s answer to the mention.',
  'Pony Review: the invitation hides once this device came back with an approved agent. The inn has no owner of an agent to ask yet, so another device still shows it.',
  'Pony Review: My Agents cannot tell which workspaces an agent may join, so every agent of yours offers Let … into the workspace.',
  'Pony Review at 1280×800: not in this atlas (it has two phones); see the d90-wide run of the same branch.',
];
