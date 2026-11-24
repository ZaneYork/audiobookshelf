const assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),Path=require('node:path')
const M=require('../../../server/boundaries/AlbumRuleMatcher'),{BoundaryManager}=require('../../../server/boundaries/BoundaryManager'),Review=require('../../../server/boundaries/ChapterReview'),{hash}=require('../../../server/boundaries/contract')
const phrase='欢迎收听精彩有声小说由大斌为您播讲'
const words=(text,offset=1)=>[...text].map((text,i)=>({text,start:offset+i*.1,end:offset+(i+1)*.1}))
const unit={id:'u',version:'geometry',chapterId:'chapter',start:40,end:100}
const make=(id='full',text=phrase,kind='intro')=>({id,unitId:'u',kind,realInference:true,alignmentValid:true,alignmentComplete:true,modelId:'small',start:40,end:id==='full'?100:95,duration:id==='full'?60:55,words:[...words(text),...words('故事正文开始',5)]})
const ref={id:'ref',unitId:'u',albumId:'book',kind:'intro',text:phrase,duration:phrase.length*.1,approved:true}
const draft={name:'Opening',kind:'intro',expression:phrase,mode:'pinyin',referenceIds:['ref']}
const rule=()=>M.compile(draft,'book',[ref])
describe('Album-scoped editable rule matching and chapter range expansion',()=>{
 it('matches ASR homophones through pinyin and records distinct confirmation, anchor, rule and version',()=>{
  const result=M.match(rule(),make('full',phrase.replace('大斌','大兵')),make('confirm',phrase.replace('大斌','大兵')),unit)
  assert.equal(result.ok,true);assert.equal(result.ruleVersion,1);assert.equal(result.start,41);assert.equal(result.end,41+phrase.length*.1);assert.deepEqual(result.extensionReasons,[])
  assert.equal(result.fullTranscriptId,'full');assert.equal(result.confirmationTranscriptId,'confirm');assert.equal(result.albumId,'book')
 })
 it('keeps timestamps auxiliary and extends verified leading silence/BGM and the gap to body inside an intermediate M4B chapter',()=>{
  const full=make(),confirm=make('confirm'),anchorEnd=41+phrase.length*.1
  const ranges=[{start:40,end:41,method:'human-reviewed-non-body',evidenceId:'bgm'},{start:anchorEnd,end:45,method:'silence-measured',evidenceId:'silence'}].map(r=>({...r,unitId:'u',unitVersion:'geometry',transcriptIds:['full','confirm']}))
  const hit=M.match(rule(),full,confirm,unit,{nonBodyRanges:ranges});assert.equal(hit.ok,true);assert.deepEqual([hit.start,hit.end],[40,45]);assert.deepEqual([hit.anchor.start,hit.anchor.end],[41,anchorEnd]);assert.equal(hit.extensionReasons.length,2)
  assert.equal(M.match(rule(),full,confirm,unit,{nonBodyRanges:ranges.map(r=>({...r,unitVersion:'old'}))}).start,41)
 })
 it('never treats an ASR gap or silence-only sample as proof of absent body; preserves a cold opening',()=>{
  const full=make(),confirm=make('confirm');full.words.unshift(...words('冷开场正文',0));confirm.words.unshift(...words('冷开场正文',0))
  const hit=M.match(rule(),full,confirm,unit,{nonBodyRanges:[{start:40,end:41,method:'silence-measured',evidenceId:'bad',unitId:'u',unitVersion:'geometry',transcriptIds:['full','confirm']}]});assert.equal(hit.ok,true);assert.equal(hit.start,41)
  assert.equal(M.match(rule(),{...make(),words:[]},make('confirm'),unit).ok,false)
 })
 it('vetoes a homophone quotation in body/opposite examples, chapter announcements, duplicate input and missing timestamps',()=>{
  assert.equal(M.match(rule(),make(),make('confirm'),unit,{negativeTexts:['他说'+phrase.replace('大斌','大兵')+'她继续说正文']}).ok,false)
  assert.equal(M.match(rule(),make(),make(),unit).ok,false)
  assert.equal(M.match(rule(),{...make(),alignmentValid:false},make('confirm'),unit).ok,false)
  const text='欢迎收听精彩有声小说第一章由大斌为您播讲',r=M.compile({...draft,expression:text},'book',[{...ref,text,duration:4}]);assert.equal(M.match(r,make('full',text),make('confirm',text),unit).ok,false)
 })
 it('does not generalize an opening after narrative to another unreviewed chapter',()=>{
  const full=make(),confirmation=make('confirm');full.words.unshift(...words('他说了故事',0));confirmation.words.unshift(...words('他说了故事',0));const r=M.compile(draft,'book',[{...ref,unitId:'other'}]);assert.equal(M.match(r,full,confirmation,unit).ok,false)
 })
 it('permits an independently aligned intro when only later body has a bounded missing CIF unit, never an incomplete outro',()=>{
  const full={...make(),alignmentComplete:false,excludedTerminalUnits:[{text:'body',start:59.9,end:60.04}]};assert.equal(M.match(rule(),full,make('confirm'),unit).ok,true)
 })
 it('supports bounded numeric slots and ordered complete-block anchors without accepting code or broad expressions',()=>{
  const text='欢迎收听精彩有声小说听友群123456感谢您的支持'
  const r=M.compile({...draft,expression:'欢迎收听精彩有声小说 >> 听友群{{number}}感谢您的支持'},'book',[{...ref,text,duration:4}])
  assert.equal(M.match(r,make('full',text),make('confirm',text),unit).ok,true)
  for(const expression of ['.*','欢迎','欢迎收听精彩有声小说(.*)','欢迎收听精彩有声小说{{anything}}'])assert.throws(()=>M.compile({...draft,expression},'book',[ref]))
  assert.throws(()=>M.compile(draft,'other-album',[ref]))
 })
 it('extends a verified outro to the exact logical chapter end, but preserves a later narrative/coda',()=>{
  const text='感谢您的收听我们下期再见更多精彩敬请期待',r=M.compile({...draft,kind:'outro',expression:text},'book',[{...ref,kind:'outro',text,duration:4}])
  const a={...make(),kind:'outro',words:[...words('故事正文结束',40),...words(text,45)]},b={...a,id:'confirm',start:45,duration:55,words:a.words.map(w=>({...w,start:w.start-5,end:w.end-5}))}
  const hit=M.match(r,a,b,unit,{nonBodyRanges:[{unitId:'u',unitVersion:'geometry',start:85+text.length*.1,end:100,method:'audio-verified-non-speech',evidenceId:'trailing',transcriptIds:['full','confirm']}]});assert.equal(hit.ok,true);assert.equal(hit.end,100)
  a.words.push(...words('彩蛋又开始叙事',50));assert.equal(M.match(r,a,b,unit).ok,false)
 })
})
describe('Rule preview, apply, undo and production manifests',()=>{
 let manager,directory,item,source,model,empty
 beforeEach(async()=>{
  directory=await fs.mkdtemp(Path.join(os.tmpdir(),'abs-album-rule-'));manager=new BoundaryManager(directory);source={assetRevision:'source',duration:100};manager.sourceEnvelope=async()=>source
  item={id:'book',mediaType:'book',media:{chapters:[{id:1,title:'Chapter',start:0,end:100}]},getTrackList:()=>[{ino:'file',startOffset:0,duration:100}]};model=Review.chapters(item);const u=model.units[0]
  const full={...make(),unitId:u.id,start:0,end:60,duration:60},confirmation={...full,id:'confirm',end:55,duration:55}
  await manager.write('album-rule-corpus-'+hash(item.id),{assetRevision:'source',geometryRevision:model.geometryRevision,references:[{...ref,unitId:u.id}],edges:[{key:'intro',unitId:u.id,kind:'intro',full,confirmation}],negativeTexts:[]})
  empty={version:1,origin:'manual',enabled:true,state:'ready',assetRevision:'source',duration:100,segments:[]};await manager.write(manager.key(item.id),empty)
 })
 afterEach(async()=>{manager.close();await fs.rm(directory,{recursive:true,force:true})})
 it('previews without mutation, applies to the real player manifest with user opt-in, and undoes without changing other edits',async()=>{
  const before=await manager.albumRules.get(item),p=await manager.albumRules.preview(item,{expectedRevision:before.revision,rules:[draft]});assert.equal(p.counts.matched,1)
  assert.equal((await Review.snapshot(manager,item,empty)).segments.length,0)
  const applied=await manager.albumRules.apply(item,{previewId:p.previewId});await manager.automatic.setPreference(item,{id:'listener'},{enabled:true})
  const playback=await manager.get(item,null,0,0,false,{id:'listener'});assert.equal(playback.enabled,true);assert.equal(playback.segments[0].evidence.ruleId,applied.rules[0].id)
  assert.equal((await manager.get(item,null,0,0,false,{id:'other'})).enabled,false)
  await manager.albumRules.undo(item,{expectedRevision:applied.revision});assert.equal((await manager.get(item,null,0,0,false,{id:'listener'})).segments.length,0)
  await assert.rejects(manager.albumRules.apply(item,{previewId:p.previewId}),e=>e.status===409)
 })

 it('lets an editor review non-body gaps without typing timestamps, previews the extended chapter range, and traces that review',async()=>{
  const state=await manager.albumRules.get(item),p=await manager.albumRules.preview(item,{expectedRevision:state.revision,rules:[draft],nonBodyApprovals:['intro']},{id:'editor',canUpdate:true})
  assert.equal(p.rows[0].match.anchor.start,1);assert.deepEqual(p.rows[0].match.range,{start:0,end:5});const saved=await manager.albumRules.apply(item,{previewId:p.previewId});const manifest=await Review.snapshot(manager,item,empty);assert.deepEqual([manifest.segments[0].start,manifest.segments[0].end],[0,5]);assert.equal(manifest.segments[0].evidence.humanNonBodyReview.reviewerId,'editor')
  await assert.rejects(manager.albumRules.preview(item,{expectedRevision:saved.revision,rules:[draft],nonBodyApprovals:['intro']}));await manager.albumRules.undo(item,{expectedRevision:saved.revision});assert.equal((await Review.snapshot(manager,item,empty)).segments.length,0)
 })
 it('rejects stale edits, foreign-album preview, changed source and protects explicit empty/manual chapter edits',async()=>{
  const current=await manager.albumRules.get(item),p=await manager.albumRules.preview(item,{expectedRevision:current.revision,rules:[draft]})
  await assert.rejects(manager.albumRules.apply({...item,id:'foreign'},{previewId:p.previewId}),e=>e.status===409)
  const view=await Review.snapshot(manager,item,empty),chapter=view.logicalChapters[0];await Review.put(manager,item,{chapterId:chapter.id,chapterVersion:chapter.version,assetRevision:'source',expectedChapterRevision:chapter.chapterRevision,intro:[],outro:[]})
  await assert.rejects(manager.albumRules.apply(item,{previewId:p.previewId}),e=>e.status===409)
  const protectedPreview=await manager.albumRules.preview(item,{expectedRevision:current.revision,rules:[draft]});assert.equal(protectedPreview.rows[0].status,'manual-protected')
  source.assetRevision='changed';await assert.rejects(manager.albumRules.apply(item,{previewId:protectedPreview.previewId}),e=>e.status===409)
 })

 it('returns a background proposal immediately and coalesces repeated requests without exposing model internals',async()=>{
  let release,count=0;manager.albumRules.generate=async()=>{count++;await new Promise(r=>release=r);return {revision:'proposal',rules:[]}}
  assert.equal((await manager.albumRules.propose(item,{background:true})).state,'running');assert.equal((await manager.albumRules.propose(item,{background:true})).state,'running');assert.equal(count,1)
  release();await new Promise(r=>setImmediate(r));assert.equal((await manager.albumRules.get(item)).proposal.state,'complete')
 })
 it('keeps the reviewed expansion in cached current/next hits and invalidates it on rule Undo',async()=>{
  const state=await manager.albumRules.get(item),p=await manager.albumRules.preview(item,{expectedRevision:state.revision,rules:[draft],nonBodyApprovals:['intro']},{id:'editor',canUpdate:true}),applied=await manager.albumRules.apply(item,{previewId:p.previewId})
  const hit=await manager.albumRules.cachedCurrent(item,model.units[0],'source','intro');assert.deepEqual([hit.start,hit.end],[0,5]);assert.equal(hit.cachedRuleHit,true)
  await manager.albumRules.undo(item,{expectedRevision:applied.revision});assert.equal(await manager.albumRules.cachedCurrent(item,model.units[0],'source','intro'),null)
 })
 it('uses active local rules before a per-track LLM, persists current hits and rejects old rule versions after undo',async()=>{
  const state=await manager.albumRules.get(item),p=await manager.albumRules.preview(item,{expectedRevision:state.revision,rules:[draft]});const applied=await manager.albumRules.apply(item,{previewId:p.previewId})
  const c=await manager.albumRules.context(item),edge=c.corpus.edges[0];let confirmations=0
  const result=await manager.albumRules.matchCurrent(item,model.units[0],'source','intro',edge.full,async()=>{confirmations++;return edge.confirmation});assert.equal(result.ok,true);assert.equal(confirmations,1)
  await manager.albumRules.recordCurrent(item,model.units[0],'source',result);await manager.albumRules.undo(item,{expectedRevision:applied.revision})
  await manager.albumRules.recordCurrent(item,model.units[0],'source',result);assert.equal((await manager.albumRules.context(item)).state.hits.length,0)
 })
})

