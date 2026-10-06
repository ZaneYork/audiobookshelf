const { parentPort, workerData } = require('node:worker_threads')
const { fingerprint, match } = require('./fingerprint')

if (workerData.action === 'spectral') {
  const data = new DataView(workerData.buffer)
  const pcm = Int16Array.from({ length: Math.floor(data.byteLength / 2) }, (_, i) => data.getInt16(i * 2, true))
  parentPort.postMessage(require('./SpectralFingerprint').spectralFingerprint(pcm))
} else if (workerData.action === 'fingerprint') {
  const data = new DataView(workerData.buffer)
  const pcm = Array.from({ length: Math.floor(data.byteLength / 2) }, (_, i) => data.getInt16(i * 2, true) / 32768)
  parentPort.postMessage(fingerprint(pcm))
} else if (workerData.action === 'match') {
  const hits = workerData.templates.flatMap((template) => {
    const hit = match(workerData.features, template.features)
    return hit ? [{ templateId: template.id, ...hit }] : []
  })
  parentPort.postMessage(hits)
} else if (workerData.action === 'automatic-discover') {
  const Robust = require('./RobustPatterns')
  const pattern = Robust.discover(workerData.windows, workerData.kind)
  const negative = !!pattern && workerData.opposites.some((window) => !Robust.bodySafe(window, pattern, workerData.kind === 'intro' ? window.unit.start : window.unit.end - pattern.length))
  parentPort.postMessage({ pattern, negative })
} else if (workerData.action === 'automatic-match') {
  const Robust = require('./RobustPatterns')
  const match = Robust.matchEdge(workerData.window, workerData.pattern)
  parentPort.postMessage(match && Robust.bodySafe(workerData.window, workerData.pattern, match.start) && Robust.bodySafe(workerData.opposite, workerData.pattern, match.start) ? match : null)
} else {
  throw Error('Unknown boundary computation')
}
