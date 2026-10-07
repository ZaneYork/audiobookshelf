const assert=require('node:assert/strict'),Known=require('../../../server/boundaries/KnownEdgeTemplate'),Edge=require('../../../server/boundaries/SemanticEdgeAnnotation')
function vectors(seed){let n=seed;return Array.from({length:600},()=>{const v=Array.from({length:40},()=>{n=(Math.imul(n,1664525)+1013904223)>>>0;return n/4294967296-.5}),norm=Math.hypot(...v);return v.map(x=>x/norm)})}
function fixture(kind='intro'){
 const transcript={id:'reference',modelId:'fixture',realInference:true,alignmentValid:true,duration:60,start:0,end:60,text:'完整标记开场。正文。完整标记收尾。',words:[{text:'完整标记开场',start:0,end:8},{text:'正文内容必须保留',start:10,end:40},{text:'完整标记收尾再见',start:44,end:58}]},input=Edge.buildInput(transcript,kind),annotation=Edge.validate(input,{version:1,inputId:input.inputId,classification:kind,firstWord:kind==='intro'?0:2,lastWord:kind==='intro'?0:2,quality:{context:'adequate',transition:'adequate',segment:'adequate'},issues:[],reason:'Constructed template fixture.'})
 const features=vectors(1),targetFeatures=vectors(2),first=kind==='intro'?0:440,last=kind==='intro'?80:580;targetFeatures.splice(first,last-first,...features.slice(first,last))
 const reference={albumId:'book',assetRevision:'asset',unitId:'ref',kind,transcript,annotation,window:{range:[0,60],features}},target={albumId:'book',assetRevision:'asset',unitId:'target',kind,transcript:{...structuredClone(transcript),id:'target'},window:{range:[0,60],features:targetFeatures}},opposite={unitId:'target',kind:kind==='intro'?'outro':'intro',window:{range:[0,60],features:vectors(3)}}
 return {reference,target,opposite,first,last}
}
describe('Already labelled same-album complete edge heuristic',()=>{
 it('selects the best complete block instead of the first passing truncated prefix',()=>{
  const f=fixture(),text='欢迎收听精彩有声小说由大斌为您播讲欢迎点击订阅收听精彩内容'
  const words=[...text].map((text,i)=>({text,start:1+i*.1,end:1+(i+1)*.1}));words.push({text:'故事正文必须完整保留',start:10,end:40})
  f.reference.transcript.words=words;f.target.transcript.words=structuredClone(words)
  const input=Edge.buildInput(f.reference.transcript,'intro');f.reference.annotation=Edge.validate(input,{version:1,inputId:input.inputId,classification:'intro',firstWord:0,lastWord:text.length-1,quality:{context:'adequate',transition:'adequate',segment:'adequate'},issues:[],reason:'The entire opening ends with 内容.'})
  f.target.window.features=structuredClone(f.reference.window.features)
  const result=Known.match(f.reference,f.target,f.opposite)
  assert.ok(result);assert.equal(result.lastWord,text.length-1);assert.equal(result.textSimilarity,1);assert.equal(result.end,words[text.length-1].end)
 })
 it('marks a full matching intro/outro without another LLM call',()=>{for(const kind of ['intro','outro']){const f=fixture(kind),r=Known.match(f.reference,f.target,f.opposite);assert.ok(r);assert.equal(r.classification,kind);assert.equal(r.fullBlockPreserved,true);assert.equal(r.newLLMRequests,0);assert.equal(r.executable,false);assert.equal(r.acoustic.mean,1)}})
 it('rejects different albums, replaced source revisions, self-reuse and silent templates',()=>{for(const [key,value] of [['albumId','other'],['assetRevision','changed'],['unitId','ref']]){const f=fixture();f.target[key]=value;assert.equal(Known.match(f.reference,f.target,f.opposite),null)}const f=fixture();f.reference.window.features=Array(600).fill(null);assert.equal(Known.match(f.reference,f.target,f.opposite),null)})
 it('does not treat matching farewell words or matching sound alone as full semantic agreement',()=>{const f=fixture('outro');f.target.transcript.words[2].text='再见';assert.equal(Known.match(f.reference,f.target,f.opposite),null);const g=fixture();g.target.window.features=vectors(99);assert.equal(Known.match(g.reference,g.target,g.opposite),null)})
 it('vetoes repetitions inside body or at the opposite edge',()=>{for(const where of ['body','opposite']){const f=fixture(),block=f.reference.window.features.slice(f.first,f.last);if(where==='body')f.target.window.features.splice(300,block.length,...block);else f.opposite.window.features.splice(0,block.length,...block);assert.equal(Known.match(f.reference,f.target,f.opposite),null)}})
 it('keeps low semantic anchors and corrupt target alignment inert',()=>{const f=fixture();f.reference.annotation.quality.transition='low';assert.equal(Known.match(f.reference,f.target,f.opposite),null);const g=fixture();g.target.transcript.alignmentValid=false;assert.equal(Known.match(g.reference,g.target,g.opposite),null)})
})
