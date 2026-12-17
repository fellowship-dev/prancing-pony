// states.js — how to tell, from the page itself, which state each flow of flows/ is in.
// Every id here is a state of flows/*.md, and one list reads every ref that is built:
// on main the room list is a drawer (`#rooms.open`); the phone version (D-84) keeps that
// class on its list and names the screen in `#app[data-view]`.
// `see` is described in flowchad's flow-mock/runtime/mock.js. The made-up inn's phone
// scenarios set `store.phone`; the door, the rooms and You are told only in those.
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
  door: phone({ 'door.invitation': (see) => see.sees('#invite'), 'door.key': (see) => see.sees('#keyFields') }),
  rooms: phone({
    'rooms.list': (see) => listOpen(see) && (card(see) || !oneAtATime(see)),
    'rooms.list_quiet': (see) => listOpen(see) && oneAtATime(see) && !card(see),
    'rooms.room': (see) => inRoom(see) && !replying(see),
    'rooms.replying': (see) => inRoom(see) && replying(see),
  }),
  you: phone({
    'you.page': (see) => youOpen(see) && !see.sees('#sheet'),
    'you.key': (see) => youOpen(see) && sheet(see, 'Save your key'),
    'you.logout': (see) => youOpen(see) && sheet(see, 'Log out on this device?'),
  }),
};
