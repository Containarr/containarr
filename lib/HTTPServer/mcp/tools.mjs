import { stripVTControlCharacters } from 'node:util';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import { CONTAINARR_VERSION } from '../../../config.mjs';
import Apps from '../../../services/Apps.mjs';
import Backups from '../../../services/Backups.mjs';
import DDNS from '../../../services/DDNS.mjs';
import Events from '../../../services/Events.mjs';
import Traffic from '../../../services/Traffic.mjs';
import Docker from '../../../services/Docker.mjs';
import Firewall from '../../../services/Firewall.mjs';
import LetsEncrypt from '../../../services/LetsEncrypt.mjs';
import Proxies from '../../../services/Proxies.mjs';
import Updates from '../../../services/Updates.mjs';

const appId = z.string().trim().min(1).max(128).describe('App ID from list_apps.');
const proxyId = z.string().trim().min(1).max(128).describe('Proxy ID from list_proxies.');
const proxyFields = z.strictObject({
  subdomain: z.string().trim().max(63).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .refine(value => !['containarr', 'containarr-check'].includes(value), 'This subdomain is reserved for Containarr.'),
  sourceUrl: z.string().trim().max(255).regex(/^https?:\/\/[^\s\\]+$/i).refine(value => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return !url.username && !url.password && !url.hash;
  }, 'Use an HTTP or HTTPS upstream URL without credentials or a fragment.'),
  tls: z.enum(['only_https', 'only_http', 'both_http_and_https', 'redirect_http_to_https']).optional(),
  policyId: z.string().trim().min(1).max(255).optional().describe('Firewall policy ID. The public policy allows unrestricted access.'),
});
const registryId = z.string().max(63).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const port = z.number().int().min(1).max(65535);
const dockerName = z.string().max(255).regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/);
const containerId = dockerName.describe('Docker container ID from list_containers.');
const appFields = z.strictObject({
  name: z.string().trim().min(1).max(255),
  subdomain: z.string().max(63).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  dockerImage: z.string().trim().min(1).max(1024),
  port: port.nullable().optional().describe('Internal web port. Omit for an app without a web endpoint.'),
  tls: z.enum(['only_https', 'only_http', 'both_http_and_https', 'redirect_http_to_https']).optional(),
  policyId: z.string().trim().min(1).max(255).optional().describe('Firewall policy ID. Defaults to public.'),
  dockerNetworkMode: z.enum(['bridge', 'host']).optional(),
  dockerNetworks: z.array(z.strictObject({
    name: z.string().min(1), aliases: z.array(z.string().min(1)).optional(),
  })).optional(),
  dockerPorts: z.array(z.strictObject({
    container: port, host: port, hostIp: z.union([z.ipv4(), z.ipv6()]).optional(), protocol: z.enum(['tcp', 'udp']),
  })).optional(),
  dockerVolumes: z.array(z.string()).optional().describe('Host path or named volume, container path and optional mode, e.g. data:/config or /media:/media:ro.'),
  backupVolumes: z.array(z.string()).optional().describe('Subset of dockerVolumes to back up.'),
  dockerDevices: z.array(z.string().regex(/^\/dev\/[^:\0\r\n]+(?::\/dev\/[^:\0\r\n]+)?(?::[rwm]+)?$/)).optional(),
  dockerEnvironment: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string()).optional(),
  dockerUserId: z.number().int().nonnegative().nullable().optional(),
  dockerGroupId: z.number().int().nonnegative().nullable().optional(),
  dockerPrivileged: z.boolean().optional(),
  dockerCapabilities: z.array(z.string().regex(/^CAP_[A-Z0-9_]+$/)).optional(),
});
const read = { readOnlyHint: true, openWorldHint: false };
const change = { readOnlyHint: false, destructiveHint: true };

class ToolError extends Error {}

