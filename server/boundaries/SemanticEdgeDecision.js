const Edge=require('./SemanticEdgeAnnotation'),{canonical,textSimilarity}=require('./TextNormalization')
const VERSION='scoped-independent-edge-v2'
function decide(full,confirmation,kind,tolerance=.18) {
  const a=Edge.candidate(full.transcript,full.annotation,kind),b=Edge.candidate(confirmation.transcript,confirmation.annotation,kind),base={ok:false,policy:VERSION,kind}
  if(!a||!b)return {...base,reason:'scoped-transition-or-alignment-not-confirmed'}
  const t=full.transcript,c=confirmation.transcript
  if(!full.judgeIdentity||full.judgeIdentity!==confirmation.judgeIdentity||!t.modelId||t.modelId!==c.modelId||!t.unitId||t.unitId!==c.unitId||!t.id||t.id===c.id)return {...base,reason:'independent-provider-or-source-mismatch'}
  if(![t.start,t.end,c.start,c.end].every(Number.isFinite)||Math.abs(t.end-t.start-t.duration)>.02||Math.abs(c.end-c.start-c.duration)>.02)return {...base,reason:'invalid-source-window'}
  const independent=kind==='outro'?Math.abs(c.end-t.end)<=.02&&c.start-t.start>=.5:Math.abs(c.start-t.start)<=.02&&t.end-c.end>=.5
  if(!independent||c.start<t.start-.02||c.end>t.end+.02)return {...base,reason:'confirmation-not-distinct-contained-source-input'}
  const firstDelta=Math.abs(a.start-b.start),lastDelta=Math.abs(a.end-b.end),bodyDelta=Math.abs((kind==='intro'?a.adjacentBodyStart:a.adjacentBodyEnd)-(kind==='intro'?b.adjacentBodyStart:b.adjacentBodyEnd))
  const text=x=>canonical(x.transcript.words.slice(x.annotation.firstWord,x.annotation.lastWord+1).map(w=>w.text).join('')),at=text(full),bt=text(confirmation),similarity=at===bt&&at.length?1:textSimilarity(at,bt)
  if(Math.max(firstDelta,lastDelta,bodyDelta)>tolerance||similarity<.8)return {...base,reason:'complete-edge-boundary-disagrees',firstDelta,lastDelta,bodyDelta,textSimilarity:similarity}
  const start=kind==='outro'?Math.max(a.start,b.start,a.adjacentBodyEnd+.1,b.adjacentBodyEnd+.1):Math.max(a.start,b.start),end=kind==='intro'?Math.min(a.end,b.end,a.adjacentBodyStart-.1,b.adjacentBodyStart-.1):Math.min(a.end,b.end)
  if(end-start<.5)return {...base,reason:'no-safe-complete-edge-intersection'}
  return {ok:true,policy:VERSION,route:'scoped-semantic-overlap-v1',kind,start,end,text:at,firstDelta,lastDelta,bodyDelta,textSimilarity:similarity,fullTranscriptId:t.id,confirmationTranscriptId:c.id,preservedUntranscribedAudio:true}
}
module.exports={VERSION,decide}
