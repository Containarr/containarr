import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { auth } from '@modelcontextprotocol/sdk/client/auth.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const dir = await mkdtemp(join(tmpdir(), 'containarr-mcp-'));
process.env.SQLITE_STORAGE = join(dir, 'db.sqlite');
const mocks = {
  DDNS: `export default {
    getDomain: async () => 'example.com',
    getCustomDomain: async () => 'example.com',
    getGeneratedDomain: async () => 'generated.example',
    checkDomain: async domain => ({ hostname: domain, dns: { configured: true }, http: {}, https: { error: 'PRIVATE' } }),
  };`,
  Events: `export default { list: async () => ({ events: [{ message: 'updated', details: 'PRIVATE' }], total: 1 }) };`,
  Apps: `
    const app = {
      id: 'plex', name: 'Plex', state: 'running', containerId: 'docker-id', disabled: false,
      dockerEnvironment: { PASSWORD: 'PRIVATE' }, containerError: { exitCode: 1, logs: 'PRIVATE' },
      certificate: { hostname: 'plex.example.com', status: 'ready', error: 'PRIVATE' },
      imageUpdate: { status: 'available', error: 'PRIVATE' },
      recreateContainer() { this.containerId = 'replacement'; },
      setDisabled(disabled) { this.disabled = disabled; },
      setAutoUpdate(enabled) { this.autoUpdate = enabled; },
      checkImageUpdate({ applyUpdate }) { this.imageUpdate.status = applyUpdate ? 'up_to_date' : 'available'; },
      toJSON() { return this; },
    };
    export default {
      getApps: async () => ({ plex: app }),
      getAppsRegistry: async () => ({
        media: {
          name: 'Media', category: 'Video', description: 'Stream video', version: 3,
          dockerImage: 'example/media:2', port: 8080, logoUrl: 'data:image/png;base64,AAAA',
          dockerVolumes: { '$REQUIRED': '/config', '/media': '/media:ro' },
          dockerDevices: { '/dev/video0': '/dev/video0' },
          dockerCapabilities: ['NET_ADMIN'], dockerEnvironment: { TZ: '$TIMEZONE', KEY: '$REQUIRED' },
        },
        worker: { name: 'Worker', version: 1, dockerImage: 'worker', dockerVolumes: ['data:/data'] },
      }),
      created: [],
      async updateApp(settings) { this.updated = settings; },
      async deleteApp({ appId }) { this.deleted = appId; },
      async importContainer({ preview, settings }) {
        if (preview) return { name: 'data', dockerEnvironment: { KEY: 'PRIVATE' }, dockerCommand: ['PRIVATE'] };
        this.imported = settings;
        return { id: 'imported', name: settings.name };
      },
      async createApp(settings) {
        this.created.push(settings);
        return { ...settings, id: 'new-id', state: 'starting' };
      },
      async getApp({ appId }) { if (appId !== 'plex') throw new Error('PRIVATE'); return app; },
    };`,
  Docker: `export default {
    getContainers: async () => [{ Id: 'docker-id', State: 'running', Labels: { secret: 'PRIVATE' } }],
    getContainerStats: async ({ containerId }) => ({ id: containerId, cpuPercent: 12 }),
    getCurrentContainerMetadata: async () => ({ Id: 'containarr' }),
    getContainerInstance: async id => ({
      inspect: async () => ({ Id: id === 'alias' ? 'containarr' : id, Config: { Env: ['KEY=PRIVATE'] } }),
      start() {}, stop() {}, restart() {},
    }),
    getContainerLogs: async () => 'ready\\nPRIVATE\\nAuthorization: Bearer abcdef',
    getVolumes: async () => ({ Volumes: [{ Name: 'data', Options: 'PRIVATE' }] }),
    calculateVolumeSize: async ({ volume }) => volume === 'data:/data' ? 120 : 0,
    getImages: async () => [{ Id: 'image', Labels: 'PRIVATE' }],
    getNetworks: async () => [{ Name: 'net', Options: 'PRIVATE' }],
    cleanupContainers: async () => ({ ContainersDeleted: ['old'] }),
    cleanupImages: async () => ({ SpaceReclaimed: 5 }),
    cleanupNetworks: async () => ({ NetworksDeleted: ['net'] }),
  };`,
  LetsEncrypt: `export default {
    async retry() {},
    async decorateResource(resource) { return (await this.decorateResources({ resource: resource.toJSON() })).resource; },
    async decorateResources(data) {
      return Object.fromEntries(Object.entries(data).map(([id, value]) => [
        id, { ...value, certificate: value.certificate ?? { hostname: value.subdomain + '.example.com', status: 'ready' } },
      ]));
    },
    refreshSoon() {},
  };`,
  Updates: `export default {
    status: { currentVersion: '1', latestVersion: '2', updateAvailable: false, installing: false, error: 'PRIVATE' },
    async check() { this.status.updateAvailable = true; },
    async getStatus() { return this.status; },
    async install() { this.status.installing = true; return this.status; },
  };`,
  Backups: `export default {
    async getSettings() { return { configured: true, repositoryUrl: 'PRIVATE', lastBackupAt: this.time }; },
    async backup() { this.time = 'today'; },
  };`,
};
const hooks = registerHooks({
  load(url, context, nextLoad) {
    for (const [name, source] of Object.entries(mocks)) {
      if (url === new URL(`../services/${name}.mjs`, import.meta.url).href) {
        return { format: 'module', shortCircuit: true, source };
      }
    }
    return nextLoad(url, context);
  },
});
const { default: Apps } = await import('../services/Apps.mjs');
const { default: Proxies } = await import('../services/Proxies.mjs');
const { default: router } = await import('../lib/HTTPServer/mcp/index.mjs');
const { default: authRoutes } = await import('../lib/HTTPServer/api/v1/auth/index.mjs');
const { default: Auth } = await import('../services/Auth.mjs');
const { default: settings } = await import('../lib/HTTPServer/api/v1/mcp/index.mjs');
const { default: SQLite } = await import('../services/SQLite.mjs');
hooks.deregister();
after(async () => {
  await (await SQLite.sequelize).close();
  await rm(dir, { recursive: true, force: true });
});
const login = { username: 'owner', password: randomBytes(32).toString('hex') };
await Auth.onboard(login);


