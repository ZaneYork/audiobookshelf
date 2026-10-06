const { Model, DataTypes } = require('sequelize')

// A durable, user-scoped receipt and progress snapshot. No media or credentials.
class BoundaryAction extends Model {
  static init(sequelize) {
    super.init({
      id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
      userId: DataTypes.UUID,
      sessionId: DataTypes.UUID,
      libraryItemId: DataTypes.UUID,
      episodeId: DataTypes.UUID,
      mediaItemId: DataTypes.UUID,
      assetRevision: DataTypes.STRING,
      manifestRevision: DataTypes.STRING,
      from: DataTypes.DOUBLE,
      before: DataTypes.JSON,
      after: DataTypes.JSON,
      undoneAt: DataTypes.DATE
    }, { sequelize, modelName: 'boundaryAction', indexes: [{ unique: true, fields: ['userId', 'sessionId'] }] })
  }
}
module.exports = BoundaryAction
