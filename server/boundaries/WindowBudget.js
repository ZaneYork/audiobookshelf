const DEFAULT_WINDOW = 60,
  EDGE_HARD_LIMIT = 180,
  UNIT_HARD_LIMIT = 360
const BOOK_ASR_UNIQUE_LIMIT = 1200,
  BOOK_ASR_WORK_LIMIT = 1800,
  REPRESENTATIVE_LIMIT = 5
function merge(ranges) {
  const result = []
  for (const [start, end] of ranges.slice().sort((a, b) => a[0] - b[0])) {
    const previous = result[result.length - 1]
    if (previous && start <= previous[1]) previous[1] = Math.max(previous[1], end)
    else result.push([start, end])
  }
  return result
}
const seconds = (ranges) => merge(ranges).reduce((total, [start, end]) => total + end - start, 0)
function uncovered(range, existing) {
  let pieces = [range]
  for (const [start, end] of merge(existing)) pieces = pieces.flatMap(([a, b]) => (end <= a || start >= b ? [[a, b]] : [...(start > a ? [[a, Math.min(start, b)]] : []), ...(end < b ? [[Math.max(end, a), b]] : [])]))
  // Subtracting book offsets from AAC timestamps can leave sub-microsecond
  // gaps at an already cached endpoint. They contain no PCM sample and must
  // not launch an empty decode/ASR attempt. Keep meaningful gaps unchanged.
  return pieces.filter(([start, end]) => end - start > 1e-6)
}
function plan(unit, side, requested = DEFAULT_WINDOW, reason = null) {
  if (!unit.eligible || !['intro', 'outro'].includes(side) || !Number.isFinite(requested) || requested <= 0 || requested > EDGE_HARD_LIMIT) throw Error('Invalid bounded window')
  if (requested > DEFAULT_WINDOW && !['no-pattern', 'variant-evidence'].includes(reason)) throw Error('Expanded window requires a structured reason')
  const length = Math.min(requested, unit.end - unit.start)
  return side === 'intro' ? [unit.start, unit.start + length] : [unit.end - length, unit.end]
}
// Ledger is persisted before work. Pattern changes/retries do not reset it.
// Unique source ranges deduplicate overlap; actual ASR attempts also charge work.
function selectedScopeLimits(unitIds, unit) {
  if (!Array.isArray(unitIds) || !unitIds.includes(unit.id)) return null
  const count = new Set(unitIds).size
  // Explicit chapter evaluation is different from learning five templates.
  // Retain hard edge/unit bounds and the durable ledger; allow the selected
  // chapters' two models and independent confirmation inputs to finish.
  return {representatives:Math.max(REPRESENTATIVE_LIMIT,count),unique:Math.max(BOOK_ASR_UNIQUE_LIMIT,count*UNIT_HARD_LIMIT),work:Math.max(BOOK_ASR_WORK_LIMIT,count*UNIT_HARD_LIMIT*4)}
}
function workflowLimits(unitIds, unit) {
  const limits = selectedScopeLimits(unitIds, unit)
  // Full-book evaluation is not representative-template sampling. Reserve room
  // for both models, two crops, expanded windows and independent alignment.
  return limits && {...limits, work: Math.max(limits.work, new Set(unitIds).size * UNIT_HARD_LIMIT * 12)}
}
function reserve(ledger, unit, side, range, asr = false, limits = null) {
  const [start, end] = range,
    edge = plan(unit, side, EDGE_HARD_LIMIT, 'no-pattern')
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || start < edge[0] || end > edge[1]) throw Error('Range exceeds hard edge limit')
  const units = { ...(ledger.units || {}) },
    old = units[unit.id] || { ranges: [], asrRanges: [] }
  const ranges = merge([...old.ranges, range]),
    asrRanges = asr ? merge([...old.asrRanges, range]) : old.asrRanges
  if (seconds(ranges) > UNIT_HARD_LIMIT + 0.001) throw Error('Logical unit unique audio limit exceeded')
  units[unit.id] = { ranges, asrRanges }
  const asrUnique = Object.values(units).reduce((total, value) => total + seconds(value.asrRanges), 0)
  const asrWork = (ledger.asrWorkSeconds || 0) + (asr ? end - start : 0)
  if (asrUnique > (limits?.unique || BOOK_ASR_UNIQUE_LIMIT) || asrWork > (limits?.work || BOOK_ASR_WORK_LIMIT)) throw Error('Book ASR budget exhausted')
  return { ...ledger, units, asrUniqueSeconds: asrUnique, asrWorkSeconds: asrWork }
}
function representative(ledger, unit, limits = null) {
  const ids = [...new Set([...(ledger.representativeIds || []), unit.id])]
  if (ids.length > (limits?.representatives || REPRESENTATIVE_LIMIT)) throw Error('Book representative ASR limit exhausted')
  return { ...ledger, representativeIds: ids }
}
module.exports = { plan, reserve, representative, selectedScopeLimits, workflowLimits, merge, seconds, uncovered, DEFAULT_WINDOW, EDGE_HARD_LIMIT, UNIT_HARD_LIMIT, BOOK_ASR_UNIQUE_LIMIT, BOOK_ASR_WORK_LIMIT, REPRESENTATIVE_LIMIT }
