const VERSION = 'bounded-CIF-edge-overhang-v1'

// Derived evidence from an unchanged real model input. Never shift timestamps
// or reuse the derived result as another independent ASR observation.
function recover(raw) {
  if (!raw?.realInference || raw.alignmentValid || raw.provider !== 'paraformer-zh-local' || raw.alignmentReason !== 'alignment-outside-source-or-nonmonotonic' || raw.sourceDurationMatches === false) return raw
  const words = raw.originalAlignmentWords, times = raw.raw?.timestamp
  if (!Array.isArray(words) || !Array.isArray(times) || !words.length || words.length !== times.length || !Number.isFinite(raw.duration) || raw.duration <= 0) return raw
  const aligned = [], excludedInitialUnits = [], excludedTerminalUnits = []
  let previous = -Infinity
  for (let i = 0; i < words.length; i++) {
    const pair = times[i], text = words[i]
    if (typeof text !== 'string' || text.length > 100 || !Array.isArray(pair) || pair.length !== 2 || !pair.every(Number.isFinite)) return raw
    const start = pair[0] / 1000, end = pair[1] / 1000
    if (end <= start || start < previous - 1e-6) return raw
    if (start < 0) {
      if (i !== 0 || start < -.12 || end <= 0 || end > raw.duration) return raw
      excludedInitialUnits.push({text,start,end,reason:'leading-CIF-unit-crosses-source-window; entire-unit-excluded'})
    } else if (end > raw.duration) {
      if (i !== words.length - 1 || start >= raw.duration || end > raw.duration + .12) return raw
      excludedTerminalUnits.push({text,start,end,reason:'terminal-CIF-frame-overhang-unit-excluded'})
    } else aligned.push({text,start,end})
    previous = end
  }
  if (!excludedInitialUnits.length || !aligned.length) return raw
  return {...raw,words:aligned,alignmentValid:true,alignmentReason:null,alignmentComplete:false,excludedInitialUnits,excludedTerminalUnits,alignmentRecovery:{policy:VERSION,originalASRInputId:raw.id,originalAlignmentReason:raw.alignmentReason,derivedFromUnchangedRawTimestamps:true,newInference:false,timestampsShifted:false,partialBoundaryUnitsExcluded:true}}
}
module.exports = {VERSION,recover}
