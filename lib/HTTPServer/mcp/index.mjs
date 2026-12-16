import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Op } from '@sequelize/core';
import express from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { redirectUriMatches } from '@modelcontextprotocol/sdk/server/auth/handlers/authorize.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

import Auth from '../../../services/Auth.mjs';
import DDNS from '../../../services/DDNS.mjs';
import SQLite from '../../../services/SQLite.mjs';
import registration, { expandScopes, scopes, validCallback } from './registration.mjs';
import createServer from './tools.mjs';

const resourceMetadata = '/.well-known/oauth-protected-resource/mcp';
const issuerMetadata = '/.well-known/oauth-authorization-server';
const form = express.urlencoded({ extended: false, limit: '8kb', parameterLimit: 48 });

export default function mcpRouter() {
  const router = express.Router();

  // Keep only hashes of OAuth codes and tokens in the database.
  async function issue(kind, seconds, data) {
    const Grant = await SQLite.getModel('McpGrant');
    const value = randomBytes(32).toString('base64url');
    if (kind === 'code') await Grant.destroy({ where: { expiresAt: { [Op.lte]: new Date() } } });
    await Grant.create({
      ...data, id: createHash('sha256').update(value).digest('hex'),
      kind, expiresAt: new Date(Date.now() + seconds * 1000),
    });
    return value;
  }

  const paths = ['/mcp', '/oauth/authorize', '/oauth/token', '/oauth/register', resourceMetadata,
    '/.well-known/oauth-protected-resource', issuerMetadata];
  router.all(paths, async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const host = req.get('host')?.toLowerCase();
    // Traefik routes loopback hosts through the local admin entry point.
    if (!req.secure && /^(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(host)) {
      res.locals.issuer = new URL(`http://${host}`).origin;
    } else {
      const domain = `containarr.${await DDNS.getDomain()}`.toLowerCase();
      if (!req.secure || host?.replace(/:443$/, '') !== domain) return res.sendStatus(403);
      res.locals.issuer = `https://${domain}`;
    }
    res.locals.resource = `${res.locals.issuer}/mcp`;
    next();
  });

  router.use('/oauth/register', express.json({ limit: '16kb' }), registration);
  router.get([resourceMetadata, '/.well-known/oauth-protected-resource'], (req, res) => {
    res.json({
      resource: res.locals.resource,
      resource_name: 'Containarr',
      authorization_servers: [res.locals.issuer],
      bearer_methods_supported: ['header'],
      scopes_supported: scopes,
    });
  });
  router.get(issuerMetadata, (req, res) => {
    const { issuer } = res.locals;
    res.json({
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      registration_endpoint: `${issuer}/oauth/register`,
      token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post', 'none'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      response_types_supported: ['code'],
      authorization_response_iss_parameter_supported: true,
      code_challenge_methods_supported: ['S256'],
      scopes_supported: scopes,
    });
  });

  router.route('/oauth/authorize').get(authorize).post(rateLimit({
    windowMs: 15 * 60 * 1000, limit: 20, skipSuccessfulRequests: true,
    keyGenerator: req => ipKeyGenerator(req.ips.at(-1) || req.socket.remoteAddress),
  }), form, authorize);
  async function authorize(req, res) {
    const { issuer, resource } = res.locals;
    const params = req.query;
    const Client = await SQLite.getModel('McpClient');
    const client = typeof params.client_id === 'string' && await Client.findByPk(params.client_id);
    if (!client || !validCallback(params.redirect_uri)
      || !client.redirectUris.some(uri => redirectUriMatches(params.redirect_uri, uri))
      || params.response_type !== 'code' || params.code_challenge_method !== 'S256'
      || typeof params.code_challenge !== 'string' || !/^[\w-]{43}$/.test(params.code_challenge)
      || (params.state !== undefined && typeof params.state !== 'string')) {
      return res.status(400).json({ error: 'invalid_request' });
    }
    if (params.resource !== undefined && params.resource !== resource) {
      return res.status(400).json({ error: 'invalid_target' });
    }
    const callback = new URL(params.redirect_uri);
    const scope = params.scope ?? client.scope;
    if (typeof scope !== 'string') return res.status(400).json({ error: 'invalid_scope' });

    const registered = expandScopes(client.scope);
    const requested = expandScopes(scope);
    if (requested.some(s => !scopes.includes(s))) {
      return res.status(400).json({ error: 'invalid_scope' });
    }
    // Some clients always request every scope advertised in discovery.
    const all = scopes.every(s => requested.includes(s)) || scope === 'read manage';
    if (!all && requested.some(s => !registered.includes(s))) {
      return res.status(400).json({ error: 'invalid_scope' });
    }
    const available = scopes.filter(s => registered.includes(s) && requested.includes(s));
    if (!available.length) return res.status(400).json({ error: 'invalid_scope' });

    res.set('Content-Security-Policy', "frame-ancestors 'none'; base-uri 'none'");
    res.set('Referrer-Policy', 'same-origin');
    res.vary('Accept');
    if (req.method === 'POST' && req.get('Origin') !== issuer) return res.sendStatus(403);

    // Load the regular app first. Its same-origin session check also works when
    // a cross-site navigation omitted the Strict session cookie.
    if (req.method !== 'POST' && req.accepts(['html', 'json']) === 'html') {
      return res.sendFile('index.html', { root: './public', cacheControl: false });
    }

    const sessionId = Auth.getSessionId(req);
    if (!await Auth.authenticateSession(sessionId)) {
      if (req.method === 'POST' && req.accepts(['json', 'html']) === 'html') {
        // The session expired while the user was reviewing permissions.
        return res.redirect(303, `/oauth/authorize?${new URLSearchParams(params)}`);
      }
      return res.status(401).json({ error: 'Sign in to Containarr to continue.' });
    }
    if (req.method !== 'POST') {
      return res.json({ name: client.name, redirectUri: callback.href, scopes: available });
    }
    if (!['allow', 'deny'].includes(req.body?.decision)) {
      return res.status(400).json({ error: 'invalid_request' });
    }

    if (params.state !== undefined) callback.searchParams.set('state', params.state);
    callback.searchParams.set('iss', issuer);
    if (req.body.decision === 'deny') {
      callback.searchParams.set('error', 'access_denied');
    } else {
      const selected = Array.isArray(req.body.scope) ? req.body.scope : [req.body.scope];
      if (!selected.length || selected.some(s => !available.includes(s))) {
        return res.status(400).json({ error: 'invalid_scope' });
      }
      const code = await issue('code', 60, {
        clientId: client.id, resource, sessionId, challenge: params.code_challenge, redirectUri: params.redirect_uri,
        scope: available.filter(s => selected.includes(s)).join(' '),
      });
      callback.searchParams.set('code', code);
    }
    return res.redirect(303, callback.href);
  }

  router.post('/oauth/token', form, async (req, res) => {
    res.set('Pragma', 'no-cache');
    if (!req.is('application/x-www-form-urlencoded') || !req.body) {
      return res.status(400).json({ error: 'invalid_request' });
    }
    const { grant_type, code, code_verifier, redirect_uri, refresh_token } = req.body;
    let { client_id, client_secret, scope } = req.body;
    const header = req.get('Authorization');
    if (header !== undefined) {
      if (client_secret !== undefined || client_id !== undefined) {
        return res.status(400).json({ error: 'invalid_request' });
      }
      const basic = /^Basic ([a-z0-9+/]+=*)$/i.exec(header);
      if (basic) {
        const value = Buffer.from(basic[1], 'base64').toString();
        const separator = value.indexOf(':');
        if (separator >= 0) {
          client_id = value.slice(0, separator);
          client_secret = value.slice(separator + 1);
        }
      }
    }
    const Client = await SQLite.getModel('McpClient');
    const client = typeof client_id === 'string' && await Client.findByPk(client_id);
    const method = header ? 'client_secret_basic' : client_secret === undefined ? 'none' : 'client_secret_post';
    // Deleting a public client revokes its refresh grant. Reporting a client
    // authentication failure here makes Codex keep retrying the revoked token.
    if (!client && method === 'none' && grant_type === 'refresh_token'
      && typeof client_id === 'string' && client_id && typeof refresh_token === 'string' && refresh_token) {
      return res.status(400).json({ error: 'invalid_grant' });
    }
    if (!client || (client.dynamic && method !== client.authMethod)
      || (client.authMethod !== 'none' && (typeof client_secret !== 'string'
        || !timingSafeEqual(createHash('sha256').update(client.secret).digest(),
          createHash('sha256').update(client_secret).digest())))) {
      return res.set('WWW-Authenticate', 'Basic realm="Containarr"').status(401).json({ error: 'invalid_client' });
    }

    const { resource } = res.locals;
    if (req.body.resource !== undefined && req.body.resource !== resource) {
      return res.status(400).json({ error: 'invalid_target' });
    }
    if (grant_type !== 'authorization_code' && grant_type !== 'refresh_token') {
      return res.status(400).json({ error: 'unsupported_grant_type' });
    }
    const isCode = grant_type === 'authorization_code';
    const key = isCode ? code : refresh_token;
    const Grant = await SQLite.getModel('McpGrant');
    const grant = typeof key === 'string' && await Grant.findByPk(createHash('sha256').update(key).digest('hex'));
    if (grant?.kind !== (isCode ? 'code' : 'refresh')
      || grant.clientId !== client.id || grant.expiresAt.getTime() <= Date.now() || grant.resource !== resource
      || (isCode && (redirect_uri !== grant.redirectUri || typeof code_verifier !== 'string'
        || !/^[\w.~-]{43,128}$/.test(code_verifier)
        || createHash('sha256').update(code_verifier).digest('base64url') !== grant.challenge))) {
      return res.status(400).json({ error: 'invalid_grant' });
    }
    if (scope !== undefined && scope !== grant.scope) {
      return res.status(400).json({ error: 'invalid_scope' });
    }
    // Only one concurrent exchange may consume a code or refresh token.
    if (!await Grant.destroy({ where: { id: grant.id } })) {
      return res.status(400).json({ error: 'invalid_grant' });
    }
    const { sessionId } = grant;
    scope = grant.scope;
    if (!await Auth.authenticateSession(sessionId)) {
      return res.status(400).json({ error: 'invalid_grant' });
    }
    if (isCode) await client.update({ authorizedAt: new Date(), authorizedScope: scope });
    res.json({
      access_token: await issue('access', 3600, { clientId: client.id, resource, scope, sessionId }),
      token_type: 'Bearer', expires_in: 3600, scope,
      refresh_token: await issue('refresh', 30 * 86400, { clientId: client.id, resource, scope, sessionId }),
    });
  });

  router.all('/mcp', async (req, res, next) => {
    const { issuer } = res.locals;
    if (req.get('Origin') !== undefined && req.get('Origin') !== issuer) return res.sendStatus(403);
    const token = /^Bearer ([\w-]{43})$/i.exec(req.get('Authorization'))?.[1];
    const Grant = await SQLite.getModel('McpGrant');
    const grant = token && await Grant.findByPk(createHash('sha256').update(token).digest('hex'));
    const Client = await SQLite.getModel('McpClient');
    if (grant?.kind !== 'access' || grant.expiresAt.getTime() <= Date.now() || grant.resource !== res.locals.resource
      || !await Client.findByPk(grant.clientId, { attributes: ['id'] })
      || !await Auth.authenticateSession(grant.sessionId)) {
      const challenge = `Bearer resource_metadata="${issuer}${resourceMetadata}"`;
      return res.set('WWW-Authenticate', req.get('Authorization') ? `${challenge}, error="invalid_token"` : challenge)
        .status(401).json({ error: 'invalid_token' });
    }
    if (req.method !== 'POST') return res.set('Allow', 'POST').sendStatus(405);
    res.locals.scopes = expandScopes(grant.scope);
    next();
  });
  router.post('/mcp', express.json(), async (req, res) => {
    const server = createServer(res.locals.scopes);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.once('close', () => server.close());
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });

  router.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.status === 413) return res.sendStatus(413);
    if (error.status === 400) return res.status(400).json({ error: 'invalid_request' });
    res.status(500).json({ error: 'server_error' });
  });
  return router;
}
