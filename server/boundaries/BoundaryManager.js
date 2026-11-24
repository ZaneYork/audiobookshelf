const fs = require('node:fs/promises')
const Path = require('node:path')
const { spawn } = require('node:child_process')
const { hash, revision, validate } = require('./contract')
const { Worker } = require('node:worker_threads')
const Logger = require('../Logger')

class BoundaryManager {
  constructor(directory, options = {}) {
    this.directory = directory
    this.options = options
    this.jobs = new Map()
    this.running = false
    this.templates = new Map()
    this.closed = false
    this.child = null
    this.worker = null
    this.activeJob = null
    this.featureWrites = 0
    this.writes = new Map()
    this.generations = new Map()
    this.llm = new (require('./LlmSettings').LlmSettings)(this)
    this.intelligence = this.llm // One persisted connection, including the existing saved key.
    this.sourceIdentity = new (require('./SourceIdentity').SourceIdentity)(this)
    this.v2Bridge = new (require('./V2BoundaryBridge').V2BoundaryBridge)(this, options.v2 || {})
    this.automatic = new (require('./AutomaticBookManager').AutomaticBookManager)(this, options.autoAsr || { binary: process.env.ABS_BOUNDARY_ASR_BINARY, model: process.env.ABS_BOUNDARY_ASR_MODEL, ffmpeg: options.ffmpeg, language: process.env.ABS_BOUNDARY_ASR_LANGUAGE,
      tiered: process.env.ABS_BOUNDARY_FUNASR_PYTHON && process.env.ABS_BOUNDARY_FUNASR_WORKER && process.env.ABS_BOUNDARY_FUNASR_MODELS ? { python: process.env.ABS_BOUNDARY_FUNASR_PYTHON, worker: process.env.ABS_BOUNDARY_FUNASR_WORKER, modelsRoot: process.env.ABS_BOUNDARY_FUNASR_MODELS } : null })
    this.albumRules = new (require('./AlbumRules').AlbumRules)(this)
    this.bookRecognition = new (require('./BookRecognitionWorkflow').BookRecognitionWorkflow)(this,options.bookRecognition)
  }
  key(itemId, episodeId) {
    return hash([itemId, episodeId || null])
  }
  file(key) {
    return Path.join(this.directory, key + '.json')
  }
  async read(key) {
    try {
      return JSON.parse(await fs.readFile(this.file(key), 'utf8'))
    } catch (e) {
      if (e.code === 'ENOENT') return null
      throw e
    }
  }
  // Serialize commits for a key. Manual updates and detector results share this lock.
  async transact(key, update) {
    const previous = this.writes.get(key) || Promise.resolve()
    const operation = previous
      .catch(() => {})
      .then(async () => {
        const value = await update(await this.read(key))
        if (value === undefined) return
        await fs.mkdir(this.directory, { recursive: true })
        const temp = this.file(key) + '.tmp'
        await fs.writeFile(temp, JSON.stringify(value), { mode: 0o600 })
        await fs.chmod(temp, 0o600)
        await fs.rename(temp, this.file(key))
      })
    this.writes.set(key, operation)
    try {
      await operation
    } finally {
      if (this.writes.get(key) === operation) this.writes.delete(key)
    }
  }
  async write(key, value) {
    await this.transact(key, () => value)
  }
  async commitDetector(job, value) {
    await this.transact(job.key, async (latest) => {
      if (this.closed || (this.generations.get(job.key) || 0) !== job.generation) return
      if (latest?.origin === 'manual' && latest.assetRevision === value.assetRevision) {
        if (!job.allowManualMerge) return
        // Later current/next analysis may add pending candidates. It may never
        // replace an edited/rejected/approved interval or enable any new skip.
        const segments = [...latest.segments, ...value.segments.filter(s => !latest.segments.some(old => old.id === s.id || (old.start < s.end && s.start < old.end)))].slice(0, 10000)
        return { ...latest, segments, templateRevision: value.templateRevision, analyzedFileIds: value.analyzedFileIds, manifestRevision: hash([latest.assetRevision, latest.enabled, segments]) }
      }
      if (latest?.origin === 'manual' && latest.assetRevision !== value.assetRevision) {
        await this.write('history-' + hash([job.key, latest.assetRevision, latest.manifestRevision]), latest)
      }
      return value
    })
  }
  envelope(tracks) {
    return { assetRevision: revision(tracks), duration: tracks.reduce((sum, t) => sum + t.duration, 0) }
  }
  async sourceEnvelope(tracks, currentTime = 0, all = false) { return this.sourceIdentity.envelope(tracks, currentTime, all) }
  async get(item, episodeId = null, priority = 10, currentTime = 0, review = false, user = null) {
    const tracks = item.getTrackList(episodeId),
      { assetRevision, duration } = await this.sourceEnvelope(tracks, currentTime, review)
    {
      let manual = await this.read(this.key(item.id, episodeId))
      if (manual?.origin === 'manual' && manual.assetRevision === assetRevision && (review || manual.enabled)) {
        if (review) return manual
        if (item.mediaType === 'book' && !episodeId) {
          if(manual.chapterEdits||manual.edgeEdits){const snapshot=await require('./ChapterReview').snapshot(this,item,manual,episodeId);manual={...manual,segments:snapshot.segments,manifestRevision:snapshot.manifestRevision}}
          else manual=await this.albumRules.overlay(item,manual)
        }
        if (user && !episodeId && item.mediaType === 'book') {
          const preference = await this.automatic.preference(item, user)
          const book = await this.automatic.bookSettings(item)
          const enabled = preference?.enabled === true && book.enabled
          return { ...manual, enabled, manifestRevision: hash([manual.manifestRevision, preference?.revision || '', book.revision, enabled]), automatic: { enabled: preference?.enabled === true } }
        }
        return manual
      }
    }
    if (!review && user) {
      if(item.mediaType==='book'&&!episodeId){const cached=await this.albumRules.playbackManifest(item,{assetRevision,duration},user);if(cached)return cached}
      const automatic = await this.automatic.manifest(item, user, episodeId, currentTime, { assetRevision, duration })
      if (automatic) return item.mediaType==='book' && !episodeId ? this.albumRules.overlay(item,automatic) : automatic
    }
    const key = this.key(item.id, episodeId)
    const record = await this.read(key)
    const templates = (await this.read('templates-' + hash(item.id))) || []
    templates.forEach((t) => this.templates.set(t.id, t))
    const current = Math.max(
      0,
      tracks.findIndex((t) => currentTime >= t.startOffset && currentTime < t.startOffset + t.duration)
    )
    const requested = tracks.slice(current, current + 2).map((t) => t.ino || String(t.index))
    const templateRevision = hash(templates)
    const sameSource = record?.assetRevision === assetRevision
    if (sameSource && (record.templateRevision === templateRevision && requested.every((id) => record.analyzedFileIds?.includes(id)))) return record
    if (this.options.enabled) this.enqueue(key, { itemId: item.id, episodeId, sourceTracks: tracks, tracks: tracks.slice(current, current + 2), assetRevision, duration, currentTime, templates, templateRevision }, priority)
    if (sameSource && record.origin === 'manual') return record
    return { version: 1, enabled: false, state: this.options.enabled ? 'pending' : 'unknown', assetRevision, duration, manifestRevision: '', segments: [] }
  }
  async put(item, episodeId, manifest) {
    const { assetRevision, duration } = await this.sourceEnvelope(item.getTrackList(episodeId), 0, true)
    if (manifest.assetRevision !== assetRevision) { const error = new Error('Source changed; reload before saving'); error.status = 409; throw error }
    const result = validate(manifest, assetRevision, duration)
    result.itemId = item.id
    result.episodeId = episodeId || null
    result.origin = 'manual'
    const key = this.key(item.id, episodeId)
    await this.transact(key, latest => {
      if (manifest.expectedManifestRevision !== undefined && manifest.expectedManifestRevision !== (latest?.assetRevision === assetRevision ? latest.manifestRevision : '')) {
        const error = new Error('Review changed; reload before saving'); error.status = 409; throw error
      }
      this.generations.set(key, (this.generations.get(key) || 0) + 1)
      this.jobs.delete(key)
      if (latest?.assetRevision === assetRevision) {
        result.templateRevision = latest.templateRevision
        result.analyzedFileIds = latest.analyzedFileIds
        if(latest.chapterEdits)result.chapterEdits = latest.chapterEdits
        if(latest.edgeEdits)result.edgeEdits = latest.edgeEdits
      }
      return result
    })
    return result
  }
  async addTemplate(item, episodeId, input) {
    const existingTemplates = await this.read('templates-' + hash(item.id)) || []
    if (existingTemplates.length >= 64) throw Error('Template capacity exceeded')
    if (!['intro', 'outro'].includes(input.kind) || !Number.isFinite(input.start) || !Number.isFinite(input.end) || input.start < 0 || input.end - input.start < 2 || input.end - input.start > 30) throw Error('Invalid template')
    const track = item.getTrackList(episodeId).find((t) => t.ino === input.fileId)
    if (!track || input.end > track.duration) throw Error('Template source missing')
    if (input.assetRevision !== undefined && input.assetRevision !== (await this.sourceEnvelope(item.getTrackList(episodeId), 0, true)).assetRevision) {
      const error = new Error('Source changed; reload before creating a template'); error.status = 409; throw error
    }
    const sourceProof = await this.sourceIdentity.inspect(track)
    const id = hash([item.id, revision([track]), sourceProof, input.kind, input.start, input.end])
    this.enqueue('template-' + id, { template: { id, groupId: item.id, kind: input.kind, sourcePath: track.metadata.path, sourceSignature: sourceProof.signature }, track, start: input.start, duration: input.end - input.start }, 5)
    return { state: 'pending', templateId: id }
  }
  enqueue(key, input, priority) {
    const queued = this.jobs.get(key)
    if (input.automatic && queued?.input.automatic && queued.input.assetRevision === input.assetRevision && queued.input.templateRevision === input.templateRevision) {
      const expansions = new Map()
      for (const request of [...(queued.input.expansions || []), ...(input.expansions || [])]) {
        const id = request.unitId + ':' + request.kind
        if (!expansions.has(id) || expansions.get(id).seconds < request.seconds) expansions.set(id, request)
      }
      input = { ...input, expansions: [...expansions.values()].slice(0, 10) }
      input.requestIds = [...(input.requestIds || []), ...input.expansions.map(request => hash(request))]
    }
    const currentId = input.tracks?.find((t) => input.currentTime >= t.startOffset && input.currentTime < t.startOffset + t.duration)?.ino
    const signature = hash([input.assetRevision, input.templateRevision, currentId, input.template?.id, input.requestIds])
    if (this.activeJob?.key === key && this.activeJob.signature === signature) return
    const old = this.jobs.get(key)
    if (!old && this.jobs.size >= (this.options.maxQueuedJobs || 64)) throw Error('Boundary queue capacity exceeded')
    this.jobs.set(key, { key, input, signature, generation: this.generations.get(key) || 0, priority: Math.min(old?.priority ?? Infinity, priority) })
    if (!this.running) setImmediate(() => this.drain().catch(() => Logger.warn('[BoundaryManager] Background cache unavailable; playback remains enabled')))
  }
  async drain() {
    if (this.running || this.closed) return
    this.running = true
    try {
      while (this.jobs.size && !this.closed) {
        const job = [...this.jobs.values()].sort((a, b) => a.priority - b.priority)[0]
        this.jobs.delete(job.key)
        this.activeJob = job
        try {
          await this.analyze(job)
        } catch (error) {
          if (job.input.automatic) await this.automatic.failure(job, error)
          else if (!job.input.template) await this.commitDetector(job, { version: 1, state: 'error', enabled: false, assetRevision: job.input.assetRevision, duration: job.input.duration, segments: [], manifestRevision: '' })
        }
        this.activeJob = null
        // Yield to playback/API work between jobs; one decoder at a time, low OS priority.
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
    } finally {
      this.running = false
      this.activeJob = null
    }
  }
  async pruneFeatures() {
    const names = (await fs.readdir(this.directory)).filter((name) => /^features-[a-f0-9]{64}\.json$/.test(name))
    const limit = this.options.featureCacheFiles || 512
    if (names.length <= limit) return
    const files = await Promise.all(names.map(async (name) => ({ name, time: (await fs.stat(Path.join(this.directory, name))).mtimeMs })))
    files.sort((a, b) => b.time - a.time)
    await Promise.all(files.slice(limit).map((file) => fs.unlink(Path.join(this.directory, file.name))))
  }
  async compute(action, input, transferList = []) {
    if (this.closed) throw Error('Boundary worker closed')
    return new Promise((resolve, reject) => {
      const worker = new Worker(Path.join(__dirname, 'fingerprint-worker.js'), { workerData: { action, ...input }, transferList })
      this.worker = worker
      const timer = setTimeout(() => {
        worker.terminate()
        reject(Error('fingerprint timeout'))
      }, 10000)
      worker.once('message', resolve)
      worker.once('error', reject)
      worker.once('exit', (code) => {
        clearTimeout(timer)
        if (this.worker === worker) this.worker = null
        if (code !== 0) reject(Error('fingerprint worker terminated'))
      })
    })
  }
  async decode(track, side, range = null) {
    const duration = range?.duration ?? Math.min(this.options.windowSeconds || 30, track.duration)
    const start = range?.start ?? (side === 'intro' ? 0 : Math.max(0, track.duration - duration))
    const proof = await this.sourceIdentity.inspect(track)
    const key = hash([track.ino, proof, track.duration, start, duration, 'pcm8k-fingerprint-v1'])
    const cached = await this.read('features-' + key)
    if (cached) return { start, features: cached.features }
    const result = await new Promise((resolve, reject) => {
      const binary = this.options.ffmpeg || process.env.FFMPEG_PATH || this.v2Bridge?.ffmpegPath || 'ffmpeg'
      // Arguments are passed directly; request input never supplies a path or shell command.
      const args = ['-v', 'error', '-nostdin', '-ss', String(start), '-i', track.metadata.path, '-t', String(duration), '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', 'pipe:1']
      const child = process.platform === 'win32' ? spawn(binary, args, { stdio: ['ignore', 'pipe', 'ignore'] }) : spawn('/usr/bin/nice', ['-n', '10', binary, ...args], { stdio: ['ignore', 'pipe', 'ignore'] })
      this.child = child
      const chunks = []
      let bytes = 0
      const timer = setTimeout(() => {
        child.kill()
        reject(Error('decode timeout'))
      }, 60000)
      child.stdout.on('data', (b) => {
        bytes += b.length
        if (bytes > 8000 * 2 * duration + 64000) {
          child.kill()
          reject(Error('decode output exceeded bound'))
        } else chunks.push(b)
      })
      child.on('error', (e) => {
        clearTimeout(timer)
        reject(e)
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        this.child = null
        if (code !== 0) return reject(Error('decode failed'))
        resolve(Buffer.concat(chunks))
      })
    })
    const buffer = Uint8Array.from(result).buffer
    const features = await this.compute('fingerprint', { buffer }, [buffer])
    await this.write('features-' + key, { features })
    if (++this.featureWrites % 64 === 0) await this.pruneFeatures()
    return { start, features }
  }
  async analyze(job) {
    if (job.input.automatic) return this.automatic.process(job)
    const { input, key } = job
    if (input.template) {
      const { features } = await this.decode(input.track, input.template.kind, { start: input.start, duration: input.duration })
      if (input.template.sourceSignature && (await this.sourceIdentity.inspect(input.track)).signature !== input.template.sourceSignature) return
      const template = { ...input.template, features }
      const groupKey = 'templates-' + hash(template.groupId)
      const group = (await this.read(groupKey)) || []
      await this.write(groupKey, [...group.filter((t) => t.id !== template.id), template])
      this.templates.set(template.id, template)
      return
    }
    const existing = await this.read(key)
    const segments = existing?.assetRevision === input.assetRevision ? (existing.segments || []).slice() : []
    const current = input.tracks.findIndex((t) => input.currentTime >= t.startOffset && input.currentTime < t.startOffset + t.duration)
    const ordered = input.tracks.slice(Math.max(0, current), Math.max(0, current) + 2)
    const validTemplates = []
    for (const template of input.templates || []) {
      if (template.sourceSignature && (await this.sourceIdentity.inspect({ metadata: { path: template.sourcePath } })).signature !== template.sourceSignature) continue
      validTemplates.push(template)
    }
    // Current tail and next head first. Remaining tracks stay unanalysed and playable.
    for (const track of ordered)
      for (const side of ['outro', 'intro']) {
        if (this.closed) return
        if (!input.templates?.length) continue
        const templates = validTemplates.filter((template) => template.kind === side && template.groupId === input.itemId)
        if (!templates.length) continue
        const { start, features } = await this.decode(track, side)
        const hits = await this.compute('match', { features, templates })
        for (const hit of hits) {
          const template = templates.find((template) => template.id === hit.templateId)
          const from = track.startOffset + start + hit.offset,
            to = from + hit.length
          if (from < 0 || to > input.duration || to - from >= input.duration) continue
          const segmentId = hash([track.ino, template.id, from, to])
          if (segments.length >= 10000) continue
          if (segments.some((s) => s.id === segmentId)) continue
          segments.push({ id: segmentId, fileId: track.ino, sourceStart: start + hit.offset, sourceEnd: start + hit.offset + hit.length, start: from, end: to, kind: side, reviewStatus: 'pending', evidence: { templateId: template.id, score: hit.score, detectorVersion: 'pcm8k-fingerprint-v1' } })
        }
      }
    if (input.sourceTracks && (await this.sourceEnvelope(input.sourceTracks, input.currentTime)).assetRevision !== input.assetRevision) return
    job.allowManualMerge = true
    await this.commitDetector(job, {
      version: 1,
      itemId: input.itemId,
      episodeId: input.episodeId,
      assetRevision: input.assetRevision,
      duration: input.duration,
      enabled: false,
      state: segments.length ? 'review' : 'unknown',
      manifestRevision: hash(segments),
      segments,
      origin: 'detector',
      templateRevision: input.templateRevision,
      analyzedFileIds: [...new Set([...(existing?.assetRevision === input.assetRevision ? existing.analyzedFileIds || [] : []), ...ordered.map((t) => t.ino || String(t.index))])]
    })
  }
  close() {
    this.closed = true
    this.v2Bridge?.close()
    this.albumRules?.close()
    this.jobs.clear()
    this.child?.kill()
    this.automatic.tiered?.close()
    this.llm.close()
    this.worker?.terminate()
  }
}
let singleton
function getBoundaryManager() {
  if (!singleton) singleton = new BoundaryManager(Path.join(global.MetadataPath, 'boundaries'), { enabled: process.env.ABS_BOUNDARY_ANALYSIS === '1' })
  return singleton
}
function closeBoundaryManager() {
  singleton?.close()
  singleton = null
}
module.exports = { BoundaryManager, getBoundaryManager, closeBoundaryManager }