const issuer = 'https://containarr.example.com';
const resource = issuer + '/mcp';
const redirectUri = 'https://client.example/callback';
const allScopes = [
  'read', 'apps', 'proxies', 'backups', 'create_apps', 'firewall', 'settings', 'install_updates',
  'view_apps', 'view_proxies', 'view_backups', 'view_settings', 'view_firewall',
  'view_containers', 'containers', 'view_storage', 'storage', 'view_events', 'view_traffic', 'edit_apps', 'delete_firewall',
];

async function setup(t) {
  const app = express().set('trust proxy', true);
  app.use((req, res, next) => {
    req.headers.host = req.get('x-test-host') ?? new URL(issuer).host;
    next();
  });
  app.use(router());
  app.use('/api/v1/auth', express.json(), authRoutes);
  app.use('/api/v1/mcp', express.json(), async (req, res, next) => {
    if (!await Auth.authenticate(req)) return res.sendStatus(401);
    next();
  }, settings);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return (input, init = {}) => {
    const url = new URL(input, issuer);
    assert.equal(url.origin, issuer);
    const headers = new Headers(init.headers);
    if (!headers.has('x-forwarded-proto')) headers.set('x-forwarded-proto', 'https');
    return fetch(`http://127.0.0.1:${server.address().port}${url.pathname}${url.search}`,
      { ...init, redirect: 'manual', headers });
  };
}

test('local MCP discovery preserves the loopback host and port and excludes LAN HTTP', async t => {
  const request = await setup(t);
  const { token } = await Auth.createSession({ id: 'owner' });
  for (const host of ['localhost', '127.0.0.1:18080']) {
    const headers = { 'x-test-host': host, 'x-forwarded-proto': 'http', cookie: 'containarr_session=' + token };
    const response = await request('/mcp', { headers });
    assert.equal(response.status, 401);
    assert.ok(response.headers.get('www-authenticate').includes(`http://${host}/.well-known/oauth-protected-resource/mcp`));
    const metadata = await (await request('/.well-known/oauth-authorization-server', { headers })).json();
    assert.equal(metadata.issuer, `http://${host}`);
    const settings = await (await request('/api/v1/mcp', { headers })).json();
    assert.equal(settings.url, `http://${host}/mcp`);
  }
  for (const host of ['192.168.1.1', 'localhost.example.org', '127.0.0.1.example.org']) {
    const headers = { 'x-test-host': host, 'x-forwarded-proto': 'http' };
    assert.equal((await request('/mcp', { headers })).status, 403);
  }
});

