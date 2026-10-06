const assert=require('node:assert/strict'),Edge=require('../../../server/boundaries/SemanticEdgeAnnotation'),{LlmSettings}=require('../../../server/boundaries/LlmSettings')
const t=()=>({id:'edge-fixture',modelId:'fixture',duration:60,start:100,end:160,realInference:true,alignmentValid:true,text:'欢迎收听。故事开始。故事讲完，下期见。',words:[{text:'欢迎收听',start:0,end:3},{text:'故事开始',start:4,end:10},{text:'故事讲完',start:44,end:48},{text:'下期见',start:49,end:58}]})
const answer=(input)=>({version:1,inputId:input.inputId,classification:input.kind,firstWord:input.kind==='intro'?0:2,lastWord:input.kind==='intro'?0:3,quality:{context:'low',transition:'adequate',segment:'adequate'},issues:[{scope:'context',firstWord:1,lastWord:1,reason:'Constructed unrelated corruption.'}],reason:'Constructed fixture, not real model accuracy.'})
describe('Scoped intelligent intro/outro proposals',()=>{
  it('uses semantic opening/closing context without compulsory phrase matching',()=>{for(const kind of ['intro','outro']){const input=Edge.buildInput(t(),kind),a=Edge.validate(input,answer(input)),c=Edge.candidate(t(),a,kind);assert.equal(c.executable,false);assert.equal(c.kind,kind);assert.equal(c.start,kind==='intro'?100:144);assert.ok(input.instruction.includes('not a fixed phrase allowlist'))}})
  it('rejects wrong edge, extra invented timestamps and invalid unit bounds',()=>{const input=Edge.buildInput(t(),'intro');for(const extra of [{classification:'outro'},{start:100},{lastWord:900}])assert.throws(()=>Edge.validate(input,{...answer(input),...extra}),/Invalid scoped/);assert.throws(()=>Edge.buildInput(t(),'middle'),/Invalid semantic/)} )
  it('keeps poor transition/segment, sparse alignment and missing adjacent body inert',()=>{const input=Edge.buildInput(t(),'intro');for(const scope of ['transition','segment']){const a=Edge.validate(input,answer(input));a.quality[scope]='low';assert.equal(Edge.candidate(t(),a,'intro'),null)}const a=Edge.validate(input,answer(input));const bad=t();bad.alignmentValid=false;assert.equal(Edge.candidate(bad,a,'intro'),null);const missing=answer(input);missing.lastWord=3;assert.equal(Edge.candidate(t(),Edge.validate(input,missing),'intro'),null)})
  it('caches model/schema/input-specific results and does not manufacture indices for body',async()=>{const cache=new Map(),manager={read:async k=>cache.get(k),write:async(k,v)=>cache.set(k,v)};let calls=0;const judge=async input=>{calls++;return answer(input)};await Edge.annotate(manager,t(),'intro',judge,'fixture');await Edge.annotate(manager,t(),'intro',()=>{throw Error('Cache miss')},'fixture');assert.equal(calls,1);await Edge.annotate(manager,t(),'outro',judge,'fixture');assert.equal(calls,2);const input=Edge.buildInput(t(),'intro'),body={...answer(input),classification:'body',firstWord:null,lastWord:null};assert.equal(Edge.validate(input,body).executable,false);assert.equal(Edge.candidate(t(),body,'intro'),null)})
  it('selects the scoped response schema in the actual configured judge transport',async()=>{const settings=new LlmSettings({transact:async()=>{}});let captured;settings.request=async(_,p)=>{captured=p;return {}};await settings.judge({model:'dummy'},Edge.buildInput(t(),'intro'));assert.ok(captured.messages[0].content.endsWith('Required fields: '+Edge.REQUIRED_FIELDS+'.'))})
  it('vetoes an LLM range containing a chapter announcement or later opening, without authorizing a shorter cut',()=>{
    for(const [kind,text] of [['intro','欢迎收听第一百二十章'],['outro','下期再见欢迎收听下一部']]){
      const raw=t();raw.words[kind==='intro'?0:2].text=text
      const input=Edge.buildInput(raw,kind),a=Edge.validate(input,answer(input))
      assert.ok(Edge.preservationIssue(raw,a,kind));assert.equal(Edge.candidate(raw,a,kind),null)
    }
  })
  it('reuses a validated explicit schema repair before repeating the original malformed request',async()=>{
    const cache=new Map(),manager={read:async k=>cache.get(k),write:async(k,v)=>cache.set(k,v)}
    const repaired=await Edge.annotate(manager,t(),'outro',async input=>answer(input),'fixture','schema-repair-v1')
    const replay=await Edge.annotate(manager,t(),'outro',()=>{throw Error('Repeated provider input')},'fixture')
    assert.deepEqual(replay,repaired);assert.equal(replay.reviewMode,'schema-repair-v1');assert.ok(Edge.candidate(t(),replay,'outro'))
  })
})
