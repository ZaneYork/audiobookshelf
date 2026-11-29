const crypto = require('node:crypto')
const fsSync = require('node:fs')
const fs = require('node:fs/promises')
const Path = require('node:path')
const { spawn } = require('node:child_process')
const { hash } = require('./contract')
const ManualEdges = require('./ManualEdges')
const Logger = require('../Logger')

const OVERLAY_ROUTES = new Set(['album-rule-v1', 'v2-recognition', 'v2-human-acoustic'])

function resolveWorktreePaths() {
  const twoUp = Path.resolve(__dirname, '../..')
  const repoRoot = Path.basename(twoUp) === 'dist-server' ? Path.resolve(twoUp, '..') : twoUp
  const worktreeRoot = Path.resolve(repoRoot, '..')
  return { repoRoot, worktreeRoot }
}

class V2BoundaryBridge {
  constructor(manager, options = {}) {
    this.manager = manager
    this.options = options
    const { worktreeRoot } = resolveWorktreePaths()
    this.worktreeRoot = worktreeRoot
    this.enabled = options.enabled !== false && process.env.ABS_BOUNDARY_V2 !== '0'
    this.pythonPath =
      options.python ||
      process.env.ABS_BOUNDARY_V2_PYTHON ||
      process.env.ABS_BOUNDARY_FUNASR_PYTHON ||
      Path.join(worktreeRoot, 'env/funasr-venv/bin/python')
    this.workerPath =
      options.worker ||
      process.env.ABS_BOUNDARY_V2_WORKER ||
      Path.join(worktreeRoot, 'bridge/v2_boundary_worker.py')
    this.toolchainPath =
      options.toolchain ||
      process.env.ABS_BOUNDARY_V2_TOOLCHAIN ||
      Path.join(worktreeRoot, 'env/toolchain.json')
    this.modelsRoot = options.modelsRoot || process.env.ABS_BOUNDARY_FUNASR_MODELS || null
    const envFfmpeg = Path.join(worktreeRoot, 'env/bin/ffmpeg')
    this.ffmpegPath =
      options.ffmpeg ||
      manager?.options?.ffmpeg ||
      process.env.FFMPEG_PATH ||
      (fsSync.existsSync(envFfmpeg) ? envFfmpeg : null)
    this.threads = Number(options.threads || process.env.ABS_BOUNDARY_V2_THREADS || 4)
    this.idleMs = Number(options.idleMs || 120000)
    this.allowPhase1CacheSeed =
      options.allowPhase1CacheSeed !== false && process.env.ABS_BOUNDARY_V2_SEED !== '0'

    this.child = null
    this.stdoutBuffer = ''
    this.stderrTail = []
    this.nextRequestId = 1
    this.pending = new Map()
    this.idleTimer = null
    this.cachedIdentity = null
  }

  get configured() {
    return Boolean(
      this.enabled &&
      this.pythonPath &&
      this.workerPath &&
      fsSync.existsSync(this.pythonPath) &&
      fsSync.existsSync(this.workerPath)
    )
  }

  canUseForBook(item) {
    if (!this.configured || this.manager?.closed || item?.mediaType !== 'book') return false
    const tracks = item.getTrackList?.(null) || []
    if (!tracks.length) return false
    return tracks.every(
      (t) => typeof t?.metadata?.path === 'string' && t.metadata.path.length > 0 && fsSync.existsSync(t.metadata.path)
    )
  }

  bookCacheKey(bookId) {
    return 'v2-book-cache-' + crypto.createHash('sha256').update(String(bookId), 'utf8').digest('hex').slice(0, 24)
  }

  bookCachePath(bookId) {
    return Path.join(this.manager.directory, this.bookCacheKey(bookId) + '.json')
  }

  async readBookCache(bookId, expectedAssetRevision = null) {
    try {
      const data = JSON.parse(await fs.readFile(this.bookCachePath(bookId), 'utf8'))
      if (data?.schemaVersion !== 'v2-book-cache-1' || data.bookId !== bookId) return null
      if (expectedAssetRevision && data.assetRevision !== expectedAssetRevision) return null
      return data
    } catch (err) {
      if (err.code === 'ENOENT') return null
      return null
    }
  }

