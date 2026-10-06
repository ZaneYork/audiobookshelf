const crypto = require('node:crypto')
const hash = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex')
const revision = (tracks) => hash(tracks.map((t) => [t.ino || t.id || t.index, t.startOffset, t.duration, t.metadata?.size, t.metadata?.mtimeMs, t.metadata?.path]))
function validate(manifest, expectedRevision, duration) {
  if (!manifest || manifest.version !== 1 || manifest.assetRevision !== expectedRevision || !expectedRevision || !Number.isFinite(duration) || duration <= 0 || !Number.isFinite(manifest.duration) || Math.abs(manifest.duration - duration) > 0.05 || typeof manifest.enabled !== 'boolean' || !Array.isArray(manifest.segments) || manifest.segments.length > 10000)
    throw new Error('Invalid boundary envelope')
  const segments = manifest.segments.slice().sort((a, b) => a.start - b.start)
  let end = 0,
    coverage = 0
  const ids = new Set()
  for (const s of segments) {
    if (typeof s.id !== 'string' || !s.id || ids.has(s.id) || !['intro', 'outro'].includes(s.kind) || !['approved', 'pending', 'rejected'].includes(s.reviewStatus) || !Number.isFinite(s.start) || !Number.isFinite(s.end) || s.start < 0 || s.end <= s.start || s.end > duration || (s.reviewStatus === 'approved' && s.start < end)) throw new Error('Invalid boundary interval')
    if (s.reviewStatus === 'approved') { end = s.end; coverage += s.end - s.start }
    ids.add(s.id)
  }
  if (coverage >= duration) throw new Error('Cannot skip all content')
  return { version: 1, enabled: manifest.enabled, state: 'ready', assetRevision: expectedRevision, duration, manifestRevision: hash([expectedRevision, manifest.enabled, segments]), segments }
}
module.exports = { hash, revision, validate }
