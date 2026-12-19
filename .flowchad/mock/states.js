// states.js — how to tell, from the page itself, which state each flow of flows/ is in.
// Every id here is a state of flows/*.md, and one list reads every ref that is built.
// Switched off, the room list is a drawer (`#rooms.open`); the phone version (D-84),
// switched on (D-89), keeps that class on its list and names the screen in
// `#app[data-view]`. `see` is described in flowchad's flow-mock/runtime/mock.js. The
// made-up inn's phone scenarios set `store.phone`; every flow is told only in those.
import { store } from './server.js';

const phone = (rules) => Object.fromEntries(Object.entries(rules).map(([id, rule]) => [id, (see) => !!store.phone && rule(see)]));
const listOpen = (see) => see.sees('#rooms.open');
const card = (see) => see.sees('#pushAsk .offer');
const oneAtATime = (see) => see.sees('#app[data-view]');
const youOpen = (see) => see.sees('#app[data-view="you"]');
const sheet = (see, title) => see.sees('#sheet h3', title);
const replying = (see) => see.sees('#replying');
const inRoom = (see) => !listOpen(see) && !youOpen(see) && see.sees('#log');
// D-90 (Pony Review, a proposal): told only in the review scenarios, as the phone flows are.
const review = (rules) => Object.fromEntries(Object.entries(rules).map(([id, rule]) => [id, (see) => !!store.review && rule(see)]));
const home = (see) => !!store.home && !see.sees('dialog[open]');
const setup = (see, text) => !!store.home && see.sees('dialog[open]', text);
const invite = (see, place, text) => see.sees(`#agentInvite[data-place="${place}"]`, text);
const answered = (see) => see.sees('#log .msg', 'Two things: ines reads');

export const regions = {
  onboarding: {
    'onboarding.profile': (see) => !!store.home && !store.review && see.sees('#pony-profile-handle'),
    'onboarding.agents': (see) => !!store.home && !store.review && see.sees('.personal-heading, .home-agent-heading') && !see.sees('dialog[open]'),
    'onboarding.picker': (see) => !!store.home && !store.review && see.sees('.runtime-cards'),
  },
  review: review({
    'review.room': (see) => !store.home && !listOpen(see) && invite(see, 'bar', 'Bring your agent to the conversation'),
    'review.room_card': (see) => !store.home && !listOpen(see) && invite(see, 'card', 'Bring your agent to the conversation'),
    'review.rail': (see) => !store.home && !!store.menu && see.sees('#inns a[aria-label="Home"]'),
    'review.agents': (see) => home(see) && see.sees('.home-agent-heading h1', 'Bring an agent to Brightwater') && see.sees('.home-agent-heading p', 'Connect Codex') && !see.sees('.home-agent-card'),
    'review.loading': (see) => home(see) && see.sees('[role=status]', 'Loading agent connections'),
    'review.retry': (see) => home(see) && see.sees('[role=alert]', 'couldn’t load'),
    'review.existing': (see) => home(see) && see.sees('.home-agent-card', 'No workspace has approved rowan-codex') && see.sees('.home-agent-card a', 'Let rowan-codex into Brightwater'),
    'review.unrelated': (see) => home(see) && see.sees('.home-agent-card', 'Northwind, northwind.example: approved') && see.sees('.home-agent-card', 'Not in Brightwater yet'),
    'review.today_card': (see) => home(see) && see.sees('.home-agent-card', 'Workspace access is not available yet') && !see.sees('.home-agent-card a', 'Let rowan-codex into') && see.sees('.home-agents a', 'Back to #releases'),
    'review.same_name': (see) => home(see) && see.sees('.home-agent-card', 'brightwater-west.example: approved') && see.sees('.home-agent-card', 'Not in this Brightwater, brightwater.example, yet'),
    'review.joined_card': (see) => home(see) && see.sees('.home-agent-card', 'Brightwater, brightwater.example: approved') && see.sees('.home-agent-card', 'Can reach #releases') && !store.recovers,
    'review.unverified_card': (see) => home(see) && see.sees('.home-agent-card', 'Couldn’t verify access to Brightwater, brightwater.example') && see.sees('.home-agent-card button', 'Check again') && !see.sees('.home-agent-card', 'Not in Brightwater') && !see.sees('.home-agent-card a', 'Let rowan-codex into') && see.sees('.home-agents a', 'Back to #releases'),
    'review.recovered_card': (see) => home(see) && store.asked > 1 && see.sees('.home-agent-card', 'Brightwater, brightwater.example: approved') && see.sees('.home-agent-card', 'Can reach #releases'),
    'review.picker': (see) => setup(see) && see.sees('.runtime-cards'),
    'review.approve': (see) => setup(see, 'asks to let it manage rowan-codex'),
    'review.declined': (see) => setup(see, 'Approval declined'),
    'review.managed': (see) => setup(see, 'rowan-codex is not in Brightwater yet'),
    'review.today': (see) => setup(see, 'Workspace access is not available yet') && !see.sees('dialog a', 'Let rowan-codex into'),
    'review.joined': (see) => setup(see, 'with #releases among its rooms') && !store.recovers,
    'review.unverified': (see) => setup(see, 'Couldn’t verify access to Brightwater') && see.sees('dialog button', 'Try again') && !see.sees('dialog a', 'Let rowan-codex into'),
    'review.recovered': (see) => setup(see, 'with #releases among its rooms') && store.asked > 1,
    'review.back': (see) => !store.home && invite(see, 'bar', 'Your agent can join #releases'),
    'review.replied': (see) => !store.home && !store.answered && answered(see) && !see.sees('#agentInvite'),
    'review.reopened': (see) => !store.home && !!store.answered && answered(see) && !see.sees('#agentInvite'),
  }),
  door: phone({ 'door.invitation': (see) => see.sees('#invite'), 'door.key': (see) => see.sees('#keyFields') }),
  rooms: phone({
    'rooms.list': (see) => !oneAtATime(see) && listOpen(see),
    'rooms.room': (see) => !oneAtATime(see) && inRoom(see) && !replying(see),
    'rooms.replying': (see) => !oneAtATime(see) && inRoom(see) && replying(see),
  }),
  phone: phone({
    'phone.list': (see) => oneAtATime(see) && listOpen(see) && card(see),
    'phone.list_quiet': (see) => oneAtATime(see) && listOpen(see) && !card(see),
    'phone.room': (see) => oneAtATime(see) && inRoom(see) && !replying(see),
    'phone.replying': (see) => oneAtATime(see) && inRoom(see) && replying(see),
  }),
  you: phone({
    'you.page': (see) => youOpen(see) && !see.sees('#sheet'),
    'you.key': (see) => youOpen(see) && sheet(see, 'Save your key'),
    'you.logout': (see) => youOpen(see) && sheet(see, 'Log out on this device?'),
  }),
};
