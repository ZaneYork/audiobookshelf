const assert=require('node:assert/strict')
const Review=require('../../../server/boundaries/SemanticBoundaryReview'),Annotation=require('../../../server/boundaries/LlmOutroAnnotation'),Policy=require('../../../server/boundaries/TieredOutroPolicy'),{LlmSettings}=require('../../../server/boundaries/LlmSettings')
function transcript(offset=0,id='full') {
  const t={id,unitId:'unit',modelId:'fixture',realInference:true,alignmentValid:true,start:offset,end:60,duration:60-offset,purpose:offset?'overlap-boundary-confirmation':'terminal-default-window',text:'先前正文。故事先讲到这儿，月票提醒，下期见。',words:[{text:'先前正文',start:30-offset,end:36-offset},{text:'故事先讲到这儿',start:44-offset,end:48-offset},{text:'月票提醒',start:48-offset,end:51-offset},{text:'下期见',start:52-offset,end:59-offset}]}
  t.semanticAnnotation={schema:Annotation.VERSION,verifiedInputId:Annotation.buildInput(t).inputId,judgeIdentity:'fixture-judge',classification:'outro',transcriptionQuality:'adequate',executable:false,firstWord:1,lastWord:3,reason:'Constructed proposal, not audio evidence.'};return t
}
const pair=()=>[transcript(),transcript(5,'confirmation')]
const answer=input=>({version:1,inputId:input.inputId,disposition:'complete-closing-agrees',windows:[0,1].map(index=>({index,classification:'outro',firstWord:1,lastWord:3,quality:{earlierContext:'low',transition:'adequate',closing:'adequate'},issues:[{scope:'earlierContext',firstWord:0,lastWord:0,reason:'Constructed earlier corruption.'}]})),reason:'Complete closing matches despite earlier corruption; constructed only.'})
describe('Scoped paired semantic boundary review; never executable evidence',()=>{
  it('distinguishes a quality block with agreeing boundaries from a real complete-closing disagreement',()=>{
    const [a,b]=pair();b.semanticAnnotation.transcriptionQuality='low';let r=Review.compareProposals(a,b,5)
    assert.equal(r.reason,'quality-block-with-agreeing-proposals');assert.equal(r.executable,false);assert.equal(Policy.semanticDecision(a,b,5).ok,false)
    b.semanticAnnotation.firstWord=2;r=Review.compareProposals(a,b,5);assert.equal(r.reason,'quality-block-and-boundary-disagreement');assert.equal(r.firstDelta,4);assert.equal(r.bodyDelta,12)
    assert.equal(Policy.semanticDecision(a,b,5).proposalComparison.firstDelta,4)
  })
  it('ignoring the coarse quality gate does not repair an omitted story sign-off',()=>{
    const [a,b]=pair();b.semanticAnnotation.firstWord=2;assert.equal(Policy.semanticDecision(a,b,5).reason,'semantic-overlap-disagrees')
  })
  it('keeps full units, source indices, gaps and earliest complete candidate in the paired prompt',()=>{
    const [a,b]=pair();const original=JSON.stringify([a,b]),input=Review.buildInput(a,b,5)
    assert.deepEqual(input.windows[0].units,Annotation.buildInput(a).units);assert.deepEqual(input.windows[1].units,Annotation.buildInput(b).units)
    assert.equal(input.windows[0].originalProposal.sourceStart,44);assert.ok(input.instruction.includes('earlierContext'));assert.ok(input.instruction.includes('do not select only the later promotion'));assert.ok(input.instruction.includes('gap alone cannot establish speech omission'))
    assert.equal(JSON.stringify([a,b]),original);assert.ok(!Object.hasOwn(input,'bookId'))
    const changed=transcript(5,'confirmation');changed.words[0].text='更换正文';changed.semanticAnnotation.verifiedInputId=Annotation.buildInput(changed).inputId;assert.notEqual(Review.buildInput(a,changed,5).inputId,input.inputId)
  })
  it('accepts scoped earlier quality while keeping review inert and old low annotation unchanged',async()=>{
    const [a,b]=pair();b.semanticAnnotation.transcriptionQuality='low';const cache=new Map(),manager={read:async k=>cache.get(k),write:async(k,v)=>cache.set(k,v)};let calls=0
    const judge=async input=>{calls++;return answer(input)};const result=await Review.review(manager,a,b,5,judge,'judge-v1');assert.equal(result.executable,false);assert.equal(result.semanticOnly,true);assert.equal(result.windows[0].quality.earlierContext,'low');assert.equal(Policy.semanticDecision(a,b,5).ok,false)
    await Review.review(manager,a,b,5,()=>{throw Error('Unexpected judge')},'judge-v1');assert.equal(calls,1)
    await Review.review(manager,a,b,5,judge,'judge-v2');assert.equal(calls,2)
    assert.ok([...cache.keys()].every(k=>k.startsWith('llm-boundary-review-')))
  })
  it('rejects later-only consensus, poor transition/closing quality and invented output times',()=>{
    const input=Review.buildInput(...pair(),5)
    const bad=()=>answer(input)
    const later=bad();later.windows.forEach(w=>{w.firstWord=2});assert.throws(()=>Review.validate(input,later),/Invalid paired/)
    for(const scope of ['transition','closing']) {const r=bad();r.windows[1].quality[scope]='low';assert.throws(()=>Review.validate(input,r),/Invalid paired/)}
    const invented=bad();invented.start=50;assert.throws(()=>Review.validate(input,invented),/Invalid paired/)
    const sparse=bad();sparse.windows[0].firstWord=0;assert.throws(()=>Review.validate(input,sparse),/Invalid paired/)
    const absent=bad();absent.windows[0].issues[0].lastWord=900;assert.throws(()=>Review.validate(input,absent),/Invalid paired/)
    const tail=bad();tail.windows.forEach(w=>{w.lastWord=2});assert.throws(()=>Review.validate(input,tail),/Invalid paired/)
  })
  it('records unresolved/body evidence rather than coercing it into a positive boundary',()=>{
    const input=Review.buildInput(...pair(),5),r=answer(input);r.disposition='unresolved';r.windows.forEach(w=>{w.classification='uncertain';w.firstWord=w.lastWord=null;w.quality.transition='uncertain'});assert.equal(Review.validate(input,r).executable,false)
    r.disposition='not-outro';r.windows.forEach(w=>{w.classification='body'});assert.equal(Review.validate(input,r).disposition,'not-outro')
  })
  it('rejects stale, derived or mismatched source/judge proposals before preparing a request',()=>{
    const [a,b]=pair();b.words[0].text='edited';assert.equal(Review.compareProposals(a,b,5).available,false);assert.throws(()=>Review.buildInput(a,b,5),/current independent/)
    for(const [key,value] of [['purpose','derived'],['modelId','different'],['unitId','other']]) {const [x,y]=pair();y[key]=value;y.semanticAnnotation.verifiedInputId=Annotation.buildInput(y).inputId;assert.equal(Review.compareProposals(x,y,5).available,false)}
  })
  it('uses the paired response contract without appending incompatible legacy required fields',async()=>{
    const settings=new LlmSettings({transact:async()=>{}});let captured;settings.request=async(config,payload)=>{captured=payload;return {}}
    const input=Review.buildInput(...pair(),5);await settings.judge({model:'dummy'},input)
    assert.ok(captured.messages[0].content.endsWith('Required fields: '+Review.REQUIRED_FIELDS+'.'));assert.ok(!captured.messages[0].content.includes('Required fields: version=1, inputId, classification'))
    await settings.judge({model:'dummy'},Annotation.buildInput(transcript()));assert.ok(captured.messages[0].content.includes('Required fields: version=1, inputId, classification'))
  })
})
