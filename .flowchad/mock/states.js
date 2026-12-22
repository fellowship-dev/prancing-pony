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

export const regions = {
  onboarding: {
    'onboarding.profile': (see) => !!store.home && see.sees('#pony-profile-handle'),
    'onboarding.agents': (see) => !!store.home && see.sees('.personal-heading, .home-agent-heading') && !see.sees('dialog[open]'),
    'onboarding.picker': (see) => !!store.home && see.sees('.runtime-cards'),
  },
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