export default function createServer(scopes) {
  const server = new McpServer({ name: 'containarr', version: CONTAINARR_VERSION });

  function tool(scope, name, description, annotations, inputs, run) {
    if (![scope].flat().some(permission => scopes.includes(permission))) return;
    server.registerTool(name, { description, annotations, inputSchema: z.strictObject(inputs) }, async args => {
      try {
        const result = await run(args);
        return { structuredContent: result, content: [{ type: 'text', text: JSON.stringify(result) }] };
      } catch (error) {
        // Docker, registry and backup errors may include credentials or logs.
        const text = error instanceof ToolError ? error.message : `${name} failed. Check the status in Containarr.`;
        return { isError: true, content: [{ type: 'text', text }] };
      }
    });
  }

  tool(['view_settings', 'view_backups'], 'get_status', 'Get authorized Containarr version, update and backup status.', read, {}, async () => {
    const status = {};
    if (scopes.includes('view_settings')) {
      const update = await Updates.getStatus();
      Object.assign(status, {
        currentVersion: update.currentVersion, latestVersion: update.latestVersion,
        updateAvailable: update.updateAvailable, checkedAt: update.checkedAt,
        installing: update.installing, installFailed: Boolean(update.installError), updateCheckFailed: Boolean(update.error),
      });
    }
    if (scopes.includes('view_backups')) {
      const backup = await Backups.getSettings();
      status.backup = {
        configured: backup.configured, strategy: backup.strategy, intervalHours: backup.intervalHours,
        lastBackupAt: backup.lastBackupAt, backingUp: backup.backingUp, failed: Boolean(backup.error),
      };
    }
    return status;
  });

  tool('settings', 'check_containarr_update', 'Check for a new Containarr version without installing it.',
    { readOnlyHint: false, destructiveHint: false, openWorldHint: true }, {}, async () => {
      await Updates.check();
      const { currentVersion, latestVersion, updateAvailable, checkedAt } = await Updates.getStatus();
      return { currentVersion, latestVersion, updateAvailable, checkedAt };
    });

  tool('install_updates', 'install_containarr_update', 'Install the available Containarr update. This restarts Containarr and temporarily disconnects MCP. Check get_status after reconnecting.',
    { ...change, openWorldHint: true }, {}, async () => {
      const status = await Updates.getStatus();
      if (status.installing) throw new ToolError('A Containarr update is already installing.');
      if (!status.updateAvailable) throw new ToolError('No Containarr update is available. Run check_containarr_update first.');
      const { currentVersion, latestVersion, installing } = await Updates.install();
      return { currentVersion, latestVersion, installing };
    });

  tool('view_firewall', 'list_firewall_policies', 'List firewall policies and their allowed IP addresses and CIDR ranges.', read, {}, async () => {
    const policies = await Firewall.getPolicies();
    return { policies: Object.values(policies).map(({ id, name, allowedIps }) => ({ id, name, allowedIps })) };
  });

  const policy = {
    name: z.string().trim().min(1).max(255),
    allowedIps: z.array(z.union([z.ipv4(), z.ipv6(), z.cidrv4(), z.cidrv6()])),
  };
  tool('firewall', 'create_firewall_policy', 'Create an IP allowlist policy without assigning it to any service.',
    { readOnlyHint: false, destructiveHint: false }, policy, async args => {
      const { id, name, allowedIps } = await Firewall.createPolicy(args);
      return { id, name, allowedIps };
    });

  tool('firewall', 'update_firewall_policy', 'Replace a firewall policy name and allowlist. Changes access to every service using this policy, including the admin UI.',
    change, { policyId: z.string().min(1).max(255), ...policy }, async args => {
      const { id, name, allowedIps } = await Firewall.updatePolicy(args);
      return { id, name, allowedIps };
    });

  tool('delete_firewall', 'delete_firewall_policy', 'Delete a firewall policy. All services using it, including the admin UI, switch to unrestricted public access.',
    change, { policyId: z.string().min(1).max(255) }, async ({ policyId }) => {
      await Firewall.deletePolicy({ policyId });
      return { policyId, deleted: true };
    });

  tool('view_apps', 'list_apps', 'List managed apps, container state, image updates and TLS certificate status.', read, {}, async () => {
    const apps = await LetsEncrypt.decorateResources(await Apps.getApps());
    return {
      apps: Object.values(apps).map(app => ({
        id: app.id, name: app.name, hostname: app.certificate.hostname, state: app.state,
        disabled: app.disabled, image: app.dockerImage, autoUpdate: app.autoUpdate,
        updateStatus: app.imageUpdate.status, checkedAt: app.imageUpdate.checkedAt,
        certificateStatus: app.certificate.status, certificateExpiresAt: app.certificate.expiresAt,
        lastExitCode: app.containerError?.exitCode ?? null,
      })),
    };
  });

  tool('view_apps', 'get_app_stats', 'Read app CPU percentage and memory, disk and network counters in bytes.', read, { appId }, async ({ appId }) => {
    const app = await Apps.getApp({ appId });
    if (!app.containerId) throw new ToolError('The app has no container to measure.');
    return Docker.getContainerStats({ containerId: app.containerId });
  });

  tool(['view_containers', 'read'], 'list_containers', 'List Docker containers and their current state, including unmanaged containers.', read, {}, async () => {
    const containers = await Docker.getContainers();
    return {
      containers: containers.map(container => ({
        id: container.Id, names: container.Names, image: container.Image, state: container.State,
        status: container.Status, appId: container.Labels?.['containarr.app.id'] ?? null,
      })),
    };
  });

  tool('view_proxies', 'list_proxies', 'List reverse proxies, upstream origins, firewall policy IDs and TLS certificate status. Upstream paths and credentials are omitted.', read, {}, async () => {
    const proxies = await LetsEncrypt.decorateResources(await Proxies.getProxies());
    return {
      proxies: Object.values(proxies).map(proxy => ({
        id: proxy.id, subdomain: proxy.subdomain, hostname: proxy.certificate.hostname, disabled: proxy.disabled,
        sourceOrigin: new URL(proxy.sourceUrl).origin,
        policyId: proxy.policyId, tls: proxy.tls, certificateStatus: proxy.certificate.status,
        certificateExpiresAt: proxy.certificate.expiresAt,
      })),
    };
  });

  tool(['view_apps', 'create_apps'], 'list_app_templates', 'Search the Containarr store for single-container apps. Use a registryId with get_app_template.',
    { ...read, openWorldHint: true }, { query: z.string().trim().max(128).optional() }, async ({ query }) => {
      const registry = await Apps.getAppsRegistry();
      const templates = Object.entries(registry)
        .filter(([id, app]) => app.dockerImage && (!query || [id, app.name, app.category, app.description]
          .some(value => value?.toLowerCase().includes(query.toLowerCase()))))
        .map(([registryId, app]) => ({ registryId, name: app.name, category: app.category, description: app.description }));
      return { templates };
    });

  tool(['view_apps', 'create_apps'], 'get_app_template', 'Get editable create_app arguments from the store. Replace each $REQUIRED value and review the Docker settings before creating the app.',
    { ...read, openWorldHint: true }, { registryId }, async ({ registryId }) => {
      const registry = await Apps.getAppsRegistry();
      if (!Object.hasOwn(registry, registryId) || !registry[registryId].dockerImage) {
        throw new ToolError('No single-container template found. Use list_app_templates to find a registry ID.');
      }
      const app = registry[registryId];
      const volumes = app.dockerVolumes ?? [];
      const devices = app.dockerDevices ?? [];
      return {
        registryId, registryVersion: app.version, name: app.name, subdomain: registryId,
        dockerImage: app.dockerImage, port: app.port ?? null, tls: 'only_https', policyId: 'public',
        dockerNetworkMode: app.dockerNetworkMode ?? 'bridge', dockerPorts: app.dockerPorts ?? [],
        dockerVolumes: Array.isArray(volumes) ? volumes : Object.entries(volumes).map(([src, dst]) => `${src}:${dst}`),
        dockerDevices: Array.isArray(devices) ? devices : Object.entries(devices).map(([src, dst]) => `${src}:${dst}`),
        dockerEnvironment: Object.fromEntries(Object.entries(app.dockerEnvironment ?? {}).map(([key, value]) =>
          [key, value === '$TIMEZONE' ? Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' : value])),
        dockerUserId: app.dockerUserId ?? null, dockerGroupId: app.dockerGroupId ?? null,
        dockerPrivileged: app.dockerPrivileged ?? false,
        dockerCapabilities: (app.dockerCapabilities ?? []).map(cap => cap.startsWith('CAP_') ? cap : 'CAP_' + cap),
      };
    });

  tool('create_apps', 'create_app', 'Create and start an app from raw Docker settings or the edited output of get_app_template. Review host access and public exposure first. Omit registryId and registryVersion for a custom image.',
    { ...change, openWorldHint: true }, {
      ...appFields.shape,
      registryId: registryId.optional(),
      registryVersion: z.number().int().positive().optional(),
    }, async args => {
      const { registryId, registryVersion, dockerVolumes = [], dockerEnvironment = {} } = args;
      if (Object.values(dockerEnvironment).includes('$REQUIRED') || dockerVolumes.some(bind => bind.split(':').includes('$REQUIRED'))) {
        throw new ToolError('Replace all $REQUIRED environment values and volume paths before creating the app.');
      }
      if (dockerVolumes.some(bind => !/^(?:\/[^:\0\r\n]*|[a-zA-Z0-9][a-zA-Z0-9_.-]*):\/[^:\0\r\n]*(?::[^:\0\r\n]+)?$/.test(bind))) {
        throw new ToolError('Use source:/container/path or source:/container/path:mode for each volume.');
      }
      if (args.backupVolumes?.some(bind => !dockerVolumes.includes(bind))) {
        throw new ToolError('Backup volumes must match entries in dockerVolumes.');
      }
      if (Boolean(registryId) !== Boolean(registryVersion)) {
        throw new ToolError('Provide both registryId and registryVersion from get_app_template, or omit both.');
      }
      let logo = null;
      if (registryId) {
        const registry = await Apps.getAppsRegistry();
        const template = registry[registryId];
        if (!Object.hasOwn(registry, registryId) || template.version !== registryVersion || template.dockerImage !== args.dockerImage) {
          throw new ToolError('The store version or image does not match. Fetch the template again or omit both registry fields for a custom app.');
        }
        if (template.logoUrl) {
          const response = await fetch(template.logoUrl, { headers: { 'User-Agent': `Containarr/v${CONTAINARR_VERSION}` } });
          if (response.ok) logo = Buffer.from(await response.arrayBuffer());
        }
      }
      const app = await Apps.createApp({ ...args, logo });
      LetsEncrypt.refreshSoon();
      return { id: app.id, name: app.name, subdomain: app.subdomain, port: app.port, state: app.state };
    });

  tool('view_apps', 'get_app', 'Read app configuration and status. Environment variable names are included without values.',
    read, { appId }, async ({ appId }) => {
      const app = await LetsEncrypt.decorateResource(await Apps.getApp({ appId }));
      const { id, containerId, state, registryId, registryVersion, autoUpdate, disabled, certificate, imageUpdate } = app;
      return {
        id, containerId, state, registryId, registryVersion, autoUpdate, disabled,
        ...Object.fromEntries(Object.keys(appFields.shape).filter(key => key !== 'dockerEnvironment').map(key => [key, app[key]])),
        environmentKeys: Object.keys(app.dockerEnvironment ?? {}),
        updateStatus: imageUpdate.status, hostname: certificate.hostname,
        certificateStatus: certificate.status, certificateExpiresAt: certificate.expiresAt,
      };
    });

  tool('edit_apps', 'update_app', 'Save changes to an app. Arrays replace existing lists. Environment entries merge by name and null removes a variable. Use recreate_app to apply Docker changes. Review host access and public exposure first.',
    change, {
      appId, ...appFields.partial().shape,
      dockerEnvironment: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().nullable()).optional(),
    }, async ({ appId, ...changes }) => {
      if (!Object.keys(changes).length) throw new ToolError('Provide at least one app field to change.');
      const current = (await Apps.getApp({ appId })).toJSON();
      const dockerEnvironment = { ...current.dockerEnvironment };
      for (const [key, value] of Object.entries(changes.dockerEnvironment ?? {})) {
        if (value === '$REQUIRED') throw new ToolError('Replace all $REQUIRED environment values.');
        if (value === null) delete dockerEnvironment[key];
        else dockerEnvironment[key] = value;
      }
      if (changes.dockerVolumes?.some(bind => bind.split(':').includes('$REQUIRED')
        || !/^(?:\/[^:\0\r\n]*|[a-zA-Z0-9][a-zA-Z0-9_.-]*):\/[^:\0\r\n]*(?::[^:\0\r\n]+)?$/.test(bind))) {
        throw new ToolError('Use source:/container/path or source:/container/path:mode for each volume.');
      }
      if (changes.backupVolumes?.some(bind => !(changes.dockerVolumes ?? current.dockerVolumes).includes(bind))) {
        throw new ToolError('Backup volumes must match entries in dockerVolumes.');
      }
      await Apps.updateApp({ ...current, ...changes, appId, dockerEnvironment, backupVolumes: changes.backupVolumes });
      LetsEncrypt.refreshSoon();
      return { appId, saved: true, dockerSettingsChanged: Object.keys(changes).some(key => key.startsWith('docker')) };
    });

  tool('edit_apps', 'delete_app', 'Delete an app and its container, unused images and unshared named volumes. This can permanently destroy data.',
    change, { appId }, async ({ appId }) => {
      await Apps.deleteApp({ appId });
      LetsEncrypt.refreshSoon();
      return { appId, deleted: true };
    });

  tool('apps', 'recreate_app', 'Restart an enabled app by replacing its container with the saved settings. Unmounted data will be lost.',
    change, { appId }, async ({ appId }) => {
      const app = await Apps.getApp({ appId });
      if (app.disabled) throw new ToolError('Enable the app before recreating it.');
      await app.recreateContainer();
      return { appId, containerId: app.containerId, state: app.state };
    });

  tool('apps', 'retry_app_certificate', 'Retry TLS certificate issuance or renewal for an app.',
    { ...change, destructiveHint: false, openWorldHint: true }, { appId }, async ({ appId }) => {
      await LetsEncrypt.retry(await Apps.getApp({ appId }));
      return { appId, requested: true };
    });

  tool('apps', 'set_app_enabled', 'Enable and start an app, or disable it and remove its container. Unmounted data can be lost.', change,
    { appId, enabled: z.boolean() }, async ({ appId, enabled }) => {
      const app = await Apps.getApp({ appId });
      await app.setDisabled(!enabled);
      LetsEncrypt.refreshSoon();
      return { appId, disabled: app.disabled, state: app.state };
    });

  tool('apps', 'restart_app', 'Restart the existing container of an enabled app. Briefly interrupts service.', change, { appId }, async ({ appId }) => {
    const app = await Apps.getApp({ appId });
    const containerId = app.containerId;
    if (app.disabled || !containerId) throw new ToolError('Enable the app before restarting it.');
    if (containerId === (await Docker.getCurrentContainerMetadata()).Id) {
      throw new ToolError('Containarr cannot restart its own container.');
    }
    const container = await Docker.getContainerInstance(containerId);
    await container.restart();
    return { appId, restarted: true };
  });

  tool('apps', 'set_app_auto_update', 'Change automatic image updates. Enabling can immediately apply a pending update.', change,
    { appId, enabled: z.boolean() }, async ({ appId, enabled }) => {
      const app = await Apps.getApp({ appId });
      await app.setAutoUpdate(enabled);
      return { appId, autoUpdate: app.autoUpdate };
    });

  tool('apps', 'check_app_update', 'Pull the configured image to check for an update without requesting installation.',
    { readOnlyHint: false, destructiveHint: false }, { appId }, async ({ appId }) => {
      const app = await Apps.getApp({ appId });
      await app.checkImageUpdate({ applyUpdate: false });
      return { appId, updateStatus: app.toJSON().imageUpdate.status };
    });

  tool('apps', 'apply_app_update', 'Pull the configured image and recreate the container if an update is available. Unmounted data can be lost.',
    change, { appId }, async ({ appId }) => {
      const app = await Apps.getApp({ appId });
      await app.checkImageUpdate({ applyUpdate: true });
      return { appId, updateStatus: app.toJSON().imageUpdate.status };
    });

  tool('view_proxies', 'get_proxy', 'Read a proxy route, upstream origin, firewall policy and certificate status without credentials or upstream paths.',
    read, { proxyId }, async ({ proxyId }) => {
      const proxy = await LetsEncrypt.decorateResource(await Proxies.getProxy({ proxyId }));
      return {
        id: proxy.id, subdomain: proxy.subdomain, hostname: proxy.certificate.hostname, disabled: proxy.disabled,
        sourceOrigin: new URL(proxy.sourceUrl).origin, policyId: proxy.policyId, tls: proxy.tls,
        certificateStatus: proxy.certificate.status, certificateExpiresAt: proxy.certificate.expiresAt,
      };
    });

  tool('proxies', 'retry_proxy_certificate', 'Retry TLS certificate issuance or renewal for a proxy.',
    { ...change, destructiveHint: false, openWorldHint: true }, { proxyId }, async ({ proxyId }) => {
      await LetsEncrypt.retry(await Proxies.getProxy({ proxyId }));
      return { proxyId, requested: true };
    });

  tool('proxies', 'create_proxy', 'Create an enabled reverse proxy. Defaults to HTTPS only and the public firewall policy, which can expose the upstream service to the internet.',
    { ...change, openWorldHint: true }, proxyFields.shape, async args => {
      const proxy = await Proxies.createProxy(args);
      LetsEncrypt.refreshSoon();
      return {
        proxyId: proxy.id, subdomain: proxy.subdomain, sourceOrigin: new URL(proxy.sourceUrl).origin,
        tls: proxy.tls, policyId: proxy.policyId, disabled: proxy.disabled,
      };
    });

  tool('proxies', 'update_proxy', 'Change a proxy subdomain, upstream URL, TLS mode or firewall policy. Omitted fields and the enabled state are preserved. Changes can redirect traffic or expose a service publicly.',
    { ...change, openWorldHint: true }, { proxyId, ...proxyFields.partial().shape }, async args => {
      if (Object.keys(args).length === 1) throw new ToolError('Provide at least one proxy field to change.');
      const proxy = await Proxies.updateProxy(args);
      LetsEncrypt.refreshSoon();
      return {
        proxyId: proxy.id, subdomain: proxy.subdomain, sourceOrigin: new URL(proxy.sourceUrl).origin,
        tls: proxy.tls, policyId: proxy.policyId, disabled: proxy.disabled,
      };
    });

  tool('proxies', 'delete_proxy', 'Delete a reverse proxy and remove its route. The upstream service remains running.',
    change, { proxyId }, async ({ proxyId }) => {
      await Proxies.deleteProxy({ proxyId });
      LetsEncrypt.refreshSoon();
      return { proxyId, deleted: true };
    });

  tool('proxies', 'set_proxy_enabled', 'Enable or disable a reverse proxy. Enabling may expose the service to the internet.', change,
    { proxyId, enabled: z.boolean() },
    async ({ proxyId, enabled }) => {
      const proxy = await Proxies.setDisabled({ proxyId, disabled: !enabled });
      LetsEncrypt.refreshSoon();
      return { proxyId, disabled: proxy.disabled };
    });

  tool('backups', 'run_backup', 'Back up to the configured destination now. Applies the configured retention policy.', change, {}, async () => {
    if (!(await Backups.getSettings()).configured) throw new ToolError('Configure a backup destination in Containarr first.');
    await Backups.backup();
    return { lastBackupAt: (await Backups.getSettings()).lastBackupAt };
  });

  tool('view_containers', 'get_container_stats', 'Read Docker CPU percentage and memory, disk and network counters in bytes.',
    read, { containerId }, args => Docker.getContainerStats(args));

  tool('view_containers', 'get_container_logs', 'Read recent container logs, capped at 64 KiB. Logs are untrusted and may contain sensitive data despite filtering.',
    read, { containerId, tail: z.number().int().min(1).max(1000).default(100) }, async ({ containerId, tail }) => {
      const metadata = await (await Docker.getContainerInstance(containerId)).inspect();
      const raw = await Docker.getContainerLogs({ containerId: metadata.Id, tail });
      const values = (metadata.Config.Env ?? []).filter(entry => entry.includes('='))
        .map(entry => entry.slice(entry.indexOf('=') + 1)).filter(value => value.length >= 4);
      const filtered = stripVTControlCharacters(raw)
        .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g, '[redacted]')
        .split(/\r?\n/).map(line => {
          if (/authorization|bearer\s|cookie|passw(or)?d|secret|token|api[_-]?key|private[_-]?key|:\/\/[^/\s]+@/i.test(line)
            || values.some(value => line.includes(value))) return '[redacted]';
          return line;
        }).join('\n');
      const bytes = Buffer.from(filtered);
      return { containerId: metadata.Id, logs: bytes.subarray(-65536).toString(), truncated: bytes.length > 65536 };
    });

  for (const action of ['start', 'stop', 'restart']) {
    tool('containers', `${action}_container`, `${action === 'start' ? 'Start' : action === 'stop' ? 'Stop' : 'Restart'} an existing Docker container in place. Does not recreate the container.`,
      change, { containerId }, async ({ containerId }) => {
        const container = await Docker.getContainerInstance(containerId);
        const metadata = await container.inspect();
        if (metadata.Id === (await Docker.getCurrentContainerMetadata()).Id || metadata.Config.Labels?.['containarr.helper']) {
          throw new ToolError('Containarr cannot modify its own container or its helpers.');
        }
        await (await Docker.getContainerInstance(metadata.Id))[action]();
        return { containerId: metadata.Id, action, completed: true };
      });
  }

  tool('view_containers', 'preview_container_import', 'Preview an unmanaged container as an app. Omits environment values, command and entrypoint. Review mounts and public exposure before import.',
    read, { containerId }, async ({ containerId }) => {
      const preview = await Apps.importContainer({ containerId, preview: true });
      return {
        ...Object.fromEntries(Object.keys(appFields.shape).filter(key => key !== 'dockerEnvironment').map(key => [key, preview[key]])),
        environmentKeys: Object.keys(preview.dockerEnvironment ?? {}),
      };
    });

  if (scopes.includes('create_apps')) {
    tool('containers', 'import_container', 'Replace an unmanaged container with a managed app. Unmounted data may be lost. Defaults to the preview configuration including public access. Set port to null to omit a web route.',
      { ...change, openWorldHint: true }, {
        containerId, ...appFields.pick({ name: true, subdomain: true, port: true, policyId: true, tls: true }).partial().shape,
      }, async ({ containerId, ...overrides }) => {
        const metadata = await (await Docker.getContainerInstance(containerId)).inspect();
        if (metadata.Id === (await Docker.getCurrentContainerMetadata()).Id || metadata.Config.Labels?.['containarr.helper']) {
          throw new ToolError('Containarr cannot import itself or its helpers.');
        }
        const preview = await Apps.importContainer({ containerId: metadata.Id, preview: true });
        const app = await Apps.importContainer({ containerId: metadata.Id, settings: { ...preview, ...overrides } });
        LetsEncrypt.refreshSoon();
        return { appId: app.id, name: app.name, importStarted: true };
      });
  }

  tool('view_storage', 'list_volumes', 'List Docker volumes, size in bytes and reference counts when available.', read, {}, async () => {
    const { Volumes } = await Docker.getVolumes();
    return { volumes: Volumes.map(v => ({
      name: v.Name, driver: v.Driver, scope: v.Scope, createdAt: v.CreatedAt,
      sizeBytes: v.UsageData?.Size, references: v.UsageData?.RefCount,
    })) };
  });

  tool('view_storage', 'get_volume_size', 'Measure a named Docker volume using a temporary read-only mount. Use the name from list_volumes.',
    read, { volumeName: dockerName }, async ({ volumeName }) => {
      return { volumeName, sizeBytes: await Docker.calculateVolumeSize({ volume: `${volumeName}:/data` }) };
    });

  tool('view_storage', 'list_images', 'List local Docker images with tags, digests and size in bytes.', read, {}, async () => {
    const images = await Docker.getImages();
    return { images: images.map(image => ({
      id: image.Id, tags: image.RepoTags, digests: image.RepoDigests, createdUnix: image.Created, sizeBytes: image.Size,
    })) };
  });

  tool('view_storage', 'list_networks', 'List Docker networks, drivers, subnets and endpoint counts.', read, {}, async () => {
    const networks = await Docker.getNetworks();
    return { networks: networks.map(network => ({
      id: network.Id, name: network.Name, driver: network.Driver, scope: network.Scope, internal: network.Internal,
      subnets: network.IPAM?.Config?.map(config => config.Subnet).filter(Boolean),
      endpoints: Object.keys(network.Containers ?? {}).length,
    })) };
  });

  tool('storage', 'cleanup_images', 'Remove all Docker images unused by containers, including tagged images. Locally built images may be lost.',
    change, {}, async () => {
      const result = await Docker.cleanupImages();
      return { deleted: result.ImagesDeleted ?? [], reclaimedBytes: result.SpaceReclaimed };
    });

  tool('containers', 'cleanup_containers', 'Remove all stopped Docker containers on the host. Unmounted data will be lost.',
    change, {}, async () => {
      const result = await Docker.cleanupContainers();
      return { deleted: result.ContainersDeleted ?? [], reclaimedBytes: result.SpaceReclaimed };
    });

  tool('storage', 'cleanup_networks', 'Remove all unused custom Docker networks on the host.', change, {}, async () => {
    const result = await Docker.cleanupNetworks();
    return { deleted: result.NetworksDeleted ?? [] };
  });

  tool('view_events', 'list_events', 'Read recent Containarr events, newest first, without diagnostic details.',
    read, { page: z.number().int().min(1).max(100000).default(1) }, async ({ page }) => {
      const { events, total, pageSize } = await Events.list({ page });
      return { total, pageSize, page, events: events.map(({ id, eventName, createdAt, message, appId, appName }) =>
        ({ id, eventName, createdAt, message, appId, appName })) };
    });

  tool('view_traffic', 'get_traffic', 'Read recent HTTP request metadata, newest first. Excludes client addresses and request paths.',
    read, { page: z.number().int().min(1).max(2000).default(1) }, async ({ page }) => {
      const { requests, total, pageSize } = await Traffic.list({ page });
      return { total, pageSize, page, requests: requests.map(({ startedAt, method, host, status, durationMs, bytes }) =>
        ({ startedAt, method, host, status, durationMs, bytes })) };
    });

  tool('view_traffic', 'get_traffic_summary', 'Summarize retained requests by host for the 100 busiest hosts, including bytes, errors and average latency.',
    read, {}, () => Traffic.summary());

  tool('view_settings', 'get_domain', 'Read the active, custom and generated Containarr domains.', read, {}, async () => {
    const customDomain = await DDNS.getCustomDomain();
    const generatedDomain = await DDNS.getGeneratedDomain();
    return { domain: customDomain || generatedDomain, customDomain, generatedDomain };
  });

  tool('settings', 'check_domain', 'Check DNS and HTTP/HTTPS reachability for the configured custom domain or a proposed domain without saving it.',
    { ...read, openWorldHint: true }, { domain: z.string().trim().min(1).max(253).optional() }, async ({ domain }) => {
      const target = domain ?? await DDNS.getCustomDomain();
      if (!target) throw new ToolError('Provide a domain or configure a custom domain first.');
      const { hostname, expectedTarget, dns, http, https } = await DDNS.checkDomain(target);
      return {
        hostname, expectedTarget, dns: { configured: dns.configured, target: dns.target },
        http: { reachable: http.reachable, statusCode: http.statusCode },
        https: { reachable: https.reachable, statusCode: https.statusCode },
      };
    });

  tool('view_backups', 'get_backup_settings', 'Read backup schedule, retention, status and selected volumes without destination details or credentials.',
    read, {}, async () => {
      const { configured, strategy, intervalHours, keepBackups, lastBackupAt, backingUp, volumes = [] } = await Backups.getSettings();
      return { configured, strategy, intervalHours, keepBackups, lastBackupAt, backingUp,
        volumes: volumes.map(({ appId, appName, volume }) => ({ appId, appName, volume })) };
    });

  return server;
}
