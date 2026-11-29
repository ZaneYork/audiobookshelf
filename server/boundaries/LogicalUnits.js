const { hash } = require('./contract')
const finite = (value) => Number.isFinite(value)
const PART_EPS = 1e-4

function isLegacyTrimmedOneToOne(tracks, chapters) {
  if (tracks.length < 2 || chapters.length !== tracks.length) return false
  let trimmedCount = 0
  for (let i = 0; i < tracks.length; i++) {
    const track = tracks[i]
    const chapter = chapters[i]
    const tStart = track.startOffset
    const tEnd = track.startOffset + track.duration
    if (chapter.start < tStart - 0.05 || chapter.end > tEnd + 0.05 || chapter.end <= chapter.start) return false
    if (chapter.start - tStart > 1.0 || tEnd - chapter.end > 1.0) trimmedCount++
  }
  return trimmedCount >= Math.min(3, tracks.length)
}

function logicalUnits(item, episodeId = null) {
  const tracks = item.getTrackList(episodeId)
  let end = 0
  for (const track of tracks) {
    if (!finite(track.startOffset) || !finite(track.duration) || track.duration <= 0 || Math.abs(track.startOffset - end) > 0.05) return { state: 'unreliable-tracks', units: [] }
    end = track.startOffset + track.duration
  }
  if (!tracks.length) return { state: 'no-source', units: [] }
  const chapters = episodeId ? [] : item.media.chapters || []
  let ranges
  if (chapters.length) {
    if (chapters.length > 10000) return { state: 'unreliable-chapters', units: [] }
    let previous = 0
    for (const chapter of chapters) {
      if (!finite(chapter.start) || !finite(chapter.end) || chapter.start < previous || chapter.start < 0 || chapter.end <= chapter.start || chapter.end > end + 0.01) return { state: 'unreliable-chapters', units: [] }
      previous = chapter.end
    }
    const expandLegacyGaps = isLegacyTrimmedOneToOne(tracks, chapters)
    ranges = chapters.map((chapter, index) => ({
      start: expandLegacyGaps ? tracks[index].startOffset : chapter.start,
      end: expandLegacyGaps ? tracks[index].startOffset + tracks[index].duration : chapter.end,
      kind: 'chapter',
      index,
      title: chapter.title || '',
      metadataId: chapter.id ?? index
    }))
  } else ranges = tracks.map((track, index) => ({ start: track.startOffset, end: track.startOffset + track.duration, kind: episodeId ? 'episode' : 'track', index, title: track.title || '', metadataId: track.ino || track.index }))
  const geometryRevision = hash(ranges.map((unit) => [unit.kind, unit.metadataId, unit.start, unit.end]))
  let trackCursor = 0
  const units = ranges.map((range) => {
    while (trackCursor < tracks.length && tracks[trackCursor].startOffset + tracks[trackCursor].duration <= range.start + PART_EPS) trackCursor++
    const parts = []
    for (let index = trackCursor; index < tracks.length && tracks[index].startOffset < range.end - PART_EPS; index++) {
      const track = tracks[index],
        trackEnd = track.startOffset + track.duration,
        start = Math.max(range.start, track.startOffset),
        end = Math.min(range.end, trackEnd)
      if (end - start <= PART_EPS) continue
      parts.push({
        fileId: String(track.ino || track.index),
        start,
        end,
        fileStart: start === track.startOffset ? 0 : Math.max(0, start - track.startOffset),
        fileEnd: end === trackEnd ? track.duration : Math.min(track.duration, end - track.startOffset),
        track
      })
    }
    return { ...range, id: hash([item.id, episodeId, geometryRevision, range.kind, range.metadataId, range.start, range.end]), version: geometryRevision, eligible: range.end - range.start >= 20, parts }
  })
  return { state: chapters.length ? 'chapters' : 'tracks', geometryRevision, duration: end, units }
}
function sourceParts(unit, start, end) {
  if (!finite(start) || !finite(end) || start < unit.start || end > unit.end || end <= start) throw Error('Window outside logical unit')
  return unit.parts.filter((part) => part.start < end && part.end > start).map((part) => ({ ...part, start: Math.max(start, part.start), end: Math.min(end, part.end), fileStart: part.fileStart + Math.max(start, part.start) - part.start, fileEnd: part.fileStart + Math.min(end, part.end) - part.start }))
}
function representatives(units, maximum = 5) {
  const eligible = units.filter((unit) => unit.eligible)
  if (eligible.length <= maximum) return eligible
  return [...new Set([0, Math.floor((eligible.length - 1) / 2), eligible.length - 1, Math.floor((eligible.length - 1) / 4), Math.floor((3 * (eligible.length - 1)) / 4)])].slice(0, maximum).map((index) => eligible[index])
}
module.exports = { logicalUnits, sourceParts, representatives }
