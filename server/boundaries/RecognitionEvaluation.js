// Evaluate frozen predictions against independent audio reviews. Production
// markers and model labels are not a substitute for held-out human truth.
const key = row => JSON.stringify([row.bookId, row.unitId, row.kind])
const overlap = (a, b) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start))
const interval = x => x && Number.isFinite(x.start) && Number.isFinite(x.end) && x.start >= 0 && x.end > x.start
const mean = xs => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null
function evaluate(predictions, dataset = null) {
  if (predictions?.version !== 1 || !Number.isFinite(Date.parse(predictions.frozenAt)) || !Array.isArray(predictions.rows)) throw Error('Frozen version 1 predictions required')
  const rows = new Map()
  for (const row of predictions.rows) {
    if (!row.bookId || !row.unitId || !row.assetRevision || !['intro', 'outro'].includes(row.kind) || !['present', 'none', 'unresolved', 'conflict', 'manual-locked'].includes(row.status) || row.status === 'present' && !interval(row.range) || rows.has(key(row))) throw Error('Invalid or duplicate prediction')
    rows.set(key(row), row)
  }
  const automatic = predictions.rows.filter(r => ['present', 'none'].includes(r.status)).length
  const result = {version:1,total:rows.size,automaticResolved:automatic,automaticCoverage:rows.size ? automatic / rows.size : null,manualResolved:predictions.rows.filter(r=>r.status==='manual-locked').length,requiresReview:predictions.rows.filter(r=>['unresolved','conflict'].includes(r.status)).length,accuracy:null,holdout:null}
  if (!dataset) return result
  if (dataset.version !== 1 || !Array.isArray(dataset.examples) || !Array.isArray(dataset.trainingUnits)) throw Error('Version 1 held-out dataset required')
  const training = new Set(dataset.trainingUnits.map(r=>JSON.stringify([r.bookId,r.unitId]))), seen = new Set(), errors = [], reviewSeconds = [], scored = []
  const tolerance=dataset.boundaryToleranceSeconds??.18
  if(!Number.isFinite(tolerance)||tolerance<0||tolerance>1)throw Error('Invalid evaluation boundary tolerance')
  let decided=0, correct=0, safelyCorrect=0, falseSkip=0, missedSkip=0, protectedBodyCuts=0, protectedBodySeconds=0
  for (const example of dataset.examples) {
    const k=key(example), p=rows.get(k), label=example.label, audit=example.audit
    if (!p || seen.has(k) || example.assetRevision!==p.assetRevision || example.split!=='holdout' || example.provenance!=='human-audio-review' || !audit?.reviewerId || !Number.isFinite(Date.parse(audit.reviewedAt)) || Date.parse(audit.reviewedAt)<Date.parse(predictions.frozenAt) || training.has(JSON.stringify([example.bookId,example.unitId]))) throw Error('Gold must be an independent human audio review of an untrained, source-matched frozen prediction')
    if (!['present','none'].includes(label?.status) || label.status==='present'&&!interval(label) || !Array.isArray(example.protectedIntervals) || example.protectedIntervals.some(x=>!interval(x))) throw Error('Invalid gold interval or protected body spans')
    seen.add(k)
    const automated=['present','none'].includes(p.status), same=automated&&p.status===label.status
    if (automated) { decided++; if (same) correct++ }
    if(p.status==='present'&&label.status==='none')falseSkip++
    if(p.status==='none'&&label.status==='present')missedSkip++
    if(p.status==='present'&&label.status==='present')errors.push(Math.abs(p.range.start-label.start),Math.abs(p.range.end-label.end))
    const cut=p.status==='present'?example.protectedIntervals.reduce((sum,x)=>sum+overlap(p.range,x),0):0
    if(cut>.001){protectedBodyCuts++;protectedBodySeconds+=cut}
    if(same&&cut<=.001&&(p.status==='none'||Math.max(Math.abs(p.range.start-label.start),Math.abs(p.range.end-label.end))<=tolerance))safelyCorrect++
    if(Number.isFinite(audit.secondsSpent)&&audit.secondsSpent>=0)reviewSeconds.push(audit.secondsSpent)
    scored.push({bookId:p.bookId,unitId:p.unitId,kind:p.kind,automated,classificationCorrect:automated?same:null,protectedBodyCutSeconds:cut})
  }
  const sorted=errors.sort((a,b)=>a-b)
  result.accuracy=decided?safelyCorrect/decided:null
  result.holdout={examples:seen.size,automaticallyDecided:decided,classificationCorrect:correct,classificationAccuracy:decided?correct/decided:null,safelyCorrect,boundaryToleranceSeconds:tolerance,coverage:seen.size?decided/seen.size:null,falseSkip,missedSkip,protectedBodyCuts,protectedBodySeconds,boundaryErrorSeconds:{count:errors.length,mean:mean(errors),p95:errors.length?sorted[Math.ceil(errors.length*.95)-1]:null,max:errors.length?sorted.at(-1):null},reviewTime:{observations:reviewSeconds.length,totalSeconds:reviewSeconds.length?reviewSeconds.reduce((a,b)=>a+b,0):null,meanSeconds:mean(reviewSeconds)},rows:scored}
  return result
}
module.exports = { evaluate }