describe('Original-channel bounded silence evidence',()=>{
 it('measures source silence once and does not mistake cancelling stereo speech/music for silence',async()=>{
  const directory=await fs.mkdtemp(Path.join(os.tmpdir(),'abs-rule-audio-')),path=Path.join(directory,'stereo.wav'),rate=8000,frames=rate*4,data=Buffer.alloc(frames*4),header=Buffer.alloc(44)
  for(let i=rate*2;i<rate*3;i++){const sample=Math.round(Math.sin(2*Math.PI*440*i/rate)*12000);data.writeInt16LE(sample,i*4);data.writeInt16LE(-sample,i*4+2)}
  header.write('RIFF',0);header.writeUInt32LE(36+data.length,4);header.write('WAVEfmt ',8);header.writeUInt32LE(16,16);header.writeUInt16LE(1,20);header.writeUInt16LE(2,22);header.writeUInt32LE(rate,24);header.writeUInt32LE(rate*4,28);header.writeUInt16LE(4,32);header.writeUInt16LE(16,34);header.write('data',36);header.writeUInt32LE(data.length,40);await fs.writeFile(path,Buffer.concat([header,data]))
  const {resolveWorktreePaths}=require('../../../server/boundaries/V2BoundaryBridge'),envFfmpeg=Path.join(resolveWorktreePaths().worktreeRoot,'env/bin/ffmpeg'),binary=process.env.FFMPEG_PATH||(require('node:fs').existsSync(envFfmpeg)?envFfmpeg:'ffmpeg'),manager=new BoundaryManager(directory,{autoAsr:{ffmpeg:binary}}),track={ino:'stereo',startOffset:0,duration:4,metadata:{path}},u={id:'stereo-unit',version:'geometry',start:40,end:44,parts:[{fileId:'stereo',start:40,end:44,fileStart:0,fileEnd:4,track}]}
  manager.sourceIdentity.inspect=async()=>({signature:'original-stereo'})
  try{const module=require('../../../server/boundaries/RuleSilence'),full={id:'full',start:40,end:44},confirmation={id:'confirm'},first=await module.ranges(manager.albumRules,{},u,'asset',full,confirmation);assert.ok(first.some(r=>r.start<=40.01 && r.end>=41.99));assert.ok(first.every(r=>!(r.start<42.5 && r.end>42.5)));await fs.rm(path);const second=await module.ranges(manager.albumRules,{},u,'asset',full,confirmation);assert.deepEqual(second,first)}finally{manager.close();await fs.rm(directory,{recursive:true,force:true})}
 })
})
