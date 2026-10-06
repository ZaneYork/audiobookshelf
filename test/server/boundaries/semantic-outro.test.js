const assert = require('node:assert/strict'), fs = require('node:fs/promises'), os = require('node:os'), Path = require('node:path')
const Policy = require('../../../server/boundaries/TieredOutroPolicy'), Annotation = require('../../../server/boundaries/LlmOutroAnnotation')
const { BoundaryManager } = require('../../../server/boundaries/BoundaryManager'), { logicalUnits } = require('../../../server/boundaries/LogicalUnits')
// Constructed evidence/negative cases, not model-accuracy or real-media gold.
function transcript(offset = 0, id = 'full') {
  const t = { id, unitId: 'one', modelId: 'local-model', realInference: true, alignmentValid: true, duration: 60-offset, start: offset, end: 60, purpose: offset ? 'overlap-boundary-confirmation' : 'terminal-default-window', text: '正文。灯光落下，明晚再会。', words: [{text:'正文',start:35-offset,end:36-offset},{text:'灯光落下',start:44-offset,end:50-offset},{text:'明晚再会',start:50-offset,end:59-offset}] }
  t.semanticAnnotation = {schema:Annotation.VERSION,verifiedInputId:Annotation.buildInput(t).inputId,judgeIdentity:'fixture-judge',classification:'outro',transcriptionQuality:'adequate',executable:false,firstWord:1,lastWord:2}
  return t
}
function bind(t) { t.semanticAnnotation.verifiedInputId=Annotation.buildInput(t).inputId; return t }
describe('Independent per-unit semantic outro evidence', () => {
  it('covers a long closing block and genuine body context without a12-second cap or expansion', () => {
    const plan=Policy.confirmationWindow(transcript());assert.equal(plan.ok,true);assert.equal(plan.offset,34.5);assert.equal(plan.end,60);assert.equal(plan.duration,25.5)
    assert.ok(plan.offset<35);assert.ok(plan.end>=59);assert.ok(plan.duration<=60)
    assert.equal(Policy.recoveryWindow(plan).duration,55)
    assert.equal(Policy.recoveryWindow({...plan,offset:4}).ok,false)
    assert.equal(Policy.recoveryWindow({...plan,end:180}).ok,false)
  })
  it('does not pretend the entire primary transcript is an independent overlapping inference', () => {
    const full=transcript();full.words[0].start=0;bind(full);assert.equal(Policy.confirmationWindow(full).reason,'confirmation-duplicates-primary-window')
    assert.equal(Policy.semanticDecision(transcript(),transcript(),0).ok,false)
  })
  it('accepts one semantic source with independent aligned overlap, preserving its untranscribed tail', () => {
    const result=Policy.semanticDecision(transcript(),transcript(34.5,'confirmation'),34.5)
    assert.equal(result.ok,true);assert.equal(result.start,44);assert.equal(result.end,59);assert.equal(result.preservedUntranscribedTailSeconds,1)
  })
  it('rejects body, quoted-story, opening-only and uncertain decisions without a phrase allowlist', () => {
    for(const classification of ['body','uncertain']) for(const text of ['他说灯光落下明晚再会','欢迎收听这个故事','只是故事内容']) {
      const full=transcript();full.text=text;full.semanticAnnotation.classification=classification;bind(full)
      assert.equal(Policy.semanticDecision(full,transcript(34.5,'confirmation'),34.5).ok,false)
    }
    const full=transcript();full.semanticAnnotation.transcriptionQuality='low';assert.equal(Policy.semanticDecision(full,transcript(34.5,'confirmation'),34.5).ok,false)
  })
  it('rejects sparse/no body context, false provenance and stale edited input', () => {
    const a=transcript();a.semanticAnnotation.firstWord=0;assert.equal(Policy.semanticDecision(a,transcript(34.5,'confirmation'),34.5).ok,false)
    const b=transcript();b.realInference=false;assert.equal(Policy.semanticDecision(b,transcript(34.5,'confirmation'),34.5).ok,false)
    const c=transcript();c.words[1].text='不同内容';assert.equal(Policy.semanticDecision(c,transcript(34.5,'confirmation'),34.5).reason,'semantic-input-not-current')
    const d=transcript(34.5,'confirmation');d.purpose='derived-slice-of-primary-transcript';assert.equal(Policy.semanticDecision(transcript(),d,34.5).ok,false)
  })
  it('rejects disagreement in start, end, preceding body or recognized material after the selected ending', () => {
    for(const [index,part] of [[1,'start'],[2,'end'],[0,'end']]) {
      const t=transcript(34.5,'confirmation');t.words[index][part]+=.5;bind(t);assert.equal(Policy.semanticDecision(transcript(),t,34.5).ok,false)
    }
    const t=transcript();t.words.push({text:'后续正文',start:59,end:60});bind(t);assert.equal(Policy.semanticDecision(t,transcript(34.5,'confirmation'),34.5).reason,'recognized-content-after-semantic-ending')
  })
  it('rejects different model/judge identities and altered source offset', () => {
    const t=transcript(34.5,'confirmation');t.modelId='changed-model';bind(t);assert.equal(Policy.semanticDecision(transcript(),t,34.5).ok,false)
    const j=transcript(34.5,'confirmation');j.semanticAnnotation.judgeIdentity='changed-judge';assert.equal(Policy.semanticDecision(transcript(),j,34.5).ok,false)
    assert.equal(Policy.semanticDecision(transcript(),transcript(34.5,'confirmation'),35).ok,false)
  })
})

