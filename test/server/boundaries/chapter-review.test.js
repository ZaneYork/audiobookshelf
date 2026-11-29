const assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),Path=require('node:path')
const {BoundaryManager}=require('../../../server/boundaries/BoundaryManager'),Review=require('../../../server/boundaries/ChapterReview')
describe('Chapter-bound marker editing',()=>{
 let manager,directory
 const tracks=[{ino:'m4b',index:1,startOffset:0,duration:100,metadata:{filename:'book.m4b'}}]
 const item={id:'chapter-book',mediaType:'book',media:{chapters:[{id:1,title:'One',start:0,end:40},{id:2,title:'Two',start:40,end:100}]},getTrackList:()=>tracks}
 const source={assetRevision:'source-v1',duration:100}
 const empty={version:1,enabled:true,state:'ready',...source,manifestRevision:'',segments:[]}
 beforeEach(async()=>{directory=await fs.mkdtemp(Path.join(os.tmpdir(),'abs-chapter-'));manager=new BoundaryManager(directory);manager.sourceEnvelope=async()=>source;await manager.write(manager.key(item.id),{...empty,origin:'manual'})})
 afterEach(async()=>{manager.close();await fs.rm(directory,{recursive:true,force:true})})
 const input=(c,intro=[],outro=[])=>({chapterId:c.id,chapterVersion:c.version,assetRevision:source.assetRevision,expectedChapterRevision:c.chapterRevision,intro,outro})
 it('maps M4B chapter-local seconds into the shared player manifest without altering other chapters',async()=>{
  let rows=(await Review.snapshot(manager,item,empty)).logicalChapters;assert.equal(rows.length,2);assert.equal(rows[1].parts[0].fileId,'m4b')
  await Review.put(manager,item,input(rows[1],[{start:1,end:3}],[{start:58,end:59}]))
  await Review.put(manager,item,input(rows[0],[{start:2,end:4}])) // independent chapter CAS remains valid
  await manager.automatic.setPreference(item,{id:'listener'},{enabled:true})
  const result=await manager.get(item,null,0,0,false,{id:'listener'});assert.deepEqual(result.segments.map(s=>[s.start,s.end]),[[2,4],[41,43],[98,99]])
  assert.equal(result.enabled,true);assert.equal((await manager.get(item,null,0,0,false,{id:'other'})).enabled,false)
 })
 it('rejects stale same-chapter saves, invalid bounds and whole-chapter skips; clearing persists',async()=>{
  const first=(await Review.snapshot(manager,item,empty)).logicalChapters[1]
  let saved=await Review.put(manager,item,input(first,[{start:1,end:3}]))
  await assert.rejects(Review.put(manager,item,input(first,[{start:2,end:4}])),e=>e.status===409)
  const current=saved.logicalChapters[1];await assert.rejects(Review.put(manager,item,input(current,[{start:0,end:61}])))
  await assert.rejects(Review.put(manager,item,input(current,[{start:0,end:60}])))
  saved=await Review.put(manager,item,input(current));assert.equal(saved.logicalChapters[1].recognitionState,'no-markers');assert.equal(saved.segments.length,0)
  const changed={...input(saved.logicalChapters[1]),assetRevision:'different'};await assert.rejects(Review.put(manager,item,changed),e=>e.status===409)
 })
 it('reuses approved and explicitly empty chapter edits on repeated recognition without enqueueing work',async()=>{
  let view=await Review.snapshot(manager,item,empty)
  view=await Review.put(manager,item,input(view.logicalChapters[0],[{start:1,end:3}]))
  await Review.put(manager,item,input(view.logicalChapters[1]))
  manager.enqueue=()=>{throw Error('Cache recognition must not enqueue')}
  const editor={id:'editor',canUpdate:true};assert.equal((await manager.automatic.recognize(item,editor)).state,'cached');assert.equal((await manager.automatic.recognize(item,editor)).completed,2)
  await assert.rejects(manager.automatic.recognize(item,{id:'listener',canUpdate:false}),e=>e.status===403)
 })
 it('coalesces simultaneous one-click requests and advances the existing queue from persisted unit caches',async()=>{
  Object.defineProperty(manager.automatic,'configured',{value:true});manager.automatic.providerIdentity=async()=> 'provider-v1'
  let queued=0
  manager.enqueue=(key,input)=>{queued++;manager.jobs.set(key,{input});setImmediate(async()=>{const prior=await manager.read(key);await manager.write(key,{assetRevision:'source-v1',geometryRevision:input.model.geometryRevision,providerModelId:'provider-v1',processedIds:[...(prior?.processedIds||[]),...input.selected.map(u=>u.id)]});manager.jobs.delete(key)})}
  const editor={id:'editor',canUpdate:true},runs=await Promise.all([manager.automatic.recognize(item,editor),manager.automatic.recognize(item,editor)])
  assert.equal(runs[0],runs[1]);const deadline=Date.now()+1500;while(runs[0].state==='running' && Date.now()<deadline)await new Promise(r=>setTimeout(r,20))
  assert.equal(runs[0].state,'complete');assert.equal(queued,1);assert.equal(runs[0].completed,2)
  const replay=await manager.automatic.recognize(item,editor);while(replay.state==='running' && Date.now()<deadline)await new Promise(r=>setTimeout(r,20))
  assert.equal(replay.state,'complete');assert.equal(queued,1)
 })
 it('invalidates edited chapter markers in playback when chapter geometry changes without a media-file change',async()=>{
  const first=(await Review.snapshot(manager,item,empty)).logicalChapters[1]
  await Review.put(manager,item,input(first,[{start:1,end:3}]))
  await manager.automatic.setPreference(item,{id:'listener'},{enabled:true})
  const changed={...item,media:{chapters:[{id:1,title:'One',start:0,end:45},{id:2,title:'Two',start:45,end:100}]}}
  assert.equal((await manager.get(changed,null,0,0,false,{id:'listener'})).segments.length,0)
  assert.equal((await Review.snapshot(manager,changed,await manager.read(manager.key(item.id)))).segments.length,0)
  await assert.rejects(Review.put(manager,changed,input(first,[{start:1,end:3}])),e=>e.status===409)
 })
 it('keeps stable chapter identity while invalidating edits when geometry changes',()=>{
  const first=Review.chapters(item).units[1],changed=Review.chapters({...item,media:{chapters:[{id:1,title:'One',start:0,end:45},{id:2,title:'Renamed',start:45,end:100}]}}).units[1]
  assert.equal(first.chapterId,changed.chapterId);assert.notEqual(first.version,changed.version)
 })
 it('clamps IEEE-754 and 2-decimal rounded outro end values at high chapter offsets without rejecting',async()=>{
  const highStart=1169079.219300999,highEnd=1169766.866307999
  const highDur=highEnd-highStart // 687.6470069999341 -> .toFixed(6) rounds up to 687.647007 > highDur
  assert.ok(Number(highDur.toFixed(6))>highDur,'fixture must reproduce IEEE-754 toFixed(6) overflow')
  const highTracks=[{ino:'p0',index:1,startOffset:0,duration:highStart,metadata:{filename:'pre.m4a'}},{ino:'329282',index:2,startOffset:highStart,duration:687.647007,metadata:{filename:'1584.m4a'}}]
  const highItem={id:'high-offset-book',mediaType:'book',media:{chapters:[{id:0,title:'Pre',start:0,end:highStart},{id:1583,title:'1584',start:highStart,end:highEnd}]},getTrackList:()=>highTracks}
  const highSource={assetRevision:'high-v1',duration:highEnd}
  const highEmpty={version:1,enabled:true,state:'ready',...highSource,manifestRevision:'',segments:[]}
  manager.sourceEnvelope=async()=>highSource
  await manager.write(manager.key(highItem.id),{...highEmpty,origin:'manual'})
  const ch=(await Review.snapshot(manager,highItem,highEmpty)).logicalChapters[1]
  // Case 1: .toFixed(6) rounded up by 6.59e-11s
  let saved=await Review.put(manager,highItem,{chapterId:ch.id,chapterVersion:ch.version,assetRevision:highSource.assetRevision,expectedChapterRevision:ch.chapterRevision,edgeReviews:{intro:'preserve',outro:'present'},intro:[],outro:[{start:682.4,end:Number(highDur.toFixed(6))}]})
  assert.equal(saved.segments.length,1)
  assert.ok(saved.segments[0].end<=highEnd,'clamped end must not exceed unit.end')
  assert.equal(saved.segments[0].end,highEnd)
  // Case 2: unpinned 2-decimal rounded formatEditTime(dur) (687.65 > 687.647007 by 0.003s)
  const ch2=saved.logicalChapters[1]
  saved=await Review.put(manager,highItem,{chapterId:ch2.id,chapterVersion:ch2.version,assetRevision:highSource.assetRevision,expectedChapterRevision:ch2.chapterRevision,edgeReviews:{intro:'preserve',outro:'present'},intro:[],outro:[{start:682.4,end:687.65}]})
  assert.equal(saved.segments.length,1)
  assert.equal(saved.segments[0].end,highEnd)
  // Case 3: genuinely out-of-bounds (+0.5s) still rejected
  const ch3=saved.logicalChapters[1]
  await assert.rejects(Review.put(manager,highItem,{chapterId:ch3.id,chapterVersion:ch3.version,assetRevision:highSource.assetRevision,expectedChapterRevision:ch3.chapterRevision,edgeReviews:{intro:'preserve',outro:'present'},intro:[],outro:[{start:682.4,end:highDur+0.5}]}),/Boundary outside chapter/)
 })
})