test('MCP is discoverable over admin HTTPS without configuration and rejects invalid registrations', async t => {
  const request = await setup(t);
  for (const headers of [{ 'x-test-host': 'other.test' }, { 'x-forwarded-proto': 'http' }, { origin: 'https://other.test' }]) {
    assert.equal((await request('/mcp', { headers })).status, 403);
  }
  const response = await request('/mcp', { headers: { cookie: 'containarr_session=session' } });
  assert.equal(response.status, 401);
  assert.match(response.headers.get('www-authenticate'), /oauth-protected-resource\/mcp/);
  const metadata = await (await request('/.well-known/oauth-protected-resource/mcp')).json();
  assert.equal(metadata.resource, resource);
  assert.deepEqual(metadata.scopes_supported, allScopes);
  const server = await (await request('/.well-known/oauth-authorization-server')).json();
  assert.equal(server.registration_endpoint, issuer + '/oauth/register');
  assert.ok(!server.grant_types_supported.includes('client_credentials'));
  for (const body of [
    { redirect_uris: [] }, { redirect_uris: ['http://example.org/cb'] },
    { redirect_uris: ['javascript:alert(1)'] }, { redirect_uris: ['https://test.com/#fragment'] },
    { grant_types: ['client_credentials'] }, { scope: 'admin' }, { token_endpoint_auth_method: 'password' },
  ]) {
    const res = await request(server.registration_endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ redirect_uris: [redirectUri], ...body }) });
    assert.equal(res.status, 400);
  }
  assert.equal((await request('/api/v1/mcp')).status, 401);
  assert.equal((await request('/api/v1/mcp/clients/id/secret', { method: 'POST' })).status, 401);
});