describe('Production semantic manifest without repeated template or manual approval', () => {
  async function fixture(count=1, judgeClassification='outro') {
    const dir=await fs.mkdtemp(Path.join(os.tmpdir(),'abs-semantic-production-')),calls=[],judgeCalls=[]
    const manager=new BoundaryManager(dir,{autoAsr:{tiered:{python:'fixture',worker:'fixture',modelsRoot:'fixture',semanticJudgeIdentity:'fixture-judge',semanticJudge:async input=>{judgeCalls.push(input);return {version:1,inputId:input.inputId,classification:judgeClassification,transcriptionQuality:'adequate',firstWord:1,lastWord:2,reason:'Constructed evidence, no accuracy claim.'}}}}})
    const tracks=Array.from({length:count},(_,i)=>({ino:String(i),index:i+1,startOffset:i*60,duration:60,metadata:{path:'fixture-'+i}})),item={id:'book',mediaType:'book',media:{chapters:[]},getTrackList:()=>tracks},model=logicalUnits(item),user={id:'ordinary'},source={assetRevision:'asset',duration:60*count}
    let signature='source'
    manager.sourceEnvelope=async()=>source;manager.sourceIdentity.inspect=async()=>({signature});manager.enqueue=()=>{}
    manager.automatic.window=async(item,unit,kind)=>({unit,kind,range:[unit.start,unit.end],features:[]});manager.compute=async()=>({pattern:null,negative:false})
    manager.automatic.pcm=async(unit,range)=>Buffer.from(JSON.stringify({offset:range[0]-unit.start,unit:unit.id}))
    const provider=manager.automatic.tiered.provider
    provider.identity=async stage=>stage+'-fixture';provider.transcribe=async(stage,pcm)=>{const input=JSON.parse(pcm);calls.push({stage,...input});const t=transcript(input.offset);delete t.semanticAnnotation;return {...t,id:undefined,modelId:stage+'-fixture'} }
    const job={input:{item,model,assetRevision:'asset',duration:source.duration,episodeId:null,selected:model.units.slice(0,2),currentTime:0}}
    await manager.automatic.setPreference(item,user,{enabled:true})
    return {manager,item,user,source,model,job,calls,judgeCalls,changeSource:()=>{signature='replacement'},close:async()=>{manager.close();await fs.rm(dir,{recursive:true,force:true})}}
  }
  it('emits a bounded aligned interval for a single unit and keeps optional Review pending', async () => {
    const f=await fixture()
    try {
      await f.manager.automatic.process(f.job)
      const record=await f.manager.read(f.manager.automatic.key(f.item)),ready=await f.manager.get(f.item,null,0,0,false,f.user)
      assert.equal(record.patterns.length,0);assert.equal(record.state,'reliable-segments');assert.equal(ready.enabled,true);assert.equal(ready.segments.length,1)
      assert.equal(ready.segments[0].start,44);assert.equal(ready.segments[0].end,59);assert.equal(ready.segments[0].evidence.route,'semantic-overlap-v1');assert.equal(ready.segments[0].reviewStatus,'approved')
      assert.equal((await f.manager.read(f.manager.key(f.item.id,null))).segments[0].reviewStatus,'pending')
      assert.deepEqual(f.calls.map(c=>c.offset),[0,34.5]);assert.equal(f.judgeCalls.length,2)
      await f.manager.automatic.process(f.job);assert.equal(f.calls.length,2);assert.equal(f.judgeCalls.length,2)
      await f.manager.automatic.setPreference(f.item,f.user,{enabled:false});assert.equal((await f.manager.get(f.item,null,0,0,false,f.user)).enabled,false)
    } finally {await f.close()}
  })
  it('commits an upgraded cached window after the small-model stage is explicitly skipped', async () => {
    const f=await fixture()
    try {
      await f.manager.automatic.tiered.transcript(f.item,f.model.units[0],[5,60],'asset','paraformer-zh')
      await f.manager.automatic.process(f.job)
      const record=await f.manager.read(f.manager.automatic.key(f.item)),manifest=await f.manager.get(f.item,null,0,0,false,f.user)
      assert.equal(record.state,'reliable-segments');assert.equal(manifest.enabled,true);assert.equal(manifest.segments.length,1)
      assert.deepEqual(f.calls.map(c=>[c.stage,c.offset]),[['paraformer-zh',5],['paraformer-zh',34.5]])
      assert.ok(record.transcripts.every(t=>t.modelId==='paraformer-zh-fixture'))
    } finally {await f.close()}
  })
  it('continues current-unit evidence when template learning is unavailable', async () => {
    const f=await fixture(3)
    try {f.manager.automatic.tiered.learn=async()=>{throw Error('Template representative unavailable')};await f.manager.automatic.process(f.job);const record=await f.manager.read(f.manager.automatic.key(f.item));assert.equal(record.templateFailures.length,1);assert.equal((await f.manager.get(f.item,null,0,0,false,f.user)).segments.length,2)}finally{await f.close()}
  })
  it('honors a saved manual rejection without requiring a manual enable/approval', async () => {
    const f=await fixture()
    try {await f.manager.automatic.process(f.job);const draft=await f.manager.read(f.manager.key(f.item.id,null));await f.manager.write(f.manager.key(f.item.id,null),{...draft,origin:'manual',enabled:false,segments:draft.segments.map(segment=>({...segment,reviewStatus:'rejected'}))});assert.equal((await f.manager.get(f.item,null,0,0,false,f.user)).segments.length,0)}finally{await f.close()}
  })
  it('does not let a reliable intro suppress independent outro analysis', async () => {
    const f=await fixture()
    try {
      await f.manager.automatic.process(f.job)
      const key=f.manager.automatic.key(f.item),record=await f.manager.read(key)
      record.semantics=[];record.segments=[];record.patterns=[{id:'intro-fixture',kind:'intro',length:2,acousticVerified:true,transcriptVerified:true,semanticVerified:true,supportUnitIds:f.model.units.map(unit=>unit.id),holdoutUnitIds:[]}]
      await f.manager.write(key,record);f.manager.compute=async()=>({start:0,end:2})
      await f.manager.automatic.process(f.job)
      assert.deepEqual((await f.manager.get(f.item,null,0,0,false,f.user)).segments.map(s=>s.kind),['intro','outro'])
    } finally {await f.close()}
  })
  it('keeps coherent body normal without requesting confirmation or larger-model inference', async () => {
    const f=await fixture(1,'body')
    try {await f.manager.automatic.process(f.job);assert.equal((await f.manager.get(f.item,null,0,0,false,f.user)).segments.length,0);assert.equal(f.calls.length,1)}finally{await f.close()}
  })
  it('reports a missing annotation as pending evidence without calling it poor transcription', async () => {
    const f=await fixture()
    try {f.manager.automatic.tiered.options.semanticJudge=async()=>{throw Error('Semantic service unavailable')};await f.manager.automatic.process(f.job);const record=await f.manager.read(f.manager.automatic.key(f.item));assert.equal(record.semantics[0].reason,'semantic-annotation-unavailable');assert.equal(record.semantics[0].retryable,true);assert.equal(f.calls.length,1);assert.equal(record.segments.length,0)}finally{await f.close()}
  })
  it('does not commit if the selected source changes during confirmation', async () => {
    const f=await fixture()
    try {const original=f.manager.automatic.tiered.provider.transcribe;f.manager.automatic.tiered.provider.transcribe=async(...args)=>{const result=await original(...args);if(f.calls.length===2)f.changeSource();return result};await f.manager.automatic.process(f.job);assert.equal(await f.manager.read(f.manager.automatic.key(f.item)),null)}finally{await f.close()}
  })
  it('prepares upgraded wider ASR even when the upgraded-full annotation is missing, then caches it', async () => {
    const f=await fixture()
    try {
      f.manager.automatic.tiered.options.semanticJudge=async input=>{
        if(f.calls.at(-1).stage==='paraformer-zh')throw Error('New semantic request unavailable')
        const poor=input.duration<60
        return {version:1,inputId:input.inputId,classification:poor?'uncertain':'outro',transcriptionQuality:poor?'low':'adequate',firstWord:1,lastWord:2,reason:'Constructed poor confirmation.'}
      }
      await f.manager.automatic.process(f.job)
      assert.deepEqual(f.calls.map(c=>[c.stage,c.offset]),[['sensevoice-small',0],['sensevoice-small',34.5],['paraformer-zh',0],['paraformer-zh',5]])
      assert.equal((await f.manager.get(f.item,null,0,0,false,f.user)).segments.length,0)
      const record=await f.manager.read(f.manager.automatic.key(f.item));assert.equal(record.semantics[0].reason,'semantic-annotation-unavailable');assert.equal(record.semantics[0].retryable,true)
      await f.manager.automatic.process(f.job);assert.equal(f.calls.length,4)
    } finally {await f.close()}
  })
  it('uses verified upgraded full and wider overlap while retaining all timing and semantic requirements', async () => {
    const f=await fixture()
    try {
      f.manager.automatic.tiered.options.semanticJudge=async input=>({version:1,inputId:input.inputId,classification:input.duration===25.5?'uncertain':'outro',transcriptionQuality:input.duration===25.5?'low':'adequate',firstWord:1,lastWord:2,reason:'Constructed quality upgrade.'})
      await f.manager.automatic.process(f.job)
      assert.deepEqual(f.calls.map(c=>[c.stage,c.offset]),[['sensevoice-small',0],['sensevoice-small',34.5],['paraformer-zh',0],['paraformer-zh',5]])
      const manifest=await f.manager.get(f.item,null,0,0,false,f.user);assert.equal(manifest.segments.length,1);assert.equal(manifest.segments[0].start,44);assert.equal(manifest.segments[0].end,59)
    } finally {await f.close()}
  })
  it('recovers context once with the largest model without repeating a low short input', async () => {
    const f=await fixture()
    try {
      f.manager.automatic.tiered.options.semanticJudge=async input=>{
        const poor=f.calls.at(-1).stage==='sensevoice-small'||input.duration===25.5
        return {version:1,inputId:input.inputId,classification:poor?'uncertain':'outro',transcriptionQuality:poor?'low':'adequate',firstWord:1,lastWord:2,reason:'Constructed context recovery.'}
      }
      await f.manager.automatic.process(f.job)
      assert.deepEqual(f.calls.map(c=>[c.stage,c.offset]),[['sensevoice-small',0],['paraformer-zh',0],['paraformer-zh',34.5],['paraformer-zh',5]])
      assert.equal((await f.manager.get(f.item,null,0,0,false,f.user)).segments.length,1)
      await f.manager.automatic.process(f.job);assert.equal(f.calls.length,4)
    } finally {await f.close()}
  })
  it('rejects shifted upgraded timestamps despite a coherent adequate wider transcript', async () => {
    const f=await fixture()
    try {
      f.manager.automatic.tiered.options.semanticJudge=async input=>({version:1,inputId:input.inputId,classification:input.duration===25.5?'uncertain':'outro',transcriptionQuality:input.duration===25.5?'low':'adequate',firstWord:1,lastWord:2,reason:'Constructed timing negative.'})
      const infer=f.manager.automatic.tiered.provider.transcribe
      f.manager.automatic.tiered.provider.transcribe=async (...args)=>{
        const result=await infer(...args)
        if(args[0]==='paraformer-zh'&&result.duration===55)result.words[1].start+=.5
        return result
      }
      await f.manager.automatic.process(f.job)
      assert.equal(f.calls.length,4);assert.equal((await f.manager.get(f.item,null,0,0,false,f.user)).segments.length,0)
    } finally {await f.close()}
  })
  it('stops after one wider largest-model failure without fabricating a segment', async () => {
    const f=await fixture()
    try {
      f.manager.automatic.tiered.options.semanticJudge=async input=>{
        const poor=f.calls.at(-1).stage==='sensevoice-small'||input.duration<60
        return {version:1,inputId:input.inputId,classification:poor?'uncertain':'outro',transcriptionQuality:poor?'low':'adequate',firstWord:1,lastWord:2,reason:'Constructed exhausted quality path.'}
      }
      await f.manager.automatic.process(f.job);assert.equal(f.calls.length,4);assert.equal((await f.manager.get(f.item,null,0,0,false,f.user)).segments.length,0)
      await f.manager.automatic.process(f.job);assert.equal(f.calls.length,4)
    } finally {await f.close()}
  })
  it('retains a retry delay when raw confirmation is unavailable instead of repeating it on every manifest refresh', async () => {
    const f=await fixture()
    try {const original=f.manager.automatic.tiered.provider.transcribe;f.manager.automatic.tiered.provider.transcribe=async(...args)=>{if(f.calls.length===1)throw Error('Local model temporarily unavailable');return original(...args)};await f.manager.automatic.process(f.job);const record=await f.manager.read(f.manager.automatic.key(f.item));assert.equal(record.pendingSemanticIds.length,1);assert.ok(record.semanticRetryAt>Date.now());await f.manager.automatic.process(f.job);assert.equal((await f.manager.read(f.manager.automatic.key(f.item))).semantics[0].retryAt,record.semantics[0].retryAt,'Refresh must not postpone the original retry deadline');assert.equal(f.judgeCalls.length,1);assert.equal((await f.manager.get(f.item,null,0,0,false,f.user)).enabled,false)}finally{await f.close()}
  })
})
