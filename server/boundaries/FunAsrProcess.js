const fs = require('node:fs/promises')
const Path = require('node:path')
const { spawn } = require('node:child_process')
const { run } = require('./LocalAsr')
const STAGES = ['sensevoice-small', 'paraformer-zh']
// One serial low-priority local process. Model identity is obtained before
// reserving inference work; no model aliases or remote execution are accepted.
class FunAsrProcess {
  constructor(options, owner) {
    this.options = options
    this.owner = owner
    this.sequence = 0
    this.pending = null
    this.requestQueue = Promise.resolve()
    this.closed = false
    this.inferenceCalls = 0
    this.identityStamps = new Map()
  }
  get configured() { return !!this.options.python && !!this.options.worker && !!this.options.modelsRoot }
  start() {
    if (this.child) return
    if (this.closed || this.owner.closed || !this.configured) throw Error('Local tiered ASR unavailable')
    const args = [this.options.worker, '--models-root', this.options.modelsRoot, '--threads', '4']
    if (this.options.diagnoseCif === true) args.push('--diagnose-cif')
    const child = process.platform === 'win32'
      ? spawn(this.options.python, args, { stdio: ['pipe', 'pipe', 'pipe'] })
      : spawn('/usr/bin/nice', ['-n', '10', this.options.python, ...args], { stdio: ['pipe', 'pipe', 'pipe'] })
    this.child = child
    let buffer = ''
    child.stderr.on('data', () => {}) // drain toolkit output; never return it to UI
    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString()
      if (Buffer.byteLength(buffer) > 1024 * 1024) return this.stop(Error('ASR response bound'))
      let newline
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1)
        try {
          const value = JSON.parse(line), pending = this.pending
          if (!pending || value.requestId !== pending.id) throw Error('ASR response identity mismatch')
          this.pending = null; clearTimeout(pending.timer)
          value.error ? pending.reject(Error(value.error)) : pending.resolve(value)
        } catch (error) { this.stop(error) }
      }
    })
    child.on('error', (error) => this.stop(error))
    child.on('close', () => { if (this.child === child) this.stop(Error('Local ASR process ended')) })
  }
  stop(error = Error('Analysis closed')) {
    const pending = this.pending; this.pending = null
    if (pending) { clearTimeout(pending.timer); pending.reject(error) }
    const child = this.child; this.child = null; child?.kill()
  }
  close() { this.closed = true; this.stop() }
  request(stage, value) {
    if (!STAGES.includes(stage)) return Promise.reject(Error('Unknown local ASR model'))
    // Book workflows and review reads share this worker. Queue identities and
    // inference together; a failed request must not poison the next book.
    const operation = this.requestQueue.then(() => this.requestSerial(stage, value))
    this.requestQueue = operation.catch(() => {})
    return operation
  }
  async requestSerial(stage, value) {
    if (!STAGES.includes(stage) || this.pending) throw Error('Invalid or concurrent ASR request')
    this.start()
    return new Promise((resolve, reject) => {
      const id = ++this.sequence
      this.pending = { id, resolve, reject, timer: setTimeout(() => this.stop(Error('Local ASR timeout')), 180000) }
      this.child.stdin.write(JSON.stringify({ ...value, stage, requestId: id }) + '\n', (error) => { if (error) this.stop(error) })
    })
  }
  async identity(stage) {
    if (!STAGES.includes(stage)) throw Error('Unknown local ASR model')
    const directory = Path.join(this.options.modelsRoot, stage === 'sensevoice-small' ? 'FunAudioLLM-SenseVoiceSmall' : 'funasr-paraformer-zh')
    const manifest = JSON.parse(await fs.readFile(Path.join(directory, 'pinned-files.json'), 'utf8'))
    const files = [this.options.worker, this.options.python, Path.join(directory,'pinned-files.json'), ...manifest.files.map(row => Path.join(directory,row.file))]
    const alignmentHelper = Path.join(Path.dirname(this.options.worker), 'cif_alignment.py')
    try { await fs.access(alignmentHelper); files.push(alignmentHelper) } catch (error) { if (error.code !== 'ENOENT') throw error }
    if (Path.basename(this.options.worker) === 'local-ctc-align.py') files.push(Path.join(Path.dirname(this.options.worker), 'local-funasr-transcribe.py'))
    const stats = await Promise.all(files.map(file => fs.stat(file)))
    const stamp = JSON.stringify(stats.map(stat => [stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs]))
    if (this.identityStamps.has(stage) && this.identityStamps.get(stage) !== stamp) { this.stop(Error('Local model changed')); this.identityStamps.clear() }
    this.identityStamps.set(stage,stamp)
    return (await this.request(stage, { op: 'identity' })).modelId
  }
  async transcribe(stage, pcm, duration, directory) {
    const sampleRate = pcm.sampleRate || pcm.sourceClock?.sampleRate || 8000
    if (![8000,16000].includes(sampleRate) || !Number.isFinite(duration) || duration <= 0 || duration > 180 || pcm.length > duration * sampleRate * 2 + 64000) throw Error('Local ASR clip bound')
    const temporary = await fs.mkdtemp(Path.join(directory, 'tiered-asr-'))
    try {
      const raw = Path.join(temporary, 'clip.pcm'), wav = Path.join(temporary, 'clip.wav')
      await fs.writeFile(raw, pcm)
      await run(this.options.ffmpeg || process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-nostdin', '-f', 's16le', '-ar', String(sampleRate), '-ac', '1', '-i', raw, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wav], this.owner)
      this.inferenceCalls++
      const result = await this.request(stage, { path: wav })
      if (!result.realInference || !Number.isFinite(result.duration) || !result.modelId?.startsWith(stage + '-')) throw Error('Untrusted ASR result')
      // Retain genuine output for diagnosis/cache even when the file's stated
      // endpoint differs from decoded samples. Such a result cannot authorize
      // a cut; neither stretch timestamps nor repeatedly infer it for free.
      result.requestedDuration = duration
      result.decodedAlignment = { valid: result.alignmentValid, reason: result.alignmentReason }
      result.requestedDurationMatches = Math.abs(result.duration - duration) <= 0.02
      result.sourceClock = pcm.sourceClock || null
      result.sourceDurationMatches = pcm.sourceClock ? require('./DecodedSourceClock').verified(pcm.sourceClock, result.duration) : result.requestedDurationMatches
      if (!result.sourceDurationMatches) { result.alignmentValid = false; result.alignmentReason = 'decoded-source-duration-mismatch' }
      return result
    } finally { await fs.rm(temporary, { recursive: true, force: true }) }
  }
}
module.exports = { FunAsrProcess, STAGES }
