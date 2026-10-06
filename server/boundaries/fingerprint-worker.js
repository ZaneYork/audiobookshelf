const { parentPort, workerData } = require('node:worker_threads')
const { fingerprint, match } = require('./fingerprint')

if (workerData.action === 'fingerprint') {
  const data = new DataView(workerData.buffer)
  const pcm = Array.from({ length: Math.floor(data.byteLength / 2) }, (_, i) => data.getInt16(i * 2, true) / 32768)
  parentPort.postMessage(fingerprint(pcm))
} else if (workerData.action === 'match') {
  const hits = workerData.templates.flatMap((template) => {
    const hit = match(workerData.features, template.features)
    return hit ? [{ templateId: template.id, ...hit }] : []
  })
  parentPort.postMessage(hits)
} else {
  throw Error('Unknown boundary computation')
}
