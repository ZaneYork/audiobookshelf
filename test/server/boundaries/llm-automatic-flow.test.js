const assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),Path=require('node:path')
const {BoundaryManager}=require('../../../server/boundaries/BoundaryManager'),{logicalUnits}=require('../../../server/boundaries/LogicalUnits')
describe('LLM semantics to executable automatic manifest without manual approval',()=>{
 it('needs one book opt-in, automatically enables reliable results, and keeps uncertain results normal',async()=>{
  const dir=await fs.mkdtemp(Path.join(os.tmpdir(),'abs-llm-flow-'))
  const manager=new BoundaryManager(dir,{autoAsr:{tiered:{python:'fixture',worker:'fixture',modelsRoot:'fixture',semanticJudgeIdentity:'fixture-judge',semanticJudge:async data=>({version:1,inputId:data.inputId,classification:'outro',transcriptionQuality:'adequate',firstWord:1,lastWord:2,reason:'Constructed meta-narration fixture, no real LLM accuracy claim.'})}}})
  try{
   const tracks=[0,1,2].map(i=>({ino:String(i),index:i+1,startOffset:i*60,duration:60,metadata:{path:'fixture-'+i}})),item={id:'book',mediaType:'book',media:{chapters:[]},getTrackList:()=>tracks},user={id:'ordinary',isAdminOrUp:false},model=logicalUnits(item),source={assetRevision:'asset',duration:180}
   manager.sourceEnvelope=async()=>source;manager.sourceIdentity.inspect=async()=>({signature:'fixture'});manager.enqueue=()=>{}
   const automatic=manager.automatic,tiered=automatic.tiered
   tiered.provider={configured:true,identity:async stage=>stage,close(){}}
   tiered.transcript=async(item,unit,range,asset,stage,purpose)=>{const offset=range[0]-unit.start;return {id:[unit.id,stage,purpose].join('-'),unitId:unit.id,kind:'outro',start:range[0],end:range[1],duration:range[1]-range[0],realInference:true,alignmentValid:true,text:'剧情。各位房客租金结算，下期交房。',words:[{text:'剧情',start:Math.max(0,35-offset),end:Math.max(1,36-offset)},{text:'各位房客租金结算',start:50-offset,end:51-offset},{text:'下期交房',start:51-offset,end:52-offset}]}}
   const features=Array.from({length:98},(_,i)=>[Math.cos(i*.3),Math.sin(i*.3),.5]),pattern={id:'acoustic-fixture',kind:'outro',features,length:9.8,supportUnitIds:model.units.map(u=>u.id),holdoutUnitIds:[]}
   automatic.window=async(item,unit,kind)=>({unit,kind,range:[unit.start,unit.end],features:[...Array.from({length:502},()=>[0,0,1]),...features]})
   manager.compute=async(type,input)=>type==='automatic-discover'?{pattern:{...pattern},negative:false}:type==='automatic-match'?{start:input.window.unit.start+50.2,end:input.window.unit.end}:null
   await automatic.setPreference(item,user,{enabled:true})
   let before=await manager.get(item,null,0,0,false,user);assert.equal(before.enabled,false);assert.equal(before.state,'pending')
   await automatic.process({input:{item,model,assetRevision:'asset',duration:180,episodeId:null,selected:model.units,currentTime:0}})
   const record=await manager.read(automatic.key(item));assert.equal(record.state,'reliable-patterns');assert.equal(record.patterns[0].tieredDecision.ok,true);assert.ok(record.transcripts.some(t=>t.annotation?.classification==='outro'))
   const ready=await manager.get(item,null,0,0,false,user);assert.equal(ready.enabled,true);assert.equal(ready.state,'ready');assert.equal(ready.segments.length,3);assert.ok(ready.segments.every(s=>s.reviewStatus==='approved'&&s.evidence.approval==='automatic-book-policy'))
   const review=await manager.read(manager.key(item.id,null));assert.equal(review.enabled,false);assert.ok(review.segments.every(s=>s.reviewStatus==='pending'));assert.equal(ready.origin,'automatic','Pending review drafts do not block automatically approved playback')
   await automatic.setPreference(item,user,{enabled:false});assert.equal((await manager.get(item,null,0,0,false,user)).enabled,false)
   await automatic.setPreference(item,user,{enabled:true});record.patterns[0].contextVeto=true;await manager.write(automatic.key(item),record);assert.equal((await manager.get(item,null,0,0,false,user)).enabled,false)
  }finally{manager.close();await fs.rm(dir,{recursive:true,force:true})}
 })
})
