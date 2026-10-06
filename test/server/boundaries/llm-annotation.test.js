const assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),Path=require('node:path'),http=require('node:http')
const {BoundaryManager}=require('../../../server/boundaries/BoundaryManager'),{annotate}=require('../../../server/boundaries/LlmOutroAnnotation'),Policy=require('../../../server/boundaries/TieredOutroPolicy'),{endpoint}=require('../../../server/boundaries/LlmSettings')
const input=()=>({id:'clip',bookId:'book',modelId:'alignment-fixture-only',duration:60,realInference:true,alignmentValid:true,text:'different rendered text',words:[{text:'正文结束',start:35,end:36},{text:'各位房客故事先讲到这儿',start:50,end:52},{text:'租金先结算一下咱们下期见',start:52,end:55}]})
const settings=(revision='',extra={})=>({enabled:false,baseUrl:'https://example.com/v1',model:'test-model',maxRequestsPerBook:24,expectedRevision:revision,...extra})
const judge=async data=>({version:1,inputId:data.inputId,classification:'outro',transcriptionQuality:'adequate',firstWord:1,lastWord:2,reason:'Host addresses listeners; mock quality fixture only.'})
describe('LLM annotation/configuration, dummy credentials only',()=>{
 let manager,dir
 beforeEach(async()=>{dir=await fs.mkdtemp(Path.join(os.tmpdir(),'abs-llm-test-'));manager=new BoundaryManager(dir)})
 afterEach(async()=>{manager.close();await fs.rm(dir,{recursive:true,force:true})})
 it('starts disabled, protects saved key, retains and explicitly deletes it',async()=>{
  assert.equal((await manager.llm.get()).enabled,false)
  let pub=await manager.llm.save(settings('',{apiKey:'dummy-secret'}));assert.equal(pub.hasApiKey,true);assert.equal(JSON.stringify(pub).includes('dummy-secret'),false);assert.equal((await fs.stat(manager.file('llm-config'))).mode&0o777,0o600)
  pub=await manager.llm.save(settings(pub.revision));assert.equal(pub.hasApiKey,true)
  pub=await manager.llm.save(settings(pub.revision,{clearApiKey:true}));assert.equal(pub.hasApiKey,false)
 })
 it('rejects stale configuration, unknown fields and unsafe URL protocols',async()=>{
  await assert.rejects(()=>manager.llm.save(settings('stale')),/changed/)
  await assert.rejects(()=>manager.llm.save(settings('',{hasApiKey:true})),/Invalid/)
  assert.throws(()=>endpoint('file:///tmp/input'));assert.throws(()=>endpoint('http://example.com/v1'));assert.throws(()=>endpoint('https://u:p@example.com/v1'));assert.throws(()=>endpoint('https://example.com/v1?key=secret'))
  assert.equal(endpoint('http://127.0.0.1:1234/v1').pathname,'/v1/chat/completions')
 })
 it('uses non-thinking JSON only on the official DeepSeek endpoint, preserving generic compatibility',()=>{
  const {boundedPayload}=require('../../../server/boundaries/LlmSettings'),body={model:'deepseek-flash',max_tokens:1200,response_format:{type:'json_object'},messages:[]}
  assert.deepEqual(boundedPayload(new URL('https://api.deepseek.com/v1'),body),{...body,thinking:{type:'disabled'}})
  assert.strictEqual(boundedPayload(new URL('https://api.openai.com/v1'),body),body)
  assert.strictEqual(boundedPayload(new URL('https://api.deepseek.com.example.test/v1'),body),body)
 })
 it('ignores a legacy request limit while retaining durable accounting and settings compatibility',async()=>{
  const {hash}=require('../../../server/boundaries/contract');await manager.write('llm-budget-'+hash('book'),{attempts:1000})
  const saved=await manager.llm.save(settings('',{enabled:true,maxRequestsPerBook:6}));assert.equal('maxRequestsPerBook' in saved,false)
  let requests=0;manager.llm.request=async()=>{requests++;return {ok:true}}
  await (await manager.llm.context()).judge({bookId:'book',instruction:'Dummy only'})
  assert.equal(requests,1);assert.equal((await manager.read('llm-budget-'+hash('book'))).attempts,1001)
 })
 it('defaults legacy configurations to256k context/32k output, saves overrides and rejects impossible token limits',async()=>{
  const defaults=await manager.llm.get();assert.equal(defaults.maxContextTokens,262144);assert.equal(defaults.maxOutputTokens,32768)
  const saved=await manager.llm.save(settings('',{maxContextTokens:8192,maxOutputTokens:1024}));assert.equal(saved.maxContextTokens,8192);assert.equal(saved.maxOutputTokens,1024)
  await assert.rejects(()=>manager.llm.save(settings(saved.revision,{maxContextTokens:4096,maxOutputTokens:4096})),/token limits/)
  await assert.rejects(()=>manager.llm.request({baseUrl:'https://example.com',maxContextTokens:4096},{messages:[{content:'large'.repeat(1000)}],max_tokens:1024}),/context limit/)
 })
 it('removes nonspoken ASR control metadata while preserving the aligned word indices',()=>{
  const {buildInput}=require('../../../server/boundaries/LlmOutroAnnotation'),t={...input(),text:'<|en|><|HAPPY|><|Speech|><|woitn|>Welcome. Thank you for listening.'},data=buildInput(t)
  assert.equal(data.text,'Welcome. Thank you for listening.');assert.deepEqual(data.units,t.words.map((w,index)=>({index,...w})))
  assert.ok(data.instruction.includes('An opening welcome, introduction or initial narrator credit is not an outro'))
 })
 it('lets LLM use bounded word indices without mandatory phrases, with identity-aware caching',async()=>{
  let calls=0;const counted=async data=>{calls++;return judge(data)}
  const t=await annotate(manager,input(),counted,'mock-judge-v1');assert.equal(Policy.cue(t).ok,true);assert.equal(Policy.cue(t).sourceStart,50)
  await annotate(manager,input(),counted,'mock-judge-v1');assert.equal(calls,1)
  await annotate(manager,input(),counted,'mock-judge-v2');assert.equal(calls,2)
 })
 it('reports sparse aligned coverage without treating unrecognized audio as silence or forcing an upgrade',async()=>{
  const t={...input(),words:[{text:'故事前半句',start:1,end:19},{text:'后续',start:25,end:26}],alignmentValid:true}
  let captured
  const result=await annotate(manager,t,async data=>{captured=data;return {version:1,inputId:data.inputId,classification:'body',transcriptionQuality:'adequate',reason:'Constructed adequate decision.'}},'coverage-fixture')
  assert.deepEqual(captured.alignmentEvidence,{alignmentValid:true,recognizedUnits:2,untranscribedLeadSeconds:1,untranscribedTailSeconds:34,largestInternalGapSeconds:6})
  assert.ok(captured.instruction.includes('coverage alone cannot prove missing speech'))
  assert.equal(result.semanticAnnotation.transcriptionQuality,'adequate')
  assert.equal(captured.units[1].index,1)
 })
 it('rejects invented times/indices and honors body annotations',async()=>{
  await assert.rejects(()=>annotate(manager,input(),async data=>({...await judge(data),firstWord:900,lastWord:901}),'bad-judge'),/indices/)
  const t=await annotate(manager,input(),async data=>({version:1,inputId:data.inputId,classification:'body',transcriptionQuality:'adequate',reason:'Story dialogue, keep.'}),'body-judge');assert.equal(Policy.cue(t).ok,false)
 })
 it('keeps acoustic and overlap proof after positive LLM semantics',async()=>{
  const t=await annotate(manager,input(),judge,'judge'),rows=['a','b','c'].map(unitId=>({unitId,transcript:t,acousticStart:50.3,overlap:{ok:true}}))
  assert.equal(Policy.decide(rows,null).ok,false)
  const pattern={kind:'outro',acousticVerified:true,negative:false,supportUnitIds:['a','b','c']};assert.equal(Policy.decide(rows,pattern).ok,true)
  rows[0].overlap.ok=false;assert.equal(Policy.decide(rows,pattern).ok,false)
 })
 it('does not execute a positive outro when the LLM says transcription quality is poor',async()=>{
  const t=await annotate(manager,input(),async data=>({...await judge(data),transcriptionQuality:'low'}),'poor-quality-judge');assert.equal(Policy.cue(t).reason,'LLM-transcription-quality-insufficient')
 })
 it('gives an enabled reviewed manual override priority over automatic book mode',async()=>{
  const item={id:'book',getTrackList:()=>[]};manager.sourceEnvelope=async()=>({assetRevision:'asset',duration:60})
  await manager.write(manager.key('book',null),{version:1,origin:'manual',enabled:true,assetRevision:'asset',duration:60,segments:[{id:'human',start:50,end:60,kind:'outro',reviewStatus:'approved'}]})
  manager.automatic.manifest=async()=>{throw Error('Manual override must win')}
  const result=await manager.get(item,null,0,0,false,{id:'reader'});assert.equal(result.origin,'manual');assert.equal(result.segments[0].id,'human')
 })

 it('bounds editable drafts and protects manual edits while merging pending annotations',async()=>{
  const {candidateInterval}=require('../../../server/boundaries/LlmOutroAnnotation')
  const t={...await annotate(manager,input(),judge,'judge'),start:100,end:160}
  assert.deepEqual(candidateInterval(t),{start:150,end:160});t.words[1].start=-1;assert.equal(candidateInterval(t),null)
  const key='review';await manager.write(key,{origin:'manual',assetRevision:'asset',enabled:true,segments:[{id:'human',start:50,end:60,reviewStatus:'rejected'}]})
  await manager.commitDetector({key,generation:0,allowManualMerge:true},{assetRevision:'asset',segments:[{id:'draft',start:51,end:60,reviewStatus:'pending'},{id:'next',start:150,end:160,reviewStatus:'pending'}]})
  let saved=await manager.read(key);assert.deepEqual(saved.segments.map(s=>s.id),['human','next']);assert.equal(saved.segments[0].reviewStatus,'rejected');assert.equal(saved.segments[1].reviewStatus,'pending')
  manager.generations.set(key,1);await manager.commitDetector({key,generation:0,allowManualMerge:true},{assetRevision:'asset',segments:[{id:'stale',start:250,end:260,reviewStatus:'pending'}]});assert.equal((await manager.read(key)).segments.length,2)
 })

 it('uses server FFMPEG_PATH for the tiered PCM conversion when no option overrides it',async function(){
  this.timeout(10000)
  const {FunAsrProcess}=require('../../../server/boundaries/FunAsrProcess'),previous=process.env.FFMPEG_PATH
  const binary=Path.join(dir,'ffmpeg-fixture')
  // A test executable verifies invocation, without needing an external binary.
  await fs.writeFile(binary,'#!/bin/sh\nfor arg do output="$arg"; done\nprintf pcm-fixture > "$output"\n',{mode:0o700})
  process.env.FFMPEG_PATH=binary
  try {const provider=new FunAsrProcess({},manager);provider.request=async(stage,value)=>{assert.equal((await fs.readFile(value.path)).toString(),'pcm-fixture');return {realInference:true,modelId:stage+'-fixture',duration:.1}};await provider.transcribe('sensevoice-small',Buffer.alloc(1600),.1,dir);assert.equal(provider.inferenceCalls,1)}
  finally {if(previous===undefined)delete process.env.FFMPEG_PATH;else process.env.FFMPEG_PATH=previous}
 })
 it('calls dummy localhost JSON once, sends text only, and counts before network',async()=>{
  let calls=0,captured
  const server=http.createServer((req,res)=>{let body='';req.on('data',b=>body+=b);req.on('end',()=>{calls++;captured=JSON.parse(body);assert.equal(req.url,'/v1/chat/completions');assert.equal(req.headers.authorization,'Bearer dummy-llm-key');const data=JSON.parse(captured.messages[1].content);res.setHeader('Content-Type','application/json');judge(data).then(answer=>res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(answer)}}]})))})})
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  try{
   await manager.llm.save(settings('',{enabled:true,baseUrl:`http://127.0.0.1:${server.address().port}/v1`,model:'dummy',apiKey:'dummy-llm-key',maxRequestsPerBook:6}))
   const c=await manager.llm.context();await annotate(manager,input(),c.judge,c.identity);await annotate(manager,input(),c.judge,c.identity)
   assert.equal(calls,1);assert.equal(captured.messages[1].content.includes('audio'),false);assert.equal(captured.messages[1].content.includes('dummy-llm-key'),false)
   const ledger=await manager.read('llm-budget-'+require('../../../server/boundaries/contract').hash('book'));assert.equal(ledger.attempts,1)
  }finally{await new Promise(resolve=>server.close(resolve))}
 })
 it('records numeric usage for a truncated response and rejects it even when the partial answer parses',async()=>{
  const server=http.createServer((req,res)=>{req.resume();req.on('end',()=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({usage:{prompt_tokens:42,completion_tokens:1200,total_tokens:1242,completion_tokens_details:{reasoning_tokens:1100},ignored:'dummy-secret'},choices:[{finish_reason:'length',message:{content:'{"ok":true}'}}]}))})})
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  try {
   let metrics;manager.llm.usageObserver=value=>{metrics=value};manager.llm.settings=async()=>({revision:'fixture'})
   await assert.rejects(()=>manager.llm.request({baseUrl:`http://127.0.0.1:${server.address().port}`,revision:'fixture'}, {messages:[{role:'user',content:'dummy only'}],max_tokens:1200}),/output truncated/)
   assert.deepEqual(metrics.usage,{prompt_tokens:42,completion_tokens:1200,total_tokens:1242,reasoning_tokens:1100});assert.equal(metrics.finishReason,'length');assert.equal(JSON.stringify(metrics).includes('dummy-secret'),false)
  } finally { await new Promise(resolve=>server.close(resolve)) }
 })
})
