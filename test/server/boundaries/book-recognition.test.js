const assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),Path=require('node:path')
const {BoundaryManager}=require('../../../server/boundaries/BoundaryManager')
const Review=require('../../../server/boundaries/ChapterReview'),{hash}=require('../../../server/boundaries/contract')
const {BookRecognitionWorkflow}=require('../../../server/boundaries/BookRecognitionWorkflow')
const {BookRecognitionAdapter}=require('../../../server/boundaries/BookRecognitionAdapter')
const opening='欢迎收听精彩有声小说由大斌为您播讲'
const alternate='欢迎收听精彩有声故事由方片为您演播'
const word=(text,start)=>[...text].map((text,i)=>({text,start:start+i*.1,end:start+(i+1)*.1}))
describe('One-click book recognition, versioned rules and resumable edge states',()=>{
 let manager,directory,item,source,model,calls,adapter,corpus
 const user={id:'editor',canUpdate:true}
 beforeEach(async()=>{
  directory=await fs.mkdtemp(Path.join(os.tmpdir(),'abs-book-workflow-'));manager=new BoundaryManager(directory,{bookRecognition:{cacheOnly:true}});source={assetRevision:'source',duration:300};manager.sourceEnvelope=async()=>source
  item={id:'book',mediaType:'book',media:{chapters:Array.from({length:3},(_,i)=>({id:i,title:'Chapter '+i,start:i*100,end:(i+1)*100}))},getTrackList:()=>[{ino:'file',startOffset:0,duration:300}]};model=Review.chapters(item);calls=[]
  corpus={assetRevision:'source',geometryRevision:model.geometryRevision,references:[],negativeTexts:[],edges:[]}
  for(const [i,u] of model.units.entries())for(const kind of ['intro','outro']){
   const start=kind==='intro'?u.start:u.end-60,end=start+60,words=kind==='intro'?[...word(i===2?alternate:opening,1),...word('故事正文正式开始人物继续说话',5)]:word('故事正文仍在继续没有节目告别人物说话',1)
   const full={id:i+'-'+kind+'-full',unitId:u.id,kind,realInference:true,alignmentValid:true,alignmentComplete:true,modelId:'small',start,end,duration:60,words}
   const offset=kind==='intro'?0:1,confirmation={...full,id:i+'-'+kind+'-confirm',start:start+offset,end:kind==='intro'?end-5:end,duration:kind==='intro'?55:59,words:words.map(w=>({...w,start:w.start-offset,end:w.end-offset}))}
   corpus.edges.push({key:i+'-'+kind,unitId:u.id,kind,full,confirmation,nonBodyRanges:[]})
  }
  await manager.write('album-rule-corpus-'+hash(item.id),corpus);await manager.write(manager.key(item.id),{version:1,enabled:true,state:'ready',origin:'manual',...source,segments:[]})
  adapter={decide:async input=>{calls.push(input);return null},transcribe:async()=>null};manager.bookRecognition=new BookRecognitionWorkflow(manager,{adapter})
 })
 afterEach(async()=>{manager.close();await fs.rm(directory,{recursive:true,force:true})})
 const annotation=(input,classification,first=null,last=null)=>({version:1,inputId:input.inputId,classification,firstWord:first,lastWord:last,quality:{context:'adequate',transition:'adequate',segment:'adequate'},issues:[],reason:'Complete synthetic evidence'})
 const answer=(input,classification)=>({version:1,inputId:input.inputId,actions:[{type:'annotate',key:input.target.key,full:annotation(input.target.full.annotationInput,classification,classification==='body'?null:0,classification==='body'?null:(classification==='intro'?opening.length-1:0)),confirmation:annotation(input.target.confirmation.annotationInput,classification,classification==='body'?null:0,classification==='body'?null:(classification==='intro'?opening.length-1:0))}]})
 async function run(){await manager.bookRecognition.start(item,user);await manager.bookRecognition.wait(item);return manager.bookRecognition.status(item,source,model)}
 it('learns a complete representative once, scans all chapters locally, and explicitly resolves body without calling a model per matching track',async()=>{
  adapter.decide=async input=>{calls.push(input);if(input.target.kind==='outro')return answer(input,'body');if(input.target.key==='2-intro')return {version:1,inputId:input.inputId,actions:[{type:'annotate',key:input.target.key,full:annotation(input.target.full.annotationInput,'intro',0,alternate.length-1),confirmation:annotation(input.target.confirmation.annotationInput,'intro',0,alternate.length-1)}]};return answer(input,'intro')}
  const result=await run();assert.equal(result.state,'complete');assert.equal(result.completed,6);assert.deepEqual(result.counts,{present:3,none:3,manual:0,unresolved:0,conflict:0})
  assert.equal(calls.filter(c=>c.target.key==='1-intro').length,0);assert.ok(calls.find(c=>c.target.key==='2-intro').rules.length>=1);assert.ok(result.rows.filter(r=>r.status==='present').every(r=>r.reason===null),'matched rows must not retain a failure reason')
  const saved=await manager.albumRules.context(item);assert.equal(saved.state.hits.length,3);assert.ok(saved.state.hits.every(h=>h.ruleVersion===1&&h.evidence.independentConfirmed))
  const before=calls.length;await run();assert.equal(calls.length,before,'resolved cache must not repeat model work')
  const manifest=await Review.snapshot(manager,item,await manager.read(manager.key(item.id)));assert.equal(manifest.logicalChapters[0].edgeStates.outro.status,'none')
 })
 it('does not discard a valid annotation when the same answer also proposes an unsafe rule',async()=>{
  adapter.decide=async input=>{const result=answer(input,input.target.kind==='outro'?'body':'intro');result.actions.unshift({type:'upsert-rule',rule:{invalid:true}});return result}
  await manager.bookRecognition.start(item,user,{unitIds:[model.units[0].id]});await manager.bookRecognition.wait(item)
  const state=await manager.bookRecognition.status(item);assert.equal(state.counts.present,1);assert.equal(state.counts.none,1)
 })
 it('runs selected real chapter scope through the same pipeline and never transcribes or judges outside it',async()=>{
  const selected=model.units[0].id;adapter.decide=async input=>{calls.push(input);return input.target.kind==='outro'?answer(input,'body'):answer(input,'intro')}
  await manager.bookRecognition.start(item,user,{unitIds:[selected]});await manager.bookRecognition.wait(item);const state=await manager.bookRecognition.status(item,source,model)
  assert.equal(state.total,2);assert.equal(state.state,'complete');assert.deepEqual(state.recognitionUnitIds,[selected]);assert.ok(calls.every(i=>i.target.unitId===selected));assert.equal(state.counts.none,1)
  await assert.rejects(manager.bookRecognition.start(item,user,{unitIds:['foreign']}));await assert.rejects(manager.bookRecognition.start(item,user,{unitIds:[selected,selected]}))
  const before=calls.length;await run();assert.equal((await manager.bookRecognition.status(item,source,model)).total,6);assert.ok(calls.length>before,'a selected complete task must not mark the whole book complete')
 })
 it('withdraws old imported automatic marks after a current selected workflow confirms absence and preserves manual marks outside scope',async()=>{
  const legacy={id:'legacy-cache',kind:'outro',start:1,end:2,reviewStatus:'approved',evidence:{cacheImport:'stage31-verified-source-coordinates',approval:'automatic-book-policy'}},manual={id:'human',kind:'outro',start:101,end:102,reviewStatus:'approved',evidence:{approval:'human'}}
  await manager.write(manager.key(item.id),{version:1,enabled:true,state:'ready',origin:'manual',...source,manifestRevision:'legacy-revision',segments:[legacy,manual]})
  adapter.decide=async input=>input.target.kind==='outro'?answer(input,'body'):answer(input,'intro')
  await manager.bookRecognition.start(item,user,{unitIds:[model.units[0].id]});await manager.bookRecognition.wait(item)
  const view=await manager.get(item,null,10,0,false,user);assert.ok(!view.segments.some(s=>s.id==='legacy-cache'));assert.ok(view.segments.some(s=>s.id==='human'));assert.ok(view.segments.some(s=>s.kind==='intro'&&s.start<100));assert.equal((await manager.read(manager.key(item.id))).segments.length,2,'source history must remain available')
 })
 it('prepares missing acoustic evidence within a selected workflow without mistaking the scope for a source version change',async()=>{
  const Edge=require('../../../server/boundaries/SemanticEdgeAnnotation'),edge=corpus.edges[0],unit=model.units[0]
  edge.independentReview={assetRevision:source.assetRevision,geometryRevision:model.geometryRevision,unitVersion:unit.version,fullTranscriptId:edge.full.id,confirmationTranscriptId:edge.confirmation.id,fullAnnotation:Edge.validate(Edge.buildInput(edge.full,'intro'),annotation(Edge.buildInput(edge.full,'intro'),'intro',0,opening.length-1)),confirmationAnnotation:Edge.validate(Edge.buildInput(edge.confirmation,'intro'),annotation(Edge.buildInput(edge.confirmation,'intro'),'intro',0,opening.length-1)),judgeIdentity:'cached-review'}
  corpus.references=[{id:'ref',albumId:item.id,unitId:unit.id,kind:'intro',text:opening,duration:opening.length*.1,approved:true}]
  await manager.write('album-rule-corpus-'+hash(item.id),corpus)
  manager.automatic.window=async(_item,u,kind)=>({features:[[1,0],[0,1]],step:.1,range:[kind==='intro'?u.start:u.end-60,kind==='intro'?u.start+60:u.end]})
  manager.sourceIdentity.inspect=async()=>({signature:'a'.repeat(64)})
  const c={...await manager.albumRules.context(item),recognitionUnitIds:[unit.id]},a=new BookRecognitionAdapter(manager)
  assert.equal(await a.prepareEvidence(item,c),true)
  const saved=await manager.read('album-rule-corpus-'+hash(item.id));assert.ok(saved.edges[0].acousticWindow)
  const stale={...await manager.albumRules.context(item),recognitionUnitIds:[unit.id],markerRevision:'stale'}
  saved.edges[0].acousticWindow=null;await manager.write('album-rule-corpus-'+hash(item.id),saved)
  await assert.rejects(a.prepareEvidence(item,stale),/Evidence changed/)
 })
 it('leaves empty ASR, missing independent evidence and unconfigured model unresolved, never absent',async()=>{
  corpus.edges[0].full.words=[];corpus.edges[1].confirmation=null;await manager.write('album-rule-corpus-'+hash(item.id),corpus)
  const result=await run();assert.equal(result.state,'partial');assert.equal(result.counts.none,0);assert.equal(result.completed,0);assert.ok(result.rows.every(r=>r.status==='unresolved'));assert.ok(result.rows.some(r=>r.reason==='missing-aligned-independent-evidence'))
 })
 it('connects the one-click controller through the production model adapter, rule learning and full rescans with a local model fixture',async()=>{
  const modelInputs=[];manager.intelligence.context=async()=>({identity:{fixture:'local-only'},completeJSON:async request=>{const input=JSON.parse(request.messages[1].content);if(request.taskId==='audiobook-blind-edge-review')return annotation(input,input.kind==='outro'?'body':'intro',input.kind==='outro'?null:0,input.kind==='outro'?null:(input.text.includes(alternate)?alternate.length:opening.length)-1);modelInputs.push(input);if(input.target.kind==='outro')return answer(input,'body');if(input.target.key==='2-intro'){const result=answer(input,'intro');result.actions[0].full.lastWord=alternate.length-1;result.actions[0].confirmation.lastWord=alternate.length-1;return result}return answer(input,'intro')}})
  manager.bookRecognition=new BookRecognitionWorkflow(manager,{adapter:new BookRecognitionAdapter(manager)})
  const module=require('../../../server/boundaries/BoundaryManager'),original=module.getBoundaryManager,controller=require('../../../server/controllers/LibraryItemController');let accepted
  module.getBoundaryManager=()=>manager
  try{await controller.recognizeBoundaries({user,libraryItem:item},{status(code){assert.equal(code,202);return this},json(value){accepted=value}})}finally{module.getBoundaryManager=original}
  assert.equal(accepted.state,'running');await manager.bookRecognition.wait(item)
  const state=await manager.bookRecognition.status(item,source,model),context=await manager.albumRules.context(item)
  assert.equal(state.state,'complete');assert.deepEqual(state.counts,{present:3,none:3,manual:0,unresolved:0,conflict:0});assert.equal(context.state.rules.length,2);assert.equal(modelInputs.length,5);assert.ok(!modelInputs.some(i=>i.target.key==='1-intro'));assert.ok(modelInputs.find(i=>i.target.key==='2-intro').rules.length>0)
  const before=modelInputs.length;await run();assert.equal(modelInputs.length,before)
 })
 it('distinguishes deliberately skipped cache-only stages from ASR failure or a provider connection failure',async()=>{
  corpus.edges[0].confirmation=null;await manager.write('album-rule-corpus-'+hash(item.id),corpus);manager.intelligence.context=()=>{throw Error('Provider must never be resolved')};manager.bookRecognition=new BookRecognitionWorkflow(manager,{adapter:new BookRecognitionAdapter(manager,{cacheOnly:true})})
  const state=await run();assert.equal(state.reason,'no-progress-resumable');assert.equal(state.rows.find(r=>r.key==='0-intro').reason,'transcription-skipped-cache-only');assert.equal(state.rows.find(r=>r.key==='1-intro').reason,'model-cache-miss-cache-only');assert.equal(state.counts.none,0)
 })
 it('lets model annotations reuse an unchanged short syllable rule, rescan the album and withdraw its outputs on removal',async()=>{
  const Edge=require('../../../server/boundaries/SemanticEdgeAnnotation'),sourceEdge=corpus.edges[0],u=model.units[0]
  sourceEdge.independentReview={assetRevision:source.assetRevision,geometryRevision:model.geometryRevision,unitVersion:u.version,fullTranscriptId:sourceEdge.full.id,confirmationTranscriptId:sourceEdge.confirmation.id,fullAnnotation:Edge.validate(Edge.buildInput(sourceEdge.full,'intro'),annotation(Edge.buildInput(sourceEdge.full,'intro'),'intro',0,opening.length-1)),confirmationAnnotation:Edge.validate(Edge.buildInput(sourceEdge.confirmation,'intro'),annotation(Edge.buildInput(sourceEdge.confirmation,'intro'),'intro',0,opening.length-1)),judgeIdentity:'source-review'}
  corpus.references=[{id:'ref',albumId:item.id,unitId:u.id,kind:'intro',text:opening,duration:opening.length*.1,approved:true,transcriptId:sourceEdge.full.id}];await manager.write('album-rule-corpus-'+hash(item.id),corpus)
  const c=await manager.albumRules.get(item),p=await manager.albumRules.preview(item,{expectedRevision:c.revision,rules:[{name:'Syllable anchor',kind:'intro',mode:'syllables',expression:'huan ying shou ting',referenceIds:['ref'],window:{initial:30,fallback:60}}]});await manager.albumRules.apply(item,{previewId:p.previewId})
  adapter.decide=async input=>{calls.push(input);return input.target.key==='1-intro'?answer(input,'intro'):null}
  const result=await run(),next=await manager.albumRules.context(item);assert.equal(result.counts.present,2);assert.equal(next.state.rules.length,1);assert.equal(next.state.rules[0].mode,'syllables');assert.equal(next.state.rules[0].version,1);assert.equal(next.state.hits[0].route,'album-rule-v1');assert.ok(next.state.hits.every(h=>h.completeBlock))
  const manifest=await manager.albumRules.overlay(item,await manager.read(manager.key(item.id)));assert.equal(manifest.segments.length,2);const remove=await manager.albumRules.preview(item,{expectedRevision:next.state.revision,rules:[]});await manager.albumRules.apply(item,{previewId:remove.previewId});assert.equal((await manager.albumRules.overlay(item,manifest)).segments.length,0)
 })
 it('uses configured initial/fallback windows, reuses a valid full transcript and treats fallback zero as disabled',async()=>{
  const M=require('../../../server/boundaries/AlbumRuleMatcher'),c=await manager.albumRules.context(item),refs=[{id:'ref',albumId:item.id,kind:'intro',text:opening,duration:opening.length*.1,approved:true,unitId:model.units[0].id}],rule=M.compile({name:'Anchor windows',kind:'intro',mode:'syllables',expression:'huan ying shou ting',referenceIds:['ref'],window:{initial:30,fallback:60}},item.id,refs)
  await manager.write(manager.albumRules.key(item),{...c.state,rules:[rule]});const work=[];manager.automatic.tiered={configured:true,cacheIdentity:async()=>({modelId:'small'}),align:async(_item,_unit,t)=>t,transcript:async(_item,unit,range)=>{work.push(range);return {...corpus.edges[0].full,id:'new-'+range.join('-'),unitId:unit.id,start:range[0],end:range[1],duration:range[1]-range[0]}},close(){}};const a=new BookRecognitionAdapter(manager)
  assert.deepEqual(await a.windowPolicy(item,'intro'),{explicit:true,initial:30,fallback:60});const edge=corpus.edges[0],reused=await a.transcribe(item,model.units[0],source,'intro',{...edge,confirmation:null});assert.equal(reused.full.id,edge.full.id);assert.equal(work.length,1);assert.deepEqual(work[0],[0,55]);assert.equal(await a.fallbackWindow(item,'intro',{full:{words:word('完全不同的故事叙事内容',1),start:0,duration:30}}),60)
  await manager.write(manager.albumRules.key(item),{...c.state,rules:[{...rule,window:{initial:30,fallback:0}}]});assert.equal(await a.fallbackWindow(item,'intro',{full:{words:word('完全不同的故事叙事内容',1),start:0,duration:30}}),0);assert.equal(await a.transcribe(item,model.units[0],source,'intro',edge,{type:'extend-window',seconds:60}),null)
 })
 it('preserves an actual transcription exception instead of overwriting it as unattempted missing evidence',async()=>{
  corpus.edges[0].confirmation=null;await manager.write('album-rule-corpus-'+hash(item.id),corpus);adapter.transcribe=async()=>{throw Error('Local synthetic decode failure')};const state=await run();assert.equal(state.rows.find(r=>r.key==='0-intro').reason,'transcription-unavailable-or-budget')
 })
 it('reuses an independently reviewed same-album acoustic template before ASR/model work and withdraws it when the rule is removed',async()=>{
  const Edge=require('../../../server/boundaries/SemanticEdgeAnnotation'),text=opening+'欢迎点击订阅收听精彩内容',sourceEdge=corpus.edges.find(e=>e.key==='0-intro'),target=corpus.edges.find(e=>e.key==='1-intro'),opposite=corpus.edges.find(e=>e.key==='1-outro')
  for(const edge of [sourceEdge,target]){edge.full.words=[...word(text,1),...word('故事正文继续完整保留',6)];if(edge.confirmation)edge.confirmation.words=structuredClone(edge.full.words)}
  target.confirmation=null
  const a=Edge.validate(Edge.buildInput(sourceEdge.full,'intro'),annotation(Edge.buildInput(sourceEdge.full,'intro'),'intro',0,text.length-1)),b=Edge.validate(Edge.buildInput(sourceEdge.confirmation,'intro'),annotation(Edge.buildInput(sourceEdge.confirmation,'intro'),'intro',0,text.length-1))
  sourceEdge.independentReview={assetRevision:'source',geometryRevision:model.geometryRevision,unitVersion:model.units[0].version,fullTranscriptId:sourceEdge.full.id,confirmationTranscriptId:sourceEdge.confirmation.id,fullAnnotation:a,confirmationAnnotation:b,judgeIdentity:'cached-review'}
  function vectors(seed){let n=seed;return Array.from({length:600},()=>{const v=Array.from({length:40},()=>{n=(Math.imul(n,1664525)+1013904223)>>>0;return n/4294967296-.5}),norm=Math.hypot(...v);return v.map(x=>x/norm)})}
  const features=vectors(1),other=vectors(2);other.splice(10,text.length,...features.slice(10,10+text.length))
  for(const [edge,values] of [[sourceEdge,features],[target,other],[opposite,vectors(3)]]){const unit=model.units.find(u=>u.id===edge.unitId);edge.acousticWindow={assetRevision:'source',geometryRevision:model.geometryRevision,unitVersion:unit.version,fullTranscriptId:edge.full.id,sourceProofs:['a'.repeat(64)],range:[edge.full.start,edge.full.end],step:.1,features:values}}
  corpus.references=[{id:'reviewed',albumId:item.id,unitId:model.units[0].id,transcriptId:sourceEdge.full.id,kind:'intro',text,duration:text.length*.1,approved:true}]
  await manager.write('album-rule-corpus-'+hash(item.id),corpus)
  let transcribes=0;adapter.transcribe=async()=>{transcribes++;return null}
  const result=await run(),state=await manager.albumRules.context(item),hit=state.state.hits.find(h=>h.unitId===model.units[1].id)
  assert.equal(result.rows.find(r=>r.key===target.key).status,'present');assert.ok(hit.evidence.acousticVerified);assert.equal(hit.evidence.independentConfirmed,false);assert.equal(hit.evidence.confirmationTranscriptId,null);assert.equal(hit.evidence.templateEvidence.lastWord,text.length-1);assert.equal(calls.filter(input=>input.target.key===target.key).length,0);assert.equal(transcribes,0)
  const revision=state.state.revision;calls=[];await run();assert.equal((await manager.albumRules.context(item)).state.revision,revision);assert.equal(calls.filter(input=>input.target.key===target.key).length,0)
  const overlay=await manager.albumRules.overlay(item,{...source,segments:[]}),preview=await manager.albumRules.preview(item,{expectedRevision:revision,rules:[]});await manager.albumRules.apply(item,{previewId:preview.previewId});assert.equal((await manager.albumRules.overlay(item,overlay)).segments.length,0)
  // The same positive fingerprint at the opposite edge must veto reuse.
  opposite.acousticWindow.features=structuredClone(features);await manager.write('album-rule-corpus-'+hash(item.id),corpus);const c=await manager.albumRules.context(item)
  assert.equal(manager.albumRules.evaluate(state.state.rules,c).rows.find(r=>r.key===target.key).status,'uncovered')
  opposite.acousticWindow.features=vectors(3);sourceEdge.independentReview.assetRevision='old-source';await manager.write('album-rule-corpus-'+hash(item.id),corpus);const stale=await manager.albumRules.context(item);assert.equal(manager.albumRules.evaluate(state.state.rules,stale).rows.find(r=>r.key===target.key).status,'uncovered')
 })
 it('reuses a human-corrected reference in another chapter without another label and withdraws the derived hit immediately on unreview',async()=>{
  const Edge=require('../../../server/boundaries/SemanticEdgeAnnotation'),text=opening+'欢迎点击订阅收听精彩内容',sourceEdge=corpus.edges.find(e=>e.key==='0-intro'),target=corpus.edges.find(e=>e.key==='1-intro'),opposite=corpus.edges.find(e=>e.key==='1-outro')
  for(const edge of [sourceEdge,target]){edge.full.words=[...word(text,1),...word('故事正文继续完整保留',6)];if(edge.confirmation)edge.confirmation.words=structuredClone(edge.full.words)}
  target.confirmation=null
  function vectors(seed){let n=seed;return Array.from({length:600},()=>{const v=Array.from({length:40},()=>{n=(Math.imul(n,1664525)+1013904223)>>>0;return n/4294967296-.5}),norm=Math.hypot(...v);return v.map(x=>x/norm)})}
  const features=vectors(1),other=vectors(2);other.splice(10,text.length,...features.slice(10,10+text.length))
  for(const [edge,values] of [[sourceEdge,features],[target,other],[opposite,vectors(3)]]){const unit=model.units.find(u=>u.id===edge.unitId);edge.acousticWindow={assetRevision:'source',geometryRevision:model.geometryRevision,unitVersion:unit.version,fullTranscriptId:edge.full.id,sourceProofs:['a'.repeat(64)],range:[edge.full.start,edge.full.end],step:.1,features:values}}
  corpus.references=[];await manager.write('album-rule-corpus-'+hash(item.id),corpus)
  const initial=await Review.snapshot(manager,item,await manager.read(manager.key(item.id))),chapter=initial.logicalChapters[0]
  await Review.put(manager,item,{chapterId:chapter.id,chapterVersion:chapter.version,assetRevision:'source',expectedChapterRevision:chapter.chapterRevision,intro:[{start:1,end:1+text.length*.1}],outro:[],edgeReviews:{intro:'present',outro:'preserve'}},user)
  let transcribes=0;adapter.transcribe=async()=>{transcribes++;return null}
  const result=await run(),state=await manager.albumRules.context(item),hit=state.state.hits.find(h=>h.unitId===model.units[1].id)
  assert.equal(result.rows.find(r=>r.key===target.key).status,'present');assert.ok(hit.evidence.acousticVerified);assert.equal(hit.evidence.independentConfirmed,false);assert.equal(hit.evidence.confirmationTranscriptId,null);assert.equal(hit.evidence.templateEvidence.lastWord,text.length-1);assert.equal(calls.filter(input=>input.target.key===target.key).length,0);assert.equal(transcribes,0)
  const revision=state.state.revision;calls=[];await run();assert.equal((await manager.albumRules.context(item)).state.revision,revision);assert.equal(calls.filter(input=>input.target.key===target.key).length,0)
  let snapshot=await Review.snapshot(manager,item,await manager.read(manager.key(item.id))),ch=snapshot.logicalChapters[0]
  assert.equal(snapshot.segments.find(s=>s.chapterId===ch.id).evidence.approval,'manual-chapter-edit')
  assert.ok(snapshot.segments.some(s=>s.unitId===model.units[1].id))
  await Review.put(manager,item,{chapterId:ch.id,chapterVersion:ch.version,assetRevision:'source',expectedChapterRevision:ch.chapterRevision,intro:[],outro:[],edgeReviews:{intro:'unreviewed',outro:'preserve'}},user)
  snapshot=await Review.snapshot(manager,item,await manager.read(manager.key(item.id)))
  assert.equal(snapshot.segments.some(s=>s.unitId===model.units[1].id),false)
 })
 it('coalesces concurrent book starts and rejects a stale in-flight model response after a manual edit',async()=>{
  let release,ready;const gate=new Promise(r=>release=r),entered=new Promise(r=>ready=r)
  adapter.decide=async input=>{calls.push(input);if(calls.length===1){ready();await gate;return answer(input,'intro')}return null}
  await manager.bookRecognition.start(item,user);await entered;await manager.bookRecognition.start(item,user);assert.equal(calls.length,1)
  const view=await Review.snapshot(manager,item,await manager.read(manager.key(item.id))),ch=view.logicalChapters[0]
  await Review.put(manager,item,{chapterId:ch.id,chapterVersion:ch.version,assetRevision:'source',expectedChapterRevision:ch.chapterRevision,intro:[],outro:[]});release();await manager.bookRecognition.wait(item)
  const result=await manager.bookRecognition.status(item,source,model);assert.equal(result.rows.find(r=>r.key==='0-intro').status,'manual-locked');assert.equal((await manager.albumRules.context(item)).state.rules.length,0)
 })
 it('withdraws old copied rule segments after removal and preserves manual lock conflicts',async()=>{
  corpus.references=[{id:'ref',albumId:item.id,unitId:model.units[0].id,kind:'intro',text:opening,duration:opening.length*.1,approved:true}];await manager.write('album-rule-corpus-'+hash(item.id),corpus)
  await run();const state=await manager.albumRules.get(item);assert.ok(state.rules.length)
  const overlay=await manager.albumRules.overlay(item,{...source,enabled:true,segments:[]});assert.equal(overlay.segments.length,2)
  const p=await manager.albumRules.preview(item,{expectedRevision:state.revision,rules:[]});await manager.albumRules.apply(item,{previewId:p.previewId})
  const withdrawn=await manager.albumRules.overlay(item,overlay);assert.equal(withdrawn.segments.length,0)
  const changedStatus=await manager.bookRecognition.status(item,source,model);assert.equal(changedStatus.state,'partial');assert.equal(changedStatus.counts.present,0);assert.equal(changedStatus.reason,'versions-changed-resumable')
 })
 it('delivers cached rule hits to an opted-in reader without a manual manifest, configured ASR, or a second analysis job',async()=>{
  corpus.references=[{id:'ref',albumId:item.id,unitId:model.units[0].id,kind:'intro',text:opening,duration:opening.length*.1,approved:true}];await manager.write('album-rule-corpus-'+hash(item.id),corpus);await run();await fs.rm(manager.file(manager.key(item.id)))
  let scheduled=0;manager.automatic.schedule=()=>{scheduled++;throw Error('Cached rule hits must not schedule new analysis')};manager.automatic.manifest=()=>{throw Error('Cached hits must bypass the legacy analysis gate')}
  const reader={id:'reader'},other={id:'other-reader'};await manager.automatic.setPreference(item,reader,{enabled:true})
  const ready=await manager.get(item,null,10,0,false,reader);assert.equal(ready.enabled,true);assert.equal(ready.state,'ready');assert.equal(ready.segments.length,2);assert.equal(scheduled,0)
  assert.equal((await manager.get(item,null,10,0,false,other)).enabled,false)
  await fs.rm(manager.file(manager.bookRecognition.key(item)));const review=await Review.snapshot(manager,item,await manager.get(item,null,10,0,true,reader));assert.equal(review.logicalChapters[0].edgeStates.intro.status,'present');assert.equal(review.logicalChapters[0].edgeStates.intro.reason,null);assert.equal(review.logicalChapters[0].edgeStates.outro.reason,'not-started')
  await manager.automatic.setBookSettings(item,{canUpdate:true},{enabled:false,expectedRevision:''});assert.equal((await manager.get(item,null,10,0,false,reader)).enabled,false)
 })
 it('rechecks every prior rule hit after an in-loop modification, and includes the complete versioned rules in subsequent representative inputs',async()=>{
  corpus.references=[{id:'ref',albumId:item.id,unitId:model.units[0].id,kind:'intro',text:opening,duration:opening.length*.1,approved:true},{id:'alternate-ref',albumId:item.id,unitId:model.units[2].id,kind:'intro',text:alternate,duration:alternate.length*.1,approved:true}];await manager.write('album-rule-corpus-'+hash(item.id),corpus)
  const initial=await manager.albumRules.get(item),p=await manager.albumRules.preview(item,{expectedRevision:initial.revision,rules:[{name:'Opening',kind:'intro',expression:opening,mode:'pinyin',referenceIds:['ref']}]});await manager.albumRules.apply(item,{previewId:p.previewId})
  let changed=false
  adapter.decide=async input=>{calls.push(input);if(!changed){changed=true;return {version:1,inputId:input.inputId,actions:[{type:'upsert-rule',rule:{...input.rules[0],expression:alternate,referenceIds:['alternate-ref']}}]}}return null}
  const result=await run(),state=await manager.albumRules.context(item);assert.equal(state.state.rules[0].version,2);assert.equal(state.state.hits.length,1);assert.equal(state.state.hits[0].unitId,model.units[2].id);assert.equal(result.rows.find(r=>r.key==='0-intro').status,'unresolved');assert.ok(calls.slice(1).every(c=>c.rules[0].version===2))
 })
 it('does not rewrite an existing rule when the model repeats it without an ID or with a cosmetic new name',async()=>{
  corpus.references=[{id:'ref',albumId:item.id,unitId:model.units[0].id,kind:'intro',text:opening,duration:opening.length*.1,approved:true}];await manager.write('album-rule-corpus-'+hash(item.id),corpus);await run()
  const before=await manager.albumRules.context(item),status=await manager.bookRecognition.status(item,source,model),row=status.rows.find(r=>r.key==='0-outro'),payload=manager.bookRecognition.payload(item,before,row,0)
  const r=before.state.rules[0],result=await manager.bookRecognition.actions(item,user,before,row,payload,{version:1,inputId:payload.inputId,actions:[{type:'upsert-rule',rule:{name:'Cosmetic paraphrase',kind:r.kind,expression:r.expression,mode:r.mode,referenceIds:r.referenceIds}}]},new Map())
  assert.equal(result.changed,false);assert.equal((await manager.albumRules.context(item)).state.revision,before.state.revision)
 })
 it('rejects an automatic rewrite that changes rule versions without resolving another edge',async()=>{
  corpus.references=[{id:'ref',albumId:item.id,unitId:model.units[0].id,kind:'intro',text:opening,duration:opening.length*.1,approved:true}];await manager.write('album-rule-corpus-'+hash(item.id),corpus);await run()
  const before=await manager.albumRules.context(item),row=(await manager.bookRecognition.status(item)).rows.find(r=>r.key==='0-outro'),payload=manager.bookRecognition.payload(item,before,row,0),rule=before.state.rules[0]
  const result=await manager.bookRecognition.actions(item,user,before,row,payload,{version:1,inputId:payload.inputId,actions:[{type:'upsert-rule',rule:{...require('../../../server/boundaries/AlbumRules').publicRule(rule),expression:rule.expression+'||'+rule.expression}}]},new Map())
  assert.equal(result.changed,false);assert.equal(result.reason,'rule-proposal-no-new-safe-coverage');assert.equal((await manager.albumRules.context(item)).state.revision,before.state.revision)
 })
 it('distinguishes text matching from a cold-open context veto, and records the actual new evidence without changing the rule',async()=>{
  const cold='人物先说话',edge=corpus.edges.find(e=>e.key==='1-intro');edge.full.words.unshift(...word(cold,0));edge.confirmation.words.unshift(...word(cold,0))
  corpus.references=[{id:'ref',albumId:item.id,unitId:model.units[0].id,kind:'intro',text:opening,duration:opening.length*.1,approved:true}];await manager.write('album-rule-corpus-'+hash(item.id),corpus)
  let priorProof
  adapter.decide=async input=>{calls.push(input);if(input.target.key!=='1-intro')return null;priorProof=input.target.failedRules;return {version:1,inputId:input.inputId,actions:[{type:'annotate',key:input.target.key,full:annotation(input.target.full.annotationInput,'intro',cold.length,cold.length+opening.length-1),confirmation:annotation(input.target.confirmation.annotationInput,'intro',cold.length,cold.length+opening.length-1)}]}}
  const result=await run(),state=await manager.albumRules.context(item),hit=state.state.hits.find(h=>h.unitId===model.units[1].id)
  assert.equal(priorProof[0].textMatched,true);assert.ok(priorProof[0].candidateBlockReasons.includes('opening-after-body-needs-chapter-context-proof'));assert.equal(state.state.rules.length,1);assert.equal(state.state.rules[0].version,1);assert.equal(hit.start,101);assert.equal(hit.evidence.modelResolution.ruleReuseAudit.classification,'existing-rule-safety-blocked');assert.equal(result.rows.find(r=>r.key==='1-intro').status,'present');assert.equal(calls.filter(c=>c.target.key==='0-intro').length,0)
 })
 it('reports a genuine reuse-chain miss instead of disguising it as model progress, then matches all chapters locally after the chain is restored',async()=>{
  corpus.references=[{id:'ref',albumId:item.id,unitId:model.units[0].id,kind:'intro',text:opening,duration:opening.length*.1,approved:true}];await manager.write('album-rule-corpus-'+hash(item.id),corpus);await run()
  const c=await manager.albumRules.context(item),realEvaluate=manager.albumRules.evaluate.bind(manager.albumRules),row=(await manager.bookRecognition.status(item,source,model)).rows.find(r=>r.key==='1-intro'),payload=manager.bookRecognition.payload(item,c,row,0)
  manager.albumRules.evaluate=(...args)=>{const result=realEvaluate(...args);result.rows=result.rows.map(r=>r.key===row.key?{...r,status:'uncovered'}:r);return result}
  const failed=await manager.bookRecognition.actions(item,user,c,row,payload,answer(payload,'intro'),new Map());assert.equal(failed.changed,false);assert.equal(failed.reason,'rule-reuse-gap-needs-local-fix');assert.equal((await manager.albumRules.context(item)).state.revision,c.state.revision)
  manager.albumRules.evaluate=realEvaluate;calls=[];await run();assert.equal(calls.filter(input=>['0-intro','1-intro'].includes(input.target.key)).length,0);assert.equal((await manager.bookRecognition.status(item,source,model)).counts.present,2)
 })
 it('requests small ASR before model analysis, upgrades only after a quality action, and keeps the resulting evidence cached',async()=>{
  const edge=corpus.edges[0];corpus.edges=corpus.edges.filter(e=>e.key!==edge.key);await manager.write('album-rule-corpus-'+hash(item.id),corpus)
  const work=[];adapter.transcribe=async(_item,_unit,_source,_kind,prior,action={})=>{work.push(action.type||'small');return action.type==='upgrade-asr'?{...edge,stage:'better',full:{...edge.full,id:'better-full',modelId:'better'},confirmation:{...edge.confirmation,id:'better-confirm',modelId:'better'}}:edge}
  adapter.decide=async input=>{calls.push(input);return input.target.key==='0-intro'&&input.target.full.id!=='better-full'?{version:1,inputId:input.inputId,actions:[{type:'upgrade-asr',key:input.target.key}]}:input.target.key==='0-intro'?answer(input,'intro'):null}
  await run();assert.deepEqual(work,['small','upgrade-asr']);assert.equal((await manager.albumRules.context(item)).corpus.edges.find(e=>e.key==='0-intro').full.id,'better-full');await run();assert.deepEqual(work,['small','upgrade-asr'])
 })
 it('retains an editor-approved non-body expansion across a one-click regression pass',async()=>{
  corpus.references=[{id:'ref',albumId:item.id,unitId:model.units[0].id,kind:'intro',text:opening,duration:opening.length*.1,approved:true}];await manager.write('album-rule-corpus-'+hash(item.id),corpus)
  const state=await manager.albumRules.get(item),p=await manager.albumRules.preview(item,{expectedRevision:state.revision,rules:[{name:'Opening',kind:'intro',expression:opening,mode:'pinyin',referenceIds:['ref']}],nonBodyApprovals:['0-intro']},user)
  await manager.albumRules.apply(item,{previewId:p.previewId});await run();const hit=(await manager.albumRules.context(item)).state.hits.find(h=>h.unitId===model.units[0].id);assert.equal(hit.start,0);assert.equal(hit.end,5);assert.equal(hit.evidence.humanNonBodyReview.reviewerId,'editor')
 })
 it('rejects hallucinated IDs, code expressions and poor-quality explicit absence',async()=>{
  adapter.decide=async input=>{calls.push(input);const result=answer(input,'body');result.actions[0].full.quality.segment='low';return result}
  const result=await run();assert.equal(result.counts.none,0);assert.equal(result.state,'partial')
  const c=await manager.albumRules.context(item),row=result.rows[0],input=manager.bookRecognition.payload(item,c,row,0)
  await assert.rejects(manager.bookRecognition.actions(item,user,c,row,input,{version:1,inputId:'invented',actions:[]},new Map()))
 })
 it('normalizes split exact-input annotations without changing their semantic values or weakening source binding',async()=>{
  const normalize=require('../../../server/boundaries/WorkflowAnnotations').normalize,c=await manager.albumRules.context(item),row={key:'0-intro',unitId:model.units[0].id,kind:'intro',ruleAttempts:[]},input=manager.bookRecognition.payload(item,c,row,0),original=answer(input,'intro').actions[0]
  const split={version:1,inputId:input.inputId,actions:[{type:'annotate',key:input.target.full.id,full:original.full},{type:'annotate',key:input.target.confirmation.id,full:original.confirmation}]}
  const normalized=normalize(split,input);assert.deepEqual(normalized.actions,[original]);assert.equal(normalized.actions[0].full,original.full);assert.equal(normalized.actions[0].confirmation,original.confirmation)
  const result=await manager.bookRecognition.actions(item,user,c,row,input,split,new Map());assert.equal(result.annotationChanged,true);assert.equal((await manager.albumRules.context(item)).state.rules.length,1)
  for(const bad of [{...split,inputId:'foreign-workflow'},{...split,actions:[split.actions[0]]},{...split,actions:[split.actions[0],{...split.actions[1],key:'foreign-track'}]},{...split,actions:[split.actions[0],{...split.actions[1],full:{...original.confirmation,inputId:'foreign-source'}}]},{...split,actions:[...split.actions,{...split.actions[0],full:{...original.full,lastWord:0}}]}])assert.throws(()=>normalize(bad,input))
 })
 it('treats an identical learned annotation as no progress instead of endlessly rewriting rule/reference versions',async()=>{
  adapter.decide=async input=>input.target.key==='0-intro'?answer(input,'intro'):null
  const result=await run(),before=await manager.albumRules.context(item),row=result.rows.find(r=>r.key==='0-intro'),payload=manager.bookRecognition.payload(item,before,row,0)
  const repeated=await manager.bookRecognition.actions(item,user,before,row,payload,answer(payload,'intro'),new Map()),after=await manager.albumRules.context(item)
  assert.equal(repeated.changed,false);assert.equal(repeated.reason,'no-progress');assert.equal(after.state.revision,before.state.revision);assert.equal(after.corpusRevision,before.corpusRevision);assert.deepEqual(after.state.rules.map(r=>r.version),before.state.rules.map(r=>r.version))
 })
 it('vetoes overlapping intro and outro even when each independently meets its edge safety checks',async()=>{
  const u=model.units[0],closing='感谢您的收听我们下期再见更多精彩敬请期待';u.end=30
  const full={...corpus.edges[0].full,start:0,end:30,duration:30,words:[...word(opening,9),...word('正文故事继续',13)]},confirm={...full,id:'intro-short',end:25,duration:25}
  const tail={...full,id:'outro-full',kind:'outro',words:[...word('正文故事继续',9),...word(closing,10.5)]},tailConfirm={...tail,id:'outro-short',start:.5,duration:29.5,words:tail.words.map(w=>({...w,start:w.start-.5,end:w.end-.5}))}
  const refs=[{id:'i',albumId:item.id,unitId:u.id,kind:'intro',text:opening,duration:opening.length*.1,approved:true},{id:'o',albumId:item.id,unitId:u.id,kind:'outro',text:closing,duration:closing.length*.1,approved:true}],M=require('../../../server/boundaries/AlbumRuleMatcher')
  const rules=refs.map(r=>M.compile({name:r.kind,kind:r.kind,expression:r.text,mode:'pinyin',referenceIds:[r.id]},item.id,refs)),c={...(await manager.albumRules.context(item)),model:{units:[u]},corpus:{references:refs,negativeTexts:[],edges:[{key:'i',unitId:u.id,kind:'intro',full,confirmation:confirm},{key:'o',unitId:u.id,kind:'outro',full:tail,confirmation:tailConfirm}]}}
  assert.equal(manager.albumRules.evaluate([rules[0]],c).counts.matched,1);assert.equal(manager.albumRules.evaluate([rules[1]],c).counts.matched,1);const result=manager.albumRules.evaluate(rules,c);assert.equal(result.hits.length,0);assert.equal(result.counts.conflicts,2)
 })
 it('keeps hard-stop work resumable and invalidates all states on a changed source',async()=>{
  manager.bookRecognition.maxRounds=1;const result=await run();assert.equal(result.state,'partial');assert.equal(result.reason,'local-iteration-limit-resumable');source.assetRevision='new-source';assert.equal(await manager.bookRecognition.status(item,source,model),null)
 })
 it('stops a repeated phonetic rule state as a cycle rather than counting a new rule ID as meaningful progress',async()=>{
  corpus.references=[{id:'ref',albumId:item.id,unitId:model.units[0].id,kind:'intro',text:opening,duration:opening.length*.1,approved:true}];await manager.write('album-rule-corpus-'+hash(item.id),corpus)
  adapter.decide=async input=>{calls.push(input);return {version:1,inputId:input.inputId,actions:[{type:'upsert-rule',rule:{name:'Repeated phonetic equivalent',kind:'intro',expression:opening.replace('大斌','大彬'),mode:'pinyin',referenceIds:['ref']}}]}}
  const result=await run();assert.equal(result.state,'partial');assert.equal(result.reason,'rule-semantic-cycle-resumable');assert.equal(calls.length,1);assert.equal(result.counts.present,2)
 })
 it('cacheOnly has no connection resolution, local ASR or outbound side effects and reuses exact imported decisions',async()=>{
  manager.intelligence.context=()=>{throw Error('Network-capable connection must not be resolved')};const a=new BookRecognitionAdapter(manager,{cacheOnly:true}),input={version:1,inputId:'exact-input'}
  assert.equal(await a.decide(input),null);assert.equal(await a.transcribe(),null);const cached={version:1,inputId:input.inputId,actions:[]};await manager.write('book-rule-decision-'+hash(input),{inputId:input.inputId,answer:cached});assert.deepEqual(await a.decide(input),cached)
 })
 it('repairs malformed provider JSON once and reuses its cached result instead of repeating the original request',async()=>{
  const a=new BookRecognitionAdapter(manager),input={version:1,inputId:'format-input'},requests=[]
  const bad=()=>{const e=Error('Invalid JSON model response');e.code='invalid-json-response';Object.defineProperty(e,'responseContent',{value:'{"version":1,...}'});return e}
  const result={version:1,inputId:input.inputId,actions:[]}
  manager.intelligence.context=async()=>({identity:'model-v1',completeJSON:async request=>{requests.push(request);if(requests.length===1)throw bad();return result}})
  assert.deepEqual(await a.decide(input),result);assert.equal(requests.length,2)
  assert.equal(requests[1].messages.at(-2).content,'{"version":1,...}')
  assert.deepEqual(await a.decide(input),result);assert.equal(requests.length,2)
 })
 it('keeps a target decision cached when only another chapter transcript changes',async()=>{
  const a=new BookRecognitionAdapter(manager),c=await manager.albumRules.context(item),row=manager.bookRecognition.rows(c,manager.albumRules.evaluate(c.state.rules,c))[0],first=manager.bookRecognition.payload(item,c,row,0);let requests=0
  manager.intelligence.context=async()=>({identity:'model-v1',completeJSON:async()=>{requests++;return {version:1,inputId:first.inputId,actions:[]}}})
  await a.decide(first)
  const changed=structuredClone(c.corpus);changed.edges[2].full.text='Changed another chapter';await manager.write('album-rule-corpus-'+hash(item.id),changed)
  const next=await manager.albumRules.context(item),second=manager.bookRecognition.payload(item,next,row,1)
  assert.notEqual(next.corpusRevision,c.corpusRevision);assert.equal(second.inputId,first.inputId);await a.decide(second);assert.equal(requests,1)
  changed.edges[0].full.words[0].text='改';await manager.write('album-rule-corpus-'+hash(item.id),changed)
  assert.notEqual(manager.bookRecognition.payload(item,await manager.albumRules.context(item),row,2).inputId,first.inputId)
 })
 it('charges all explicitly selected chapters without confusing them with the five-template learning limit',async()=>{
  const Budget=require('../../../server/boundaries/WindowBudget'),ids=Array.from({length:10},(_,i)=>'selected-'+i),u={id:ids[5],start:500,end:600,eligible:true}
  const ledger={representativeIds:ids.slice(0,5),asrUniqueSeconds:0,asrWorkSeconds:1800}
  await manager.write('auto-budget-'+hash(item.id),ledger)
  await assert.rejects(manager.automatic.charge(item,u,'intro',[500,560],true),/representative/)
  manager.bookRecognition.running.set(item.id,{unitIds:ids})
  await manager.automatic.charge(item,u,'intro',[500,560],true)
  const saved=await manager.read('auto-budget-'+hash(item.id));assert.equal(saved.representativeIds.length,6);assert.equal(saved.asrWorkSeconds,1860)
  assert.equal(Budget.selectedScopeLimits(ids,{id:'outside'}),null)
  await assert.rejects(manager.automatic.charge(item,{...u,id:'outside'},'intro',[500,560],true),/representative/)
  await assert.rejects(manager.automatic.charge(item,u,'intro',[500,700],true),/hard edge/)
  manager.bookRecognition.running.delete(item.id)
 })
 it('retries cached failed alignment once after an engine fix within scope, preserving ASR and outside/manual evidence',async()=>{
  const version=require('../../../server/boundaries/CtcAlignment').VERSION
  for(const e of corpus.edges)e.full.alignmentRecovery={available:false,reason:'alignment-unavailable'}
  await manager.write('album-rule-corpus-'+hash(item.id),corpus);let aligned=0
  manager.automatic.tiered={aligner:{configured:true},align:async(_item,_unit,t)=>{aligned++;return {...t,alignmentRecovery:{available:false,engineVersion:version,reason:'alignment-unavailable'}}},close(){}}
  const a=new BookRecognitionAdapter(manager),c={...await manager.albumRules.context(item),recognitionUnitIds:[model.units[0].id]}
  assert.equal(await a.prepareAlignment(item,c),true);assert.equal(aligned,2)
  const next={...await manager.albumRules.context(item),recognitionUnitIds:c.recognitionUnitIds};assert.equal(await a.prepareAlignment(item,next),false);assert.equal(aligned,2)
  assert.equal(next.corpus.edges[2].full.alignmentRecovery.engineVersion,undefined)
  next.corpus.edges[0].full.alignmentRecovery={available:false,reason:'inherited-old-error'};next.corpus.edges[0].full.ctcAlignment={mode:'forced',result:{alignmentValid:false}};await manager.write('album-rule-corpus-'+hash(item.id),next.corpus)
  assert.equal(await a.prepareAlignment(item,{...await manager.albumRules.context(item),recognitionUnitIds:c.recognitionUnitIds}),false);assert.equal(aligned,2,'stored CTC result must not be recursively aligned again')
  await manager.write(manager.key(item.id),{...c.manual,chapterEdits:{[model.units[1].chapterId]:model.units[1].version}})
  assert.equal(await a.prepareAlignment(item,{...await manager.albumRules.context(item),recognitionUnitIds:[model.units[1].id]}),false)
 })
 it('caches a failed JSON repair and does not retry either malformed response for the same input and provider',async()=>{
  const a=new BookRecognitionAdapter(manager),input={version:1,inputId:'bad-input'};let requests=0
  manager.intelligence.context=async()=>({identity:'model-v1',completeJSON:async()=>{requests++;const e=Error('Invalid JSON model response');e.code='invalid-json-response';Object.defineProperty(e,'responseContent',{value:'{"version":1,...}'});throw e}})
  await assert.rejects(a.decide(input),e=>e.code==='invalid-json-response');assert.equal(requests,2)
  await assert.rejects(a.decide(input),e=>e.code==='invalid-json-response');assert.equal(requests,2)
 })
})
