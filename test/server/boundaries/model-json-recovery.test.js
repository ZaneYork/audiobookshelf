const assert=require('node:assert/strict'),{parse}=require('../../../server/intelligence/ModelJSON')
describe('Lossless model JSON syntax recovery',()=>{
 it('recovers only surplus closing delimiters after a complete root, preserving quoted braces and every index',()=>{const raw={actions:[{firstWord:0,lastWord:17,reason:'quoted } ] and escaped " quote'}]};assert.deepEqual(parse(JSON.stringify(raw)+']}'),raw)})
 it('never recovers truncated content, extra objects, prose, mismatched internal delimiters or semantic data',()=>{for(const input of ['{"a":1','{"a":1}{"a":2}','{"a":1} approved','{"a":[1}}','{a:1}','{"a":1,}'])assert.throws(()=>parse(input))})
})
