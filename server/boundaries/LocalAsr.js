const fs = require('node:fs/promises')
const Path = require('node:path')
const crypto = require('node:crypto')
const { spawn } = require('node:child_process')
function run(binary, args, owner, maximumBytes = 4 * 1024 * 1024, timeout = 120000) {
  return new Promise((resolve, reject) => {
    if (owner.closed) return reject(Error('Analysis closed'))
    const child = process.platform === 'win32' ? spawn(binary, args, { stdio: ['ignore', 'pipe', 'ignore'] }) : spawn('/usr/bin/nice', ['-n', '10', binary, ...args], { stdio: ['ignore', 'pipe', 'ignore'] })
    owner.child = child
    const chunks = []
    let bytes = 0
    const timer = setTimeout(() => {
      child.kill()
      reject(Error('Local analysis timeout'))
    }, timeout)
    child.stdout.on('data', (chunk) => {
      bytes += chunk.length
      if (bytes > maximumBytes) {
        child.kill()
        reject(Error('Local analysis output bound'))
      } else chunks.push(chunk)
    })
    child.on('error', reject)
    child.on('close', (code) => {
      clearTimeout(timer)
      if (owner.child === child) owner.child = null
      code === 0 ? resolve(Buffer.concat(chunks)) : reject(Error('Local analysis unavailable'))
    })
  })
}
function parseTranscript(output, duration, modelId) {
  if (!Array.isArray(output.transcription) || output.transcription.length > 512) throw Error('Invalid local transcript')
  const sentences = output.transcription
    .map((segment) => {
      const start = segment.offsets?.from / 1000,
        end = segment.offsets?.to / 1000,
        text = segment.text
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || typeof text !== 'string' || text.length > 2000) throw Error('Transcript outside source clip')
      const tokens = (segment.tokens || []).filter((token) => typeof token.text === 'string' && !token.text.startsWith('[_')).slice(0, 1024)
      const probabilities = tokens.map((token) => token.p).filter((value) => Number.isFinite(value) && value >= 0 && value <= 1)
      const words = tokens.filter((token) => Number.isFinite(token.offsets?.from) && Number.isFinite(token.offsets?.to) && token.offsets.from >= 0 && token.offsets.to > token.offsets.from && token.offsets.to <= duration * 1000 + 250).map((token) => ({ text: token.text, start: token.offsets.from / 1000, end: Math.min(duration, token.offsets.to / 1000), probability: token.p }))
      if (start >= duration) return null
      return { text: text.trim(), start, end: Math.min(duration, end), truncated: end > duration + 0.25, words, meanTokenProbability: probabilities.length ? probabilities.reduce((a, b) => a + b, 0) / probabilities.length : null }
    })
    .filter(Boolean)
  return { provider: 'whisper.cpp-local', realInference: true, modelId, sentences, text: sentences.map((segment) => segment.text).join(' ') }
}
class LocalAsr {
  constructor(options, owner) {
    this.options = options
    this.owner = owner
    this.modelIdentity = null
  }
  get configured() {
    return !!this.options.binary && !!this.options.model
  }
  async identity() {
    const files = [this.options.model, this.options.binary],
      stats = await Promise.all(files.map((file) => fs.stat(file)))
    const stamp = JSON.stringify(stats.map((stat) => [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]))
    if (!this.modelIdentity || this.identityStamp !== stamp) {
      const digest = crypto.createHash('sha256')
      digest.update('local-asr-v1')
      for (const file of files) for await (const chunk of require('node:fs').createReadStream(file)) digest.update(chunk)
      const after = await Promise.all(files.map((file) => fs.stat(file)))
      if (JSON.stringify(after.map((stat) => [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs])) !== stamp) throw Error('Local model changed while loading')
      this.modelIdentity = 'whisper.cpp-' + digest.digest('hex')
      this.identityStamp = stamp
    }
    return this.modelIdentity
  }
  async transcribe(pcm8k, duration, directory) {
    if (!this.configured || duration <= 0 || duration > 180 || pcm8k.length > duration * 16000 + 64000) throw Error('Local ASR clip bound')
    const temporary = await fs.mkdtemp(Path.join(directory, 'asr-'))
    try {
      const raw = Path.join(temporary, 'clip.pcm'),
        wav = Path.join(temporary, 'clip.wav'),
        output = Path.join(temporary, 'result')
      await fs.writeFile(raw, pcm8k)
      await run(this.options.ffmpeg || process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-nostdin', '-f', 's16le', '-ar', '8000', '-ac', '1', '-i', raw, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wav], this.owner)
      await run(this.options.binary, ['-m', this.options.model, '-f', wav, '-l', this.options.language || 'auto', '-ng', '-t', '4', '-ojf', '-of', output], this.owner)
      const file = output + '.json'
      if ((await fs.stat(file)).size > 256 * 1024) throw Error('Transcript size bound')
      return parseTranscript(JSON.parse(await fs.readFile(file, 'utf8')), duration, await this.identity())
    } finally {
      await fs.rm(temporary, { recursive: true, force: true })
    }
  }
}
module.exports = { LocalAsr, parseTranscript, run }
