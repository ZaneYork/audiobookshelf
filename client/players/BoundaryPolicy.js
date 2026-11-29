// Source-time seconds, half-open intervals. Chapters never imply skip permission.
export const COALESCE_EPSILON = 0.08

export class BoundaryPolicy {
  constructor(manifest, assetRevision, duration, allowCompletion = false) {
    this.segments = []
    this.handled = new Set()
    this.visitedRanges = []
    this.manualPoints = new Set()
    this.lastSkip = null
    this.assetRevision = assetRevision
    this.duration = duration
    this.allowCompletion = allowCompletion
    this.revision = manifest?.manifestRevision
    if (!manifest || !Array.isArray(manifest.segments) || !Number.isFinite(manifest.duration) || !Number.isFinite(duration) || duration <= 0 || manifest.version !== 1 || manifest.enabled !== true || manifest.state !== 'ready' || manifest.assetRevision !== assetRevision || !assetRevision || Math.abs(manifest.duration - duration) > 0.05) return
    if (manifest.segments.some(s => !s || typeof s !== 'object')) return
    const segments = manifest.segments.filter(s => s.reviewStatus === 'approved').slice().sort((a, b) => a.start - b.start)
    const ids = new Set(); let end = 0, skipped = 0
    for (const s of segments) {
      if (typeof s.id !== 'string' || !s.id || ids.has(s.id) || !['intro', 'outro'].includes(s.kind) || !Number.isFinite(s.start) || !Number.isFinite(s.end) || s.start < end - 1e-6 || s.start < 0 || s.end <= s.start || s.end > duration) return
      ids.add(s.id); end = s.end; skipped += s.end - s.start
    }
    if (skipped >= duration) return
    this.segments = segments
    this.duration = duration
  }
  clearBypass() {
    this.handled.clear()
    this.visitedRanges = []
    this.manualPoints.clear()
    this.lastSkip = null
  }
  manualSeek(time) {
    this.handled.clear()
    this.visitedRanges = []
    this.manualPoints.clear()
    if (Number.isFinite(time) && time >= 0 && time <= this.duration) {
      this.manualPoints.add(time)
      // Bypass only the segment (and any coalesced successor) containing the manual seek; re-arm all others.
      const hit = this.segments.find(s => s.start <= time && time < s.end)
      if (hit) {
        this.handled.add(hit.id)
        let end = hit.end
        for (const s of this.segments) {
          if (!this.handled.has(s.id) && s.start >= end - 1e-6 && s.start <= end + COALESCE_EPSILON) {
            this.handled.add(s.id)
            end = Math.max(end, s.end)
          }
        }
      }
    }
    this.lastSkip = null
  }
  updated(manifest) {
    const next = new BoundaryPolicy(manifest, this.assetRevision, this.duration, this.allowCompletion)
    const visited = [...this.visitedRanges, ...this.segments.filter(s => this.handled.has(s.id))].sort((a, b) => a.start - b.start).reduce((ranges, s) => {
      const last = ranges[ranges.length - 1]
      if (last && s.start <= last.end + COALESCE_EPSILON) last.end = Math.max(last.end, s.end)
      else ranges.push({ start: s.start, end: s.end })
      return ranges
    }, [])
    next.visitedRanges = visited
    next.manualPoints = new Set(this.manualPoints)
    for (const s of next.segments) if (visited.some(v => s.start < v.end && v.start < s.end) || [...next.manualPoints].some(t => s.start <= t && t < s.end)) next.handled.add(s.id)
    next.lastSkip = this.lastSkip
    return next
  }
  failed(action) {
    if (this.lastSkip !== action) return
    action.ids.forEach(id => this.handled.delete(id))
    this.lastSkip = null
  }
  action(time, playing, blocked = false) {
    if (!playing || blocked || !Number.isFinite(time)) return null
    const s = this.segments.find(s => s.start <= time && time < s.end && !this.handled.has(s.id))
    if (!s) return null
    let target = s.end
    const ids = [s.id]
    for (const next of this.segments) {
      if (next.start >= target - 1e-6 && next.start <= target + COALESCE_EPSILON && !this.handled.has(next.id)) {
        target = next.end
        ids.push(next.id)
      }
    }
    if (target >= this.duration && (!this.allowCompletion || s.kind !== 'outro')) return null
    // Commit before issuing async seek, so buffered/repeated callbacks cannot loop.
    ids.forEach(id => this.handled.add(id))
    this.lastSkip = { from: time, target, ids, manifestRevision: this.revision, complete: target === this.duration }
    return this.lastSkip
  }
  undo() {
    const skip = this.lastSkip; this.lastSkip = null
    return skip?.from ?? null
  }
}
