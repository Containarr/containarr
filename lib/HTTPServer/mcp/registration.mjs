import { CustomOAuthError, InvalidClientMetadataError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { clientRegistrationHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/register.js';
import { ipKeyGenerator } from 'express-rate-limit';
import SQLite from '../../../services/SQLite.mjs';

// Keep existing grants limited to the tools they originally covered.
const views = ['view_apps', 'view_proxies', 'view_backups', 'view_settings'];
const legacy = ['read', 'apps', 'proxies', 'backups'];
export const scopes = [...legacy, 'create_apps', 'firewall', 'settings', 'install_updates', ...views, 'view_firewall',
  'view_containers', 'containers', 'view_storage', 'storage', 'view_events', 'view_traffic', 'edit_apps', 'delete_firewall'];

export function expandScopes(scope) {
  const values = new Set(scope.split(' ').flatMap(s => s === 'manage' ? legacy : s));
  if (values.has('read')) for (const view of views) values.add(view);
  if (values.has('firewall')) values.add('view_firewall');
  if (values.has('install_updates')) values.add('settings');
  if (values.has('settings')) values.add('view_settings');
  return [...values];
}

export function validCallback(uri) {
  if (typeof uri !== 'string' || uri.length > 2048 || /[\s#\\]/.test(uri) || !URL.canParse(uri)) return false;
  const url = new URL(uri);
  return !url.username && !url.password && (url.protocol === 'https:'
    || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)));
}

export default clientRegistrationHandler({
  clientSecretExpirySeconds: 0,
  rateLimit: {
    // The local Traefik proxy appends the connecting peer to X-Forwarded-For.
    keyGenerator: req => ipKeyGenerator(req.ips.at(-1) || req.socket.remoteAddress),
  },
  clientsStore: {
    async registerClient(info) {
      const redirects = info.redirect_uris;
      if (!redirects.length || redirects.length > 10 || !redirects.every(validCallback)) {
        throw new CustomOAuthError('invalid_redirect_uri', 'Provide up to ten HTTPS or loopback callback URLs.');
      }
      const method = info.token_endpoint_auth_method ?? 'client_secret_basic';
      const scope = info.scope ?? scopes.join(' ');
      const name = info.client_name?.trim() || 'Unnamed client';
      if (name.length > 128 || !['none', 'client_secret_basic', 'client_secret_post'].includes(method)
        || (info.grant_types && (!info.grant_types.includes('authorization_code')
          || info.grant_types.some(type => !['authorization_code', 'refresh_token'].includes(type))))
        || (info.response_types && (info.response_types.length !== 1 || info.response_types[0] !== 'code'))
        || !scope.split(' ').every(s => s === 'manage' || scopes.includes(s))) {
        throw new InvalidClientMetadataError('Unsupported client metadata.');
      }

      // Bound the number of registrations that have never completed sign-in.
      const Client = await SQLite.getModel('McpClient');
      const sequelize = await SQLite.sequelize;
      await sequelize.transaction(async transaction => {
        const pending = { dynamic: true, authorizedAt: null };
        if (await Client.count({ where: pending, transaction }) >= 100) {
          const oldest = await Client.findOne({ where: pending, order: [['createdAt', 'ASC']], transaction });
          await oldest.destroy({ transaction });
        }
        await Client.create({
          id: info.client_id, name, secret: info.client_secret ?? null, authMethod: method,
          redirectUris: redirects, scope, dynamic: true,
        }, { transaction });
      });
      return {
        client_id: info.client_id, client_id_issued_at: info.client_id_issued_at,
        client_secret: info.client_secret, client_secret_expires_at: info.client_secret_expires_at,
        client_name: name, token_endpoint_auth_method: method, redirect_uris: redirects,
        grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], scope,
      };
    },
  },
});
