const assert = require('node:assert/strict')
const fs = require('node:fs/promises'), os = require('node:os'), Path = require('node:path')
const { BoundaryManager } = require('../../../server/boundaries/BoundaryManager')
describe('Shared intelligent service connection', () => {
  let directory, manager
  beforeEach(async () => { directory = await fs.mkdtemp(Path.join(os.tmpdir(), 'abs-intelligence-')); manager = new BoundaryManager(directory) })
  afterEach(async () => { manager.close(); await fs.rm(directory, { recursive: true, force: true }) })
  it('reuses the same saved connection for arbitrary tasks and boundary annotation without credential migration', async () => {
    const saved = await manager.llm.save({ enabled: true, baseUrl: 'https://example.com/v1', model: 'fixture-model', apiKey: 'fixture-key', expectedRevision: '' })
    assert.equal(manager.intelligence, manager.llm)
    const requests = []
    manager.intelligence.request = async (config, payload) => { assert.equal(config.apiKey, 'fixture-key'); requests.push(payload); return { ok: true } }
    const connection = await manager.intelligence.context()
    const identity = connection.identity
    await connection.completeJSON({ taskId: 'future-summary', messages: [{ role: 'user', content: 'Return JSON summary of synthetic data.' }], maxOutputTokens: 512 })
    await connection.judge({ bookId: 'fixture-book', inputId: 'fixture', instruction: 'Boundary fixture only.' })
    assert.equal(requests[0].max_tokens, 512)
    assert.equal(requests[1].max_tokens, 32768)
    assert.ok(requests.every(p => p.model === 'fixture-model'))
    assert.equal((await manager.intelligence.get()).revision, saved.revision)
    assert.equal((await manager.llm.context()).identity, identity)
    assert.equal('apiKey' in await manager.intelligence.get(), false)
    assert.equal((await manager.read('llm-config')).revision, saved.revision)
  })
  it('validates task-specific output limits and disabled state before dispatch', async () => {
    let calls = 0
    manager.intelligence.request = async () => { calls++; return {} }
    await assert.rejects(() => manager.intelligence.completeJSON({ taskId: 'fixture', messages: [{ role: 'user', content: 'fixture' }] }), /disabled/)
    await manager.intelligence.save({ enabled: true, baseUrl: 'https://example.com/v1', model: 'fixture', expectedRevision: '' })
    for (const input of [ { taskId: '', messages: [] }, { taskId: 'fixture', messages: [{ role: 'tool', content: 'fixture' }] }, { taskId: 'fixture', messages: [{ role: 'user', content: 'fixture' }], maxOutputTokens: 32769 } ]) await assert.rejects(() => manager.intelligence.completeJSON(input))
    assert.equal(calls, 0)
  })
  it('classifies malformed content without exposing it in serialized errors', async () => {
    const http=require('node:http'),server=http.createServer((_req,res)=>res.end(JSON.stringify({choices:[{message:{content:'{"invalid": ...}'}}]})))
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
    try {
      await manager.intelligence.save({enabled:true,baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',model:'fixture',expectedRevision:''})
      await assert.rejects(manager.intelligence.completeJSON({taskId:'fixture',messages:[{role:'user',content:'Synthetic content only.'}],maxOutputTokens:64}),error=>{
        assert.equal(error.code,'invalid-json-response');assert.equal(error.responseContent,'{"invalid": ...}');assert.ok(!JSON.stringify(error).includes('invalid":'));return true
      })
    } finally { await new Promise(resolve=>server.close(resolve)) }
  })
})
