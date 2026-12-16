import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const dockerUrl = new URL('../services/Docker.mjs', import.meta.url).href;
const eventsUrl = new URL('../services/Events.mjs', import.meta.url).href;
const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === dockerUrl) return { format: 'module', shortCircuit: true, source: `
      export const calls = [];
      export const containers = [{ Id: 'old', Names: ['/old'], Labels: { 'containarr.app.id': 'app' } }];
      export default {
        getContainers: async () => containers,
        getImageMetadata: async () => ({ Id: 'image' }),
        getContainerInstance: async id => ({
          id, inspect: async () => ({ Id: id }),
          stop: async () => calls.push(['stop', id]),
          remove: async () => calls.push(['remove', id]),
        }),
        createContainer: async settings => {
          calls.push(['create', settings.name, settings.image, settings.volumes]);
          return { id: 'new', start: async () => calls.push(['start', 'new']) };
        },
        findContainerByLabel: async () => ({ Id: 'new', State: 'running' }),
      };
    ` };
    if (url === eventsUrl) return { format: 'module', shortCircuit: true,
      source: 'export default { observeApp: async () => {} };' };
    return nextLoad(url, context);
  },
});
const { default: App } = await import('../lib/Apps/App.mjs');
const { calls, containers } = await import(dockerUrl);
hooks.deregister();

test('Restart replaces only the app container using saved settings', async t => {
  const db = { id: 'app', subdomain: 'media', dockerImage: 'media:2', dockerVolumes: ['data:/data'], disabled: true };
  const app = new App({ db, sync: false });
  t.after(() => app.dispose());
  await assert.rejects(app.recreateContainer(), /Enable the app/);
  db.disabled = false;
  containers.push({ Id: 'unrelated', Names: ['/media'] });
  await assert.rejects(app.recreateContainer(), /already named/);
  assert.deepEqual(calls, []);

  db.subdomain = 'video';
  await app.recreateContainer();
  assert.deepEqual(calls, [
    ['stop', 'old'], ['remove', 'old'], ['create', 'video', 'media:2', ['data:/data']], ['start', 'new'],
  ]);
  assert.equal(app.containerId, 'new');
  assert.equal(app.state, 'running');
});
