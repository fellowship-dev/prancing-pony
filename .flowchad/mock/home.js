import { store } from './server.js';
import ponyMark from 'pony:account-mark';
import customRuntime from 'pony:custom-runtime';
import runtimeMarks from 'pony:runtime-marks';

export async function openHome(mock) {
  const missing = window.fetch;
  const json = (data) => Response.json(data);
  const routes = {
    '/api/home/account/session': () => ({ accountId: 'fixture-account', pluginConnect: true, signupOnly: true }),
    '/api/home/account/profile': () => ({ profile: store.home === 'profile' ? null : { handle: 'rowan', hasPicture: false } }),
    '/workspaces/agents': () => ({ connections: [] }),
  };
  window.fetch = async (url, init) => routes[url] ? json(routes[url]()) : missing(url, init);

  const root = document.createElement('div');
  root.id = 'home-root';
  document.body.replaceChildren(root);
  const images = {
    '/pony-horseshoe.svg': ponyMark,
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
