// plan.mjs — the words of the Pony's atlas of mockups (flowchad's flow-atlas, --mockups):
// its page at any git refs, side by side on two phones, made of its own components
// around the made-up inn of ../server.js. The builds are the refs compare-refs.sh is given.

export const title = 'The Prancing Pony on a phone';
export const intro = 'Each screen is the Pony’s own page, built from its Preact components and style sheets at the ref named above it, around a made-up inn with made-up people. Pick any two refs to see side by side.';
export const source = 'Made from The Prancing Pony’s own page and components (AGPL-3.0) and flowchad’s runtime (MIT). Source: github.com/fellowship-dev/prancing-pony, .flowchad/mock/.';

export const order = ['door', 'rooms', 'onboarding', 'phone', 'you'];

export const catchup = [
  'The phone version is on main switched off (D-89): a stranger’s page is as it was, and rooms shows it. ?phone=1 switches it on for one device, ?phone=0 off again.',
  'Switched on, D-84 is built as decided: below 760 pixels the page is one screen at a time, with Rooms, Agents and You in a bar at the foot.',
  'The app opens on the room list; in a room the bar hides and the top-left button goes back to the list.',
  'A card at the top of the list asks once to notify you of mentions; the same row stays under You.',
];

export const cards = {};

export const gaps = [
  'My Agents, which Agents in the bar opens: it is the Pony app’s, another page than this one.',
  'Installing from the browser (Add to Home screen) and the phone’s own notification prompt: the browser’s, not the page’s.',
  'Opening an invitation link, and a refused key: the made-up inn answers only for the inn that is kept.',
];
