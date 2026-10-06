// Explicit contract: advance in ascending publishedAt, then index, then stable id.
// Do not pick the most recent unfinished episode or treat book tracks as episodes.
function nextEpisode(episodes, currentId, isFinished = () => false) {
  const ordered = episodes.filter(e => e.audioFile?.duration > 0).slice().sort((a, b) =>
    (new Date(a.publishedAt || 0).valueOf() - new Date(b.publishedAt || 0).valueOf()) ||
    ((a.index || 0) - (b.index || 0)) || a.id.localeCompare(b.id))
  const index = ordered.findIndex(e => e.id === currentId)
  if (index < 0) return null
  return ordered.slice(index + 1).find(e => !isFinished(e.id)) || null
}
module.exports = { nextEpisode }