  async readCachedAssist(item, chapter, source = null) {
    const bookCache = await this.readBookCache(item.id, source?.assetRevision || null)
    if (!bookCache) return null
    const uid = chapter.id
    const asrMap = bookCache.asr || {}
    const l1EdgesMap = bookCache.l1?.edges || {}
    const transcripts = []
    for (const kind of ['intro', 'outro']) {
      const ek = `${uid}:${kind}`
      const rec = asrMap[ek]
      if (!rec) continue
      const stageUsed = String(rec.stageUsed || 'sensevoice-small')
      transcripts.push({
        id: String(rec.cacheId || 'v2-asr-' + hash([uid, kind, rec.start, rec.end]).slice(0, 20)),
        unitId: uid,
        chapterId: chapter.chapterId,
        kind,
        start: Number(rec.start),
        end: Number(rec.end),
        duration: Number(rec.duration),
        text: String(rec.text || ''),
        spacedText: String(rec.spacedText || ''),
        provider: `${stageUsed}-v2-local`,
        modelId: String(rec.modelIdentities?.[stageUsed]?.modelId || `${stageUsed}-v2`),
        alignmentValid: rec.alignmentValid !== false,
        reason: `v2 VAD-segmented ASR (${stageUsed}, ${(rec.vadSegments || []).length} speech segments)`,
        words: Array.isArray(rec.words) ? rec.words : [],
        vadSegments: Array.isArray(rec.vadSegments) ? rec.vadSegments : []
      })
    }
    const l1Edges = {
      intro: l1EdgesMap[`${uid}:intro`] || null,
      outro: l1EdgesMap[`${uid}:outro`] || null
    }
    return { transcripts, l1Edges, predictionRows: null }
  }

  isRecognizeRunning() {
    for (const entry of this.pending.values()) {
      if (entry.op === 'recognize_book') return true
    }
    return false
  }

  buildBookPayload(item, model, source) {
    const tracks = (item.getTrackList(null) || []).map((t, index) => ({
      index: Number.isFinite(t.index) ? t.index : index + 1,
      ino: String(t.ino || t.index || index + 1),
      startOffset: Number(t.startOffset || 0),
      duration: Number(t.duration || 0),
      path: String(t.metadata?.path || ''),
      filename: String(t.metadata?.filename || Path.basename(t.metadata?.path || ''))
    }))
    const units = (model.units || []).map((u) => ({
      unitId: u.id,
      chapterId: u.chapterId,
      version: u.version,
      index: u.index,
      title: u.title || '',
      start: u.start,
      end: u.end,
      eligible: u.eligible !== false,
      parts: (u.parts || []).map((p) => ({
        fileId: String(p.fileId),
        filePath: String(p.track?.metadata?.path || ''),
        filename: String(p.track?.metadata?.filename || ''),
        trackStartOffset: Number(p.track?.startOffset ?? 0),
        trackDuration: Number(p.track?.duration ?? 0),
        start: p.start,
        end: p.end,
        fileStart: p.fileStart,
        fileEnd: p.fileEnd
      }))
    }))
    return {
      bookId: item.id,
      title: item.media?.metadata?.title || item.title || '',
      assetRevision: source.assetRevision,
      geometryRevision: model.geometryRevision,
      duration: source.duration,
      tracks,
      units
    }
  }

  extractManualOverrides(item, model, source, manual, bookCache = null) {
    if (!manual || manual.assetRevision !== source.assetRevision) {
      return { lockedEdges: {}, humanReferences: [], negativeTexts: [] }
    }
    const lockedEdges = {}
    const humanReferences = []
    const negativeTexts = []
    for (const unit of model.units || []) {
      for (const kind of ['intro', 'outro']) {
        if (!ManualEdges.locked(manual, unit, kind)) continue
        const state = ManualEdges.state(manual, unit, kind)
        const marks = (manual.segments || []).filter(
          (s) =>
            !OVERLAY_ROUTES.has(s.evidence?.route) &&
            s.kind === kind &&
            s.reviewStatus === 'approved' &&
            s.start >= unit.start - 1e-6 &&
            s.end <= unit.end + 1e-6 &&
            (!s.chapterId || (s.chapterId === unit.chapterId && s.chapterVersion === unit.version))
        )
        const status = state?.status === 'none' ? 'none' : marks.length ? 'present' : 'none'
        const ek = unit.id + ':' + kind
        lockedEdges[ek] = {
          status,
          ranges: marks.map((m) => ({ start: m.start, end: m.end })),
          reviewerId: state?.reviewerId || null
        }
        if (!state?.legacy && status === 'present' && marks.length === 1) {
          const refId = 'human-ref-' + hash([item.id, unit.version, kind, marks[0].start, marks[0].end]).slice(0, 24)
          humanReferences.push({
            id: refId,
            unitId: unit.id,
            kind,
            start: marks[0].start,
            end: marks[0].end
          })
        } else if (!state?.legacy && status === 'none') {
          const negTxt = bookCache?.asr?.[ek]?.text || ''
          if (negTxt.length >= 12) negativeTexts.push(negTxt)
        }
      }
    }
    return { lockedEdges, humanReferences, negativeTexts: [...new Set(negativeTexts)] }
  }

