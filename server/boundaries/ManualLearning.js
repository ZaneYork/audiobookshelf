const { hash } = require('./contract')
const Manual = require('./ManualEdges')
const Edge = require('./SemanticEdgeAnnotation')

// Derive learning evidence from current human decisions on every corpus read.
// No stale copied corpus can hide an edit, undo, or an explicit negative.
function reconcile(corpus, manual, item, model, source) {
  if (manual?.assetRevision !== source.assetRevision || !manual.edgeEdits) return corpus
  const units = new Map(model.units.map(u => [u.id, u]))
  const references = corpus.references.filter(r => r.evidence?.approval !== 'human-edge-review')
  const negativeTexts = (corpus.negativeTexts || []).filter(text => !(corpus.manualNegativeTexts || []).includes(text))
  const manualNegativeTexts = [], edges = corpus.edges.map(original => {
    const edge = {...original}; delete edge.humanReview
    const unit = units.get(edge.unitId), t = edge.full
    if (!unit || !t || !require('./AlbumRuleMatcher').validTranscript(t, unit)) return edge
    const review = Manual.state(manual, unit, edge.kind)
    if (!review || review.legacy || !Manual.locked(manual, unit, edge.kind)) return edge
    if (review.status === 'none') {
      const text = t.words.map(w => w.text).join('')
      if (text.length >= 12) manualNegativeTexts.push(text)
      return edge
    }
    const marks = (manual.segments || []).filter(s => s.chapterId === unit.chapterId && s.chapterVersion === unit.version && s.kind === edge.kind && s.reviewStatus === 'approved')
    // Disjoint blocks remain manual until the template engine supports them.
    if (marks.length !== 1) return edge
    const mark = marks[0], indices = t.words.flatMap((w, i) => t.start + w.start >= mark.start - .02 && t.start + w.end <= mark.end + .02 ? [i] : [])
    if (!indices.length) return edge
    const first = indices[0], last = indices.at(-1)
    if (Math.abs(t.start + t.words[first].start - mark.start) > .18 || Math.abs(t.start + t.words[last].end - mark.end) > .18) return edge
    const input = Edge.buildInput(t, edge.kind)
    const annotation = Edge.validate(input, {version:1,inputId:input.inputId,classification:edge.kind,firstWord:first,lastWord:last,quality:{context:'adequate',transition:'adequate',segment:'adequate'},issues:[],reason:'Explicit human review of this source interval'})
    const candidate = Edge.candidate(t, annotation, edge.kind)
    if (!candidate) return edge
    const text = t.words.slice(first, last + 1).map(w => w.text).join('')
    if (require('./AlbumRuleMatcher').normalize(text).length < 12) return edge
    const id = 'human-ref-' + hash([item.id,unit.version,edge.kind,t.id,review.revision,mark.start,mark.end]).slice(0,24)
    const evidence = {approval:'human-edge-review',reviewerId:review.reviewerId,reviewedAt:review.reviewedAt,reviewRevision:review.revision}
    references.push({id,albumId:item.id,unitId:unit.id,transcriptId:t.id,kind:edge.kind,text,duration:candidate.end-candidate.start,approved:true,evidence})
    edge.humanReview = {...evidence,assetRevision:source.assetRevision,geometryRevision:model.geometryRevision,unitVersion:unit.version,fullTranscriptId:t.id,fullAnnotation:annotation,decision:{...candidate,ok:true},referenceId:id}
    return edge
  })
  return {...corpus,references,edges,negativeTexts:[...new Set([...negativeTexts,...manualNegativeTexts])],manualNegativeTexts:[...new Set(manualNegativeTexts)]}
}
module.exports = { reconcile }
