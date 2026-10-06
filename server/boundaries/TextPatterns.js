const { normalize, semantic } = require('./AutomaticPolicy')
const { hash } = require('./contract')
const { canonical, distance } = require('./TextNormalization')
function clusters(transcripts) {
  const proposals = []
  for (const transcript of transcripts.slice(0, 10)) {
    if (!transcript.realInference) continue
    const sentences = transcript.sentences.filter((sentence) => !sentence.truncated && sentence.sourceStart >= transcript.start && sentence.sourceEnd <= transcript.end)
    for (let start = 0; start < sentences.length; start++) {
      // A semantic announcement must begin the phrase; body dialogue and recap
      // vetoes survive concatenation. No arbitrary common narrative sentence.
      if (!semantic(sentences[start].text, transcript.kind)) continue
      let text = ''
      for (let end = start; end < Math.min(sentences.length, start + 8); end++) {
        if (sentences[end].sourceEnd - sentences[start].sourceStart > 30) break
        text += sentences[end].text
        if (!semantic(text, transcript.kind)) break
        const normalized = canonical(text).slice(0, 400)
        if (normalized.length < 8) continue
        proposals.push({ unitId: transcript.unitId, kind: transcript.kind, start: sentences[start].sourceStart, end: sentences[end].sourceEnd, text, normalized, evidenceId: transcript.id, modelId: transcript.modelId, words: sentences.slice(start, end + 1).flatMap((sentence) => sentence.words || []) })
      }
    }
  }
  const result = [],
    used = new Set()
  for (const seed of proposals.sort((a, b) => b.normalized.length - a.normalized.length)) {
    if (used.has(seed.evidenceId)) continue
    const matching = proposals.filter((row) => row.kind === seed.kind && row.modelId === seed.modelId && Math.abs(row.normalized.length - seed.normalized.length) <= seed.normalized.length * 0.2 && distance(seed.normalized, row.normalized) <= Math.max(1, seed.normalized.length * 0.2))
    const support = [...new Map(matching.map((row) => [row.unitId, row])).values()]
    if (support.length < 2) continue
    support.forEach((row) => used.add(row.evidenceId))
    result.push({ id: hash(['book-text-v1', seed.normalized, support.map((row) => row.evidenceId)]), kind: seed.kind, text: seed.text, support: support.map(({ normalized, words, modelId, ...row }) => row), distinctUnits: support.length, executable: false, evidence: 'Repeated ASR text proposal; acoustic cut, body negatives and independent holdouts still required.' })
    if (result.length >= 8) break
  }
  return result
}
module.exports = { clusters, canonical, distance }
