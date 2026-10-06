const Database = require('../Database')
const SocketAuthority = require('../SocketAuthority')
const { getBoundaryManager } = require('./BoundaryManager')
const { nextEpisode } = require('./nextEpisode')
const { isDeepStrictEqual } = require('node:util')
const fail = (status, message) => { const error = new Error(message); error.status = status; throw error }
const snapshot = record => record ? JSON.parse(JSON.stringify(record.toJSON())) : null

class CompletionManager {
  constructor() { this.tail = Promise.resolve() }
  // SQLite has one writer. Serialize our short transactions; no decode or network in this lock.
  serial(operation) {
    const result = this.tail.catch(() => {}).then(operation)
    this.tail = result
    return result
  }
  async source(user, itemId, episodeId) {
    const item = await Database.libraryItemModel.getExpandedById(itemId)
    if (!item || !user.checkCanAccessLibraryItem(item)) fail(403, 'Source unavailable')
    if (episodeId && !item.media.podcastEpisodes?.some(e => e.id === episodeId)) fail(404, 'Episode unavailable')
    return item
  }
  async next(user, item, episodeId) {
    if (!episodeId || item.mediaType !== 'podcast') return null
    const progress = await Database.mediaProgressModel.findAll({ where: { userId: user.id, podcastId: item.media.id, isFinished: true }, attributes: ['mediaItemId'] })
    const finished = new Set(progress.map(p => p.mediaItemId))
    const episode = nextEpisode(item.media.podcastEpisodes || [], episodeId, id => finished.has(id))
    if (!episode) return null
    // Current and next are separate source timelines and sessions. Cache lookup/enqueue only.
    const manifest = await getBoundaryManager().get(item, episode.id, 0, 0, false, user)
    return { libraryItemId: item.id, episodeId: episode.id, assetRevision: manifest.assetRevision, duration: manifest.duration,
      skipManifest: manifest, audioTracks: item.getTrackList(episode.id) }
  }
  async optionalNext(user, item, episodeId) {
    // A committed completion remains successful if optional next-item/cache work fails.
    try { return await this.next(user, item, episodeId) } catch { return null }
  }
  publish(user, progress, removedId = null) {
    user.mediaProgresses = (user.mediaProgresses || []).filter(p => p.id !== (progress?.id || removedId))
    if (progress) user.mediaProgresses.push(progress)
    Database.userModel.invalidateCache(user.id)
    if (progress) SocketAuthority.clientEmitter(user.id, 'user_item_progress_updated', { id: progress.id, data: progress.getOldMediaProgress() })
    else if (removedId) SocketAuthority.clientEmitter(user.id, 'user_item_progress_removed', removedId)
  }
  receipt(action) {
    return { id: action.id, sessionId: action.sessionId, libraryItemId: action.libraryItemId, episodeId: action.episodeId,
      assetRevision: action.assetRevision, manifestRevision: action.manifestRevision, from: action.from, undone: !!action.undoneAt }
  }
  complete(user, session, input) {
    return this.serial(async () => {
      if (session.userId !== user.id) fail(403, 'Session owner required')
      const existing = await Database.sequelize.models.boundaryAction.findOne({ where: { userId: user.id, sessionId: session.id } })
      if (existing) {
        if (existing.undoneAt) fail(409, 'Completion already undone')
        const item = await this.source(user, session.libraryItemId, session.episodeId)
        return { receipt: this.receipt(existing), progress: existing.after, next: await this.optionalNext(user, item, session.episodeId) }
      }
      const item = await this.source(user, session.libraryItemId, session.episodeId)
      const manifest = await getBoundaryManager().get(item, session.episodeId, 0, input.from, false, user)
      const assetRevision = manifest.assetRevision
      if (input.assetRevision !== assetRevision || input.manifestRevision !== manifest.manifestRevision || !manifest.enabled || manifest.state !== 'ready') fail(409, 'Boundary revision changed')
      const approved = manifest.segments.filter(s => s.reviewStatus === 'approved').sort((a,b) => a.start - b.start)
      const segment = approved.find(s => s.id === input.segmentId && s.kind === 'outro')
      if (!segment || !Number.isFinite(input.from) || input.from < segment.start || input.from >= segment.end) fail(400, 'Approved terminal outro required')
      let target = segment.end
      for (const next of approved) if (next.start === target) target = next.end
      if (target !== manifest.duration) fail(400, 'Approved terminal outro required')
      let action, progress
      await Database.sequelize.transaction(async transaction => {
        const model = Database.mediaProgressModel, mediaItemId = session.episodeId || item.media.id
        progress = await model.findOne({ where: { userId: user.id, mediaItemId }, transaction })
        const before = snapshot(progress)
        const values = { userId: user.id, mediaItemId, mediaItemType: session.episodeId ? 'podcastEpisode' : 'book',
          podcastId: session.episodeId ? item.media.id : null, duration: manifest.duration, currentTime: manifest.duration,
          isFinished: true, finishedAt: new Date(), hideFromContinueListening: false,
          extraData: { ...(progress?.extraData || {}), libraryItemId: item.id, progress: 1 } }
        progress = progress ? await progress.update(values, { transaction }) : await model.create(values, { transaction })
        await progress.reload({ transaction })
        action = await Database.sequelize.models.boundaryAction.create({ userId: user.id, sessionId: session.id, libraryItemId: item.id,
          episodeId: session.episodeId, mediaItemId, assetRevision, manifestRevision: manifest.manifestRevision,
          from: input.from, before, after: snapshot(progress) }, { transaction })
      })
      session.boundaryCompleted = action.id
      session.currentTime = manifest.duration
      this.publish(user, progress)
      return { receipt: this.receipt(action), progress: progress.getOldMediaProgress(), next: await this.optionalNext(user, item, session.episodeId) }
    })
  }
  undo(user, actionId) {
    return this.serial(async () => {
      const action = await Database.sequelize.models.boundaryAction.findOne({ where: { id: actionId, userId: user.id } })
      if (!action) fail(404, 'Receipt unavailable')
      const item = await this.source(user, action.libraryItemId, action.episodeId)
      if ((await getBoundaryManager().sourceEnvelope(item.getTrackList(action.episodeId), action.from)).assetRevision !== action.assetRevision) fail(409, 'Source revision changed')
      if (action.undoneAt) {
        const progress = await Database.mediaProgressModel.findOne({ where: { userId: user.id, mediaItemId: action.mediaItemId } })
        if (!isDeepStrictEqual(snapshot(progress), action.after)) fail(409, 'Progress changed after Undo')
        return { receipt: this.receipt(action), currentTime: action.from, progress: progress.getOldMediaProgress() }
      }
      let progress
      await Database.sequelize.transaction(async transaction => {
        progress = await Database.mediaProgressModel.findOne({ where: { userId: user.id, mediaItemId: action.mediaItemId }, transaction })
        // Never erase progress edited by another device, a manual replay, or a later session.
        if (!isDeepStrictEqual(snapshot(progress), action.after)) fail(409, 'Progress changed after completion')
        const before = action.before || {}
        await progress.update({ ...before, id: progress.id, userId: user.id,
          currentTime: action.from, isFinished: false, finishedAt: null,
          extraData: { ...(before.extraData || {}), libraryItemId: item.id, progress: action.from / progress.duration,
            boundaryManualReplayRevision: action.assetRevision, boundaryManualReplayTime: action.from } }, { transaction })
        await progress.reload({ transaction })
        await action.update({ undoneAt: new Date(), after: snapshot(progress) }, { transaction })
      })
      this.publish(user, progress)
      return { receipt: this.receipt(action), currentTime: action.from, progress: progress.getOldMediaProgress() }
    })
  }
}
module.exports = new CompletionManager()
