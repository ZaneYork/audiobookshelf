const { hash } = require('./contract')
const { cosine, STEP } = require('./SpectralFingerprint')
const VERSION = 'joint-book-v3.4'
function diversity(features) {
  const active = features.filter(Boolean)
  if (active.length < Math.ceil(2 / STEP)) return false
  let changing = 0
  for (let i = 1; i < active.length; i++) if (cosine(active[i], active[i - 1]) < 0.995) changing++
  return changing / (active.length - 1) > 0.08
}
function quality(template, source, offset = 0, negative = false) {
  if (offset < 0 || offset + template.length > source.length) return null
  let sum = 0,
    bad = 0,
    active = 0
  for (let i = 0; i < template.length; i++) {
    let score = cosine(template[i], source[offset + i])
    // Local jitter is bounded to one100ms frame, never an unconstrained warp.
    if (i > 0 && i < template.length - 1) score = Math.max(score, cosine(template[i], source[offset + i - 1]), cosine(template[i], source[offset + i + 1]))
    if (template[i]) active++
    if (score < (negative ? 0.94 : 0.965)) bad++
    if (bad > template.length * (negative ? 0.08 : 0.05) + 1) return null
    sum += score
  }
  if (active < 20 || sum / template.length < (negative ? 0.985 : 0.992)) return null
  return { mean: sum / template.length, badFraction: bad / template.length, activeFrames: active }
}
function edgePattern(a, b, kind) {
  const aa = kind === 'intro' ? a.features : [...a.features].reverse(),
    bb = kind === 'intro' ? b.features : [...b.features].reverse(),
    maximum = Math.min(600, aa.length, bb.length)
  let firstBad = -1,
    run = 0,
    length = 0,
    transition = false
  for (let i = 0; i < maximum; i++) {
    let score = cosine(aa[i], bb[i])
    if (i > 0 && i < maximum - 1) score = Math.max(score, cosine(aa[i], bb[i - 1]), cosine(aa[i], bb[i + 1]))
    if (score < 0.965) {
      if (!run) firstBad = i
      run++
      if (run >= 3) {
        length = firstBad
        transition = true
        break
      }
    } else {
      run = 0
      length = i + 1
    }
  }
  if (!transition || length >= maximum || length < 32) return null // Requires a witnessed transition.
  length -= 2 // Retain200ms of unverified audio beside the transition.
  const features = kind === 'intro' ? a.features.slice(0, length) : a.features.slice(-length)
  if (!diversity(features) || !quality(features, kind === 'intro' ? b.features : b.features.slice(-length))) return null
  return { kind, features, length: length * STEP, step: STEP, algorithm: VERSION, id: hash([kind, features, VERSION]) }
}
function matchEdge(window, pattern) {
  const anchor = pattern.kind === 'intro' ? 0 : window.features.length - pattern.features.length
  let best = null
  for (let delta = -5; delta <= 5; delta++) {
    const offset = anchor + delta,
      score = quality(pattern.features, window.features, offset)
    if (score && (!best || score.mean > best.mean)) best = { offset, start: window.range[0] + offset * STEP, end: window.range[0] + (offset + pattern.features.length) * STEP, ...score }
  }
  return best
}
function bodySafe(window, pattern, allowedSourceStart) {
  for (let offset = 0; offset + pattern.features.length <= window.features.length; offset++) {
    if (Number.isFinite(allowedSourceStart) && Math.abs(window.range[0] + offset * STEP - allowedSourceStart) <= 0.7) continue
    if (quality(pattern.features, window.features, offset, true)) return false
  }
  return true
}
function discover(windows, kind) {
  windows = [...new Map(windows.map((window) => [window.unit.id, window])).values()]
  if (new Set(windows.map((w) => w.unit.id)).size < 3) return null
  let best = null
  for (let a = 0; a < windows.length; a++)
    for (let b = a + 1; b < windows.length; b++) {
      const candidate = edgePattern(windows[a], windows[b], kind)
      if (!candidate) continue
      const support = windows.filter((w) => {
        const match = matchEdge(w, candidate)
        return match && bodySafe(w, candidate, match.start)
      })
      if (support.length < 3 || !support.some((w) => w.unit.id === windows[a].unit.id) || !support.some((w) => w.unit.id === windows[b].unit.id)) continue
      const matches = support.map((w) => ({ unitId: w.unit.id, ...matchEdge(w, candidate) }))
      if (support.some((w) => !bodySafe(w, candidate, matches.find((m) => m.unitId === w.unit.id).start))) continue
      candidate.supportUnitIds = support.map((w) => w.unit.id)
      candidate.trainingUnitIds = [windows[a].unit.id, windows[b].unit.id]
      candidate.holdoutUnitIds = candidate.supportUnitIds.filter((id) => !candidate.trainingUnitIds.includes(id))
      candidate.acousticMatches = matches
      if (!best || support.length > best.supportUnitIds.length || (support.length === best.supportUnitIds.length && candidate.length > best.length)) best = candidate
    }
  return best
}
module.exports = { discover, edgePattern, matchEdge, bodySafe, quality, diversity, VERSION, STEP }