test('official SDK registers and connects after sign-in and consent, lists tools and revokes access', async t => {
  const request = await setup(t);
  const client = new Client({ name: 'test', version: '1' });
  let info, verifier, tokens, url;
  const authProvider = {
    redirectUrl: redirectUri,
    clientMetadata: { client_name: 'Test SDK', redirect_uris: [redirectUri], token_endpoint_auth_method: 'client_secret_basic' },
    clientInformation: () => info, saveClientInformation(data) { info = data; },
    codeVerifier: () => verifier, saveCodeVerifier(value) { verifier = value; },
    tokens: () => tokens, saveTokens(data) { tokens = data; },
    redirectToAuthorization(value) { url = value; },
  };
  assert.equal(await auth(authProvider, { serverUrl: resource, fetchFn: request }), 'REDIRECT');
  assert.ok(info.client_secret);
  const signedIn = await request('/api/v1/auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(login),
  });
  assert.equal(signedIn.status, 200);
  const cookie = signedIn.headers.get('set-cookie').split(';')[0];
  const permissions = await request(url, { headers: { cookie, accept: 'application/json' } });
  assert.deepEqual(await permissions.json(), { name: 'Test SDK', redirectUri, scopes: allScopes });
  const allowed = await request(url, {
    method: 'POST', headers: { origin: issuer, cookie }, body: new URLSearchParams([
      ['decision', 'allow'], ...allScopes.filter(scope => scope !== 'read').map(scope => ['scope', scope]),
    ]),
  });
  assert.equal(allowed.status, 303);
  const code = new URL(allowed.headers.get('location')).searchParams.get('code');
  const transport = new StreamableHTTPClientTransport(new URL(resource), { fetch: request, authProvider });
  await transport.finishAuth(code);
  await client.connect(transport);
  t.after(() => client.close());
  assert.equal(client.getServerVersion().name, 'containarr');
  const { tools } = await client.listTools();
  assert.equal(tools.length, 51);
  for (const tool of tools.filter(tool => tool.annotations.readOnlyHint)) {
    if (tool.name === 'get_proxy') continue; // Exercised below with a newly created proxy.
    const inputs = {
      get_app: { appId: 'plex' }, get_app_stats: { appId: 'plex' }, get_app_template: { registryId: 'media' },
      get_container_logs: { containerId: 'docker-id' }, get_container_stats: { containerId: 'docker-id' },
      preview_container_import: { containerId: 'docker-id' }, get_volume_size: { volumeName: 'data' },
    };
    const result = await client.callTool({ name: tool.name, arguments: inputs[tool.name] ?? {} });
    assert.ok(result.structuredContent, tool.name);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
  }
  const call = (name, args = { appId: 'plex' }) => client.callTool({ name, arguments: args });
  const container = { containerId: 'docker-id' };
  const logs = await call('get_container_logs', container);
  assert.equal(logs.structuredContent.logs, 'ready\n[redacted]\n[redacted]');
  assert.equal((await call('get_container_logs', { ...container, tail: 1001 })).isError, true);
  assert.equal((await call('get_volume_size', { volumeName: '/etc' })).isError, true);
  assert.equal((await call('get_volume_size', { volumeName: 'data' })).structuredContent.sizeBytes, 120);
  for (const action of ['start_container', 'stop_container', 'restart_container', 'import_container']) {
    assert.equal((await call(action, { containerId: 'alias' })).isError, true);
    assert.equal((await call(action, { containerId: '../other' })).isError, true);
    const result = await call(action, container);
    assert.ok(result.structuredContent, action);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
  }
  assert.equal(Apps.imported.dockerEnvironment.KEY, 'PRIVATE');
  assert.equal((await call('cleanup_images', {})).structuredContent.reclaimedBytes, 5);
  assert.deepEqual((await call('cleanup_containers', {})).structuredContent.deleted, ['old']);
  assert.deepEqual((await call('cleanup_networks', {})).structuredContent.deleted, ['net']);
  assert.equal((await call('update_app')).isError, true);
  assert.equal((await call('update_app', { appId: 'plex', dockerVolumes: ['bad'] })).isError, true);
  const updated = await call('update_app', { appId: 'plex', dockerEnvironment: { EXTRA: 'new' } });
  assert.equal(updated.structuredContent.saved, true);
  assert.doesNotMatch(JSON.stringify(updated), /PRIVATE/);
  assert.deepEqual(Apps.updated.dockerEnvironment, { PASSWORD: 'PRIVATE', EXTRA: 'new' });
  assert.equal(Apps.updated.name, 'Plex');
  await call('update_app', { appId: 'plex', dockerEnvironment: { PASSWORD: null } });
  assert.deepEqual(Apps.updated.dockerEnvironment, {});
  assert.equal((await call('retry_app_certificate')).structuredContent.requested, true);
  const policy = await call('create_firewall_policy', { name: 'Local', allowedIps: ['192.168.1.0/24'] });
  const policyId = policy.structuredContent.id;
  const edited = await call('update_firewall_policy', { policyId, name: 'Local', allowedIps: ['127.0.0.1'] });
  assert.deepEqual(edited.structuredContent.allowedIps, ['127.0.0.1']);
  assert.equal((await call('update_firewall_policy', { policyId: 'public', name: 'Invalid', allowedIps: [] })).isError, true);
  assert.match((await call('install_containarr_update', {})).content[0].text, /No Containarr update/);
  assert.equal((await call('check_containarr_update', {})).structuredContent.currentVersion, '1');
  const install = await call('install_containarr_update', {});
  assert.deepEqual(install.structuredContent, { currentVersion: '1', latestVersion: '2', installing: true });
  assert.doesNotMatch(JSON.stringify(install), /PRIVATE/);
  assert.match((await call('install_containarr_update', {})).content[0].text, /already installing/);
  const list = await call('list_app_templates', { query: 'VIDEO' });
  assert.deepEqual(list.structuredContent.templates.map(t => t.registryId), ['media']);
  assert.equal((await call('get_app_template', { registryId: 'constructor' })).isError, true);
  const template = (await call('get_app_template', { registryId: 'media' })).structuredContent;
  assert.equal(template.registryVersion, 3);
  assert.deepEqual(template.dockerVolumes, ['$REQUIRED:/config', '/media:/media:ro']);
  assert.deepEqual(template.dockerDevices, ['/dev/video0:/dev/video0']);
  assert.deepEqual(template.dockerCapabilities, ['CAP_NET_ADMIN']);
  assert.equal(template.dockerEnvironment.TZ, Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  assert.equal((await call('create_app', template)).isError, true);
  template.dockerVolumes[0] = 'config:/config';
  assert.equal((await call('create_app', template)).isError, true);
  template.dockerEnvironment.KEY = 'PRIVATE';
  for (const override of [{ registryVersion: 4 }, { dockerImage: 'other' }, { port: 0 },
    { backupVolumes: ['unknown:/data'] }, { dockerVolumes: ['invalid'] }, { subdomain: 'bad/path' }]) {
    assert.equal((await call('create_app', { ...template, ...override })).isError, true);
  }
  assert.equal(Apps.created.length, 0);
  const created = await call('create_app', template);
  assert.deepEqual(created.structuredContent, { id: 'new-id', name: 'Media', subdomain: 'media', port: 8080, state: 'starting' });
  assert.doesNotMatch(JSON.stringify(created), /PRIVATE/);
  assert.deepEqual(Apps.created[0], { ...template, logo: Buffer.alloc(3) });
  const raw = { name: 'Web', subdomain: 'web', dockerImage: 'nginx:alpine', port: 80 };
  assert.equal((await call('create_app', raw)).structuredContent.id, 'new-id');
  assert.deepEqual(Apps.created[1], { ...raw, logo: null });
  const worker = (await call('get_app_template', { registryId: 'worker' })).structuredContent;
  assert.equal((await call('create_app', worker)).structuredContent.port, null);
  const missing = await call('restart_app', { appId: 'missing' });
  assert.equal(missing.isError, true);
  assert.doesNotMatch(JSON.stringify(missing), /PRIVATE/);
  assert.equal((await call('set_app_enabled', { appId: 'plex', enabled: 'false' })).isError, true);
  assert.equal((await call('set_app_enabled', { appId: 'plex', enabled: false })).structuredContent.disabled, true);
  assert.equal((await call('restart_app')).isError, true);
  assert.equal((await call('recreate_app')).isError, true);
  await call('set_app_enabled', { appId: 'plex', enabled: true });
  assert.equal((await call('recreate_app')).structuredContent.containerId, 'replacement');
  assert.equal((await call('restart_app')).structuredContent.restarted, true);
  assert.equal((await call('set_app_auto_update', { appId: 'plex', enabled: true })).structuredContent.autoUpdate, true);
  assert.equal((await call('check_app_update')).structuredContent.updateStatus, 'available');
  assert.equal((await call('apply_app_update')).structuredContent.updateStatus, 'up_to_date');
  const proxyArgs = { subdomain: 'media', sourceUrl: 'http://example.test:8096/PRIVATE?auth=PRIVATE' };
  for (const override of [
    { subdomain: 'bad/path' }, { subdomain: 'containarr' }, { sourceUrl: 'ftp://example.test' },
    { sourceUrl: 'http://user:pass@example.test' }, { tls: 'wrong' }, { policyId: 'unknown' },
  ]) {
    assert.equal((await call('create_proxy', { ...proxyArgs, ...override })).isError, true);
  }
  assert.deepEqual(await Proxies.getProxies(), {});
  const proxy = await call('create_proxy', proxyArgs);
  const { proxyId } = proxy.structuredContent;
  assert.ok(proxyId);
  assert.deepEqual(proxy.structuredContent, {
    proxyId, subdomain: 'media', sourceOrigin: 'http://example.test:8096', tls: 'only_https', policyId: 'public', disabled: false,
  });
  assert.doesNotMatch(JSON.stringify(proxy), /PRIVATE/);
  assert.equal((await call('create_proxy', proxyArgs)).isError, true);
  assert.equal((await call('set_proxy_enabled', { proxyId, enabled: false })).structuredContent.disabled, true);
  assert.equal((await call('update_proxy', { proxyId })).isError, true);
  const changed = await call('update_proxy', { proxyId, policyId, tls: 'redirect_http_to_https' });
  assert.deepEqual(changed.structuredContent, { ...proxy.structuredContent, policyId, tls: 'redirect_http_to_https', disabled: true });
  assert.equal((await Proxies.getProxy({ proxyId })).sourceUrl, proxyArgs.sourceUrl);
  const moved = await call('update_proxy', { proxyId, subdomain: 'video', sourceUrl: 'https://other.test/PRIVATE' });
  assert.deepEqual(moved.structuredContent, { ...changed.structuredContent, subdomain: 'video', sourceOrigin: 'https://other.test' });
  const proxies = await call('list_proxies', {});
  assert.doesNotMatch(JSON.stringify(proxies), /PRIVATE/);
  assert.equal(proxies.structuredContent.proxies[0].hostname, 'video.example.com');
  assert.equal(proxies.structuredContent.proxies[0].sourceOrigin, 'https://other.test');
  const details = await call('get_proxy', { proxyId });
  assert.doesNotMatch(JSON.stringify(details), /PRIVATE/);
  assert.equal(details.structuredContent.sourceOrigin, 'https://other.test');
  assert.equal((await call('retry_proxy_certificate', { proxyId })).structuredContent.requested, true);
  assert.equal((await call('delete_firewall_policy', { policyId: 'public' })).isError, true);
  assert.equal((await call('delete_firewall_policy', { policyId })).structuredContent.deleted, true);
  assert.equal((await Proxies.getProxy({ proxyId })).policyId, 'public');
  assert.equal((await call('delete_app')).structuredContent.deleted, true);
  assert.equal(Apps.deleted, 'plex');
  assert.deepEqual((await call('delete_proxy', { proxyId })).structuredContent, { proxyId, deleted: true });
  assert.equal((await call('delete_proxy', { proxyId })).isError, true);
  assert.deepEqual((await call('list_proxies', {})).structuredContent.proxies, []);
  assert.equal((await call('run_backup', {})).structuredContent.lastBackupAt, 'today');
  const settings = await (await request('/api/v1/mcp', { headers: { cookie } })).json();
  assert.equal(settings.url, resource);
  const entry = settings.clients.find(c => c.id === info.client_id);
  assert.ok(entry.authorizedAt);
  assert.equal(entry.name, 'Test SDK');
  assert.ok(!JSON.stringify(settings).includes(info.client_secret));
  const path = '/api/v1/mcp/clients/' + info.client_id;
  assert.equal((await (await request(path + '/secret', { method: 'POST', headers: { cookie } })).json()).secret, info.client_secret);
  assert.equal((await request(path, { method: 'DELETE', headers: { cookie } })).status, 204);
  assert.equal((await request('/mcp', { headers: { authorization: 'Bearer ' + tokens.access_token } })).status, 401);
  assert.equal((await request(url)).status, 400);
});

