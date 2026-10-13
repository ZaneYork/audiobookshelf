const assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),P=require('node:path'),{BoundaryManager}=require('../../../server/boundaries/BoundaryManager'),{logicalUnits}=require('../../../server/boundaries/LogicalUnits'),{hash}=require('../../../server/boundaries/contract'),Annotation=require('../../../server/boundaries/LlmOutroAnnotation'),Policy=require('../../../server/boundaries/AutomaticPolicy')
function vectors(seed){let n=seed;return Array.from({length:600},()=>{const v=Array.from({length:40},()=>{n=(Math.imul(n,1664525)+1013904223)>>>0;return n/4294967296-.5}),norm=Math.hypot(...v);return v.map(x=>x/norm)})}
describe('Production recognition reuses a verified same-album label before LLM',()=>{
 it('uses the actual template/source-proof route without another judge or model call',async()=>{
  const dir=await fs.mkdtemp(P.join(os.tmpdir(),'abs-known-template-'));let judges=0
  const manager=new BoundaryManager(dir,{autoAsr:{tiered:{python:'fixture',worker:'fixture',modelsRoot:'fixture',semanticJudgeIdentity:'fixture',semanticJudge:async()=>{judges++;throw Error('Unexpected LLM')}}}})
  try{
   const item={id:'book',mediaType:'book',media:{chapters:[]},getTrackList:()=>[0,1].map(i=>({ino:String(i),index:i+1,startOffset:i*180,duration:180,metadata:{path:'fixture-'+i}}))},model=logicalUnits(item),[reference,target]=model.units,a=manager.automatic,tiered=a.tiered
   manager.sourceIdentity.inspect=async()=>({signature:'source'});tiered.provider.identity=async stage=>stage+'-fixture';tiered.provider.transcribe=async()=>{throw Error('Unexpected inference')}
   const raw=unit=>{const range=[unit.end-60,unit.end],modelId='sensevoice-small-fixture',id='tiered-asr-'+hash(['asset',[[unit.parts[0].fileId,'source']],unit.id,range,modelId,'source-mono16k-v1']);return {id,unitId:unit.id,modelId,realInference:true,alignmentValid:true,start:range[0],end:range[1],duration:60,purpose:'terminal-default-window',text:'正文。完整故事结束，下期再会。',words:[{text:'正文保留',start:20,end:30},{text:'完整故事结束下期再会',start:44,end:59}]}}
   const r=raw(reference),t=raw(target),annotation={schema:Annotation.VERSION,inputId:Annotation.buildInput(r).inputId,verifiedInputId:Annotation.buildInput(r).inputId,judgeIdentity:'fixture',classification:'outro',transcriptionQuality:'adequate',executable:false,firstWord:1,lastWord:1,reason:'Constructed previously verified complete block.'}
   await manager.write(r.id,r);await manager.write(t.id,t);const features=vectors(1),other=vectors(2);other.splice(440,150,...features.slice(440,590));a.window=async(_,unit,kind)=>({unit,kind,range:kind==='intro'?[unit.start,unit.start+60]:[unit.end-60,unit.end],features:kind==='intro'?vectors(3):unit.id===reference.id?features:other})
   await manager.write(a.key(item),{assetRevision:'asset',geometryRevision:model.geometryRevision,semantics:[{id:'verified',ok:true,route:'semantic-overlap-v1',policy:'tiered-outro-v6',fullTranscriptId:r.id,confirmationTranscriptId:'independent-cached-confirmation'}],segments:[{unitId:reference.id,kind:'outro',evidence:{semanticEvidenceId:'verified'}}],transcripts:[{id:r.id,unitId:reference.id,annotation}]})
   const result=await tiered.semantic(item,target,'asset');assert.equal(result.ok,true);assert.equal(result.route,'semantic-template-v1');assert.equal(result.referenceUnitId,reference.id);assert.equal(judges,0);assert.equal(result.start,44);assert.equal(result.end,59);assert.equal(Policy.canUseSemantic({...result,id:'new'},{}),true)
   assert.equal(Policy.canUseSemantic({...result,id:'new',bodyNegative:false},{}),false)
   assert.equal(Policy.canUseSemantic({ok:true,id:'old',policy:'tiered-outro-v6',route:'semantic-overlap-v1',fullTranscriptId:'one',confirmationTranscriptId:'two'},{}),false)
   await manager.write(a.key(item),{assetRevision:'replaced'});assert.equal(await tiered.knownTemplate(item,target,'asset',t),null)
   // An approved human interval also seeds the template. No configured LLM
   // is needed; source/time/alignment/whole-block acoustic guards still apply.
   await manager.write(manager.key(item.id,null),{origin:'manual',assetRevision:'asset',manifestRevision:'human-revision',segments:[{id:'human-edge',kind:'outro',start:r.start+44,end:r.start+59,reviewStatus:'approved'}]})
   tiered.options.semanticJudge=null;manager.llm.context=async()=>null
   const human=await tiered.semanticEdge(item,target,'asset','outro')
   assert.equal(human.ok,true);assert.equal(human.route,'semantic-template-v1');assert.equal(human.referenceMethod,'human-approved');assert.equal(human.referenceReviewRevision,'human-revision');assert.equal(judges,0)
   await manager.write(manager.key(item.id,null),{origin:'manual',assetRevision:'asset',segments:[{kind:'outro',start:r.start+44,end:r.start+59,reviewStatus:'pending'}]})
   const pending=await tiered.semanticEdge(item,target,'asset','outro');assert.equal(pending.ok,false);assert.equal(pending.reason,'semantic-annotator-unconfigured')
  }finally{manager.close();await fs.rm(dir,{recursive:true,force:true})}
 })
})
