// Conservative edge-window experiment, not a semantic classifier. All matches require review.
const FRAME_SECONDS = 0.25
function fingerprint(pcm, sampleRate = 8000) {
  const width = Math.round(sampleRate * FRAME_SECONDS),
    features = []
  for (let start = 0; start + width <= pcm.length; start += width) {
    const bands = [125, 250, 500, 1000, 1500, 2000, 3000].map((f) => {
      const c = 2 * Math.cos((2 * Math.PI * f) / sampleRate)
      let a = 0,
        b = 0
      for (let i = start; i < start + width; i++) {
        const v = pcm[i] + c * a - b
        b = a
        a = v
      }
      return Math.log1p(Math.max(0, a * a + b * b - c * a * b))
    })
    const norm = Math.hypot(...bands)
    features.push(norm > 1 ? bands.map((v) => v / norm) : null)
  }
  return features
}
function match(source, template, threshold = 0.995) {
  if (template.length < 8 || template.some((f) => !f)) return null
  let best = null
  for (let i = 0; i + template.length <= source.length; i++) {
    let score = 0
    let valid = true
    for (let j = 0; j < template.length; j++) {
      if (!source[i + j]) {
        valid = false
        break
      }
      const similarity = source[i + j].reduce((sum, v, k) => sum + v * template[j][k], 0)
      if (similarity < threshold) {
        valid = false
        break
      }
      score += similarity
    }
    if (valid && (!best || score > best.score)) best = { offset: i * FRAME_SECONDS, length: template.length * FRAME_SECONDS, score: score / template.length }
  }
  return best
}
module.exports = { fingerprint, match, FRAME_SECONDS }
