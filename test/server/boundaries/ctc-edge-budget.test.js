const assert=require('node:assert/strict')
const {CtcAlignment}=require('../../../server/boundaries/CtcAlignment')
const Budget=require('../../../server/boundaries/WindowBudget')
describe('Independent CTC edge charging',()=>{
  it('charges intro alignment at the intro edge and legacy intro caches at their source-bound start',async()=>{
    const sides=[],unit={id:'unit',eligible:true,start:100,end:500,parts:[]},manager={read:async()=>null}
    const automatic={manager,charge:async(_item,u,kind,range)=>{Budget.reserve({},u,kind,range,true);sides.push(kind)},pcm:async()=>{throw Error('Synthetic PCM stop after valid charge')}}
    const ctc=new CtcAlignment(automatic,{});ctc.identity=async()=> 'pinned-alignment-model'
    for(const raw of [{kind:'intro',start:100,end:160},{start:100,end:160},{kind:'outro',start:440,end:500}])
      await assert.rejects(ctc.align({id:'book'},unit,{...raw,id:'raw',text:'Synthetic source-bound text',duration:60},'asset'),/Synthetic PCM stop/)
    assert.deepEqual(sides,['intro','intro','outro']);ctc.close()
  })
})
