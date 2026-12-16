import { DataTypes } from '@sequelize/core';

export default {
  id: { type: DataTypes.STRING, primaryKey: true },
  name: { type: DataTypes.STRING, allowNull: false },
  secret: { type: DataTypes.STRING, allowNull: true },
  authMethod: { type: DataTypes.STRING, allowNull: false },
  redirectUris: { type: DataTypes.JSON, allowNull: false },
  scope: { type: DataTypes.STRING, allowNull: false },
  dynamic: { type: DataTypes.BOOLEAN, allowNull: false },
  authorizedAt: { type: DataTypes.DATE, allowNull: true },
  authorizedScope: { type: DataTypes.STRING, allowNull: true },
};
