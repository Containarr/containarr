import debug from 'debug';
import { Sequelize, DataTypes } from '@sequelize/core';
import { SqliteDialect } from '@sequelize/sqlite3';

import { SQLITE_STORAGE } from '../config.mjs';

import Setting from './SQLite/Setting.mjs';
import App from './SQLite/App.mjs';
import Certificate from './SQLite/Certificate.mjs';
import Proxy from './SQLite/Proxy.mjs';
import Policy from './SQLite/Policy.mjs';
import Session from './SQLite/Session.mjs';
import McpClient from './SQLite/McpClient.mjs';
import McpGrant from './SQLite/McpGrant.mjs';
import User from './SQLite/User.mjs';
import Event from './SQLite/Event.mjs';
import EventAppState from './SQLite/EventAppState.mjs';
import PushDevice from './SQLite/PushDevice.mjs';
import Webhook from './SQLite/Webhook.mjs';
import TrafficRequest from './SQLite/TrafficRequest.mjs';

export default class SQLite {

  debug = debug('SQLite');

  #models = new Map();

  constructor() {
    this.sequelize = Promise.resolve().then(async () => {
      const sequelize = new Sequelize({
        dialect: SqliteDialect,
        storage: SQLITE_STORAGE,
        pool: {
          max: 1,
        },
        hooks: {
          afterConnect(connection) {
            connection.configure('busyTimeout', 5000);
          },
        },
      });

      this.#models.set('Setting', sequelize.define('Setting', Setting));
      this.#models.set('App', sequelize.define('App', App));
      this.#models.set('Certificate', sequelize.define('Certificate', Certificate));
      this.#models.set('Proxy', sequelize.define('Proxy', Proxy));
      this.#models.set('Policy', sequelize.define('Policy', Policy));
      this.#models.set('Session', sequelize.define('Session', Session));
      this.#models.set('McpClient', sequelize.define('McpClient', McpClient));
      this.#models.set('McpGrant', sequelize.define('McpGrant', McpGrant, { timestamps: false }));
      this.#models.set('User', sequelize.define('User', User));
      this.#models.set('Event', sequelize.define('Event', Event, { indexes: [{ fields: ['createdAt'] }] }));
      this.#models.set('EventAppState', sequelize.define('EventAppState', EventAppState));
      this.#models.set('PushDevice', sequelize.define('PushDevice', PushDevice));
      this.#models.set('Webhook', sequelize.define('Webhook', Webhook));
      this.#models.set('TrafficRequest', sequelize.define('TrafficRequest', TrafficRequest, { timestamps: false }));

      await sequelize.sync({
        alter: true,
      });
      return sequelize;
    });

    this.sequelize
      .then(() => this.debug('Ready'))
      .catch(err => {
        this.debug(err);
        process.exit(1);
      });
  }

  async getModel(modelName) {
    await this.sequelize;
    return this.#models.get(modelName);
  }

  async getModelSetting() {
    return this.getModel('Setting');
  }

  async getModelApp() {
    return this.getModel('App');
  }

  async getModelCertificate() {
    return this.getModel('Certificate');
  }

  async getModelProxy() {
    return this.getModel('Proxy');
  }

  async getModelPolicy() {
    return this.getModel('Policy');
  }

  async getModelSession() {
    return this.getModel('Session');
  }

  async getModelUser() {
    return this.getModel('User');
  }

}
