// Unsupported forced tokens remain in the original word table and keep their
// original indices. They can never be included in an executable block.
function scoped(t) {
  return t?.realInference === true && t.sourceDurationMatches !== false &&
    t.ctcAlignment?.mode === 'forced' && t.ctcAlignment.result?.alignmentPolicy === 'sensevoice-external-ctc-v1' &&
    t.scopedAlignment === 'supported-block-and-adjacent-body-v1' &&
    Array.isArray(t.words) && t.words.some(w => w.supported === true)
}
const inspectable = t => t?.alignmentValid === true || scoped(t)
function supports(t, first, last) {
  if (!Number.isInteger(first) || !Number.isInteger(last) || first < 0 || last < first || last >= (t?.words?.length || 0)) return false
  return inspectable(t) && t.words.slice(first, last + 1).every(w => w.supported !== false)
}
function boundary(t, first, last, kind) {
  return supports(t, kind === 'outro' ? first - 1 : first, kind === 'intro' ? last + 1 : last)
}
module.exports = { scoped, inspectable, supports, boundary }
