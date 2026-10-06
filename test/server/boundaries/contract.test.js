const { expect } = require('chai')
const { revision, validate } = require('../../../server/boundaries/contract')
describe('skip manifest contract', () => {
  const tracks = [
    { ino: 'f1', startOffset: 0, duration: 10, metadata: { path: '/synthetic/a.wav', size: 100, mtimeMs: 1 } },
    { ino: 'f2', startOffset: 10, duration: 10, metadata: { path: '/synthetic/b.wav', size: 100, mtimeMs: 1 } }
  ]
  const assetRevision = revision(tracks)
  const input = { version: 1, enabled: true, assetRevision, duration: 20, segments: [{ id: 's', start: 0, end: 2, kind: 'intro', reviewStatus: 'approved' }] }
  it('keeps source revisions separate from manual manifest revisions', () => {
    const result = validate(input, assetRevision, 20)
    expect(result.state).to.equal('ready')
    expect(result.manifestRevision).to.not.equal(assetRevision)
    expect(revision([...tracks].reverse())).to.not.equal(assetRevision)
    expect(revision([{ ...tracks[0], metadata: { ...tracks[0].metadata, mtimeMs: 2 } }, tracks[1]])).to.not.equal(assetRevision)
  })
  it('rejects stale, overlapping, whole-content and nonsemantic intervals', () => {
    for (const modified of [
      { ...input, duration: NaN },
      { ...input, duration: '20' },
      { ...input, assetRevision: 'old' },
      { ...input, segments: [{ ...input.segments[0], end: 20 }] },
      { ...input, segments: [input.segments[0], { ...input.segments[0], id: 's2', start: 1, end: 3 }] },
      { ...input, segments: [{ ...input.segments[0], kind: 'chapter-gap' }] }
    ])
      expect(() => validate(modified, assetRevision, 20)).to.throw()
  })
  it('lets a reviewer reject overlapping candidates while only approved coverage is executable', () => {
    const result = validate({ ...input, segments: [input.segments[0], { ...input.segments[0], id: 'alternative', start: 1, end: 3, reviewStatus: 'rejected' }] }, assetRevision, 20)
    expect(result.segments).to.have.length(2)
  })
})
