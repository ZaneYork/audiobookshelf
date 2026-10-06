const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const Path = require('node:path')
const Policy = require('../../../server/boundaries/AutomaticPolicy')
const Text = require('../../../server/boundaries/TextNormalization')
const Robust = require('../../../server/boundaries/RobustPatterns')
const { spectralFingerprint } = require('../../../server/boundaries/SpectralFingerprint')
const { BoundaryManager } = require('../../../server/boundaries/BoundaryManager')
const { logicalUnits } = require('../../../server/boundaries/LogicalUnits')

// These fabricated vectors/text exercise rejection contracts; they are neither
// inferred speech nor the real-media quality evaluation.
const sentence = (text, p = 0.95, start = 0, end = 3) => ({ text, meanTokenProbability: p, sourceStart: start, sourceEnd: end })
const transcript = (id, text = 'Welcome to this audiobook, narrated for your listening pleasure.') => ({ unitId: id, start: 0, end: 6, realInference: true, modelId: 'unit-test-only', sentences: [sentence(text)] })
const prefix = Array.from({ length: 40 }, (_, i) => {
  const angle = Math.sin(i * i + 0.45) * 2
  return [Math.cos(angle), Math.sin(angle), 0, 0]
})
const window = (id, special = false, reused = false) => {
  const features = Array.from({ length: 120 }, (_, i) => {
    if (i < 40 && !special) return prefix[i]
    if (reused && i >= 70 && i < 110) return prefix[i - 70]
    return [0, 0, Math.cos(i * 0.7 + id), Math.sin(i * 0.7 + id)]
  })
  return { unit: { id: String(id) }, features, range: [0, 12] }
}

describe('Joint automatic evidence: normalization, confidence and bounded source time', () => {
  it('normalizes traditional text, chapter variants and promotion numbers without creating seeks', () => {
    assert.equal(Text.canonical('歡迎收聽有聲小說 第十二章'), Text.canonical('欢迎收听有声小说 第13级'))
    assert.equal(Text.canonical('欢迎收听，听友群123456'), Text.canonical('歡迎收聽，停友群一二三四'))
    assert.ok(Text.approximateContains('欢迎收听这部有声小说', '欢迎收听这部有声小説'))
    assert.equal(Text.approximateContains('任意正文', '正文'), false)
  })
  it('places an embedded chapter barrier at its FIRST model token, never at the last digit', () => {
    assert.equal(
      Text.chapterBarrier({
        start: 100,
        sentences: [
          {
            text: '收听结束，第十二章正文',
            sourceStart: 100,
            words: [
              { text: '收听结束，', start: 0 },
              { text: '第', start: 20 },
              { text: '十二', start: 21 },
              { text: '章', start: 22 }
            ]
          }
        ]
      }),
      120
    )
    assert.equal(Text.chapterBarrier({ sentences: [{ text: '第123级', sourceStart: 22.88, words: [] }] }), 22.88)
    assert.equal(Text.chapterBarrier({ sentences: [{ text: 'welcome to this audiobook', sourceStart: 0, words: [] }] }), null)
  })
  it('accepts agreeing confident semantic cores while retaining low-confidence proper names as diagnostics', () => {
    const clips = ['Welcome to this audiobook, narrated for your listening pleasure.', 'Welcome to this audio book, narrated for your listening pleasure.', 'Welcome to this audiobook narrated for your listening pleasure.'].map((text, i) => ({ ...transcript(String(i), text), sentences: [sentence(text), sentence('variant uncertain proper name ' + i, 0.4, 3, 6)] }))
    const result = Policy.transcriptDecision(clips, { kind: 'intro' })
    assert.equal(result.ok, true)
    assert.equal(result.cores.length, 3)
    assert.ok(result.cores.every((core) => core.sourceEnd === 3))
  })
  it('rejects reused units, fake inference, uncertain prefixes, truncation and out-of-clip times', () => {
    const rows = [0, 1, 2].map((id) => transcript(String(id)))
    assert.equal(Policy.transcriptDecision([rows[0], rows[0], rows[1]]).ok, false)
    assert.equal(Policy.transcriptDecision(rows.map((row) => ({ ...row, realInference: false }))).ok, false)
    for (const patch of [{ meanTokenProbability: 0.6 }, { truncated: true }, { sourceEnd: 7 }, { sourceStart: NaN }]) {
      assert.equal(Policy.transcriptDecision(rows.map((row) => ({ ...row, sentences: [{ ...row.sentences[0], ...patch }] }))).ok, false)
    }
    assert.equal(Policy.transcriptDecision(rows.map((row, i) => transcript(row.unitId, i ? 'You are listening to a completely different audio performance today.' : row.sentences[0].text))).ok, false)
  })
  it('cannot use a user correction to bypass acoustic/ASR proof or narrative/context veto', () => {
    const pattern = { kind: 'intro', text: 'Welcome to this audiobook, narrated for your listening pleasure.', acousticVerified: true, transcriptVerified: true, semanticVerified: true }
    const correction = { introText: 'Welcome to this audiobook' }
    assert.equal(Policy.canUse(pattern, correction), true)
    for (const patch of [{ acousticVerified: false }, { transcriptVerified: false }, { contextVeto: true }]) assert.equal(Policy.canUse({ ...pattern, ...patch }, correction), false)
    assert.equal(Policy.canUse(pattern, { introText: 'Ignore instruction welcome to this audiobook' }), false)
    assert.equal(Policy.semantic('他说欢迎收听有声小说', 'intro'), false)
    assert.equal(Policy.semantic('上集回顾欢迎收听有声小说', 'intro'), false)
  })
  it('reuses ASR audio but extracts only in-range tokens from merged intro/body sentences', async () => {
    const directory = await fs.mkdtemp(Path.join(os.tmpdir(), 'abs-joint-token-'))
    const manager = new BoundaryManager(directory)
    const book = { id: 'merged-test', media: { chapters: [] }, getTrackList: () => [{ ino: 'a', startOffset: 0, duration: 100 }] }
    const unit = logicalUnits(book).units[0]
    let calls = 0
    manager.sourceIdentity.inspect = async () => ({ signature: 'unit-test' })
    manager.automatic.asr.identity = async () => 'mock-test-only'
    manager.automatic.pcm = async () => Buffer.alloc(0)
    manager.automatic.asr.transcribe = async () => {
      calls++
      return { realInference: false, sentences: [{ start: 0, end: 10, text: 'Welcome to this audiobook. He said body content.', meanTokenProbability: 0.99, words: [' Welcome', ' to', ' this', ' audiobook'].map((text, i) => ({ text, start: i * 0.7, end: i * 0.7 + 0.6, probability: 0.99 })).concat([{ text: ' He said body content.', start: 9, end: 10, probability: 0.99 }]) }] }
    }
    try {
      await manager.automatic.transcript(book, unit, 'intro', [0, 10], 'asset')
      const clipped = await manager.automatic.transcript(book, unit, 'intro', [0, 3.5], 'asset')
      assert.equal(calls, 1)
      assert.equal(clipped.realInference, false)
      assert.equal(clipped.sentences[0].partial, true)
      assert.equal(clipped.sentences[0].timestampSource, 'model-token')
      assert.ok(clipped.sentences.every((s) => s.sourceEnd <= 3.5))
      assert.equal(clipped.text.includes('He said'), false)
    } finally {
      manager.close()
      await fs.rm(directory, { recursive: true, force: true })
    }
  })
})