  normalizeResults(res, model) {
    const unitById = new Map((model.units || []).map((u) => [u.id, u]))
    const rowByEdgeKey = new Map((res.rows || []).map((r) => [(r.edgeKey || r.unitId + ':' + r.kind), r]))

    const hits = []
    for (const seg of res.segments || []) {
      if (seg.evidence?.route === 'manual-chapter-edit') continue
      const unit = unitById.get(seg.unitId)
      if (!unit) continue
      const ek = seg.unitId + ':' + seg.kind
      const row = rowByEdgeKey.get(ek)
      const route = seg.evidence?.route === 'v2-human-acoustic' ? 'v2-human-acoustic' : 'v2-recognition'
      const rawRuleId = seg.evidence?.ruleId || null
      const anchor =
        seg.evidence?.anchor ||
        row?.coreRange ||
        row?.match?.anchor || { start: seg.start, end: seg.end }
      const extensionReasons = Array.isArray(seg.evidence?.extensionReasons)
        ? seg.evidence.extensionReasons
        : seg.evidence?.reason
          ? [seg.evidence.reason]
          : []
      const humanRefId =
        route === 'v2-human-acoustic' && typeof rawRuleId === 'string' && rawRuleId.startsWith('human-acoustic-')
          ? rawRuleId.slice('human-acoustic-'.length)
          : typeof rawRuleId === 'string' && rawRuleId.startsWith('rule-human-')
            ? seg.evidence?.humanRefId || null
            : null

      const clampedStart = Math.max(unit.start, Number(seg.start))
      const clampedEnd = Math.min(unit.end, Number(seg.end))
      if (!(clampedEnd > clampedStart)) continue
      hits.push({
        id: seg.id,
        chapterId: unit.chapterId,
        chapterVersion: unit.version,
        unitId: unit.id,
        unitVersion: unit.version,
        kind: seg.kind,
        start: clampedStart,
        end: clampedEnd,
        reviewStatus: 'approved',
        ruleId: rawRuleId,
        ruleVersion: seg.evidence?.ruleVersion ?? 1,
        evidence: {
          ...seg.evidence,
          route,
          ...(rawRuleId ? { ruleId: rawRuleId, ruleVersion: seg.evidence?.ruleVersion ?? 1 } : {}),
          anchor,
          extensionReasons,
          ...(humanRefId ? { humanRefId } : {}),
          approval: seg.evidence?.approval || 'v2-automatic-safe'
        }
      })
    }

    const rules = (res.rules || res.compiledRules || []).map((r) => ({
      id: r.id,
      version: r.version || 1,
      name: r.name || r.kind,
      kind: r.kind,
      mode: r.mode || 'syllables',
      expression: r.expression,
      ...(Number.isFinite(r.maxGapSyllables) ? { maxGapSyllables: r.maxGapSyllables } : {}),
      ...(r.allowM4bDrift !== undefined ? { allowM4bDrift: !!r.allowM4bDrift } : {}),
      referenceIds: Array.isArray(r.referenceIds) ? r.referenceIds : []
    }))

    const rows = (res.rows || []).map((r) => ({
      key: r.key || hash([r.unitId, r.kind]),
      edgeKey: r.edgeKey || r.unitId + ':' + r.kind,
      unitId: r.unitId,
      chapterId: r.chapterId,
      title: r.title || unitById.get(r.unitId)?.title || '',
      kind: r.kind,
      status: r.status,
      tier: r.tier || null,
      reason: r.status === 'present' ? null : r.reason || null,
      diagnosticReason: r.reason || null,
      range: r.range || null,
      match: r.match
        ? {
            ...r.match,
            ruleVersion: r.match.ruleVersion ?? 1,
            anchor: r.match.anchor || r.coreRange || r.range || { start: r.start, end: r.end },
            range: r.match.range || r.range || { start: r.start, end: r.end },
            extensionReasons: Array.isArray(r.match.extensionReasons)
              ? r.match.extensionReasons
              : r.reason
                ? [r.reason]
                : []
          }
        : null,
      ruleAttempts: r.ruleAttempts || []
    }))

    return {
      hits,
      rules,
      references: res.references || [],
      rows,
      counts: res.counts || {
        present: rows.filter((r) => r.status === 'present').length,
        none: rows.filter((r) => r.status === 'none').length,
        manual: rows.filter((r) => r.status === 'manual-locked').length,
        unresolved: rows.filter((r) => r.status === 'unresolved').length,
        conflict: rows.filter((r) => r.status === 'conflict').length
      }
    }
  }

