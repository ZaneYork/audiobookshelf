const assert = require('node:assert/strict')
const fsSync = require('node:fs')
const fs = require('node:fs/promises')
const os = require('node:os')
const Path = require('node:path')
const { pathToFileURL } = require('node:url')

const BoundaryManagerModule = require('../../../server/boundaries/BoundaryManager')
const { BoundaryManager } = BoundaryManagerModule
const dynamicImport = new Function('specifier', 'return import(specifier)')
const { resolveWorktreePaths } = require('../../../server/boundaries/V2BoundaryBridge')
const Review = require('../../../server/boundaries/ChapterReview')
const Controller = require('../../../server/controllers/LibraryItemController')

const { repoRoot, worktreeRoot } = resolveWorktreePaths()

function buildLibraryItemFromBookSource(bookId, bookMeta) {
  const hasExplicitChapters = bookMeta.units.some(u => u.kind === 'chapter')
  const chapters = hasExplicitChapters
    ? bookMeta.units.map((u, idx) => ({
        id: u.metadataId ?? idx,
        title: u.title,
        start: u.start,
        end: u.end
      }))
    : []
  const tracks = bookMeta.tracks.map(t => ({
    index: t.index,
    ino: t.ino,
    startOffset: t.startOffset,
    duration: t.duration,
    title: t.title || '',
    metadata: {
      path: t.path,
      filename: t.filename,
      size: fsSync.existsSync(t.path) ? fsSync.statSync(t.path).size : 0,
      mtimeMs: fsSync.existsSync(t.path) ? fsSync.statSync(t.path).mtimeMs : 0
    }
  }))
  return {
    id: bookId,
    title: bookMeta.title,
    mediaType: 'book',
    media: {
      metadata: { title: bookMeta.title },
      chapters
    },
    getTrackList: () => tracks
  }
}

async function callController(fn, req) {
  let statusCode = 200
  let body = undefined
  const res = {
    headersSent: false,
    status(code) {
      statusCode = code
      return this
    },
    sendStatus(code) {
      statusCode = code
      this.headersSent = true
      return this
    },
    json(payload) {
      body = payload
      this.headersSent = true
      return this
    }
  }
  await fn.call(Controller, req, res)
  return { statusCode, body }
}

function writeSyntheticTwoChapterWav(wavPath) {
  const sampleRate = 16000
  const chDuration = 30
  const totalSamples = sampleRate * chDuration * 2
  const pcm = Buffer.alloc(totalSamples * 2)

  for (let ch = 0; ch < 2; ch++) {
    const chOffsetSamples = ch * chDuration * sampleRate
    // [0.0..6.2s]: Distinct multi-frequency studio intro melody + voiced modulation
    for (let i = 0; i < Math.floor(6.2 * sampleRate); i++) {
      const t = i / sampleRate
      const f1 = t < 2.0 ? 330 : t < 4.2 ? 440 : 554.37
      const f2 = f1 * 1.5
      const env = 0.65 + 0.35 * Math.sin(2 * Math.PI * 4.5 * t)
      const val = env * (0.6 * Math.sin(2 * Math.PI * f1 * t) + 0.4 * Math.sin(2 * Math.PI * f2 * t))
      pcm.writeInt16LE(Math.round(val * 14000), (chOffsetSamples + i) * 2)
    }
    // [7.6..28.5s]: Pause [6.2..7.6s] then uncorrelated body carrier per chapter
    for (let i = Math.floor(7.6 * sampleRate); i < Math.floor(28.5 * sampleRate); i++) {
      const t = i / sampleRate
      const baseF = ch === 0 ? 185 + 25 * Math.sin(2 * Math.PI * 1.7 * t) : 215 + 30 * Math.cos(2 * Math.PI * 2.1 * t)
      const gate = Math.sin(2 * Math.PI * (ch === 0 ? 3.1 : 2.6) * t) > -0.25 ? 1.0 : 0.05
      const val = gate * Math.sin(2 * Math.PI * baseF * t)
      pcm.writeInt16LE(Math.round(val * 10000), (chOffsetSamples + i) * 2)
    }
  }

  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)

  return fs.writeFile(wavPath, Buffer.concat([header, pcm]))
}

