const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const Path = require('node:path')
const { FunAsrProcess } = require('../../../server/boundaries/FunAsrProcess')

describe('Shared local ASR worker queue', function () {
  let directory, worker
  beforeEach(async () => {
    directory = await fs.mkdtemp(Path.join(os.tmpdir(), 'abs-asr-queue-'))
    const file = Path.join(directory, 'worker.cjs')
    await fs.writeFile(file, `const lines=require('node:readline').createInterface({input:process.stdin});
let busy=false;
lines.on('line',line=>{const input=JSON.parse(line);if(busy)process.exit(9);busy=true;
setTimeout(()=>{busy=false;process.stdout.write(JSON.stringify({requestId:input.requestId,
value:input.value,stage:input.stage,...(input.fail?{error:'Synthetic inference failure'}:{})})+'\\n')},25)});`)
    worker = new FunAsrProcess({python:process.execPath,worker:file,modelsRoot:directory}, {closed:false})
  })
  afterEach(async () => { worker.close(); await fs.rm(directory, {recursive:true,force:true}) })
  it('serializes simultaneous requests from multiple books and identity reads', async () => {
    const results = await Promise.all(Array.from({length:8}, (_, value) => worker.request(value%2?'paraformer-zh':'sensevoice-small', {value})))
    assert.deepEqual(results.map(r=>r.value), [0,1,2,3,4,5,6,7])
    assert.deepEqual(results.map(r=>r.requestId), [1,2,3,4,5,6,7,8])
  })
  it('continues the queue after an inference error without repeating its request', async () => {
    const results = await Promise.allSettled([worker.request('sensevoice-small',{fail:true}),worker.request('paraformer-zh',{value:2})])
    assert.equal(results[0].status,'rejected'); assert.match(results[0].reason.message,/Synthetic/)
    assert.equal(results[1].status,'fulfilled'); assert.equal(results[1].value.requestId,2)
  })
  it('rejects pending and queued work on close and never restarts the worker', async () => {
    const first=worker.request('sensevoice-small',{}), second=worker.request('paraformer-zh',{})
    await new Promise(resolve=>setImmediate(resolve)); worker.close()
    const results=await Promise.allSettled([first,second])
    assert.ok(results.every(r=>r.status==='rejected')); assert.equal(worker.child,null)
    await assert.rejects(worker.request('sensevoice-small',{}),/unavailable/)
    assert.equal(worker.child,null)
  })
})
