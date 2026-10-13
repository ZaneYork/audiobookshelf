const { createHash } = require('node:crypto')
const { run } = require('./LocalAsr')
const VERSION = 'decoded-source-sample-clock-v1'
const RATE = 8000
const sampleEqual = (a, b, rate = RATE) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 1 / rate + 1e-9

// Playback seeks use the format's time origin, not necessarily timestamp zero.
// Stream/container durations are estimates; the last decoded frame is evidence.
function endpoint(probe) {
  const stream = probe.streams?.[0], frames = probe.frames, origin = Number(probe.format?.start_time), rate = Number(stream?.sample_rate)
  if (!Number.isFinite(origin) || !(rate > 0) || !Array.isArray(frames) || !frames.length) return null
  let previous = -Infinity, end
  for (const frame of frames) {
    const time = Number(frame.best_effort_timestamp_time ?? frame.pts_time)
    if (!Number.isFinite(time) || !Number.isInteger(frame.nb_samples) || frame.nb_samples <= 0 || time < previous) return null
    previous = time; end = time + frame.nb_samples / rate - origin
  }
  return { end, origin, sampleRate: rate, formatDuration: Number(probe.format.duration) }
}
function coverage(range, samples, parts, proof = null, rate = RATE) {
  const requestedDuration = range[1] - range[0], duration = samples / rate
  const base = { version: VERSION, sampleRate: rate, samples, requestedRange: [...range], requestedDuration, duration, start: range[0], end: range[0] + duration, timestampsShifted: false, samplesAdded: 0 }
  if (!Number.isSafeInteger(samples) || samples <= 0 || samples > Math.round(requestedDuration * rate)) return { ...base, status: 'invalid-sample-count' }
  if (samples === Math.round(requestedDuration * rate)) return { ...base, status: 'complete' }
  const part = parts[0], native = proof && endpoint(proof.probe)
  // An interior chapter boundary or a concatenation gap cannot be excused as EOF.
  if (parts.length !== 1 || !native || !proof.signature || Math.abs(part.fileEnd - part.track.duration) > 1e-6 || Math.abs(part.fileEnd - native.formatDuration) > 1e-6 || !(native.end < part.fileEnd) || !sampleEqual(duration, native.end - part.fileStart,rate)) return { ...base, status: 'unverified-short-window' }
  return { ...base, status: 'verified-source-eof', sourceSignature: proof.signature, fileId: part.fileId, fileStart: part.fileStart, nativeEndpoint: native.end, sourceTimeOrigin: native.origin, nativeSampleRate: native.sampleRate, unavailableRequestedTailSeconds: requestedDuration - duration }
}
async function inspect(pcm, range, parts, manager, options = {}) {
  let proof = null
  const rate = options.sampleRate || RATE
  const part = parts[0]
  if (pcm.length % 2 === 0 && pcm.length / 2 < Math.round((range[1] - range[0]) * rate) && parts.length === 1 && Math.abs(part.fileEnd - part.track.duration) <= 1e-6) {
    try {
      const before = await manager.sourceIdentity.inspect(part.track)
      const probe = JSON.parse((await run(options.ffprobe || process.env.FFPROBE_PATH || 'ffprobe', ['-v','error','-select_streams','a:0','-read_intervals',`${Math.max(0, part.fileEnd - 1)}%+2`,'-show_frames','-show_streams','-show_format','-show_entries','frame=pts_time,best_effort_timestamp_time,nb_samples:stream=sample_rate:format=start_time,duration','-of','json',part.track.metadata.path], manager, 256 * 1024, 60000)).toString())
      const after = await manager.sourceIdentity.inspect(part.track)
      if (before.signature === after.signature) proof = { signature: before.signature, probe }
    } catch { /* Missing probe/evidence keeps a short clip non-executable. */ }
  }
  const value = coverage(range, pcm.length / 2, parts, proof,rate)
  value.pcmSHA256 = createHash('sha256').update(pcm).digest('hex')
  return value
}
function verified(clock, duration) {
  if (clock?.version !== VERSION || !['complete','verified-source-eof'].includes(clock.status) || ![8000,16000].includes(clock.sampleRate) || !Number.isSafeInteger(clock.samples) || clock.samples <= 0 || !Array.isArray(clock.requestedRange) || clock.requestedRange.length !== 2 || !clock.requestedRange.every(Number.isFinite) || clock.start !== clock.requestedRange[0] || clock.requestedRange[1] <= clock.start || !sampleEqual(clock.requestedDuration,clock.requestedRange[1]-clock.start,16000) || !sampleEqual(clock.end-clock.start,clock.duration,16000) || !sampleEqual(clock.duration,clock.samples/clock.sampleRate,16000) || !sampleEqual(duration,clock.duration,16000)) return false
  if (clock.status === 'complete') return clock.samples === Math.round(clock.requestedDuration * clock.sampleRate)
  return typeof clock.sourceSignature === 'string' && !!clock.sourceSignature && Number.isFinite(clock.fileStart) && Number.isFinite(clock.nativeEndpoint) && clock.duration < clock.requestedDuration && sampleEqual(clock.duration,clock.nativeEndpoint-clock.fileStart,clock.sampleRate)
}
// Revalidate an old, unchanged native word table. A duration flag alone never
// recovers forced external text, malformed timestamps, or an empty hypothesis.
function recover(raw, clock) {
  if (!raw?.realInference || raw.ctcAlignment || raw.alignmentReason !== 'decoded-source-duration-mismatch' || !verified(clock, raw.duration) || clock.status !== 'verified-source-eof' || raw.start !== clock.start || !sampleEqual(raw.end, clock.requestedRange[1]) || !['sensevoice-small-local','paraformer-zh-local'].includes(raw.provider) || !raw.alignmentComplete || raw.excludedTerminalUnits?.length) return raw
  const times = raw.raw?.timestamp, originals = raw.originalAlignmentWords, words = raw.words
  if (!Array.isArray(words) || !words.length || words.length > 4000 || !Array.isArray(times) || !Array.isArray(originals) || words.length !== times.length || words.length !== originals.length) return raw
  let previous = 0
  for (let i = 0; i < words.length; i++) {
    const w = words[i], pair = times[i]
    if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(Number.isFinite) || w.text !== originals[i] || w.start !== pair[0] / 1000 || w.end !== pair[1] / 1000 || !Number.isFinite(w.start) || !Number.isFinite(w.end) || w.start < previous - 1e-6 || w.end <= w.start || w.end > raw.duration) return raw
    previous = w.end
  }
  return { ...raw, end: clock.end, requestedRange: [...clock.requestedRange], sourceClock: clock, sourceDurationMatches: true, requestedDurationMatches: false, alignmentValid: true, alignmentReason: null, sourceClockRecovery: { policy: VERSION, originalASRInputId: raw.id, originalAlignmentReason: raw.alignmentReason, derivedFromUnchangedRawTimestamps: true, newInference: false, timestampsShifted: false } }
}
module.exports = { VERSION, RATE, sampleEqual, endpoint, coverage, inspect, verified, recover }
