const { hash } = require('./contract')

// New edits are edge-scoped. Explicit unreviewed overrides a legacy chapter lock.
function state(manifest, unit, kind) {
  const value = manifest?.edgeEdits?.[unit.chapterId]?.[kind]
  if (value) return value.unitVersion === unit.version ? value : null
  return manifest?.chapterEdits?.[unit.chapterId] === unit.version
    ? { unitVersion: unit.version, status: 'confirmed', legacy: true }
    : null
}
const locked = (manifest, unit, kind) => ['present', 'none', 'confirmed'].includes(state(manifest, unit, kind)?.status)
const chapterLocked = (manifest, unit) => ['intro', 'outro'].every(kind => locked(manifest, unit, kind))
const revision = manifest => hash([manifest?.manifestRevision || '', manifest?.chapterEdits || {}, ...(manifest?.edgeEdits ? [manifest.edgeEdits] : [])])
module.exports = { state, locked, chapterLocked, revision }
