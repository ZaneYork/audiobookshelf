const assert=require('node:assert/strict')
const {CtcAlignment,validateResult,validateCache,VERSION}=require('../../../server/boundaries/CtcAlignment')
const {hash}=require('../../../server/boundaries/contract')
const raw=()=>({id:'raw',modelId:'pa',realInference:true,text:'original',start:0,end:55,duration:55})
const result=()=>({modelId:'ctc',identity:{modelId:'ctc'},realInference:true,alignmentPolicy:'sensevoice-external-ctc-v1',duration:55,text:'original',alignmentValid:false,alignmentReason:'external-text-not-backed-by-CTC-emissions',words:[{text:'original',start:1,end:2,supported:false,greedySupportedFrames:0}],native:{text:'worse',alignmentValid:true}})
const record=key=>({...raw(),recognitionTranscriptId:'raw',recognitionModelId:'pa',ctcAlignment:{cacheKey:key,mode:'forced',result:result()}})
describe('CTC cache identities and evidence',()=>{
  it('retains unsupported external text without substituting the native diagnostic hypothesis',()=>{
    assert.equal(validateResult(result(),raw(),'ctc').alignmentValid,false)
  })
  it('rejects model, input text, sample clock, policy and false emission-support claims',()=>{
    for(const change of [r=>r.modelId='other',r=>r.identity.modelId='other',r=>r.text='different',r=>r.duration=55.001,r=>r.alignmentPolicy='old',r=>r.words[0].end=56,r=>r.words[0].text='changed',r=>r.words[0].supported=true,r=>r.alignmentValid=true]){
      const value=result();change(value);assert.throws(()=>validateResult(value,raw(),'ctc'),/Untrusted/)
    }
  })
  it('rejects mismatched recognition model, source interval, cache key and missing provenance',()=>{
    for(const change of [c=>c.recognitionModelId='other',c=>c.start=.1,c=>c.duration=54,c=>c.ctcAlignment.cacheKey='other',c=>delete c.recognitionTranscriptId]){
      const value=record('key');change(value);assert.throws(()=>validateCache(value,'key',raw(),'ctc'),/Untrusted/)
    }
  })
  it('reuses validated old records without charging or launching a worker',async()=>{
    const cache=new Map(),unit={id:'u',parts:[{fileId:'f',track:{}}]},input=raw(),legacy='tiered-ctc-'+hash(['asset',[['f','s']],unit.id,input.id,input.text,[0,55],'ctc'])
    cache.set(legacy,record(legacy))
    const manager={sourceIdentity:{inspect:async()=>({signature:'s'})},read:async k=>cache.get(k)}
    const aligner=new CtcAlignment({manager,charge:async()=>{throw Error('Inference forbidden')}},{})
    aligner.identity=async()=> 'ctc'
    const value=await aligner.align({},unit,input,'asset');assert.equal(value.alignmentValid,false);assert.equal(value.ctcCacheRecovery.newInference,false);assert.equal(value.alignmentRecovery.engineVersion,VERSION);assert.equal(value.text,'original')
    cache.get(legacy).recognitionModelId='other';await assert.rejects(()=>aligner.align({},unit,input,'asset'),/cache identity/)
  })
})