test('public client requires sign-in, matching callback, PKCE and single-use client-bound grants', async t => {
  const request = await setup(t);
  const register = async () => (await request('/oauth/register', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: '<script>bad()</script>', token_endpoint_auth_method: 'none',
      redirect_uris: [redirectUri, 'http://127.0.0.1:1234/cb'] }),
  })).json();
  const first = await register();
  assert.ok(first.client_id && !first.client_secret);
  const second = await register();
  assert.notEqual(first.client_id, second.client_id);
  const clientAuth = { client_id: first.client_id };
  const verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({
    client_id: first.client_id, redirect_uri: redirectUri, resource, response_type: 'code',
    state: 'state', scope: 'read manage', code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  });
  const url = '/oauth/authorize?' + query;
  const token = params => request('/oauth/token', { method: 'POST', body: new URLSearchParams({ ...clientAuth, ...params }) });
  assert.equal((await token({ grant_type: 'client_credentials' })).status, 400);
  assert.equal((await request(url.replace('client.example', 'attacker.example'))).status, 400);
  assert.equal((await request(url.replace('S256', 'plain'))).status, 400);
  assert.equal((await request(url, { headers: { accept: 'application/json' } })).status, 401);
  const submit = (headers, body) => request(url, { method: 'POST', headers, body: new URLSearchParams(body) });
  assert.equal((await submit({ origin: issuer }, login)).status, 401);
  const expired = await submit({ origin: issuer, accept: 'text/html' }, { decision: 'allow' });
  assert.equal(expired.status, 303);
  assert.equal(expired.headers.get('location'), url);
  const { token: session } = await Auth.createSession({ id: 'owner' });
  const cookie = 'containarr_session=' + session;
  const details = await request(url.replace(encodeURIComponent(redirectUri), encodeURIComponent('http://127.0.0.1:4333/cb')),
    { headers: { cookie, accept: 'application/json' } });
  assert.equal((await details.json()).redirectUri, 'http://127.0.0.1:4333/cb');
  assert.equal((await submit({ origin: 'https://other.test', cookie }, { decision: 'allow' })).status, 403);
  assert.equal((await submit({ origin: issuer, cookie }, login)).status, 400);
  const denied = await submit({ origin: issuer, cookie }, { decision: 'deny' });
  const rejected = new URL(denied.headers.get('location'));
  assert.equal(rejected.searchParams.get('error'), 'access_denied');
  assert.equal(rejected.searchParams.get('state'), 'state');
  assert.ok(!rejected.searchParams.has('code'));
  for (const scope of [undefined, 'unknown', 'manage', 'read apps', 'create_apps']) {
    const body = scope ? { decision: 'allow', scope } : { decision: 'allow' };
    assert.equal((await submit({ origin: issuer, cookie }, body)).status, 400);
  }
  const allowed = await submit({ origin: issuer, cookie }, { decision: 'allow', scope: 'read' });
  const callback = new URL(allowed.headers.get('location'));
  assert.equal(callback.origin + callback.pathname, redirectUri);
  assert.equal(callback.searchParams.get('state'), 'state');
  const grant = { grant_type: 'authorization_code', code: callback.searchParams.get('code'), code_verifier: verifier, redirect_uri: redirectUri };
  assert.equal((await token({ ...grant, code_verifier: 'x'.repeat(43) })).status, 400);
  assert.equal((await token({ ...grant, redirect_uri: issuer })).status, 400);
  assert.equal((await token({ ...grant, client_id: second.client_id })).status, 400);
  assert.equal((await token({ ...grant, resource: issuer + '/api' })).status, 400);
  const tokens = await (await token(grant)).json();
  assert.equal(tokens.scope, 'read');
  for (const invalid of [grant.code, tokens.refresh_token]) {
    assert.equal((await request('/mcp', { headers: { authorization: 'Bearer ' + invalid } })).status, 401);
  }
  assert.equal((await token(grant)).status, 400);
  const refresh = { grant_type: 'refresh_token', refresh_token: tokens.refresh_token };
  assert.equal((await token({ ...refresh, scope: 'manage' })).status, 400);
  const rotated = await (await token(refresh)).json();
  assert.ok(rotated.access_token);
  assert.notEqual(rotated.refresh_token, tokens.refresh_token);
  assert.equal((await token(refresh)).status, 400);
  const headers = { authorization: 'Bearer ' + rotated.access_token };
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(resource), { fetch: request, requestInit: { headers } }));
  t.after(() => client.close());
  assert.ok((await client.listTools()).tools.every(tool => tool.annotations.readOnlyHint));
  assert.equal((await client.callTool({ name: 'run_backup', arguments: {} })).isError, true);
  assert.equal((await client.callTool({ name: 'create_app', arguments: {
    name: 'Web', subdomain: 'web', dockerImage: 'nginx',
  } })).isError, true);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(3600_001);
  assert.equal((await request('/mcp', { headers })).status, 401);
  await Auth.logout({ headers: { cookie } });
  assert.equal((await request('/mcp', { headers })).status, 401);
  assert.equal((await token({ ...refresh, refresh_token: rotated.refresh_token })).status, 400);
});

