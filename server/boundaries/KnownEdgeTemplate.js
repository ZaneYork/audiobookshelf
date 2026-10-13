const Edge=require('./SemanticEdgeAnnotation'),Robust=require('./RobustPatterns'),{canonical,textSimilarity}=require('./TextNormalization'),{hash}=require('./contract')
const VERSION='same-album-complete-edge-template-v1'
function referenceCandidate(reference) {
  if(Edge.preservationIssue(reference.transcript,reference.annotation,reference.kind))return null
  const scoped=Edge.candidate(reference.transcript,reference.annotation,reference.kind)
  if(scoped)return scoped
  const t=reference.transcript,a=reference.annotation,Annotation=require('./LlmOutroAnnotation'),Policy=require('./TieredOutroPolicy')
  if(reference.kind!=='outro'||!Array.isArray(t?.words)||a?.schema!==Annotation.VERSION||a.verifiedInputId!==Annotation.buildInput(t).inputId||a.lastWord!==t.words.length-1)return null
  const cue=Policy.cue({...t,semanticAnnotation:a})
  return cue.ok?{start:t.start+cue.sourceStart,end:t.start+cue.sourceEnd}:null
}
// Reuse a semantic label only for its full aligned block, with an independent
// spectral match and body/opposite-edge negatives. No farewell-only shrinking.
function match(reference,target,opposite) {
  if(!reference||!target||!opposite||reference.albumId!==target.albumId||reference.assetRevision!==target.assetRevision||reference.unitId===target.unitId||reference.kind!==target.kind||opposite.unitId!==target.unitId||opposite.kind===target.kind)return null
  const kind=target.kind,candidate=referenceCandidate(reference),t=target.transcript
  if(!candidate||!t?.realInference||!require('./AlignmentEvidence').inspectable(t)||!Array.isArray(t.words)||!t.words.length)return null
  let end=0;for(const w of t.words){if(typeof w.text!=='string'||!Number.isFinite(w.start)||!Number.isFinite(w.end)||w.start<end-1e-6||w.end<=w.start||w.end>t.duration)return null;end=w.end}
  const a=Math.ceil((candidate.start-reference.window.range[0])/Robust.STEP),b=Math.floor((candidate.end-reference.window.range[0])/Robust.STEP),features=reference.window.features.slice(a,b)
  if(b-a<20||a<0||b>reference.window.features.length||!Robust.diversity(features))return null
  const text=canonical(reference.transcript.words.slice(reference.annotation.firstWord,reference.annotation.lastWord+1).map(w=>w.text).join(''));if(text.length<6)return null
  let best=null
  for(let first=0;first<t.words.length;first++){
    if(kind==='outro'&&first===0)continue
    let proposed=''
    for(let last=first;last<t.words.length;last++){
      proposed+=canonical(t.words[last].text);if(proposed.length>text.length*1.15)break
      if(proposed.length<text.length*.85||kind==='intro'&&last===t.words.length-1||kind==='outro'&&last!==t.words.length-1)continue
      if(!require('./AlignmentEvidence').boundary(t,first,last,kind))continue
      const similarity=textSimilarity(text,proposed);if(similarity<.9)continue
      const start=t.start+t.words[first].start,finish=t.start+t.words[last].end,center=Math.ceil((start-target.window.range[0])/Robust.STEP)
      if(Edge.preservationIssue(t,{firstWord:first,lastWord:last},kind))continue
      // Spectral duration and semantic duration must both cover the whole block.
      if(Math.abs((finish-start)-(candidate.end-candidate.start))>.3)continue
      for(let delta=-2;delta<=2;delta++){
        const frame=center+delta,score=Robust.quality(features,target.window.features,frame),pattern={kind,features},matchedStart=target.window.range[0]+frame*Robust.STEP
        if(!score||!Robust.bodySafe(target.window,pattern,matchedStart)||!Robust.bodySafe(opposite.window,pattern,null))continue
        const label={version:1,schema:VERSION,classification:kind,firstWord:first,lastWord:last,start,end:finish,executable:false,semanticOnly:true,method:'heuristic-template',templateId:hash([VERSION,reference.albumId,reference.assetRevision,reference.annotation.inputId,features]),referenceUnitId:reference.unitId,referenceInputId:reference.annotation.inputId,textSimilarity:similarity,acoustic:score,bodyNegative:true,oppositeEdgeNegative:true,fullBlockPreserved:true,newLLMRequests:0}
        // The first >=90% substring can omit the final recognized syllable of
        // a complete introduction. Prefer the full text witness over that
        // earlier approximate prefix; all acoustic/body guards still apply.
        const durationDelta=Math.abs((finish-start)-(candidate.end-candidate.start))
        if(!best || similarity>best.label.textSimilarity || similarity===best.label.textSimilarity && durationDelta<best.durationDelta || similarity===best.label.textSimilarity && durationDelta===best.durationDelta && score.mean>best.label.acoustic.mean)best={label,durationDelta}
      }
    }
  }
  return best?.label||null
}
module.exports={VERSION,match}
