import { store } from './server.js';
import ponyMark from 'pony:account-mark';
import ponyIcon from 'pony:icon';
import customRuntime from 'pony:custom-runtime';
import runtimeMarks from 'pony:runtime-marks';

export async function openHome(mock) {
  const missing = window.fetch;
  const json = (data) => Response.json(data);
  const routes = {
    '/api/home/account/session': () => ({ accountId: 'fixture-account', pluginConnect: true, signupOnly: true }),
    '/api/home/account/profile': () => ({ profile: store.home === 'profile' ? null : { handle: 'rowan', hasPicture: false } }),
    '/workspaces/agents': () => (store.asked = (store.asked ?? 0) + 1, {
      // `workspaces`: simulated, the workspaces and rooms the inn confirmed for the agent (D-90 proposal);
      // `today` leaves it out, as the inventory does now; `recovers` answers from the second read on
      connections: store.owned ? [{ installation: 'inst-rowan', name: 'rowan-codex', app: 'Codex', status: 'Connected', canDisconnect: true, ...(store.today ? {} : { workspaces: (store.asked > 1 && store.recovers) || store.workspaces || [] }) }] : [],
      setup: store.setup ? { id: 'inst-rowan', app: 'Codex', name: 'rowan-codex', phase: store.setup } : null,
    }),
  };
  window.fetch = async (url, init) => {
    if (url === '/workspaces/agents' && store.inventory === 'waiting') return new Promise(() => {});
    if (url === '/workspaces/agents' && store.inventory === 'failing') return new Response('{}', { status: 500 });
    return routes[url] ? json(routes[url]()) : missing(url, init);
  };
  // D-90: Home opened from the room's invitation names the workspace, its connector id (simulated:
  // the inn does not send it yet), the room and the way back;
  // with Codex already started, the setup is open on its last step.
  if (store.review) history.replaceState(store.setup ? { managementSetup: { runtime: 'codex', previous: '' } } : null, '',
    `${location.pathname}${location.search}&${new URLSearchParams({ pane: 'agents', bring: 'Brightwater', bring_id: 'brightwater', room: store.room, back: `https://brightwater.example/?room=${store.room}` })}`);

  const root = document.createElement('div');
  root.id = 'home-root';
  document.body.replaceChildren(root);
  const images = {
    '/pony-horseshoe.svg': ponyMark,
    '/icon.svg': ponyIcon,
    '/app/custom-runtime.webp': customRuntime,
    ...runtimeMarks,
  };
  new MutationObserver(() => {
    for (const image of root.querySelectorAll('img')) {
      const fixture = images[image.getAttribute('src')];
      if (fixture) image.src = fixture;
    }
  }).observe(root, { subtree: true, childList: true });

  await import('pony:home');
  await mock.start();
}
