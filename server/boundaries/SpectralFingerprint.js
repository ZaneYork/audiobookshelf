const FFT = require('fft.js')
const RATE = 8000,
  STEP = 0.1,
  SIZE = 1024,
  BANDS = 40
const fft = new FFT(SIZE),
  hann = Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (SIZE - 1)))
const mel = (f) => 2595 * Math.log10(1 + f / 700),
  hz = (m) => 700 * (10 ** (m / 2595) - 1)
const edges = Array.from({ length: BANDS + 2 }, (_, i) => (hz(mel(80) + ((mel(3800) - mel(80)) * i) / (BANDS + 1)) * SIZE) / RATE)
const filters = Array.from({ length: BANDS }, (_, b) => {
  const rows = []
  for (let k = Math.ceil(edges[b]); k <= Math.floor(edges[b + 2]); k++) {
    const weight = k < edges[b + 1] ? (k - edges[b]) / (edges[b + 1] - edges[b]) : (edges[b + 2] - k) / (edges[b + 2] - edges[b + 1])
    if (weight > 0) rows.push([k, weight])
  }
  return rows
})
function spectralFingerprint(pcm) {
  const features = [],
    input = new Float64Array(SIZE),
    spectrum = fft.createComplexArray(),
    energy = []
  for (let frame = 0; frame < Math.floor(pcm.length / (RATE * STEP)); frame++) {
    const center = Math.round((frame + 0.5) * RATE * STEP)
    let sum = 0
    for (let i = 0; i < SIZE; i++) {
      const value = (pcm[center + i - SIZE / 2] || 0) / 32768
      sum += value * value
      input[i] = value * hann[i]
    }
    energy.push(Math.sqrt(sum / SIZE))
    if (sum / SIZE < 1e-7) {
      features.push(null)
      continue
    }
    fft.realTransform(spectrum, input)
    const bands = filters.map((rows) => Math.log(1e-6 + rows.reduce((s, [k, w]) => s + (w * (spectrum[k * 2] ** 2 + spectrum[k * 2 + 1] ** 2)) / SIZE, 0)))
    const mean = bands.reduce((a, b) => a + b, 0) / BANDS,
      centered = bands.map((v) => v - mean),
      norm = Math.hypot(...centered)
    features.push(norm > 1e-6 ? centered.map((v) => v / norm) : null)
  }
  return { features, energy, step: STEP, algorithm: 'mel40-hann1024-v1' }
}
function cosine(a, b) {
  return !a && !b ? 1 : !a || !b ? 0 : a.reduce((s, v, i) => s + v * b[i], 0)
}
module.exports = { spectralFingerprint, cosine, STEP }
