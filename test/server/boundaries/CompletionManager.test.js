const { expect } = require('chai')
const { Sequelize } = require('sequelize')
const fs = require('node:fs/promises')
const os = require('node:os')
const Path = require('node:path')
const Database = require('../../../server/Database')
const SocketAuthority = require('../../../server/SocketAuthority')
const manager = require('../../../server/boundaries/CompletionManager')
const { getBoundaryManager, closeBoundaryManager } = require('../../../server/boundaries/BoundaryManager')
const { nextEpisode } = require('../../../server/boundaries/nextEpisode')

describe('durable boundary completion and episode resolution', () => {
  let previous, user, item, episodes, session, input, directory
  before(async () => {
    previous = Database.sequelize
    directory = await fs.mkdtemp(Path.join(os.tmpdir(), 'abs-completion-'))
    global.MetadataPath = directory
    SocketAuthority.clientEmitter = () => {}
    Database.sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
    Database.sequelize.uppercaseFirst = s => s[0].toUpperCase() + s.slice(1)
    await Database.buildModels()
    const account = await Database.userModel.create({ username: 'fixture', type: 'root' })
    user = { id: account.id, mediaProgresses: [], checkCanAccessLibraryItem: () => true }
    const library = await Database.libraryModel.create({ name: 'CC0', mediaType: 'podcast' })
    const folder = await Database.libraryFolderModel.create({ libraryId: library.id, path: directory })
    const podcast = await Database.podcastModel.create({ title: 'Fixture', tags: [], genres: [] })
    episodes = []
    for (let index = 0; index < 3; index++) episodes.push(await Database.podcastEpisodeModel.create({ podcastId: podcast.id, index,
      publishedAt: new Date(1000 * index), title: 'Episode ' + index,
      audioFile: { ino: 'file-' + index, duration: 10, mimeType: 'audio/wav', metadata: { path: directory + '/cc0-' + index + '.wav', size: 320044, mtimeMs: 1 } } }))
    const record = await Database.libraryItemModel.create({ mediaId: podcast.id, mediaType: 'podcast', libraryId: library.id, libraryFolderId: folder.id, libraryFiles: [] })
    item = await Database.libraryItemModel.getExpandedById(record.id)
    const envelope = await getBoundaryManager().get(item, episodes[0].id)
    const manifest = await getBoundaryManager().put(item, episodes[0].id, { ...envelope, enabled: true,
      segments: [{ id: 'tail', kind: 'outro', reviewStatus: 'approved', start: 8, end: 10 }] })
    session = { id: require('uuid').v4(), userId: user.id, libraryItemId: item.id, episodeId: episodes[0].id, duration: 10, timeListening: 2 }
    input = { from: 8.2, segmentId: 'tail', assetRevision: manifest.assetRevision, manifestRevision: manifest.manifestRevision }
  })
  after(async () => { closeBoundaryManager(); await Database.sequelize.close(); Database.sequelize = previous; await fs.rm(directory, { recursive: true, force: true }) })
  it('keeps book tracks separate and resolves only subsequent available unfinished episodes', () => {
    expect(nextEpisode([...episodes].reverse(), episodes[0].id, id => id === episodes[1].id).id).to.equal(episodes[2].id)
    expect(nextEpisode(episodes, 'missing')).to.equal(null)
    expect(nextEpisode(episodes, episodes[2].id)).to.equal(null)
  })
  it('rejects wrong owners, stale revisions, and nonterminal/unapproved completion', async () => {
    for (const [who, body, status] of [[{ ...user, id: 'other' }, input, 403], [user, { ...input, assetRevision: 'old' }, 409], [user, { ...input, from: 2 }, 400]]) {
      try { await manager.complete(who, session, body); throw Error('Expected rejection') } catch (e) { expect(e.status).to.equal(status) }
    }
    expect(await Database.mediaProgressModel.count()).to.equal(0)
  })
  it('commits progress and a durable receipt atomically, retries once, prequeues a distinct next episode', async () => {
    const [first, retry] = await Promise.all([manager.complete(user, session, input), manager.complete(user, session, input)])
    expect(first.receipt.id).to.equal(retry.receipt.id)
    expect(first.next.episodeId).to.equal(episodes[1].id)
    expect(first.next.skipManifest.duration).to.equal(10)
    expect(first.progress.currentTime).to.equal(10)
    expect(first.progress.isFinished).to.equal(true)
    expect(session.timeListening).to.equal(2) // skipped seconds are never listening time
    expect(await Database.sequelize.models.boundaryAction.count()).to.equal(1)
  })
  it('undo resumes in the skipped tail, retains the source timeline, and is idempotent', async () => {
    const action = await Database.sequelize.models.boundaryAction.findOne()
    const result = await manager.undo(user, action.id)
    expect(result.progress.isFinished).to.equal(false)
    expect(result.progress.currentTime).to.equal(8.2)
    expect(result.progress.duration).to.equal(10)
    expect((await manager.undo(user, action.id)).receipt.undone).to.equal(true)
  })
  it('does not overwrite progress changed by another device after completion', async () => {
    const result = await manager.complete(user, { ...session, id: require('uuid').v4() }, input)
    await Database.mediaProgressModel.update({ currentTime: 4, isFinished: false }, { where: { userId: user.id } })
    try { await manager.undo(user, result.receipt.id); throw Error('Expected rejection') } catch (e) { expect(e.status).to.equal(409) }
    expect((await Database.mediaProgressModel.findOne()).currentTime).to.equal(4)
  })
  it('keeps the committed receipt successful when optional next lookup fails', async () => {
    const original = manager.next
    manager.next = async () => { throw Error('Synthetic cache failure') }
    try {
      const result = await manager.complete(user, { ...session, id: require('uuid').v4() }, input)
      expect(result.next).to.equal(null)
      expect(result.progress.isFinished).to.equal(true)
      expect((await manager.undo(user, result.receipt.id)).progress.isFinished).to.equal(false)
    } finally { manager.next = original }
  })
  it('completes contiguous approved tail ranges without advancing beyond duration', async () => {
    const manifest = await getBoundaryManager().get(item, episodes[0].id)
    const updated = await getBoundaryManager().put(item, episodes[0].id, { ...manifest, segments: [
      { id: 'tail-a', kind: 'outro', reviewStatus: 'approved', start: 8, end: 9 },
      { id: 'tail-b', kind: 'outro', reviewStatus: 'approved', start: 9, end: 10 }
    ] })
    const result = await manager.complete(user, { ...session, id: require('uuid').v4() }, { ...input, segmentId: 'tail-a', manifestRevision: updated.manifestRevision })
    expect(result.progress.currentTime).to.equal(10)
    expect((await manager.undo(user, result.receipt.id)).progress.currentTime).to.equal(8.2)
  })
})
