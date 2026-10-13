// Reuse existing source-bound evidence before requesting another ASR/LLM pass.
// A spectral witness is not represented as a second ASR transcript.
const Matcher = require('./AlbumRuleMatcher')
const Decision = require('./SemanticEdgeDecision')
const Known = require('./KnownEdgeTemplate')
const {hash} = require('./contract')
async function hydrate(c, manager) {
  const windows = new Map(), cache = manager.acousticReuseWindows ||= new Map()
  for (const edge of c.corpus.edges) {
    const key = edge.acousticWindow?.cacheKey
    if (!/^album-acoustic-[a-f0-9]{64}$/.test(key||'') || windows.has(key)) continue
    const saved = cache.get(key) || await manager.read(key)
    if (saved && (cache.has(key) || key === 'album-acoustic-'+hash(saved))) {
      cache.delete(key);cache.set(key,saved);if(cache.size>128)cache.delete(cache.keys().next().value)
      windows.set(key, saved)
    }
  }
  return {...c, acousticWindows:windows}
}
function proof(edge, unit, c) {
  const saved = edge.independentReview || (edge.modelResolution && c.corpus.assetRevision===c.source.assetRevision && c.corpus.geometryRevision===c.model.geometryRevision ? {...edge.modelResolution,assetRevision:c.source.assetRevision,geometryRevision:c.model.geometryRevision} : null)
  if (!saved || saved.assetRevision !== c.source.assetRevision || saved.geometryRevision !== c.model.geometryRevision || saved.unitVersion !== unit.version || saved.fullTranscriptId !== edge.full?.id || saved.confirmationTranscriptId !== edge.confirmation?.id || !Matcher.validTranscript(edge.full, unit) || !Matcher.validTranscript(edge.confirmation, unit)) return null
  try {
    const result = Decision.decide({transcript:edge.full, annotation:saved.fullAnnotation, judgeIdentity:saved.judgeIdentity}, {transcript:edge.confirmation, annotation:saved.confirmationAnnotation, judgeIdentity:saved.judgeIdentity}, edge.kind)
    return result.ok ? {...saved,decision:result} : null
  } catch { return null }
}
function referenceProof(edge,unit,c){
  const independent=proof(edge,unit,c)
  if(independent)return independent
  const human=edge.humanReview
  if(!human || human.approval!=='human-edge-review' || human.assetRevision!==c.source.assetRevision || human.geometryRevision!==c.model.geometryRevision || human.unitVersion!==unit.version || human.fullTranscriptId!==edge.full?.id || !c.corpus.references.some(r=>r.id===human.referenceId&&r.evidence?.reviewRevision===human.reviewRevision))return null
  const decision=require('./SemanticEdgeAnnotation').candidate(edge.full,human.fullAnnotation,edge.kind)
  return decision?{...human,decision:{...decision,ok:true},humanReviewed:true}:null
}
function review(edge,unit,c){return referenceProof(edge,unit,c)?.decision||null}
function window(edge, unit, c) {
  const metadata = edge?.acousticWindow, cached = c.acousticWindows?.get(metadata?.cacheKey)
  const w = metadata ? {...cached,...metadata} : null
  if (!w || w.assetRevision !== c.source.assetRevision || w.geometryRevision !== c.model.geometryRevision || w.unitVersion !== unit.version || w.fullTranscriptId !== edge.full?.id || !w.sourceProofs?.length || w.sourceProofs.some(p => !/^[a-f0-9]{64}$/.test(p)) || !Array.isArray(w.range) || w.range.length !== 2 || !w.range.every(Number.isFinite) || w.range[0] < unit.start-.02 || w.range[1] > unit.end+.25 || w.range[1] <= w.range[0] || w.step !== .1 || !Array.isArray(w.features) || Math.abs(w.features.length-Math.floor((w.range[1]-w.range[0])/.1)) > 1 || w.features.length > 1800 || w.features.some(v => v !== null && (!Array.isArray(v) || v.length !== 40 || v.some(n => !Number.isFinite(n))))) return null
  return w
}
function match(rule, edge, unit, c, edges, units) {
  if(rule.pattern)return anchoredTemplate(rule,edge,unit,c,edges,units)
  const a = Matcher.candidate(rule, edge.full, unit, c.corpus.negativeTexts)
  if (!a.ok) return null
  const targetWindow = window(edge, unit, c), opposite = edges.get(unit.id+':'+(edge.kind==='intro'?'outro':'intro')), oppositeWindow = window(opposite, unit, c)
  if (!targetWindow || !oppositeWindow) return null
  const references=[...new Map([...rule.references,...c.corpus.references.filter(r=>r.albumId===rule.albumId&&r.kind===edge.kind&&r.approved)].map(r=>[r.id,r])).values()]
  for (const ref of references) {
    const sourceUnit = units.get(ref.unitId), sourceEdge = edges.get(ref.unitId+':'+edge.kind)
    if (!sourceUnit || ref.unitId === unit.id || !sourceEdge || ref.transcriptId !== sourceEdge.full?.id) continue
    const sourceReview=review(sourceEdge,sourceUnit,c),sourceCandidate=Matcher.candidate(rule,sourceEdge.full,sourceUnit,c.corpus.negativeTexts)
    // Identical complete texts may have several approved recordings. The rule
    // must cover that recording's independently confirmed ENTIRE block before
    // it can serve as an acoustic witness; it never becomes a template anchor
    // merely because its own label was inherited from another template.
    if(!sourceReview || !sourceCandidate.ok || Math.max(Math.abs(sourceCandidate.start-sourceReview.start),Math.abs(sourceCandidate.end-sourceReview.end))>.180001)continue
    const sourceWindow = window(sourceEdge, sourceUnit, c)
    if (!sourceWindow) continue
    let label
    try { label = Known.match({albumId:rule.albumId, assetRevision:c.source.assetRevision, unitId:sourceUnit.id, kind:edge.kind, transcript:sourceEdge.full, annotation:referenceProof(sourceEdge,sourceUnit,c).fullAnnotation, window:sourceWindow}, {albumId:rule.albumId, assetRevision:c.source.assetRevision, unitId:unit.id, kind:edge.kind, transcript:edge.full, window:targetWindow}, {unitId:unit.id, kind:opposite.kind, window:oppositeWindow}) } catch { continue }
    if (!label || label.firstWord !== a.firstWord || label.lastWord !== a.lastWord || Math.max(Math.abs(label.start-a.start), Math.abs(label.end-a.end)) > .002) continue
    const proof = {fullTranscriptId:edge.full.id, confirmationTranscriptId:null, windowStart:edge.full.start, windowEnd:edge.full.end, firstWord:edge.full.excludedInitialUnits?.length?-1:a.firstWord, lastWord:a.lastWord, wordCount:edge.full.words.length, bodyStart:a.bodyStart, bodyEnd:a.bodyEnd, nonBodyRanges:edge.nonBodyRanges||[]}
    const range = Matcher.expand(edge.kind, {start:a.start,end:a.end}, unit, proof)
    if (range.start < unit.start || range.end > unit.end || range.end <= range.start || (edge.kind==='intro' ? unit.end-range.end : range.start-unit.start) < 10) continue
    return {ok:true, policy:Matcher.VERSION, route:Matcher.VERSION, kind:edge.kind, mode:rule.mode, textMatched:true, ruleId:rule.id, ruleVersion:rule.version, albumId:rule.albumId, engineVersion:Matcher.VERSION, unitId:unit.id, unitVersion:unit.version, start:range.start, end:range.end, windowStart:0, text:a.text, fullTranscriptId:edge.full.id, confirmationTranscriptId:null, referenceId:ref.id, score:a.score, fullBlockScore:a.fullBlockScore, anchor:range.anchor, boundaryProof:{...proof,nonBodyRanges:undefined}, extensionReasons:range.reasons, nonBodyEvidenceIds:range.nonBodyEvidenceIds, bodyNegative:true, independentConfirmed:false, acousticVerified:true, confirmationMethod:Known.VERSION, templateEvidence:label, newLLMRequests:0}
  }
  return null
}
function anchoredTemplate(rule,edge,unit,c,edges,units){
  if(!Matcher.validTranscript(edge.full,unit))return null
  const anchors=Matcher.anchors(rule,edge.full),targetWindow=window(edge,unit,c),opposite=edges.get(unit.id+':'+(edge.kind==='intro'?'outro':'intro')),oppositeWindow=window(opposite,unit,c)
  if(!anchors.length||!targetWindow||!oppositeWindow)return null
  const references=[...new Map([...rule.references,...c.corpus.references.filter(r=>r.albumId===rule.albumId&&r.kind===edge.kind&&r.approved)].map(r=>[r.id,r])).values()]
  for(const ref of references){
    const sourceUnit=units.get(ref.unitId),sourceEdge=edges.get(ref.unitId+':'+edge.kind),saved=sourceUnit&&sourceEdge&&referenceProof(sourceEdge,sourceUnit,c)
    if(!saved||ref.unitId===unit.id||ref.transcriptId!==sourceEdge.full?.id||[saved.fullAnnotation,...(saved.confirmationAnnotation?[saved.confirmationAnnotation]:[])].some(a=>a.quality.context!=='adequate')||!Matcher.anchors(rule,sourceEdge.full).some(h=>h.first>=saved.fullAnnotation.firstWord&&h.last<=saved.fullAnnotation.lastWord))continue
    const sourceWindow=window(sourceEdge,sourceUnit,c);if(!sourceWindow)continue
    let label;try{label=Known.match({albumId:rule.albumId,assetRevision:c.source.assetRevision,unitId:sourceUnit.id,kind:edge.kind,transcript:sourceEdge.full,annotation:saved.fullAnnotation,window:sourceWindow},{albumId:rule.albumId,assetRevision:c.source.assetRevision,unitId:unit.id,kind:edge.kind,transcript:edge.full,window:targetWindow},{unitId:unit.id,kind:opposite.kind,window:oppositeWindow})}catch{continue}
    if(!label||edge.kind==='intro'&&label.firstWord>0||edge.kind==='outro'&&label.lastWord!==edge.full.words.length-1)continue
    const anchor=anchors.find(h=>h.first>=label.firstWord&&h.last<=label.lastWord),body=edge.kind==='intro'?edge.full.words[label.lastWord+1]:edge.full.words[label.firstWord-1]
    if(!anchor||!body||require('./SemanticEdgeAnnotation').preservationIssue(edge.full,label,edge.kind))continue
    const p={fullTranscriptId:edge.full.id,confirmationTranscriptId:null,windowStart:edge.full.start,windowEnd:edge.full.end,firstWord:edge.full.excludedInitialUnits?.length?-1:label.firstWord,lastWord:label.lastWord,wordCount:edge.full.words.length,bodyStart:edge.full.start+body.start,bodyEnd:edge.full.start+body.end,nonBodyRanges:edge.nonBodyRanges||[]},range=Matcher.expand(edge.kind,{start:label.start,end:label.end},unit,p)
    if(range.start<unit.start||range.end>unit.end||range.end<=range.start||(edge.kind==='intro'?unit.end-range.end:range.start-unit.start)<10)continue
    return {ok:true,policy:Matcher.VERSION,route:Matcher.VERSION,recognitionRoute:'bounded-anchor-acoustic-block-v1',kind:edge.kind,mode:rule.mode,textMatched:true,ruleId:rule.id,ruleVersion:rule.version,albumId:rule.albumId,engineVersion:Matcher.VERSION,unitId:unit.id,unitVersion:unit.version,start:range.start,end:range.end,windowStart:0,text:edge.full.words.slice(label.firstWord,label.lastWord+1).map(w=>w.text).join(''),fullTranscriptId:edge.full.id,confirmationTranscriptId:null,referenceId:ref.id,score:anchor.score,anchor:{start:anchor.start,end:anchor.end},completeBlock:range.anchor,anchorEvidence:{firstWord:anchor.first,lastWord:anchor.last,syllableEdits:anchor.syllableEdits,gapSyllables:anchor.gapSyllables},boundaryProof:{...p,nonBodyRanges:undefined},extensionReasons:range.reasons,nonBodyEvidenceIds:range.nonBodyEvidenceIds,bodyNegative:true,independentConfirmed:false,acousticVerified:true,confirmationMethod:Known.VERSION,templateEvidence:label,newLLMRequests:0}
  }
  return null
}
module.exports = {review, proof, referenceProof, window, match, hydrate}
