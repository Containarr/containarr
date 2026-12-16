import { randomBytes, randomUUID } from 'node:crypto';
import express from 'express';

import DDNS from '../../../../../services/DDNS.mjs';
import SQLite from '../../../../../services/SQLite.mjs';
import { validCallback } from '../../../mcp/registration.mjs';

export default express.Router()
  .use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  })
  .get('/', async (req, res) => {
    const Client = await SQLite.getModel('McpClient');
    const clients = await Client.findAll({
      attributes: { exclude: ['secret', 'updatedAt'] },
      order: [['createdAt', 'DESC']],
    });
    const host = req.get('host')?.toLowerCase();
    const url = !req.secure && /^(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(host)
      ? `http://${host}/mcp`
      : `https://containarr.${await DDNS.getDomain()}/mcp`;
    res.json({ url, clients });
  })
  .post('/clients', async (req, res) => {
    const { name, scope, redirectUri } = req.body ?? {};
    if (typeof name !== 'string' || !name.trim() || name.length > 128
      || !['read', 'read manage'].includes(scope)) {
      return res.status(400).json({ error: 'Choose a name and access level.' });
    }
    if (!validCallback(redirectUri)) {
      return res.status(400).json({ error: 'Enter an HTTPS or loopback callback URL.' });
    }
    const Client = await SQLite.getModel('McpClient');
    const client = await Client.create({
      id: randomUUID(), name: name.trim(), secret: randomBytes(32).toString('hex'),
      authMethod: 'client_secret_basic', scope, dynamic: false,
      redirectUris: [redirectUri],
    });
    res.status(201).json({ id: client.id });
  })
  .post('/clients/:id/secret', async (req, res) => {
    const Client = await SQLite.getModel('McpClient');
    const client = await Client.findByPk(req.params.id);
    if (!client?.secret) return res.status(404).json({ error: 'No client secret found.' });
    res.json({ secret: client.secret });
  })
  .delete('/clients/:id', async (req, res) => {
    const Client = await SQLite.getModel('McpClient');
    const Grant = await SQLite.getModel('McpGrant');
    await Client.destroy({ where: { id: req.params.id } });
    await Grant.destroy({ where: { clientId: req.params.id } });
    res.sendStatus(204);
  });
