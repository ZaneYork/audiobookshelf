const { expect } = require('chai')
const fs = require('node:fs/promises')
const os = require('node:os')
const Path = require('node:path')
const { BoundaryManager } = require('../../../server/boundaries/BoundaryManager')
const { hash, revision } = require('../../../server/boundaries/contract')

const waitUntil = async (predicate) => {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > 5000) throw Error('worker did not settle')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

describe('boundary worker commit ordering', () => {
  let manager, directory
  const tracks = [{ ino: 'synthetic', startOffset: 0, duration: 10, metadata: { path: '/synthetic.wav', size: 1, mtimeMs: 1 } }]
  const item = { id: 'synthetic-item', getTrackList: () => tracks }
  const manual = { version: 1, enabled: true, assetRevision: revision(tracks), duration: 10, segments: [{ id: 'approved', start: 0, end: 2, kind: 'intro', reviewStatus: 'approved' }] }
  beforeEach(async () => {
    directory = await fs.mkdtemp(Path.join(os.tmpdir(), 'abs-boundary-test-'))
    manager = new BoundaryManager(directory, { enabled: true })
  })
  afterEach(async () => {
    manager.close()
    await fs.rm(directory, { recursive: true, force: true })
  })

  it('keeps a manual revision when a previously running decoder fails', async () => {
    await manager.write('templates-' + hash(item.id), [{ id: 'template', kind: 'intro', groupId: item.id, features: [] }])
    let release,
      started = false
    manager.decode = async () => {
      started = true
      await new Promise((resolve) => {
        release = resolve
      })
      throw Error('simulated decoder failure')
    }
    await manager.get(item)
    await waitUntil(() => started)
    const approved = await manager.put(item, null, manual)
    release()
    await waitUntil(() => !manager.running && !manager.jobs.size)
    expect(await manager.read(manager.key(item.id))).to.deep.equal(approved)
  })

  it('serializes detector and manual writes and rejects old generations', async () => {
    const key = manager.key(item.id)
    const job = { key, generation: 0 }
    await Promise.all([manager.commitDetector(job, { origin: 'detector', state: 'review' }), manager.put(item, null, manual)])
    await manager.commitDetector(job, { origin: 'detector', state: 'error' })
    const result = await manager.read(key)
    expect(result.origin).to.equal('manual')
    expect(result.segments[0].reviewStatus).to.equal('approved')
  })
  it('adds later pending candidates without replacing or enabling manual decisions', async () => {
    const saved = await manager.put(item, null, manual), key = manager.key(item.id)
    await manager.commitDetector({ key, generation: manager.generations.get(key), allowManualMerge: true }, {
      ...saved, origin: 'detector', enabled: false, templateRevision: 'new-templates', analyzedFileIds: ['synthetic'],
      segments: [{ id: 'replace-manual', start: 1, end: 3, kind: 'intro', reviewStatus: 'pending' }, { id: 'later', start: 8, end: 10, kind: 'outro', reviewStatus: 'pending' }]
    })
    const result = await manager.read(key)
    expect(result.enabled).to.equal(true)
    expect(result.segments.map(s => [s.id,s.reviewStatus])).to.deep.equal([['approved','approved'],['later','pending']])
    expect(result.manifestRevision).not.to.equal(saved.manifestRevision)
  })
})
