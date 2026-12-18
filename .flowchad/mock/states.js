// states.js — how to tell, from the page itself, which state each flow of flows/ is in.
// Every id here is a state of flows/*.md, and one list reads every ref that is built.
// `see` is described in flowchad's flow-mock/runtime/mock.js. The made-up inn's phone
// scenarios set `store.phone`; the door and the rooms are told only in those.
import { store } from './server.js';

const phone = (rules) => Object.fromEntries(Object.entries(rules).map(([id, rule]) => [id, (see) => !!store.phone && rule(see)]));
const listOpen = (see) => see.sees('#rooms.open');
const replying = (see) => see.sees('#replying');
const inRoom = (see) => !listOpen(see) && see.sees('#log');

export const regions = {
  onboarding: {
    'onboarding.profile': (see) => !!store.home && see.sees('#pony-profile-handle'),
    'onboarding.agents': (see) => !!store.home && see.sees('.personal-heading, .home-agent-heading') && !see.sees('dialog[open]'),
    'onboarding.picker': (see) => !!store.home && see.sees('.runtime-cards'),
  },
  door: phone({ 'door.invitation': (see) => see.sees('#invite'), 'door.key': (see) => see.sees('#keyFields') }),
  rooms: phone({
    'rooms.list': listOpen,
    'rooms.room': (see) => inRoom(see) && !replying(see),
    'rooms.replying': (see) => inRoom(see) && replying(see),
  }),
};
