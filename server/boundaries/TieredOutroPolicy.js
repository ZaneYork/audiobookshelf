const { simplify, textSimilarity } = require('./TextNormalization')
const VERSION = 'tiered-outro-v7'
// Ending cues are meta narration. Repeated story lines/music/model agreement
// alone never authorize a cut. Match aligned speech units, not display text.
const CLOSING = /本(?:集|章|回)(?:的)?(?:播讲|播放|朗读|讲述)?(?:到此结束|到此|已经结束|结束|完毕|完)|本次播讲(?:到此)?结束|(?:为您)?(?:播讲|朗读)(?:到此)?(?:结束|完毕)|感谢(?:您|大家|各位)?(?:的)?收听|谢谢(?:您|大家)?(?:的)?收听|下(?:集|期|章)再见|下回再见|thankyouforlistening/gu
const QUOTED = /他说|她说|我说|说了|喊道|念道|写着|台词|句台词|这句话|歌词|故事里|quoted|hesaid|shesaid/iu
const normalize = (text) => simplify(text).replace(/<\|[^|]*\|>/gu, '').replace(/[^\p{L}\p{N}]/gu, '')
function cue(transcript) {
  if (!transcript?.realInference || !transcript.alignmentValid || !Array.isArray(transcript.words) || !transcript.words.length) return { ok: false, reason: transcript?.alignmentReason || 'no-trusted-alignment' }
  const duration = transcript.duration
  if (!Number.isFinite(duration) || duration <= 0 || duration > 180) return { ok: false, reason: 'unbounded-transcript' }
  let text = '', end = 0
  const spans = []
  for (const word of transcript.words) {
    if (!Number.isFinite(word.start) || !Number.isFinite(word.end) || word.start < end - 1e-6 || word.end <= word.start || word.end > duration) return { ok: false, reason: 'invalid-word-timeline' }
    const part = normalize(word.text)
    if (part) spans.push({ from: text.length, to: text.length + part.length, ...word })
    text += part
    end = word.end
  }
  const annotation = transcript.semanticAnnotation
  if (annotation) {
    if (annotation.transcriptionQuality !== 'adequate') return { ok: false, reason: 'LLM-transcription-quality-insufficient' }
    if (annotation.executable !== false || annotation.classification !== 'outro' || !annotation.verifiedInputId || !annotation.judgeIdentity) return { ok: false, reason: 'LLM-classifies-body-or-uncertain' }
    const first = annotation.firstWord, last = annotation.lastWord, words = transcript.words
    if (!Number.isInteger(first) || !Number.isInteger(last) || first <= 0 || last < first || last >= words.length) return { ok: false, reason: 'LLM-span-not-bounded-by-preceding-body' }
    const sourceStart = words[first].start, sourceEnd = words[last].end, precedingBodyEnd = words[first - 1].end
    if (duration - sourceStart > 45 || duration - sourceEnd > 40) return { ok: false, reason: 'LLM-span-outside-terminal-context' }
    return { ok: true, reason: 'LLM-terminal-meta-narration-with-real-word-alignment', text: normalize(words.slice(first,last+1).map(w=>w.text).join('')), announcementText: normalize(words.slice(first).map(w=>w.text).join('')), sourceStart, sourceEnd, precedingBodyStart: words[first - 1].start, precedingBodyEnd, candidateStart: Math.max(precedingBodyEnd+.1,sourceStart-.1), duration, semanticJudge: annotation.judgeIdentity }
  }
  const matches = [...text.matchAll(new RegExp(CLOSING.source, CLOSING.flags))]
  for (const match of matches) {
    const first = spans.findIndex((span) => span.from <= match.index && span.to > match.index)
    const last = spans.findIndex((span) => span.from < match.index + match[0].length && span.to >= match.index + match[0].length)
    if (first < 0 || last < first) continue
    const before = text.slice(Math.max(0, match.index - 20), match.index)
    if (QUOTED.test(before)) return { ok: false, reason: 'quoted-or-story-context', text: match[0] }
    const sourceStart = spans[first].start, sourceEnd = spans[last].end
    if (sourceStart < 0.2 || duration - sourceStart > 45 || duration - sourceEnd > 40) return { ok: false, reason: 'ending-cue-outside-terminal-context' }
    // Retain the preceding body word plus100ms. A model's word timestamp is
    // evidence with uncertainty; it is not a human-verified sample boundary.
    const precedingBodyEnd = first ? spans[first - 1].end : null
    if (precedingBodyEnd === null) return { ok: false, reason: 'window-start-truncates-previous-body' }
    const candidateStart = Math.max(precedingBodyEnd + 0.1, sourceStart - 0.1)
    const following = text.slice(match.index + match[0].length) + (transcript.excludedTerminalUnits || []).map((word) => normalize(word.text)).join('')
    if (/第[零〇一二三四五六七八九十百千万两亿\d]+[章节集回]|欢迎收听|上集回顾|前情提要/u.test(following)) return { ok: false, reason: 'body-or-next-chapter-after-ending' }
    return { ok: true, reason: 'aligned-terminal-ending-cue', text: match[0], announcementText: text.slice(match.index), sourceStart, sourceEnd, precedingBodyStart: spans[first - 1].start, precedingBodyEnd, candidateStart, duration }
  }
  return { ok: false, reason: 'no-complete-terminal-ending-cue' }
}
function overlapStable(full, overlap, offset, tolerance = 0.18) {
  const a = cue(full), b = cue(overlap)
  if (!a.ok || !b.ok) return { ok: false, reason: 'overlap-cue-not-confirmed', full: a.reason, overlap: b.reason }
  const delta = Math.abs(a.sourceStart - (offset + b.sourceStart))
  const endDelta = Math.abs(a.sourceEnd - (offset + b.sourceEnd)), bodyDelta = Math.abs(a.precedingBodyEnd - (offset + b.precedingBodyEnd))
  const semanticsAgree = textSimilarity(a.text, b.text) >= 0.8, stable = Math.max(delta, endDelta, bodyDelta) <= tolerance
  return { ok: semanticsAgree && stable, reason: !stable ? 'overlap-timestamp-unstable' : !semanticsAgree ? 'overlap-text-disagrees' : 'overlap-alignment-agrees', delta, endDelta, bodyDelta, tolerance, sourceStart: Math.max(a.sourceStart, offset + b.sourceStart), sourceEnd: Math.min(a.sourceEnd, offset + b.sourceEnd), precedingBodyEnd: Math.max(a.precedingBodyEnd, offset + b.precedingBodyEnd) }
}
// A confirmation retains real preceding words and the entire terminal window.
// A fixed short clip can remove the only body context or truncate a long outro.
// Stay inside the primary (normally60s) bounded window; never expand it silently.
function confirmationWindow(transcript) {
  const c = cue(transcript)
  if (!c.ok) return { ok: false, reason: c.reason }
  const offset = Math.max(0, Math.min(c.sourceStart - 4, c.precedingBodyStart - .5)), end = transcript.duration
  if (end - offset > require('./WindowBudget').EDGE_HARD_LIMIT) return { ok: false, reason: 'confirmation-exceeds-hard-window' }
  if (offset < 1 / 8000) return { ok: false, reason: 'confirmation-duplicates-primary-window' }
  return { ok: true, offset, end, duration: end - offset, preservesPrecedingWord: true, includesEntireClosingCue: c.sourceEnd <= end }
}
// Poor short-window ASR may need the preceding speech to retain context.
// One wider, independently inferred input stays inside the primary window;
// neither a copied full transcript nor an unbounded series of retries counts.
function recoveryWindow(window) {
  if (!window?.ok) return { ok: false, reason: 'no-confirmed-primary-window' }
  const offset = Math.min(window.offset, 5), end = window.end
  if (offset < 1 / 8000 || window.offset - offset < 1 / 8000) return { ok: false, reason: 'no-distinct-wider-confirmation-window' }
  if (end - offset > require('./WindowBudget').DEFAULT_WINDOW) return { ok: false, reason: 'recovery-exceeds-default-window' }
  return { ok: true, offset, end, duration: end - offset, preservesPrecedingWord: true, includesEntireClosingCue: true, contextRecovery: true }
}
// Per-unit semantic evidence is separate from repeated acoustic templates.
// Both decisions must refer to independently inferred windows of the same source.
// Skip only their aligned semantic intersection, preserving untranscribed tails.
function semanticDecision(full, confirmation, offset, tolerance = .18) {
  const Annotation = require('./LlmOutroAnnotation'), a = cue(full), b = cue(confirmation)
  if (!a.ok || !b.ok) return { ok: false, reason: 'semantic-cue-not-confirmed', full: a.reason, confirmation: b.reason, proposalComparison: require('./SemanticBoundaryReview').compareProposals(full,confirmation,offset,tolerance), policy: VERSION }
  for (const t of [full, confirmation]) {
    const annotation = t.semanticAnnotation
    if (!annotation || annotation.schema !== Annotation.VERSION || annotation.verifiedInputId !== Annotation.buildInput(t).inputId) return { ok: false, reason: 'semantic-input-not-current', policy: VERSION }
    const lastSpoken = t.words.findLastIndex(word => normalize(word.text))
    if (annotation.lastWord !== lastSpoken) return { ok: false, reason: 'recognized-content-after-semantic-ending', policy: VERSION }
  }
  if (full.semanticAnnotation.judgeIdentity !== confirmation.semanticAnnotation.judgeIdentity || !full.modelId || full.modelId !== confirmation.modelId) return { ok: false, reason: 'semantic-provider-identity-mismatch', policy: VERSION }
  if (!Number.isFinite(offset) || offset <= 0 || !full.id || full.id === confirmation.id || confirmation.purpose !== 'overlap-boundary-confirmation' || ![full.start, full.end, confirmation.start, confirmation.end].every(Number.isFinite) || Math.abs(full.end - full.start - full.duration) > .02 || Math.abs(confirmation.start - full.start - offset) > .02 || Math.abs(confirmation.end - confirmation.start - confirmation.duration) > .02 || offset + confirmation.duration > full.duration + .02) return { ok: false, reason: 'confirmation-not-independent-source-window', policy: VERSION }
  const firstDelta = Math.abs(a.sourceStart - (offset + b.sourceStart)), lastDelta = Math.abs(a.sourceEnd - (offset + b.sourceEnd)), bodyDelta = Math.abs(a.precedingBodyEnd - (offset + b.precedingBodyEnd))
  if (Math.max(firstDelta, lastDelta, bodyDelta) > tolerance || textSimilarity(a.text, b.text) < .8) return { ok: false, reason: 'semantic-overlap-disagrees', firstDelta, lastDelta, bodyDelta, policy: VERSION }
  const start = Math.max(a.sourceStart, offset + b.sourceStart, a.precedingBodyEnd + .1, offset + b.precedingBodyEnd + .1), end = Math.min(a.sourceEnd, offset + b.sourceEnd)
  if (end - start < .5) return { ok: false, reason: 'no-safe-semantic-intersection', policy: VERSION }
  return { ok: true, reason: 'independent-semantic-windows-and-aligned-intersection', policy: VERSION, route: 'semantic-overlap-v1', start, end, text: a.text, fullTranscriptId: full.id, confirmationTranscriptId: confirmation.id, firstDelta, lastDelta, bodyDelta, preservedUntranscribedTailSeconds: Math.max(0, full.duration - end) }
}
function decide(rows, pattern) {
  if (rows.length < 3 || new Set(rows.map((r) => r.unitId)).size < 3) return { ok: false, reason: 'fewer-than-three-independent-sources', policy: VERSION }
  const cues = rows.map((row) => cue(row.transcript))
  if (cues.some((value) => !value.ok)) return { ok: false, reason: 'terminal-cue-not-supported-by-all-sources', cues, policy: VERSION }
  for (let a = 0; a < cues.length; a++) for (let b = a + 1; b < cues.length; b++) if (!(cues[a].semanticJudge && cues[a].semanticJudge === cues[b].semanticJudge) && textSimilarity(cues[a].announcementText, cues[b].announcementText) < 0.8) return { ok: false, reason: 'ending-announcements-disagree', cues, policy: VERSION }
  if (!pattern || pattern.kind !== 'outro' || !pattern.acousticVerified || pattern.negative || !rows.every((row) => pattern.supportUnitIds?.includes(row.unitId))) return { ok: false, reason: 'no-three-source-acoustic-tail-and-body-negative-proof', cues, policy: VERSION }
  if (rows.some((row) => !row.overlap?.ok)) return { ok: false, reason: 'overlap-confirmation-required', cues, policy: VERSION }
  const boundaries = []
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i], c = cues[i], acousticStart = row.acousticStart
    // The repeated tail may begin with a jingle or uncertain audio. Preserve
    // that prefix and use only the witnessed acoustic/semantic intersection.
    // The two starts need not agree, and neither can extend the other's scope.
    if (!Number.isFinite(acousticStart) || acousticStart < 0 || acousticStart >= c.sourceEnd || acousticStart >= row.transcript.duration - .5) return { ok: false, reason: 'acoustic-cut-not-supported-by-ending-boundary', cues, policy: VERSION }
    const start = Math.max(acousticStart, c.sourceStart, row.overlap.sourceStart ?? c.sourceStart, c.precedingBodyEnd + .1, (row.overlap.precedingBodyEnd ?? c.precedingBodyEnd) + .1), semanticEnd = Math.min(c.sourceEnd, row.overlap.sourceEnd ?? c.sourceEnd)
    if (start >= semanticEnd || start >= row.transcript.duration - .5) return { ok: false, reason: 'no-acoustic-semantic-intersection', cues, policy: VERSION }
    boundaries.push({ unitId: row.unitId, sourceStart: start, end: row.transcript.duration, acousticStart, preservedAcousticPrefixSeconds: start - acousticStart, fullAnnouncementCandidate: c.candidateStart, preservedUnverifiedAnnouncementLead: Math.max(0, start - c.candidateStart) })
  }
  return { ok: true, reason: 'aligned-ending-repeated-acoustic-tail-and-overlap-proof', cues, boundaries, policy: VERSION, noUniversalTokenProbabilityClaim: true }
}
module.exports = { cue, decide, overlapStable, confirmationWindow, recoveryWindow, semanticDecision, normalize, VERSION }
