import { DataTypes } from '@sequelize/core';

export default {
  id: { type: DataTypes.STRING(64), primaryKey: true },
  kind: { type: DataTypes.STRING, allowNull: false },
  clientId: { type: DataTypes.STRING, allowNull: false },
  sessionId: { type: DataTypes.STRING(64), allowNull: false },
  resource: { type: DataTypes.STRING, allowNull: false },
  scope: { type: DataTypes.STRING, allowNull: false },
  expiresAt: { type: DataTypes.DATE, allowNull: false },
  challenge: { type: DataTypes.STRING, allowNull: true },
  redirectUri: { type: DataTypes.TEXT, allowNull: true },
};
