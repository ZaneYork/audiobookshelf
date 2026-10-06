const assert = require('node:assert/strict')
const { TieredOutro } = require('../../../server/boundaries/TieredOutro')
const Edge = require('../../../server/boundaries/SemanticEdgeAnnotation')
const Admission = require('../../../server/boundaries/AutomaticPolicy')
// Constructed source/ASR/LLM transports exercise actual production methods.
function fixture({ poorSmall = false, unavailable = false } = {}) {
  const cache = new Map(), calls = [], judges = [], charges = []
  const manager = {read:async k=>cache.get(k),write:async(k,v)=>cache.set(k,v),sourceIdentity:{inspect:async()=>({signature:'fixture-source'})}}
  const automatic = {manager,charge:async(_i,_u,kind,range)=>charges.push({kind,range}),pcm:async(_u,range)=>Buffer.from(JSON.stringify(range))}
  const unit={id:'unit',start:0,end:180,eligible:true,parts:[{fileId:'file',track:{}}]},item={id:'constructed-book'}
  const tiered = new TieredOutro(automatic,{semanticContract:Edge.VERSION,semanticJudgeIdentity:'constructed-judge',semanticJudge:async input=>{
    judges.push(input)
    if(unavailable)throw Error('Provider unavailable')
    const inadequate=poorSmall&&!input.supportingASR
    return {version:1,inputId:input.inputId,classification:inadequate?'uncertain':input.kind,firstWord:inadequate?null:1,lastWord:inadequate?null:1,quality:{context:'low',transition:inadequate?'low':'adequate',segment:inadequate?'low':'adequate'},issues:[],reason:'Constructed complete semantic block; not a model accuracy claim.'}
  }})
  tiered.provider={close(){},identity:async stage=>stage+'-fixture',transcribe:async(stage,pcm,duration)=>{
    const range=JSON.parse(pcm.toString());calls.push({stage,range})
    const intro=range[0]===0
    const words=intro?[{text:'章节标题保留',start:0,end:1},{text:'完整的欢迎和演播介绍',start:2,end:15},{text:'故事正文保留',start:20,end:40}]:[{text:'故事正文保留',start:130-range[0],end:140-range[0]},{text:'完整故事结束下期再会',start:160-range[0],end:178-range[0]}]
    const aligned=!(poorSmall&&stage==='paraformer-zh')
    return {modelId:stage+'-fixture',realInference:true,duration,text:words.map(w=>w.text).join(''),words:aligned?words:[],alignmentValid:aligned}
  }}
  return {tiered,unit,item,calls,judges,charges,cache,run:kind=>tiered.semanticEdge(item,unit,'asset',kind)}
}
describe('Scoped tiered production recognition',()=>{
  for(const kind of ['intro','outro'])it('confirms '+kind+' with correct budget kind and replays exact ASR/LLM caches',async()=>{
    const f=fixture(),result=await f.run(kind)
    assert.equal(result.ok,true);assert.equal(result.kind,kind);assert.equal(result.route,'scoped-semantic-overlap-v1')
    assert.equal(f.calls.length,2);assert.equal(f.judges.length,2);assert.ok(f.charges.every(c=>c.kind===kind))
    assert.ok(f.calls.every(c=>c.stage==='sensevoice-small'))
    assert.equal(Admission.canUseSemantic({...result,id:'manifest-segment'},{}),true)
    if(kind==='intro'){assert.equal(result.start,2);assert.equal(result.end,15)}else{assert.equal(result.start,160);assert.equal(result.end,178)}
    const again=await f.run(kind);assert.equal(again.ok,true);assert.equal(f.calls.length,2);assert.equal(f.judges.length,2)
    f.tiered.close()
  })
  it('uses existing larger hypothesis only as semantic support, preserving primary aligned words',async()=>{
    const f=fixture({poorSmall:true}),r=await f.run('outro')
    assert.equal(r.ok,true);assert.equal(f.calls.length,3)
    assert.equal(f.calls.filter(c=>c.stage==='paraformer-zh').length,1)
    assert.equal(r.stages.at(-1).transcript.edgeAnnotation.reviewMode,'cross-model-context-v1')
    assert.equal(r.stages.at(-1).transcript.supportingTranscript.alignmentValid,false)
    await f.run('outro');assert.equal(f.calls.length,3);assert.equal(f.judges.length,3)
    f.tiered.close()
  })
  it('does not upgrade ASR because a configured annotator is unavailable',async()=>{
    const f=fixture({unavailable:true}),r=await f.run('outro')
    assert.equal(r.ok,false);assert.equal(r.retryable,true);assert.equal(f.calls.length,1);assert.equal(f.judges.length,1)
    f.tiered.close()
  })
})
