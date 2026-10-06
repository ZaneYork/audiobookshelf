const fs = require('node:fs/promises')
const crypto = require('node:crypto')
const { hash, revision } = require('./contract')
const signature = s => hash([s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs])

// No library walk at boot/home/detail. Inspect current + next only during boundary
// access; the explicit administrator review checks all files with bounded I/O.
// ctime detects ordinary same-size/mtime rewrites, samples are NOT a full hash.
class SourceIdentity {
  constructor(manager) { this.manager = manager; this.states = new Map(); this.locks = new Map(); this.proofs = new Map(); this.stats = { statCalls: 0, bytesRead: 0, sampledFiles: 0 } }
  async inspect(track, prior) {
    const path = track.metadata?.path
    if (!path) return { signature: 'no-path', sample: null }
    this.stats.statCalls++
    let stat
    try { stat = await fs.stat(path) } catch (error) { if (['ENOENT', 'EACCES'].includes(error.code)) return { signature: error.code, sample: null }; throw error }
    const current = signature(stat)
    if (prior?.signature === current) return prior
    if (this.proofs.get(path)?.signature === current) return this.proofs.get(path)
    const handle = await fs.open(path, 'r')
    try {
      const digest = crypto.createHash('sha256')
      const length = Math.min(16384, stat.size)
      const positions = [...new Set([0, Math.max(0, Math.floor((stat.size - length) / 2)), Math.max(0, stat.size - length)])]
      for (const position of positions) {
        const buffer = Buffer.alloc(length), { bytesRead } = await handle.read(buffer, 0, length, position)
        this.stats.bytesRead += bytesRead; digest.update(String(position)); digest.update(buffer.subarray(0, bytesRead))
      }
      this.stats.statCalls++
      if (signature(await handle.stat()) !== current) throw Error('Source changed while sampling')
      this.stats.sampledFiles++
      const proof = { signature: current, sample: digest.digest('hex') }
      this.proofs.set(path, proof)
      if (this.proofs.size > 2048) this.proofs.delete(this.proofs.keys().next().value)
      return proof
    } finally { await handle.close() }
  }
  async envelope(tracks, currentTime = 0, all = false) {
    const key = 'identity-' + hash(tracks.map(t => [t.ino || t.index, t.metadata?.path]))
    const previous = this.locks.get(key) || Promise.resolve()
    const operation = previous.catch(() => {}).then(async () => {
      let state = this.states.get(key)
      if (!state) { state = await this.manager.read(key) || { files: {} }; this.states.set(key, state); if (this.states.size > 128) this.states.delete(this.states.keys().next().value) }
      const current = Math.max(0, tracks.findIndex(t => currentTime >= t.startOffset && currentTime < t.startOffset + t.duration))
      const selected = all ? tracks : tracks.slice(current, current + 2)
      let dirty = false
      // Deliberately sequential: do not launch 1000 parallel opens on a NAS.
      for (const track of selected) {
        const id = hash([track.ino || track.index, track.metadata?.path]), prior = state.files[id]
        const proof = await this.inspect(track, prior)
        if (!prior || prior.signature !== proof.signature) {
          state.files[id] = { ...proof, changed: prior ? true : false }
          dirty = true
        }
      }
      if (dirty) await this.manager.write(key, state)
      const changes = Object.entries(state.files).filter(([, p]) => p.changed).map(([id, p]) => [id, p.signature, p.sample]).sort((a,b) => a[0].localeCompare(b[0]))
      const baseline = revision(tracks)
      return { assetRevision: changes.length ? hash([baseline, changes]) : baseline, duration: tracks.reduce((sum,t) => sum + t.duration, 0) }
    })
    this.locks.set(key, operation)
    try { return await operation } finally { if (this.locks.get(key) === operation) this.locks.delete(key) }
  }
}
module.exports = { SourceIdentity }
