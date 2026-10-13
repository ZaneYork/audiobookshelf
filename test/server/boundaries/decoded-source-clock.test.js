const assert = require('node:assert/strict')
const Clock = require('../../../server/boundaries/DecodedSourceClock')
const part = () => ({ fileId:'source',fileStart:40,fileEnd:100,track:{duration:100} })
const proof = () => ({signature:'immutable-source',probe:{streams:[{sample_rate:'48000'}],format:{start_time:'0.023',duration:'100'},frames:[{best_effort_timestamp_time:'99.899',nb_samples:1152}]}})
const clock = () => Clock.coverage([140,200],479200,[part()],proof())
const raw = () => ({id:'unchanged-asr',start:140,end:200,duration:59.9,realInference:true,provider:'sensevoice-small-local',alignmentValid:false,alignmentReason:'decoded-source-duration-mismatch',alignmentComplete:true,originalAlignmentWords:['正文','收尾'],raw:{timestamp:[[100,200],[59000,59100]]},words:[{text:'正文',start:.1,end:.2},{text:'收尾',start:59,end:59.1}]})
describe('Decoded source sample clock',()=>{
  it('keeps exact native 16k sample counts separate from legacy 8k caches',()=>{
    const c=Clock.coverage([0,60],960000,[part()],null,16000);assert.equal(c.sampleRate,16000);assert.equal(c.status,'complete');assert.ok(Clock.verified(c,60));assert.equal(Clock.verified({...c,sampleRate:8000},60),false)
  })
  it('maps a nonzero format origin and proves EOF using the last decoded frame',()=>{
    const value=clock();assert.equal(value.status,'verified-source-eof');assert.equal(value.end,199.9);assert.equal(value.sourceTimeOrigin,.023);assert.equal(value.samplesAdded,0);assert.equal(value.timestampsShifted,false)
  })
  it('rejects missing proof, wrong count, interior chapter cuts and concatenation gaps',()=>{
    assert.equal(Clock.coverage([140,200],479200,[part()]).status,'unverified-short-window')
    assert.equal(Clock.coverage([140,200],479190,[part()],proof()).status,'unverified-short-window')
    const p=part();p.track.duration=101;assert.equal(Clock.coverage([140,200],479200,[p],proof()).status,'unverified-short-window')
    assert.equal(Clock.coverage([140,200],479200,[part(),part()],proof()).status,'unverified-short-window')
  })
  it('accepts complete quantized windows and rejects extra or fractional samples',()=>{
    assert.equal(Clock.coverage([1,1.10001],800,[part()]).status,'complete')
    assert.equal(Clock.coverage([140,200],480001,[part()]).status,'invalid-sample-count')
    assert.equal(Clock.coverage([140,200],479200.5,[part()],proof()).status,'invalid-sample-count')
  })
  it('requires exact PCM/model duration within one 16k sample, without widening the old 20ms guard',()=>{
    assert.ok(Clock.verified(clock(),59.9));assert.equal(Clock.verified(clock(),59.9002),false)
    for(const change of [c=>c.end+=.001,c=>c.requestedRange[0]--,c=>c.sourceSignature='',c=>c.nativeEndpoint+=.01]){const c=clock();change(c);assert.equal(Clock.verified(c,59.9),false)}
  })
  it('recovers an unchanged native word table and keeps requested vs decoded coverage separate',()=>{
    const input=raw(),before=JSON.stringify(input),result=Clock.recover(input,clock())
    assert.equal(JSON.stringify(input),before);assert.equal(result.alignmentValid,true);assert.equal(result.end,199.9);assert.deepEqual(result.requestedRange,[140,200]);assert.equal(result.words,input.words);assert.equal(result.id,input.id);assert.equal(result.sourceClockRecovery.newInference,false)
  })
  it('never recovers unsupported CTC, malformed/nonmonotonic/out-of-range units or a different cache window',()=>{
    for(const change of [t=>t.ctcAlignment={},t=>t.words=[],t=>t.raw.timestamp[1]=[59000,61000],t=>t.words[0].start=-1,t=>t.start=139,t=>t.alignmentComplete=false,t=>t.words[1].text='替换',t=>t.provider='unknown']){
      const value=raw();change(value);assert.equal(Clock.recover(value,clock()),value)
    }
  })
  it('reuses the original requested workflow window after EOF recovery, without a shifted ASR input',async()=>{
    const {BookRecognitionAdapter}=require('../../../server/boundaries/BookRecognitionAdapter'),full=Clock.recover(raw(),clock()),unit={id:'u',start:100,end:200,eligible:true},ranges=[]
    full.modelId='sensevoice-small-fixture';full.unitId='u'
    const tiered={configured:true,cacheIdentity:async()=>({modelId:full.modelId}),align:async(_i,_u,t)=>t,transcript:async(_i,_u,range)=>{ranges.push(range);return {...full,id:'distinct-confirmation',start:range[0],end:199.9,duration:199.9-range[0]}}}
    const adapter=new BookRecognitionAdapter({automatic:{tiered}});adapter.windowPolicy=async()=>({initial:60,fallback:0})
    const value=await adapter.transcribe({},unit,{assetRevision:'same-source'},'outro',{full,stage:'sensevoice-small'})
    assert.equal(value.full,full);assert.deepEqual(ranges,[[145,200]])
  })
  it('deduplicates repeated/concurrent old-cache clock decoding and invalidates on changed source or word table',async()=>{
    const {TieredOutro}=require('../../../server/boundaries/TieredOutro');let signature='source',decodes=0
    const automatic={manager:{sourceIdentity:{inspect:async()=>({signature})}},pcm:async()=>{decodes++;const pcm=Buffer.alloc(0);pcm.sourceClock=clock();return pcm}},tiered=new TieredOutro(automatic,{}),unit={id:'u',parts:[{fileId:'f',track:{}}]},input=raw()
    const pair=await Promise.all([tiered.normalizeCached(unit,[140,200],input),tiered.normalizeCached(unit,[140,200],input)]);assert.equal(decodes,1);assert.equal(pair[0],pair[1]);assert.equal(pair[0].alignmentValid,true)
    await tiered.normalizeCached(unit,[140,200],input);assert.equal(decodes,1)
    signature='changed';await tiered.normalizeCached(unit,[140,200],input);assert.equal(decodes,2)
    input.words[0].text='changed';const rejected=await tiered.normalizeCached(unit,[140,200],input);assert.equal(decodes,3);assert.equal(rejected.alignmentValid,false)
    tiered.close();assert.equal(tiered.clockNormalizations.size,0)
  })
})