test('deleted public clients can discard revoked credentials and register again', async t => {
  const request = await setup(t);
  const { token } = await Auth.createSession({ id: 'owner' });
  const cookie = 'containarr_session=' + token;
  const register = async () => (await request('/oauth/register', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Codex', token_endpoint_auth_method: 'none', redirect_uris: [redirectUri] }),
  })).json();
  const { client_id } = await register();
  const verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({
    client_id, redirect_uri: redirectUri, response_type: 'code', code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  });
  const allowed = await request('/oauth/authorize?' + query, {
    method: 'POST', headers: { cookie, origin: issuer }, body: new URLSearchParams({ decision: 'allow', scope: 'read' }),
  });
  const exchange = params => request('/oauth/token', {
    method: 'POST', body: new URLSearchParams({ client_id, ...params }),
  });
  const code = new URL(allowed.headers.get('location')).searchParams.get('code');
  const { access_token, refresh_token } = await (await exchange({
    grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri,
  })).json();
  const headers = { authorization: 'Bearer ' + access_token };
  assert.equal((await request('/mcp', { headers })).status, 405);
  assert.equal((await request('/api/v1/mcp/clients/' + client_id, { method: 'DELETE', headers: { cookie } })).status, 204);
  assert.equal((await request('/mcp', { headers })).status, 401);
  const refresh = { grant_type: 'refresh_token', refresh_token };
  const revoked = await exchange(refresh);
  assert.equal(revoked.status, 400);
  assert.deepEqual(await revoked.json(), { error: 'invalid_grant' });
  assert.equal(revoked.headers.has('www-authenticate'), false);
  const invalid = await exchange({ ...refresh, client_secret: 'wrong' });
  assert.equal(invalid.status, 401);
  assert.deepEqual(await invalid.json(), { error: 'invalid_client' });
  const replacement = await register();
  assert.notEqual(replacement.client_id, client_id);
  assert.equal((await exchange({ ...refresh, client_id: replacement.client_id })).status, 400);
});

