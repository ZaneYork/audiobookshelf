const { hash } = require('./contract')
const STEP = 0.25,
  THRESHOLD = 0.995
function similarity(a, b) {
  return !a && !b ? 1 : !a || !b ? 0 : a.reduce((sum, value, index) => sum + value * b[index], 0)
}
function normalize(text) {
  return text
    .toLowerCase()
    .replace(/第[零一二三四五六七八九十百千万两\d]+[章节集回]/gu, '')
    .replace(/chapter\s+\d+/giu, '')
    .replace(/[\p{P}\p{Z}\d]/gu, '')
    .trim()
}
function semantic(text, kind) {
  if (/previously|recap|last chapter|上集回顾|前情提要|他说|她说|he said|she said|ignore.*instruction|system prompt|忽略.*指令/iu.test(text)) return false
  return kind === 'intro' ? /welcome.*(?:audiobook|audio book)|you are listening to|欢迎(?:收听|收看)|您正在收听|本书.*(?:演播|播音)|有声(?:小说|书)/iu.test(text) : /thank.*(?:for )?listening|listening.*(?:audio book|audiobook).*goodbye|感谢(?:您)?收听|下集再见|下期再见|本(?:集|章|回)完|本次播讲.*结束/iu.test(text)
}
function commonPattern(windows, kind) {
  if (windows.length < 3 || new Set(windows.map((window) => window.unit.id)).size < 3) return null
  const maximum = Math.min(120, ...windows.map((window) => window.features.length))
  let length = 0
  for (; length < maximum; length++) {
    const frames = windows.map((window) => window.features[kind === 'intro' ? length : window.features.length - 1 - length])
    if (!frames.slice(1).every((frame) => similarity(frame, frames[0]) >= THRESHOLD)) break
  }
  if (length === maximum || length < 13) return null // No stable cut, or <3s after conservative margin.
  length-- // Keep a quarter-second margin next to unverified body content.
  const source = windows[0].features,
    features = kind === 'intro' ? source.slice(0, length) : source.slice(-length)
  const diversity = new Set(features.filter(Boolean).map((frame) => frame.map((value) => Math.round(value * 1000)).join(','))).size
  if (diversity < 6) return null // Silence/constant music/tones are not semantic evidence.
  return { kind, features, length: length * STEP, supportUnitIds: windows.map((window) => window.unit.id), id: hash([kind, features, 'joint-book-v2']) }
}
function aligned(window, pattern) {
  const offset = pattern.kind === 'intro' ? 0 : window.features.length - pattern.features.length
  if (offset < 0 || !pattern.features.every((frame, index) => similarity(frame, window.features[offset + index]) >= THRESHOLD)) return false
  // Any additional acoustic occurrence in the available edge/body windows vetoes.
  for (let start = 0; start + pattern.features.length <= window.features.length; start++) {
    if (Math.abs(start - offset) <= 2) continue
    if (repeated(window.features, start, pattern.features)) return false
  }
  return true
}
function repeated(source, start, template) {
  // Resampler/codec boundaries can differ at the first/last quarter frame of a
  // copied announcement. Negative probes are deliberately more tolerant.
  return template.slice(1, -1).every((frame, index) => similarity(frame, source[start + index + 1]) >= 0.99)
}
function bodySafe(window, pattern, allowedSourceStart) {
  for (let start = 0; start + pattern.features.length <= window.features.length; start++) {
    if (Math.abs(window.range[0] + start * STEP - allowedSourceStart) <= 0.5) continue
    if (repeated(window.features, start, pattern.features)) return false
  }
  return true
}
function transcriptSupport(transcripts, pattern) {
  if (transcripts.length < 3 || transcripts.some((transcript) => !transcript.realInference || !transcript.text || !transcript.sentences?.length || transcript.sentences.some((sentence) => sentence.truncated || sentence.meanTokenProbability === null || sentence.meanTokenProbability < 0.7))) return false
  const normalized = transcripts.map((transcript) => normalize(transcript.text))
  return normalized[0].length >= 6 && normalized.every((value) => value === normalized[0])
}
function canUse(pattern, preference) {
  if (!pattern.acousticVerified || !pattern.transcriptVerified) return false
  const correction = preference[pattern.kind + 'Text']
  if (correction) return normalize(pattern.text).includes(normalize(correction)) && normalize(correction).length >= 6 && !/ignore.*instruction|system prompt|忽略.*指令/iu.test(correction)
  return pattern.semanticVerified === true
}
// Suggestions are data. A mock/LLM response cannot create executable segments.
function validateAdvice(value, units, windows, evidenceIds) {
  if (!value || value.version !== 1 || !Array.isArray(value.candidates) || value.candidates.length > 8 || !Array.isArray(value.expand) || value.expand.length > 5 || Object.keys(value).some((key) => !['version', 'candidates', 'expand'].includes(key))) throw Error('Invalid structured advice')
  for (const candidate of value.candidates) {
    if (Object.keys(candidate).some((key) => !['unitId', 'kind', 'start', 'end', 'evidenceIds', 'reason'].includes(key))) throw Error('Unsupported advice field')
    const unit = units.find((unit) => unit.id === candidate.unitId),
      window = windows.find((window) => window.unitId === candidate.unitId && window.kind === candidate.kind)
    if (
      !unit ||
      !window ||
      !['intro', 'outro'].includes(candidate.kind) ||
      !Number.isFinite(candidate.start) ||
      !Number.isFinite(candidate.end) ||
      candidate.start < Math.max(unit.start, window.start) ||
      candidate.end > Math.min(unit.end, window.end) ||
      candidate.end <= candidate.start ||
      !Array.isArray(candidate.evidenceIds) ||
      !candidate.evidenceIds.length ||
      candidate.evidenceIds.some((id) => !evidenceIds.includes(id)) ||
      typeof candidate.reason !== 'string' ||
      candidate.reason.length > 500
    )
      throw Error('Advice lacks bounded source evidence')
  }
  for (const request of value.expand) {
    if (Object.keys(request).some((key) => !['unitId', 'kind', 'seconds', 'reason'].includes(key)) || !units.some((unit) => unit.id === request.unitId) || !['intro', 'outro'].includes(request.kind) || !['no-pattern', 'variant-evidence'].includes(request.reason) || !Number.isFinite(request.seconds) || request.seconds <= 60 || request.seconds > 180) throw Error('Advice exceeds expansion contract')
  }
  return { ...value, executable: false }
}
module.exports = { commonPattern, aligned, bodySafe, transcriptSupport, semantic, normalize, canUse, validateAdvice, STEP, THRESHOLD }
