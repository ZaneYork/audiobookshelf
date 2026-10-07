const assert=require('node:assert/strict')
const {CtcAlignment}=require('../../../server/boundaries/CtcAlignment')
const Budget=require('../../../server/boundaries/WindowBudget')
const fs=require('node:fs/promises'),Path=require('node:path'),os=require('node:os')
describe('Independent CTC edge charging',()=>{
  it('charges intro alignment at the intro edge and legacy intro caches at their source-bound start',async()=>{
    const sides=[],unit={id:'unit',eligible:true,start:100,end:500,parts:[]},manager={read:async()=>null}
    const automatic={manager,charge:async(_item,u,kind,range)=>{Budget.reserve({},u,kind,range,true);sides.push(kind)},pcm:async()=>{throw Error('Synthetic PCM stop after valid charge')}}
    const ctc=new CtcAlignment(automatic,{});ctc.identity=async()=> 'pinned-alignment-model'
    for(const raw of [{kind:'intro',start:100,end:160},{start:100,end:160},{kind:'outro',start:440,end:500}])
      await assert.rejects(ctc.align({id:'book'},unit,{...raw,id:'raw',modelId:'synthetic-asr-model',realInference:true,text:'Synthetic source-bound text',duration:60},'asset'),/Synthetic PCM stop/)
    assert.deepEqual(sides,['intro','intro','outro']);ctc.close()
  })
  it('uses the isolated FFmpeg environment to convert real synthetic PCM for the alignment worker',async function(){
    if(!process.env.FFMPEG_PATH)this.skip()
    const directory=await fs.mkdtemp(Path.join(os.tmpdir(),'abs-ctc-ffmpeg-')),manager={directory,closed:false,read:async()=>null,write:async()=>{}},unit={id:'unit',eligible:true,start:0,end:300,parts:[]}
    const automatic={manager,charge:async(_item,u,kind,range)=>Budget.reserve({},u,kind,range,true),pcm:async()=>Buffer.alloc(16000)}
    await fs.writeFile(Path.join(directory,'local-ctc-align.py'),`const fs=require('node:fs'),lines=require('node:readline').createInterface({input:process.stdin});lines.on('line',line=>{const r=JSON.parse(line),wav=fs.readFileSync(r.path);if(wav.toString('ascii',0,4)!=='RIFF')process.exit(5);process.stdout.write(JSON.stringify({requestId:r.requestId,modelId:'fixture-align',identity:{modelId:'fixture-align'},alignmentPolicy:'sensevoice-external-ctc-v1',text:r.text,realInference:true,duration:1,alignmentValid:true,words:[{text:'Synthetic',start:0,end:1,supported:true,greedySupportedFrames:1}]})+'\\n')});`)
    const ctc=new CtcAlignment(automatic,{python:process.execPath,worker:Path.join(directory,'fake-asr.py'),modelsRoot:directory});ctc.identity=async()=> 'fixture-align'
    try{const result=await ctc.align({id:'book'},unit,{id:'raw',kind:'intro',text:'Synthetic',realInference:true,modelId:'paraformer-zh-fixture',start:0,end:1,duration:1},'asset');assert.equal(result.alignmentValid,true);assert.equal(result.recognitionTranscriptId,'raw')}
    finally{ctc.close();await fs.rm(directory,{recursive:true,force:true})}
  })
})
