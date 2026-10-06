const assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),Path=require('node:path'),http=require('node:http')
const {BoundaryManager,getBoundaryManager,closeBoundaryManager}=require('../../../server/boundaries/BoundaryManager'),ApiRouter=require('../../../server/routers/ApiRouter'),express=require('express')
const input=(revision='',extra={})=>({enabled:true,protocol:'openai-chat-completions',baseUrl:'https://example.com/v1',model:'dummy-model',apiKey:'dummy-central-key',maxRequestsPerBook:24,expectedRevision:revision,...extra})
describe('Formal server-global model configuration',()=>{
 let dir,manager
 beforeEach(async()=>{dir=await fs.mkdtemp(Path.join(os.tmpdir(),'abs-global-models-'));manager=new BoundaryManager(dir)})
 afterEach(async()=>{manager.close();closeBoundaryManager();await fs.rm(dir,{recursive:true,force:true})})
 it('persists once, reloads on restart, and supplies the same server config to two book tasks',async()=>{
  const saved=await manager.llm.save(input());assert.equal(saved.protocol,'openai-chat-completions');assert.equal(saved.connectionTest.state,'not-tested');assert.equal('apiKey' in saved,false)
  manager.close();manager=new BoundaryManager(dir);const reopened=await manager.llm.get();assert.equal(reopened.revision,saved.revision);assert.equal(reopened.hasApiKey,true)
  const calls=[];manager.llm.request=async(config,payload)=>{assert.equal(config.apiKey,'dummy-central-key');calls.push(payload);return {classification:'body'}}
  const identities=new Set()
  for(const bookId of ['book-a','book-b']){const context=await manager.llm.context();assert.ok(context.identity.startsWith('configured-llm-'+saved.revision+'-'));identities.add(context.identity);await context.judge({bookId,inputId:bookId,instruction:'fixture-only'})}
  assert.equal(identities.size,1);assert.equal(calls.length,2);assert.ok(calls.every(p=>p.model==='dummy-model'&&p.max_tokens===32768))
  await assert.rejects(()=>manager.llm.save(input(saved.revision,{protocol:'unsupported'})),/protocol/)
 })
 it('reuses the existing formal configuration path without copying legacy credentials',async()=>{
  await manager.write('llm-config',{enabled:false,baseUrl:'https://example.com/v1',model:'legacy-model',apiKey:'dummy-legacy-key',revision:'legacy-revision',maxRequestsPerBook:24})
  const current=await manager.llm.get();assert.equal(current.protocol,'openai-chat-completions');assert.equal(current.hasApiKey,true);assert.equal(current.revision,'legacy-revision')
  const saved=await manager.llm.save({...input(current.revision),apiKey:undefined});assert.equal(saved.hasApiKey,true);assert.equal((await manager.llm.settings()).apiKey,'dummy-legacy-key')
 })
 it('tests only saved configuration, persists a sanitized status, and does not enable analysis implicitly',async()=>{
  let calls=0,rejectProvider=false
  const server=http.createServer((req,res)=>{let body='';req.on('data',b=>body+=b);req.on('end',()=>{calls++;assert.equal(req.headers.authorization,'Bearer dummy-central-key');if(rejectProvider){res.statusCode=401;res.end('dummy private provider diagnostic');return}const payload=JSON.parse(body);assert.equal(payload.max_tokens,64);assert.equal(payload.messages.some(m=>m.content.includes('transcription data is supplied')),true);res.end(JSON.stringify({choices:[{message:{content:'{"ok":true}'}}]}))})})
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  try{
   const saved=await manager.llm.save(input('',{enabled:false,baseUrl:`http://127.0.0.1:${server.address().port}/v1`}));assert.equal(calls,0)
   await assert.rejects(()=>manager.llm.testConnection({expectedRevision:'stale'}),e=>e.status===409);assert.equal(calls,0)
   const result=await manager.llm.testConnection({expectedRevision:saved.revision});assert.equal(result.state,'connected');assert.equal(calls,1);assert.equal(JSON.stringify(result).includes('dummy-central-key'),false);assert.equal((await manager.llm.get()).enabled,false)
   manager.close();manager=new BoundaryManager(dir);assert.equal((await manager.llm.get()).connectionTest.state,'connected')
   rejectProvider=true;const denied=await manager.llm.testConnection({expectedRevision:saved.revision});assert.equal(denied.errorCode,'authentication-rejected');assert.equal(denied.httpStatus,401);assert.equal(JSON.stringify(denied).includes('private provider diagnostic'),false)
   manager.llm.request=async()=>{throw Error('secret provider body must never be returned')};const failed=await manager.llm.testConnection({expectedRevision:saved.revision});assert.equal(failed.state,'failed');assert.equal(JSON.stringify(failed).includes('secret provider'),false)
  }finally{await new Promise(resolve=>server.close(resolve))}
 })
 it('uses central authenticated admin routes without a library item and denies ordinary or restricted admins',async()=>{
  const original=global.MetadataPath;global.MetadataPath=dir;closeBoundaryManager()
  const api=new ApiRouter({auth:new(require('../../../server/Auth'))(),apiCacheManager:{middleware:(req,res,next)=>next()}}),app=express();app.use(express.json());app.use((req,res,next)=>{req.user=req.headers['x-fixture-role']==='admin'?{isAdminOrUp:true,canUpdate:true}:req.headers['x-fixture-role']==='restricted'?{isAdminOrUp:true,canUpdate:false}:{isAdminOrUp:false,canUpdate:true};next()});app.use('/api',api.router)
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s))}),base='http://127.0.0.1:'+server.address().port
  try{
   for(const role of ['ordinary','restricted'])for(const [method,path] of [['GET',''],['PUT',''],['POST','/test']]){const response=await fetch(base+'/api/settings/boundary-models'+path,{method,headers:{'x-fixture-role':role}});assert.equal(response.status,403)}
   const get=await fetch(base+'/api/settings/boundary-models',{headers:{'x-fixture-role':'admin'}});assert.equal(get.status,200);const publicConfig=await get.json();assert.equal(publicConfig.enabled,false);assert.equal('apiKey' in publicConfig,false)
   const save=await fetch(base+'/api/settings/boundary-models',{method:'PUT',headers:{'x-fixture-role':'admin','Content-Type':'application/json'},body:JSON.stringify(input(publicConfig.revision))});assert.equal(save.status,200);assert.equal((await save.json()).hasApiKey,true)
   getBoundaryManager().llm.request=async()=>({ok:true});const tested=await fetch(base+'/api/settings/boundary-models/test',{method:'POST',headers:{'x-fixture-role':'admin','Content-Type':'application/json'},body:JSON.stringify({expectedRevision:(await getBoundaryManager().llm.get()).revision})});assert.equal((await tested.json()).state,'connected')
   const old=await fetch(base+'/api/items/unused/boundary-llm-config',{headers:{'x-fixture-role':'admin'}});assert.equal(old.status,404)
  }finally{await new Promise(resolve=>server.close(resolve));closeBoundaryManager();global.MetadataPath=original}
 })
})