  _resetIdleTimer() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
    if (!this.child || this.pending.size > 0) return
    this.idleTimer = setTimeout(() => {
      if (this.pending.size === 0) this._killWorker()
    }, this.idleMs)
    this.idleTimer.unref?.()
  }

  _ensureWorker() {
    if (this.manager?.closed) throw Error('Boundary worker closed')
    if (!this.configured) throw Error('v2 boundary worker is not configured')
    if (this.child && !this.child.killed && this.child.exitCode === null) return this.child

    const args = [this.workerPath, '--threads', String(this.threads), '--nice', '10']
    if (this.toolchainPath && fsSync.existsSync(this.toolchainPath)) {
      args.push('--toolchain', this.toolchainPath)
    }
    if (this.modelsRoot && fsSync.existsSync(this.modelsRoot)) {
      args.push('--models-root', this.modelsRoot)
    }
    if (this.ffmpegPath) {
      args.push('--ffmpeg', this.ffmpegPath)
    }

    const child = spawn(this.pythonPath, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        PYTHONUNBUFFERED: '1',
        HF_HUB_OFFLINE: '1',
        TRANSFORMERS_OFFLINE: '1'
      }
    })
    this.child = child
    this.stdoutBuffer = ''
    this.stderrTail = []

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      this.stdoutBuffer += chunk
      let nl = this.stdoutBuffer.indexOf('\n')
      while (nl >= 0) {
        const line = this.stdoutBuffer.slice(0, nl).trim()
        this.stdoutBuffer = this.stdoutBuffer.slice(nl + 1)
        if (line) this._handleLine(line)
        nl = this.stdoutBuffer.indexOf('\n')
      }
    })

    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => {
      const lines = chunk.split('\n').filter(Boolean)
      for (const l of lines) {
        this.stderrTail.push(l.slice(0, 500))
        if (this.stderrTail.length > 30) this.stderrTail.shift()
      }
    })

    const failPending = (reason, terminateChild = false) => {
      if (this.child === child) this.child = null
      if (terminateChild && child && !child.killed) {
        try { child.stdin?.destroy() } catch {}
        try { child.kill('SIGTERM') } catch {}
      }
      for (const [, entry] of this.pending) {
        clearTimeout(entry.timer)
        entry.reject(Error(reason))
      }
      this.pending.clear()
    }

    child.stdin.on('error', (err) => {
      if (err && (err.code === 'EPIPE' || err.code === 'ERR_STREAM_DESTROYED')) {
        Logger.warn(`[V2BoundaryBridge] worker stdin closed (${err.code}); failing pending requests cleanly`)
      } else {
        Logger.error(`[V2BoundaryBridge] worker stdin error: ${err?.message || err}`)
      }
      failPending('v2 boundary worker stdin error: ' + (err?.message || 'EPIPE'), true)
    })
    child.stdout.on('error', (err) => {
      Logger.warn(`[V2BoundaryBridge] worker stdout error: ${err?.message || err}`)
    })
    child.stderr.on('error', (err) => {
      Logger.warn(`[V2BoundaryBridge] worker stderr error: ${err?.message || err}`)
    })

    child.on('error', (err) => {
      failPending('v2 boundary worker spawn error: ' + err.message)
    })
    child.on('close', (code, signal) => {
      if (this.pending.size > 0) {
        const tail = this.stderrTail.slice(-4).join(' | ')
        failPending(`v2 boundary worker exited (${code ?? signal})${tail ? ': ' + tail : ''}`)
      } else if (this.child === child) {
        this.child = null
      }
    })

    return child
  }

  _handleLine(line) {
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    const entry = this.pending.get(msg.requestId)
    if (!entry) return
    if (msg.type === 'progress') {
      entry.refreshTimeout?.()
      if (typeof entry.onProgress === 'function') {
        try {
          entry.onProgress(msg)
        } catch {}
      }
      return
    }
    clearTimeout(entry.timer)
    this.pending.delete(msg.requestId)
    this._resetIdleTimer()
    if (msg.ok) entry.resolve(msg)
    else entry.reject(Error(msg.error || 'v2 boundary worker operation failed'))
  }

  request(op, payload = {}, options = {}) {
    return new Promise((resolve, reject) => {
      if (op !== 'recognize_book' && this.isRecognizeRunning()) {
        const busyErr = Error(`v2 boundary worker busy with recognition (${op})`)
        busyErr.status = 409
        busyErr.code = 'V2_WORKER_BUSY'
        return reject(busyErr)
      }
      let child
      try {
        child = this._ensureWorker()
      } catch (err) {
        return reject(err)
      }
      if (this.idleTimer) {
        clearTimeout(this.idleTimer)
        this.idleTimer = null
      }
      const requestId = this.nextRequestId++
      const defaultRecognizeTimeout = Number(process.env.ABS_BOUNDARY_V2_RECOGNIZE_TIMEOUT_MS || 600000)
      const timeoutMs = Number(options.timeoutMs || (op === 'recognize_book' ? defaultRecognizeTimeout : 120000))
      const armTimer = () => {
        const t = setTimeout(() => {
          this.pending.delete(requestId)
          if (op === 'recognize_book' || !this.isRecognizeRunning()) {
            this._killWorker()
          }
          reject(Error(`v2 boundary worker timeout (${op})`))
        }, timeoutMs)
        t.unref?.()
        return t
      }
      const entry = {
        op,
        resolve,
        reject,
        timer: armTimer(),
        refreshTimeout: () => {
          clearTimeout(entry.timer)
          entry.timer = armTimer()
        },
        onProgress: options.onProgress || null
      }
      this.pending.set(requestId, entry)

      const message = JSON.stringify({
        allowPhase1CacheSeed: this.allowPhase1CacheSeed,
        ...payload,
        requestId,
        op
      })
      if (!child.stdin || child.stdin.destroyed || child.stdin.writable === false) {
        clearTimeout(entry.timer)
        this.pending.delete(requestId)
        return reject(Error(`v2 boundary worker stdin unavailable (${op})`))
      }
      child.stdin.write(message + '\n', 'utf8', (err) => {
        if (err && this.pending.has(requestId)) {
          clearTimeout(entry.timer)
          this.pending.delete(requestId)
          reject(err)
        }
      })
    })
  }

  async identity() {
    if (this.cachedIdentity) return this.cachedIdentity
    const res = await this.request('identity', {}, { timeoutMs: 30000 })
    this.cachedIdentity = res
    return res
  }

  async recognizeBook(params, onProgress = null) {
    await fs.mkdir(this.manager.directory, { recursive: true })
    const timeoutMs = Number(process.env.ABS_BOUNDARY_V2_RECOGNIZE_TIMEOUT_MS || 600000)
    return this.request('recognize_book', { cacheDir: this.manager.directory, ...params }, { onProgress, timeoutMs })
  }

  async assistChapter(params) {
    await fs.mkdir(this.manager.directory, { recursive: true })
    return this.request('assist_chapter', { cacheDir: this.manager.directory, ...params }, { timeoutMs: 120000 })
  }

  async matchRules(params) {
    await fs.mkdir(this.manager.directory, { recursive: true })
    return this.request('match_rules', { cacheDir: this.manager.directory, ...params }, { timeoutMs: 60000 })
  }

  async inducePrompt(params) {
    await fs.mkdir(this.manager.directory, { recursive: true })
    return this.request('induce_prompt', { cacheDir: this.manager.directory, ...params }, { timeoutMs: 60000 })
  }

  _killWorker() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
    const child = this.child
    this.child = null
    if (child && !child.killed) {
      try {
        child.stdin?.destroy()
      } catch {}
      try {
        child.kill('SIGTERM')
      } catch {}
    }
  }

  close() {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer)
      entry.reject(Error('Boundary worker closed'))
    }
    this.pending.clear()
    this._killWorker()
  }
}

module.exports = { V2BoundaryBridge, OVERLAY_ROUTES, resolveWorktreePaths }
