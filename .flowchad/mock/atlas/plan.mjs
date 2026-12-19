// plan.mjs — the words of the Pony's atlas of mockups (flowchad's flow-atlas, --mockups):
// its page at any git refs, side by side on two phones, made of its own components
// around the made-up inn of ../server.js. The builds are the refs compare-refs.sh is given.

export const title = 'The Prancing Pony on a phone';
export const intro = 'Each screen is the Pony’s own page, built from its Preact components and style sheets at the ref named above it, around a made-up inn with made-up people. Pick any two refs to see side by side.';
export const source = 'Made from The Prancing Pony’s own page and components (AGPL-3.0) and flowchad’s runtime (MIT). Source: github.com/fellowship-dev/prancing-pony, .flowchad/mock/.';

export const order = ['review', 'door', 'rooms', 'onboarding', 'phone', 'you'];

export const catchup = [
  'D-90 Pony Review (proposal): bring your agent from a room. Codex management and the workspace are two approvals; the way back waits for the second. Approvals and reply simulated.',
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
  'Pony Review: Codex, Manage workspaces and the inn’s approval page (docs/authorize.html) are outside the mockup. Both approvals are simulated: Codex is shown asking, declined and finished, and Brightwater’s approval is a made-up field of the agent inventory. The reply is simulated too: the made-up inn writes rowan-codex’s answer to the mention.',
  'Pony Review: the invitation hides once this device came back with an approved agent. The inn has no owner of an agent to ask yet, so another device still shows it.',
  'Pony Review: the agent inventory does not yet say which workspaces and rooms approved an agent. The proposal needs a workspaces field (connector id, origin, name, rooms) from the inventory and the workspace id from the room (bring_id); it matches id and origin, never names, and until both are sent it claims no workspace or room. Without the field (the inventory today) the card and the dialog say workspace access is not available yet, offer no Let link, and keep the way back. Each approval also needs a status: a workspace whose inn did not answer is unavailable (simulated here), shown as couldn’t verify with a retry, apart from not approved.',
  'Pony Review at 1280×800: not in this atlas (it has two phones); see the d90-wide run of the same branch.',
];
