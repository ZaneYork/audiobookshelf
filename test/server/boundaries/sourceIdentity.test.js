const { expect } = require('chai')
const fs = require('node:fs/promises'), os = require('node:os'), Path = require('node:path')
const { BoundaryManager } = require('../../../server/boundaries/BoundaryManager')
describe('lazy source identity and review concurrency', () => {
  let directory, manager, tracks, item
  beforeEach(async () => {
    directory = await fs.mkdtemp(Path.join(os.tmpdir(), 'abs-identity-'))
    const path = Path.join(directory, 'source.bin'); await fs.writeFile(path, Buffer.alloc(65536, 1))
    const stat = await fs.stat(path)
    tracks = [{ ino: 'file', startOffset: 0, duration: 10, metadata: { path, size: stat.size, mtimeMs: stat.mtimeMs } }]
    item = { id: 'item', getTrackList: () => tracks }
    manager = new BoundaryManager(Path.join(directory, 'cache'))
  })
  afterEach(async () => { manager.close(); await fs.rm(directory, { recursive: true, force: true }) })
  it('invalidates approved intervals after same-size/mtime rewrite, including restart', async () => {
    const original = await manager.get(item)
    await manager.put(item, null, { ...original, enabled: true, segments: [{ id: 'intro', kind: 'intro', reviewStatus: 'approved', start: 0, end: 2 }] })
    const stat = await fs.stat(tracks[0].metadata.path)
    await fs.writeFile(tracks[0].metadata.path, Buffer.alloc(65536, 2)); await fs.utimes(tracks[0].metadata.path, stat.atime, stat.mtime)
    manager.close(); manager = new BoundaryManager(Path.join(directory, 'cache'))
    const changed = await manager.get(item)
    expect(changed.assetRevision).not.to.equal(original.assetRevision)
    expect(changed.enabled).to.equal(false)
    try { await manager.put(item, null, { ...original, enabled: true, segments: [] }); throw Error('accepted stale source') }
    catch (error) { expect(error.status).to.equal(409) }
  })
  it('checks two files for playback and performs no repeat content reads on a warm identity', async () => {
    tracks = Array.from({length:1000}, (_, index) => ({ ...tracks[0], ino: String(index), startOffset: index * 10 }))
    await manager.get(item)
    expect(manager.sourceIdentity.stats.statCalls).to.equal(3)
    const bytes = manager.sourceIdentity.stats.bytesRead
    await manager.get(item)
    expect(manager.sourceIdentity.stats.bytesRead).to.equal(bytes)
    expect(manager.sourceIdentity.stats.statCalls).to.equal(5)
  })
  it('rejects a competing review save and accepts an explicit Undo with the current revision', async () => {
    const original = await manager.get(item)
    const first = await manager.put(item, null, { ...original, expectedManifestRevision: '', enabled: true, segments: [{id:'s',kind:'intro',reviewStatus:'approved',start:0,end:2}] })
    try { await manager.put(item, null, { ...original, expectedManifestRevision: '', segments: [] }); throw Error('accepted stale review') }
    catch (error) { expect(error.status).to.equal(409) }
    const undone = await manager.put(item, null, { ...original, expectedManifestRevision: first.manifestRevision, enabled: false, segments: [] })
    expect(undone.enabled).to.equal(false); expect(undone.segments).to.have.length(0)
  })
})