describe('v2 3-tier recognition bridge, compact storage, manual learning & BoundaryPolicy coalescing', function () {
  this.timeout(120000)

  let tempDir
  let manager
  let originalGetBoundaryManager
  const editor = { id: 'admin', canUpdate: true, isAdminOrUp: true }
  const listener = { id: 'reader-1', canUpdate: false }

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(Path.join(os.tmpdir(), 'abs-v2-bridge-test-'))
    manager = new BoundaryManager(tempDir, { enabled: true })
    originalGetBoundaryManager = BoundaryManagerModule.getBoundaryManager
    BoundaryManagerModule.getBoundaryManager = () => manager
  })

  afterEach(async () => {
    BoundaryManagerModule.getBoundaryManager = originalGetBoundaryManager
    manager?.close()
    if (tempDir) await fs.rm(tempDir, { recursive: true, force: true })
  })

  it('verifies offline-guarded Python v2 worker identity with lazy ASR model loading', async () => {
    assert.equal(manager.v2Bridge.configured, true)
    const id = await manager.v2Bridge.identity()
    assert.equal(id.ok, true)
    assert.equal(id.bridgeVersion, 'v2-boundary-worker-2.0')
    assert.equal(id.engineVersion, 'v2.0.0')
    assert.equal(id.pythonNetworkAccessBlocked, true)
    assert.equal(id.modelsLoaded, false)
    assert.equal(id.models['sensevoice-small'].sha256Verified, true)
    assert.equal(id.models['paraformer-zh'].sha256Verified, true)

    // Verify stdin write error callback cleans up entry.timer cleanly without ReferenceError
    const origEnsure = manager.v2Bridge._ensureWorker
    manager.v2Bridge._ensureWorker = () => ({
      stdin: {
        write(_data, _enc, cb) {
          const err = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })
          setImmediate(() => cb(err))
        }
      }
    })
    try {
      await assert.rejects(manager.v2Bridge.request('ping', {}), /EPIPE/)
      assert.equal(manager.v2Bridge.pending.size, 0)
    } finally {
      manager.v2Bridge._ensureWorker = origEnsure
    }
  })

  it('recognizes all 6 books (120 edges) at 100% safe accuracy via real controller endpoints with compact storage', async () => {
    const bookSourcesPath = Path.join(worktreeRoot, 'env/book-sources.json')
    const goldPath = Path.join(worktreeRoot, 'gold/gold-120.json')
    const bookSources = JSON.parse(await fs.readFile(bookSourcesPath, 'utf8'))
    const gold = JSON.parse(await fs.readFile(goldPath, 'utf8'))
    const goldByKey = new Map(gold.edges.map(e => [`${e.bookId}:${e.unitId}:${e.kind}`, e]))

    const { BoundaryPolicy } = await dynamicImport(pathToFileURL(Path.join(repoRoot, 'client/players/BoundaryPolicy.js')).href)

    let totalChecked = 0
    let totalPresent = 0
    let totalNone = 0

    for (const [bookId, bookMeta] of Object.entries(bookSources)) {
      const item = buildLibraryItemFromBookSource(bookId, bookMeta)
      manager.sourceEnvelope = async () => ({ assetRevision: bookMeta.assetRevision, duration: bookMeta.duration })

      const selectedUnitIds = bookMeta.units.filter(u => u.selected60).map(u => u.unitId)
      const isFullM4b = bookMeta.units.length > selectedUnitIds.length
      const body = isFullM4b ? { unitIds: selectedUnitIds } : {}

      const startRes = await callController(Controller.recognizeBoundaries, {
        user: editor,
        libraryItem: item,
        body
      })
      assert.equal(startRes.statusCode, 202)
      assert.equal(startRes.body.state, 'running')

      await manager.bookRecognition.wait(item)

      const reviewRes = await callController(Controller.getBoundaries, {
        user: editor,
        libraryItem: item,
        query: { review: '1' }
      })
      assert.equal(reviewRes.statusCode, 200)
      assert.equal(reviewRes.body.recognition.state, 'complete')
      assert.equal(reviewRes.body.recognition.counts.unresolved, 0)
      assert.equal(reviewRes.body.recognition.counts.conflict, 0)

      // Opt-in listener playback manifest check
      await callController(Controller.putAutomaticBoundaries, {
        user: listener,
        libraryItem: item,
        body: { enabled: true }
      })
      const autoProfile = await callController(Controller.getAutomaticBoundaries, {
        user: listener,
        libraryItem: item
      })
      assert.equal(autoProfile.body.state, 'reliable-markers')

      const playRes = await callController(Controller.getBoundaries, {
        user: listener,
        libraryItem: item,
        query: {}
      })
      assert.equal(playRes.statusCode, 200)
      assert.equal(playRes.body.state, 'ready')
      assert.equal(playRes.body.enabled, true)

      const segByEdge = new Map(playRes.body.segments.map(s => [`${s.unitId}:${s.kind}`, s]))
      const wfState = await manager.bookRecognition.status(item)
      const rowByEdge = new Map(wfState.rows.map(r => [`${r.unitId}:${r.kind}`, r]))

      for (const uid of selectedUnitIds) {
        for (const kind of ['intro', 'outro']) {
          const g = goldByKey.get(`${bookId}:${uid}:${kind}`)
          assert.ok(g, `Missing gold entry for ${bookId}:${uid}:${kind}`)
          const row = rowByEdge.get(`${uid}:${kind}`)
          assert.ok(row, `Missing workflow row for ${bookId}:${uid}:${kind}`)
          totalChecked++

          if (g.truthStatus === 'none') {
            assert.equal(row.status, 'none', `${bookMeta.title} ${g.title} ${kind} expected none`)
            assert.equal(segByEdge.has(`${uid}:${kind}`), false)
            totalNone++
          } else {
            assert.equal(row.status, 'present', `${bookMeta.title} ${g.title} ${kind} expected present`)
            const seg = segByEdge.get(`${uid}:${kind}`)
            assert.ok(seg, `Missing playback segment for ${bookMeta.title} ${g.title} ${kind}`)
            const candidates = [g.coreRange, ...(g.fullRange ? [g.fullRange] : [])]
            const bestErr = Math.min(...candidates.map(([gs, ge]) => Math.max(Math.abs(seg.start - gs), Math.abs(seg.end - ge))))
            assert.ok(
              bestErr <= 0.35,
              `${bookMeta.title} ${g.title} ${kind} error ${bestErr.toFixed(3)}s > 0.35s (got [${seg.start}, ${seg.end}])`
            )
            // Verify zero overlap with bodyProtectedZone
            const [bp0, bp1] = g.bodyProtectedZone
            const overlap = Math.min(seg.end, bp1) - Math.max(seg.start, bp0)
            assert.ok(overlap <= 0.001, `Body truncation on ${bookMeta.title} ${g.title} ${kind}: ${overlap}s`)
            totalPresent++
          }
        }
      }

      // Verify M4B playback coalescing on 深夜书屋 consecutive chapters
      if (bookMeta.title.includes('深夜书屋')) {
        const policy = new BoundaryPolicy(playRes.body, bookMeta.assetRevision, bookMeta.duration, false)
        assert.equal(policy.segments.length, 17)
        assert.ok((wfState.coalescedPairs || []).length >= 1)
        const firstPair = wfState.coalescedPairs[0]
        assert.equal(firstPair.coalesces, true)
        const jump = policy.action(firstPair.singleJumpFrom + 0.1, true, false)
        assert.ok(jump)
        assert.equal(jump.ids.length, 2, 'M4B outro -> next intro must coalesce into one atomic jump')
        assert.ok(Math.abs(jump.target - firstPair.singleJumpTarget) < 1e-4)
      }

      // Verify /boundary-assistance returns book-absolute word timestamps
      const sampleChapterId = bookMeta.units.find(u => u.selected60).chapterId
      const assistRes = await callController(Controller.chapterBoundaryAssistance, {
        user: editor,
        libraryItem: item,
        query: { chapterId: sampleChapterId }
      })
      assert.equal(assistRes.statusCode, 200)
      if (assistRes.body.transcripts.length > 0) {
        const tr = assistRes.body.transcripts[0]
        assert.ok(tr.words.length > 0)
        assert.ok(tr.words[0].start >= tr.start - 0.05)
      }
    }

    assert.equal(totalChecked, 120)
    assert.equal(totalPresent, 93)
    assert.equal(totalNone, 27)

    // Verify compact storage: 6 books must never explode into hundreds/thousands of files
    const storedFiles = await fs.readdir(tempDir)
    assert.ok(
      storedFiles.length <= 30,
      `Expected compact per-book storage (<=30 files for 6 books), got ${storedFiles.length}`
    )
  })

  it('supports v2 AlbumRules preview, apply, undo, 0-network propose, and rejects episode-overfit expressions', async () => {
    const bookSources = JSON.parse(await fs.readFile(Path.join(worktreeRoot, 'env/book-sources.json'), 'utf8'))
    const [bookId, bookMeta] = Object.entries(bookSources).find(([, b]) => b.title.includes('大魏读书人'))
    const item = buildLibraryItemFromBookSource(bookId, bookMeta)
    manager.sourceEnvelope = async () => ({ assetRevision: bookMeta.assetRevision, duration: bookMeta.duration })

    await callController(Controller.recognizeBoundaries, { user: editor, libraryItem: item, body: {} })
    await manager.bookRecognition.wait(item)

    const initialRules = await callController(Controller.albumBoundaryRules, {
      user: editor,
      libraryItem: item,
      params: {},
      body: {}
    })
    assert.equal(initialRules.statusCode, 200)
    assert.ok(initialRules.body.rules.length >= 2)

    // Reject episode-specific rule expression
    const badPreview = await callController(Controller.albumBoundaryRules, {
      user: editor,
      libraryItem: item,
      params: { action: 'preview' },
      body: {
        expectedRevision: initialRules.body.revision,
        rules: [{ name: 'Overfit', kind: 'intro', mode: 'han-pattern', expression: '欢迎收听第1集' }]
      }
    })
    assert.equal(badPreview.statusCode, 400)

    // Preview + apply valid syllable + han-pattern rules
    const previewRes = await callController(Controller.albumBoundaryRules, {
      user: editor,
      libraryItem: item,
      params: { action: 'preview' },
      body: {
        expectedRevision: initialRules.body.revision,
        rules: [
          { name: 'DaWei Intro', kind: 'intro', mode: 'han-pattern', expression: '欢迎收听*大魏读书人', maxGapSyllables: 32 },
          { name: 'DaWei Outro', kind: 'outro', mode: 'syllables', expression: 'ben ji bo jiang wan bi' }
        ]
      }
    })
    assert.equal(previewRes.statusCode, 200)
    assert.ok(previewRes.body.counts.matched >= 15)

    const applyRes = await callController(Controller.albumBoundaryRules, {
      user: editor,
      libraryItem: item,
      params: { action: 'apply' },
      body: { previewId: previewRes.body.previewId }
    })
    assert.equal(applyRes.statusCode, 200)
    assert.equal(applyRes.body.canUndo, true)
    assert.equal(applyRes.body.rules.length, 2)

    const undoRes = await callController(Controller.albumBoundaryRules, {
      user: editor,
      libraryItem: item,
      params: { action: 'undo' },
      body: { expectedRevision: applyRes.body.revision }
    })
    assert.equal(undoRes.statusCode, 200)
    assert.equal(undoRes.body.revision !== applyRes.body.revision, true)

    // Verify propose works deterministically with zero external LLM connection
    const proposeRes = await callController(Controller.albumBoundaryRules, {
      user: editor,
      libraryItem: item,
      params: { action: 'propose' },
      body: {}
    })
    assert.equal(proposeRes.statusCode, 200)
    assert.ok(proposeRes.body.rules.length >= 2)

    const previewFiles = (await fs.readdir(tempDir)).filter(f => f.startsWith('album-preview-'))
    assert.equal(previewFiles.length, 1, 'At most 1 preview file per book should exist')
  })

  it('propagates single-edge manual edit acoustically to sibling chapters and withdraws immediately on unreview', async () => {
    const audioDir = await fs.mkdtemp(Path.join(os.tmpdir(), 'abs-v2-synth-audio-'))
    try {
      const wavPath = Path.join(audioDir, 'two-chapters.wav')
      await writeSyntheticTwoChapterWav(wavPath)

      const isolatedManager = new BoundaryManager(tempDir, {
        enabled: true,
        v2: { allowPhase1CacheSeed: false }
      })
      BoundaryManagerModule.getBoundaryManager = () => isolatedManager

      try {
        const stat = await fs.stat(wavPath)
        const item = {
          id: 'temp-manual-learn-book',
          title: 'Synthetic Two Chapter Book',
          mediaType: 'book',
          media: {
            metadata: { title: 'Synthetic Two Chapter Book' },
            chapters: [
              { id: 1, title: 'Chapter 1', start: 0, end: 30 },
              { id: 2, title: 'Chapter 2', start: 30, end: 60 }
            ]
          },
          getTrackList: () => [
            {
              index: 1,
              ino: 'wav-1',
              startOffset: 0,
              duration: 60,
              title: 'two-chapters.wav',
              metadata: { path: wavPath, filename: 'two-chapters.wav', size: stat.size, mtimeMs: stat.mtimeMs }
            }
          ]
        }
        isolatedManager.sourceEnvelope = async () => ({ assetRevision: 'synth-rev-1', duration: 60 })

        const initial = await callController(Controller.getBoundaries, {
          user: editor,
          libraryItem: item,
          query: { review: '1' }
        })
        const ch1 = initial.body.logicalChapters[0]
        const ch2 = initial.body.logicalChapters[1]

        // 1) Save manual intro [0..6.2s] on Chapter 1 -> should propagate to Chapter 2 [~30..36.2s]
        const saveRes = await callController(Controller.putChapterBoundaries, {
          user: editor,
          libraryItem: item,
          body: {
            chapterId: ch1.id,
            chapterVersion: ch1.version,
            assetRevision: 'synth-rev-1',
            expectedChapterRevision: ch1.chapterRevision,
            intro: [{ start: 0, end: 6.2 }],
            outro: [],
            edgeReviews: { intro: 'present', outro: 'preserve' }
          }
        })
        assert.equal(saveRes.statusCode, 200)
        assert.equal(saveRes.body.logicalChapters[0].edgeStates.intro.status, 'manual-locked')

        const ch2Derived = saveRes.body.segments.find(s => s.unitId === ch2.unitId && s.kind === 'intro')
        assert.ok(ch2Derived, 'Chapter 2 should immediately receive derived intro segment from Chapter 1 manual edit')
        assert.ok(Math.abs(ch2Derived.start - 30.0) <= 0.25)
        assert.ok(Math.abs(ch2Derived.end - 36.2) <= 0.35)

        // 2) Unreview Chapter 1 intro -> Chapter 2 derived intro must immediately withdraw!
        const updatedCh1 = saveRes.body.logicalChapters[0]
        const undoRes = await callController(Controller.putChapterBoundaries, {
          user: editor,
          libraryItem: item,
          body: {
            chapterId: updatedCh1.id,
            chapterVersion: updatedCh1.version,
            assetRevision: 'synth-rev-1',
            expectedChapterRevision: updatedCh1.chapterRevision,
            intro: [],
            outro: [],
            edgeReviews: { intro: 'unreviewed', outro: 'preserve' }
          }
        })
        assert.equal(undoRes.statusCode, 200)
        assert.equal(undoRes.body.segments.length, 0, 'Withdrawing Chapter 1 manual edit must remove derived Chapter 2 hit')

        // 3) Verify /boundary-preview allows non-admin editor (canUpdate: true, isAdminOrUp: false) and rejects non-editor (403)
        const nonAdminEditor = { id: 'abs-ui-editor', canUpdate: true, isAdminOrUp: false }
        const forbiddenRes = await callController(Controller.previewBoundary, {
          user: { id: 'listener', canUpdate: false, isAdminOrUp: true },
          libraryItem: item,
          query: { fileId: 'wav-1', start: '0', end: '3', assetRevision: 'synth-rev-1' }
        })
        assert.equal(forbiddenRes.statusCode, 403)

        const wavChunks = []
        await new Promise((resolve, reject) => {
          const previewRes = {
            headersSent: false,
            destroyed: false,
            writableEnded: false,
            set() {
              this.headersSent = true
            },
            status(c) {
              reject(new Error(`Unexpected preview status ${c}`))
              return this
            },
            sendStatus(c) {
              reject(new Error(`Unexpected preview sendStatus ${c}`))
            },
            json(p) {
              reject(new Error(`Unexpected preview json ${JSON.stringify(p)}`))
            },
            write(chunk) {
              wavChunks.push(chunk)
            },
            end() {
              this.writableEnded = true
              resolve()
            },
            destroy() {
              this.destroyed = true
              reject(new Error('Preview stream destroyed'))
            },
            on() {}
          }
          Controller.previewBoundary(
            {
              user: nonAdminEditor,
              libraryItem: item,
              query: { fileId: 'wav-1', start: '0', end: '2', assetRevision: 'synth-rev-1' }
            },
            previewRes
          ).catch(reject)
        })
        const wavOut = Buffer.concat(wavChunks)
        assert.equal(wavOut.subarray(0, 4).toString('ascii'), 'RIFF')
      } finally {
        isolatedManager.close()
      }
    } finally {
      await fs.rm(audioDir, { recursive: true, force: true })
    }
  })

  it('surfaces live in-memory v2 progress via BookRecognitionWorkflow.status() and ChapterReview.snapshot()', async () => {
    const audioDir = await fs.mkdtemp(Path.join(os.tmpdir(), 'abs-v2-live-progress-'))
    const wavPath = Path.join(audioDir, 'two-ch.wav')
    await writeSyntheticTwoChapterWav(wavPath)
    const stat = await fs.stat(wavPath)
    const item = {
      id: 'live-progress-book',
      title: 'Live Progress Test',
      mediaType: 'book',
      media: {
        metadata: { title: 'Live Progress Test' },
        chapters: [
          { id: 0, title: '第1集', start: 0, end: 30 },
          { id: 1, title: '第2集', start: 30, end: 60 }
        ]
      },
      getTrackList: () => [
        {
          index: 1,
          ino: 'live-wav-1',
          startOffset: 0,
          duration: 60,
          metadata: { path: wavPath, filename: 'two-ch.wav', size: stat.size, mtimeMs: stat.mtimeMs }
        }
      ]
    }
    try {
      let releaseWorker
      const gate = new Promise((resolve) => {
        releaseWorker = resolve
      })
      let progressEmit
      const origRecognize = manager.v2Bridge.recognizeBook.bind(manager.v2Bridge)
      manager.v2Bridge.recognizeBook = async (params, onProgress) => {
        progressEmit = onProgress
        onProgress?.({ type: 'progress', op: 'recognize_book', phase: 'l1_match', completed: 2, total: 4 })
        await gate
        return origRecognize(params, onProgress)
      }

      const startRes = await callController(Controller.recognizeBoundaries, {
        user: editor,
        libraryItem: item,
        body: {}
      })
      assert.equal(startRes.statusCode, 202)
      assert.equal(startRes.body.state, 'running')

      // Wait briefly until stubbed recognizeBook fires first L1 progress event
      for (let i = 0; i < 40 && !progressEmit; i++) {
        await new Promise((r) => setTimeout(r, 25))
      }
      assert.ok(progressEmit, 'expected recognizeBook onProgress callback')

      const statBeforeProgress = manager.sourceIdentity.stats.statCalls
      const midProgress = await callController(Controller.getBoundaries, {
        user: editor,
        libraryItem: item,
        query: { review: '1', progress: '1' }
      })
      assert.equal(midProgress.statusCode, 200)
      assert.equal(manager.sourceIdentity.stats.statCalls, statBeforeProgress, 'progress=1 poll must perform 0 fs.stat() calls')
      assert.equal(midProgress.body.logicalChapters, undefined)
      assert.ok(JSON.stringify(midProgress.body).length < 512, 'progress=1 payload must stay tiny')
      assert.equal(midProgress.body.recognition.state, 'running')
      assert.equal(midProgress.body.recognition.completed, 2)
      assert.equal(midProgress.body.recognition.total, 4)
      assert.equal(midProgress.body.recognition.reason, 'l1_match')

      const midCompact = await callController(Controller.getBoundaries, {
        user: editor,
        libraryItem: item,
        query: { review: '1', compact: '1' }
      })
      assert.equal(midCompact.statusCode, 200)
      assert.equal(midCompact.body.sourceChapters, undefined)
      assert.equal(midCompact.body.sourceFiles, undefined)
      assert.equal(midCompact.body.logicalChapters[0].edgeStates.intro.ruleAttempts, undefined)
      assert.equal(midCompact.body.logicalChapters[0].edgeStates.intro.edgeKey, undefined)

      const midReview = await callController(Controller.getBoundaries, {
        user: editor,
        libraryItem: item,
        query: { review: '1' }
      })
      assert.equal(midReview.statusCode, 200)
      assert.equal(midReview.body.recognition.state, 'running')
      assert.equal(midReview.body.recognition.completed, 2)
      assert.equal(midReview.body.recognition.total, 4)
      assert.equal(midReview.body.recognition.reason, 'l1_match')

      progressEmit({ type: 'progress', op: 'recognize_book', phase: 'l2', completed: 3, total: 4 })
      const midProgress2 = await callController(Controller.getBoundaries, {
        user: editor,
        libraryItem: item,
        query: { review: '1', progress: '1' }
      })
      assert.equal(midProgress2.body.recognition.completed, 3)
      assert.equal(midProgress2.body.recognition.reason, 'l2')
      const midStatus = await manager.bookRecognition.status(item)
      assert.equal(midStatus.state, 'running')
      assert.equal(midStatus.completed, 3)
      assert.equal(midStatus.total, 4)
      assert.equal(midStatus.reason, 'l2')

      releaseWorker()
      await manager.bookRecognition.wait(item)
      const doneProgress = await callController(Controller.getBoundaries, {
        user: editor,
        libraryItem: item,
        query: { review: '1', progress: '1' }
      })
      assert.notEqual(doneProgress.body.recognition.state, 'running')
      const doneStatus = await manager.bookRecognition.status(item)
      assert.notEqual(doneStatus.state, 'running')
    } finally {
      await fs.rm(audioDir, { recursive: true, force: true })
    }
  })

  it('retains v2 overlay hits with sub-millisecond 4-decimal rounding drift (e.g. .968005 -> .9680)', async () => {
    const item = {
      id: 'float-round-book',
      title: 'Float Round Test',
      mediaType: 'book',
      media: { metadata: { title: 'Float Round Test' }, chapters: [] },
      getTrackList: () => [
        { index: 1, ino: 't1', startOffset: 0, duration: 1127.968005, metadata: { path: '/fake/1.m4a', filename: '1.m4a', size: 100, mtimeMs: 1 } },
        { index: 2, ino: 't2', startOffset: 1127.968005, duration: 751.856009, metadata: { path: '/fake/2.m4a', filename: '2.m4a', size: 100, mtimeMs: 1 } }
      ]
    }
    const model = Review.chapters(item)
    const u2 = model.units[1]
    assert.equal(u2.start, 1127.968005)
    const assetRevision = 'rev-float-1'
    await manager.write(manager.albumRules.key(item), {
      version: 1,
      v2State: true,
      engineVersion: 'v2.0.0',
      assetRevision,
      geometryRevision: model.geometryRevision,
      revision: 'rule-rev-1',
      rules: [],
      references: [],
      hits: [
        {
          id: 'h-intro-u2',
          chapterId: u2.chapterId,
          chapterVersion: u2.version,
          unitId: u2.id,
          unitVersion: u2.version,
          kind: 'intro',
          start: 1127.968, // -5e-6 below u2.start from 4-decimal rounding!
          end: 1144.838,
          reviewStatus: 'approved',
          evidence: { route: 'v2-recognition', tier: 'L1-acoustic' }
        },
        {
          id: 'h-outro-u2',
          chapterId: u2.chapterId,
          chapterVersion: u2.version,
          unitId: u2.id,
          unitVersion: u2.version,
          kind: 'outro',
          start: u2.end - 5.0,
          end: Number(u2.end.toFixed(4)) + 0.00004, // +4e-5 above u2.end!
          reviewStatus: 'approved',
          evidence: { route: 'v2-recognition', tier: 'L1-acoustic' }
        }
      ]
    })
    const overlaid = await manager.albumRules.overlay(item, {
      assetRevision,
      enabled: true,
      segments: []
    })
    assert.equal(overlaid.segments.length, 2, 'must retain both intro & outro hits despite 4-decimal rounding drift')
    assert.equal(overlaid.segments[0].start, u2.start)
    assert.equal(overlaid.segments[1].end, u2.end)
  })

  it('passes all 24 BoundaryPolicy v2 conformance vectors on client/players/BoundaryPolicy.js', async () => {
    const { BoundaryPolicy, COALESCE_EPSILON } = await dynamicImport(
      pathToFileURL(Path.join(repoRoot, 'client/players/BoundaryPolicy.js')).href
    )
    assert.equal(COALESCE_EPSILON, 0.08)

    const vectorFiles = [
      Path.join(worktreeRoot, 'engine/boundary_vectors_v2.json'),
      Path.join(worktreeRoot, 'app/tests/boundary-vectors.json')
    ].filter(p => fsSync.existsSync(p))
    assert.ok(vectorFiles.length >= 1)

    for (const vectorFile of vectorFiles) {
      const vectors = JSON.parse(await fs.readFile(vectorFile, 'utf8'))
      assert.ok(vectors.length >= 24)
      for (const v of vectors) {
        let policy = new BoundaryPolicy(v.manifest, v.assetRevision, v.duration, v.allowCompletion)
        for (const op of v.operations) {
          if ('update' in op) {
            policy = policy.updated(op.update)
            continue
          }
          if (op.fail) {
            policy.failed(policy.lastSkip)
            continue
          }
          if (op.clearBypass) {
            policy.clearBypass()
            continue
          }
          if ('manual' in op) {
            policy.manualSeek(op.manual)
            continue
          }
          if (op.undo) {
            const result = policy.undo()
            assert.equal(result, op.expected, `${v.name} (undo)`)
            continue
          }
          const skip = policy.action(op.time, op.playing ?? true, op.blocked ?? false)
          const target = skip?.target ?? null
          assert.equal(target, op.expected, `${v.name} @ t=${op.time}`)
          if (Array.isArray(op.expectedIds)) {
            assert.deepEqual(skip?.ids ?? null, op.expectedIds, `${v.name} ids @ t=${op.time}`)
          }
          if ('complete' in op) {
            assert.equal(skip?.complete ?? false, op.complete, `${v.name} complete @ t=${op.time}`)
          }
        }
      }
    }
  })

  it('serves cached /boundary-assistance during active recognition without queuing on Python stdin or crashing on EPIPE', async () => {
    const audioDir = await fs.mkdtemp(Path.join(os.tmpdir(), 'abs-v2-assist-busy-'))
    try {
      const f1 = Path.join(audioDir, 'ch1.m4a')
      await fs.writeFile(f1, Buffer.alloc(1024, 1))
      const item = {
        id: 'busy-assist-book',
        title: 'Busy Assist Book',
        mediaType: 'book',
        media: { metadata: { title: 'Busy Assist Book' }, chapters: [] },
        getTrackList: () => [
          { index: 1, ino: 'b1', startOffset: 0, duration: 300, metadata: { path: f1, filename: 'ch1.m4a', size: 1024, mtimeMs: 1 } }
        ]
      }
      const model = Review.chapters(item)
      const source = await manager.sourceEnvelope(item.getTrackList(null), 0, true)
      const unit = model.units[0]

      // Write a cached ASR record directly to v2-book-cache (simulating mid-scan checkpoint)
      await fs.writeFile(
        manager.v2Bridge.bookCachePath(item.id),
        JSON.stringify({
          schemaVersion: 'v2-book-cache-1',
          bookId: item.id,
          assetRevision: source.assetRevision,
          l1: { edges: { [`${unit.id}:intro`]: { hit: true, duration: 12.5 } } },
          asr: {
            [`${unit.id}:intro`]: {
              start: 0,
              end: 30,
              duration: 30,
              text: '欢迎收听测试片头',
              spacedText: '欢 迎 收 听 测 试 片 头',
              stageUsed: 'sensevoice-small',
              alignmentValid: true,
              words: [{ text: '欢', start: 0.1, end: 0.3 }],
              vadSegments: [[0.1, 12.5]]
            }
          }
        }),
        'utf8'
      )

      // Simulate an active in-flight recognize_book pending entry on v2Bridge
      let workerRpcCalled = false
      const origAssist = manager.v2Bridge.assistChapter.bind(manager.v2Bridge)
      manager.v2Bridge.assistChapter = async () => {
        workerRpcCalled = true
        throw Error('must not queue read-only assist onto busy Python worker')
      }
      manager.v2Bridge.pending.set(9999, {
        op: 'recognize_book',
        resolve: () => {},
        reject: () => {},
        timer: null
      })

      try {
        // 1) Read-only /boundary-assistance must return 200 immediately from Node disk cache
        const res = await callController(Controller.chapterBoundaryAssistance, {
          user: editor,
          libraryItem: item,
          query: { chapterId: unit.chapterId }
        })
        assert.equal(res.statusCode, 200)
        assert.equal(workerRpcCalled, false)
        assert.equal(res.body.transcripts.length, 1)
        assert.equal(res.body.transcripts[0].text, '欢迎收听测试片头')
        assert.equal(res.body.l1Edges.intro.hit, true)

        // 2) Secondary Python RPC while recognize_book is running must fail fast with 409 V2_WORKER_BUSY (never kill worker)
        await assert.rejects(
          manager.v2Bridge.request('match_rules', {}),
          (err) => err.status === 409 && err.code === 'V2_WORKER_BUSY'
        )
        assert.ok(manager.v2Bridge.pending.has(9999), 'active recognize_book must remain intact')
      } finally {
        manager.v2Bridge.pending.delete(9999)
        manager.v2Bridge.assistChapter = origAssist
      }

      // 3) Emitting EPIPE on child.stdin must be handled cleanly without crashing Node
      const child = manager.v2Bridge._ensureWorker()
      let rejectedReason = null
      const pendingPromise = new Promise((_, reject) => {
        manager.v2Bridge.pending.set(8888, { op: 'identity', resolve: () => {}, reject: (e) => { rejectedReason = e; reject(e) }, timer: null })
      })
      const epipe = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })
      child.stdin.emit('error', epipe)
      await assert.rejects(pendingPromise, /EPIPE/)
      assert.ok(rejectedReason && /EPIPE/.test(rejectedReason.message))
    } finally {
      await fs.rm(audioDir, { recursive: true, force: true })
    }
  })
})