test('manual clients retain their access limit, registration and tokens across restarts', async t => {
  const request = await setup(t);
  const { token } = await Auth.createSession({ id: 'owner' });
  const cookie = 'containarr_session=' + token;
  const create = uri => request('/api/v1/mcp/clients', {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Manual', redirectUri: uri, scope: 'read' }),
  });
  assert.equal((await create('http://untrusted.test/cb')).status, 400);
  const { id } = await (await create(redirectUri)).json();
  const { secret } = await (await request('/api/v1/mcp/clients/' + id + '/secret', {
    method: 'POST', headers: { cookie },
  })).json();
  const verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({
    client_id: id, redirect_uri: redirectUri, resource, response_type: 'code',
    scope: 'read manage', code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  });
  const consent = body => request('/oauth/authorize?' + query, {
    method: 'POST', headers: { cookie, origin: issuer }, body: new URLSearchParams(body),
  });
  assert.equal((await consent({})).status, 400);
  for (const scope of ['apps', 'firewall', 'view_firewall', 'settings', 'install_updates']) {
    assert.equal((await consent({ decision: 'allow', scope })).status, 400);
  }
  const allowed = await consent({ decision: 'allow', scope: 'read' });
  const code = new URL(allowed.headers.get('location')).searchParams.get('code');
  const exchange = clientSecret => request('/oauth/token', { method: 'POST', body: new URLSearchParams({
    grant_type: 'authorization_code', client_id: id, client_secret: clientSecret, code,
    redirect_uri: redirectUri, code_verifier: verifier,
  }) });
  assert.equal((await exchange('wrong')).status, 401);
  const results = await Promise.all([exchange(secret), exchange(secret)]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 400]);
  const tokens = await results.find(r => r.ok).json();
  assert.equal(tokens.scope, 'read');

  const reopened = new SQLite.constructor();
  const Grant = await reopened.getModel('McpGrant');
  const ClientModel = await reopened.getModel('McpClient');
  assert.equal((await ClientModel.findByPk(id)).secret, secret);
  for (const value of [tokens.access_token, tokens.refresh_token]) {
    assert.ok(await Grant.findByPk(createHash('sha256').update(value).digest('hex')));
    assert.equal(await Grant.findByPk(value), null);
  }
  await (await reopened.sequelize).close();
  const restarted = await setup(t);
  const headers = { authorization: 'Bearer ' + tokens.access_token };
  assert.equal((await restarted('/mcp', { headers })).status, 405);
  await Auth.logout({ headers: { cookie } });
  assert.equal((await restarted('/mcp', { headers })).status, 401);
});