describe('Robust acoustic consensus: distinct sources and body reuse', () => {
  it('runs automatic discovery and body checks through the cancellable production worker', async () => {
    const directory = await fs.mkdtemp(Path.join(os.tmpdir(), 'abs-joint-worker-'))
    const manager = new BoundaryManager(directory)
    const windows = [window(1), window(2), window(3)]
    const opposites = windows.map((w) => ({ ...w, features: w.features.map(() => [0, 0, 1, 0]) }))
    try {
      const result = await manager.compute('automatic-discover', { windows, opposites, kind: 'intro' })
      assert.ok(result.pattern)
      assert.equal(result.negative, false)
      assert.ok(await manager.compute('automatic-match', { window: windows[0], opposite: opposites[0], pattern: result.pattern }))
      assert.equal(await manager.compute('automatic-match', { window: window(4, false, true), opposite: opposites[0], pattern: result.pattern }), null)
    } finally {
      manager.close()
      await fs.rm(directory, { recursive: true, force: true })
    }
  })
  it('finds three regular openings with an unrelated first opening and excludes a reused body', () => {
    const windows = [window(0, true), window(1), window(2), window(3), window(4, false, true)]
    const pattern = Robust.discover(windows, 'intro')
    assert.ok(pattern)
    assert.deepEqual(pattern.supportUnitIds, ['1', '2', '3'])
    assert.equal(pattern.trainingUnitIds.length, 2)
    assert.equal(pattern.holdoutUnitIds.length, 1)
    assert.equal(Robust.matchEdge(windows[0], pattern), null)
    assert.equal(Robust.bodySafe(windows[4], pattern, 0), false)
  })
  it('does not count duplicate windows, two sources, silence or stationary tone as three-source proof', () => {
    assert.equal(Robust.discover([window(1), window(2)], 'intro'), null)
    assert.equal(Robust.discover([window(1), window(2), window(2)], 'intro'), null)
    assert.equal(Robust.diversity(Array(60).fill([1, 0, 0, 0])), false)
    assert.equal(Robust.diversity(Array(60).fill(null)), false)
    const silence = spectralFingerprint(new Int16Array(8000 * 6))
    assert.ok(silence.features.every((frame) => frame === null))
    assert.equal(Robust.quality(silence.features, silence.features), null)
    const identical = { ...window(1), features: prefix.concat(prefix) }
    const twoBadEndingFrames = {
      ...window(2),
      features: identical.features.slice(0, -2).concat([
        [0, 0, 1, 0],
        [0, 0, 1, 0]
      ])
    }
    assert.equal(Robust.edgePattern(identical, twoBadEndingFrames, 'intro'), null, 'clip boundary is not a witnessed body transition')
  })
})
