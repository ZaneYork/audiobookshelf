const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const Path = require('node:path')
const { BoundaryManager } = require('../../../server/boundaries/BoundaryManager')

describe('Shared book markers and opt-in listener preferences', () => {
  let manager, directory
  const book = { id: 'shared-book', mediaType: 'book', getTrackList: () => [] }
  const editor = { id: 'editor', canUpdate: true, isAdminOrUp: false }
  const listener = { id: 'listener', canUpdate: false }
  const other = { id: 'other', canUpdate: false }
  const manual = { version: 1, origin: 'manual', assetRevision: 'source', duration: 20, manifestRevision: 'markers-v1', enabled: true, state: 'ready', segments: [{ id: 'intro', kind: 'intro', reviewStatus: 'approved', start: 0.1, end: 1.5 }] }
  beforeEach(async () => {
    directory = await fs.mkdtemp(Path.join(os.tmpdir(), 'abs-book-prefs-'))
    manager = new BoundaryManager(directory)
    manager.sourceEnvelope = async () => ({ assetRevision: 'source', duration: 20 })
    await manager.write(manager.key(book.id), manual)
  })
  afterEach(async () => { manager.close(); await fs.rm(directory, { recursive: true, force: true }) })

  it('requires each listener to opt in even when book markers are enabled', async () => {
    assert.equal((await manager.get(book, null, 0, 0, false, listener)).enabled, false)
    await manager.automatic.setPreference(book, listener, { enabled: true, expectedRevision: '' })
    const enabled = await manager.get(book, null, 0, 0, false, listener)
    assert.equal(enabled.enabled, true)
    assert.equal((await manager.get(book, null, 0, 0, false, other)).enabled, false)
    assert.deepEqual(await manager.read(manager.key(book.id)), manual)
    assert.notEqual(enabled.manifestRevision, (await manager.get(book, null, 0, 0, false, other)).manifestRevision)
  })

  it('reuses source-bound approved markers on opt-in without scheduling fresh ASR or LLM', async () => {
    Object.defineProperty(manager.automatic, 'configured', { value: true })
    manager.automatic.schedule = () => { throw Error('Existing approved source must not be reinferred') }
    await manager.automatic.setPreference(book, listener, { enabled: true, expectedRevision: '' })
    assert.equal((await manager.automatic.profile(book, listener)).state, 'reliable-markers')
    assert.equal(manager.jobs.size, 0)
  })

  it('lets an ordinary book editor save shared corrections, with a separate CAS revision', async () => {
    const first = await manager.automatic.setBookSettings(book, editor, { enabled: true, introText: 'Welcome to this audiobook', outroText: '', expectedRevision: '' })
    assert.equal((await manager.automatic.profile(book, listener)).bookSettings.introText, first.introText)
    assert.equal((await manager.automatic.profile(book, listener)).enabled, false)
    assert.equal((await manager.automatic.profile(book, editor)).canEdit, true)
    await assert.rejects(manager.automatic.setBookSettings(book, editor, { enabled: false, expectedRevision: '' }), error => error.status === 409)
    await assert.rejects(manager.automatic.setBookSettings(book, listener, { enabled: false, expectedRevision: first.revision }), error => error.status === 403)
    await assert.rejects(manager.automatic.setBookSettings({ ...book, mediaType: 'podcast' }, editor, { enabled: true, expectedRevision: '' }))
  })

  it('keeps personal on/off independent of shared corrections and other listeners', async () => {
    const shared = await manager.automatic.setBookSettings(book, editor, { enabled: true, introText: 'Welcome to this audiobook', expectedRevision: '' })
    const personal = await manager.automatic.setPreference(book, listener, { enabled: true, expectedRevision: '' })
    await manager.automatic.setPreference(book, listener, { enabled: false, expectedRevision: personal.revision })
    assert.deepEqual(await manager.automatic.bookSettings(book), shared)
    assert.equal(await manager.automatic.preference(book, other), null)
    assert.deepEqual(await manager.read(manager.key(book.id)), manual)
  })

  it('respects the shared book disable without deleting listener preferences or markers', async () => {
    const personal = await manager.automatic.setPreference(book, listener, { enabled: true, expectedRevision: '' })
    const shared = await manager.automatic.setBookSettings(book, editor, { enabled: false, expectedRevision: '' })
    assert.equal((await manager.get(book, null, 0, 0, false, listener)).enabled, false)
    assert.deepEqual(await manager.automatic.preference(book, listener), { enabled: true, introText: '', outroText: '', revision: personal.revision })
    await manager.automatic.setBookSettings(book, editor, { enabled: true, expectedRevision: shared.revision })
    assert.equal((await manager.get(book, null, 0, 0, false, listener)).enabled, true)
    assert.deepEqual(await manager.read(manager.key(book.id)), manual)
  })

  it('persists both scopes across manager restart and leaves review data ungated', async () => {
    const shared = await manager.automatic.setBookSettings(book, editor, { enabled: true, outroText: 'Thanks for listening to this audiobook', expectedRevision: '' })
    await manager.automatic.setPreference(book, listener, { enabled: true, expectedRevision: '' })
    manager.close(); manager = new BoundaryManager(directory)
    manager.sourceEnvelope = async () => ({ assetRevision: 'source', duration: 20 })
    assert.deepEqual(await manager.automatic.bookSettings(book), shared)
    assert.equal((await manager.get(book, null, 0, 0, false, listener)).enabled, true)
    assert.equal((await manager.get(book, null, 0, 0, false, other)).enabled, false)
    assert.equal((await manager.get(book)).manifestRevision, manual.manifestRevision)
  })
})