test('consent enforces per-area access levels after refresh', async t => {
  const request = await setup(t);
  const { token } = await Auth.createSession({ id: 'owner' });
  const cookie = 'containarr_session=' + token;
  const { client_id } = await (await request('/oauth/register', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ redirect_uris: [redirectUri], token_endpoint_auth_method: 'none' }),
  })).json();
  const verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({
    client_id, redirect_uri: redirectUri, resource, response_type: 'code',
    scope: allScopes.filter(scope => scope !== 'read').join(' '), code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  });
  const url = '/oauth/authorize?' + query;
  const consent = scopes => request(url, {
    method: 'POST', headers: { cookie, origin: issuer },
    body: new URLSearchParams([['decision', 'allow'], ...scopes.map(s => ['scope', s])]),
  });
  const details = await request(url, { headers: { cookie, accept: 'application/json' } });
  assert.deepEqual((await details.json()).scopes, allScopes.slice(1));
  assert.equal((await consent(['apps', 'read'])).status, 400);
  for (const [scopes, names] of [
    [['view_apps'], ['list_apps', 'get_app', 'get_app_stats', 'list_app_templates', 'get_app_template']],
    [['view_containers'], ['list_containers', 'get_container_logs', 'get_container_stats', 'preview_container_import']],
    [['containers'], ['start_container', 'stop_container', 'restart_container', 'cleanup_containers']],
    [['view_storage'], ['list_volumes', 'get_volume_size', 'list_images', 'list_networks']],
    [['storage'], ['cleanup_images', 'cleanup_networks']],
    [['view_events'], ['list_events']],
    [['view_traffic'], ['get_traffic', 'get_traffic_summary']],
    [['edit_apps'], ['update_app', 'delete_app']],
    [['delete_firewall'], ['delete_firewall_policy']],
    [['view_firewall'], ['list_firewall_policies']],
    [['view_settings'], ['get_status', 'get_domain']],
    [['view_backups'], ['get_status', 'get_backup_settings']],
    [['settings', 'install_updates', 'view_settings'], ['check_containarr_update', 'install_containarr_update', 'get_status', 'get_domain', 'check_domain']],
    [['settings', 'view_proxies', 'view_settings'], ['check_containarr_update', 'get_status', 'get_domain', 'check_domain', 'list_proxies', 'get_proxy']],
    [['firewall', 'view_firewall'], ['list_firewall_policies', 'create_firewall_policy', 'update_firewall_policy']],
    [['create_apps'], ['create_app', 'get_app_template', 'list_app_templates']],
    [['proxies', 'backups'], ['create_proxy', 'update_proxy', 'delete_proxy', 'set_proxy_enabled', 'run_backup', 'retry_proxy_certificate']],
    [['apps'], ['set_app_enabled', 'restart_app', 'set_app_auto_update', 'check_app_update', 'apply_app_update', 'recreate_app', 'retry_app_certificate']],
  ]) {
    const allowed = await consent(scopes);
    const code = new URL(allowed.headers.get('location')).searchParams.get('code');
    const tokens = await (await request('/oauth/token', { method: 'POST', body: new URLSearchParams({
      grant_type: 'authorization_code', client_id, code, redirect_uri: redirectUri, code_verifier: verifier,
    }) })).json();
    assert.equal(tokens.scope, scopes.join(' '));
    const rotated = await (await request('/oauth/token', { method: 'POST', body: new URLSearchParams({
      grant_type: 'refresh_token', client_id, refresh_token: tokens.refresh_token,
    }) })).json();
    assert.equal(rotated.scope, tokens.scope);
    const headers = { authorization: 'Bearer ' + rotated.access_token };
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(resource), { fetch: request, requestInit: { headers } }));
    t.after(() => client.close());
    assert.deepEqual((await client.listTools()).tools.map(tool => tool.name).sort(), names.sort());
    if (!scopes.includes('view_apps')) assert.equal((await client.callTool({ name: 'list_apps', arguments: {} })).isError, true);
    if (!scopes.includes('proxies')) {
      const denied = await client.callTool({ name: 'create_proxy', arguments: {
        subdomain: 'blocked', sourceUrl: 'http://example.test',
      } });
      assert.equal(denied.isError, true);
      assert.deepEqual(await Proxies.getProxies(), {});
    }
    if (!scopes.includes('install_updates')) {
      const denied = await client.callTool({ name: 'install_containarr_update', arguments: {} });
      assert.equal(denied.isError, true);
      assert.doesNotMatch(denied.content[0].text, /already installing/);
    }
    if (!scopes.includes('firewall')) {
      assert.equal((await client.callTool({ name: 'create_firewall_policy', arguments: { name: 'Blocked', allowedIps: [] } })).isError, true);
    }
    if (names.includes('get_status')) {
      const status = (await client.callTool({ name: 'get_status', arguments: {} })).structuredContent;
      assert.equal('backup' in status, scopes.includes('view_backups'));
      assert.equal('currentVersion' in status, scopes.includes('view_settings'));
    }
    const settings = await (await request('/api/v1/mcp', { headers: { cookie } })).json();
    assert.equal(settings.clients.find(c => c.id === client_id).authorizedScope, tokens.scope);
  }
});
