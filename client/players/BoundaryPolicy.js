// Source-time seconds, half-open intervals. Chapters never imply skip permission.
export class BoundaryPolicy {
  constructor(manifest, assetRevision, duration) {
    this.segments = []
    this.handled = new Set()
    this.lastSkip = null
    this.revision = manifest?.manifestRevision
    if (!manifest || !Array.isArray(manifest.segments) || !Number.isFinite(manifest.duration) || !Number.isFinite(duration) || duration <= 0 || manifest.version !== 1 || manifest.enabled !== true || manifest.state !== 'ready' || manifest.assetRevision !== assetRevision || !assetRevision || Math.abs(manifest.duration - duration) > 0.05) return
    if (manifest.segments.some(s => !s || typeof s !== 'object')) return
    const segments = manifest.segments.filter(s => s.reviewStatus === 'approved').slice().sort((a,b) => a.start - b.start)
    const ids = new Set(); let end = 0, skipped = 0
    for (const s of segments) {
      if (typeof s.id !== 'string' || !s.id || ids.has(s.id) || !['intro','outro'].includes(s.kind) || !Number.isFinite(s.start) || !Number.isFinite(s.end) || s.start < end || s.start < 0 || s.end <= s.start || s.end > duration) return
      ids.add(s.id); end = s.end; skipped += s.end - s.start
    }
    if (skipped >= duration) return
    this.segments = segments
    this.duration = duration
  }
  manualSeek(time) {
    // Session-long bypass: intentional revisits remain listenable even after pausing.
    for (const s of this.segments) if (s.start <= time && time < s.end) this.handled.add(s.id)
    this.lastSkip = null
  }
  action(time, playing, blocked = false) {
    if (!playing || blocked || !Number.isFinite(time)) return null
    const s = this.segments.find(s => s.start <= time && time < s.end && !this.handled.has(s.id))
    if (!s) return null
    let target = s.end
    const ids = [s.id]
    for (const next of this.segments) if (next.start === target && !this.handled.has(next.id)) { target = next.end; ids.push(next.id) }
    if (target >= this.duration) return null
    // Commit before issuing async seek, so buffered/repeated callbacks cannot loop.
    ids.forEach(id => this.handled.add(id))
    this.lastSkip = { from: time, target, ids, manifestRevision: this.revision }
    return this.lastSkip
  }
  undo() {
    const skip = this.lastSkip; this.lastSkip = null
    return skip?.from ?? null
  }
}
