const {spawn}=require('node:child_process')
const {hash}=require('./contract')
const {sourceParts}=require('./LogicalUnits')
const VERSION='rule-source-silence--65dB-v1'
function measure(binary,part,owner){return new Promise((resolve,reject)=>{
  const duration=part.end-part.start,child=spawn(binary,['-hide_banner','-nostdin','-ss',String(part.fileStart),'-t',String(duration),'-i',part.track.metadata.path,'-map','0:a:0','-vn','-af','silencedetect=noise=-65dB:d=0.04','-f','null','-'],{stdio:['ignore','ignore','pipe']})
  owner.children.add(child);let stderr='',settled=false
  const timer=setTimeout(()=>child.kill('SIGTERM'),60000),cancel=setInterval(()=>{if(owner.manager.closed)child.kill('SIGTERM')},250)
  const done=error=>{if(settled)return;settled=true;clearTimeout(timer);clearInterval(cancel);owner.children.delete(child);if(error){reject(error);return}const ranges=[];let start=null
    for(const line of stderr.split('\n')){const a=/silence_start: ([\d.e+-]+)/.exec(line),b=/silence_end: ([\d.e+-]+)/.exec(line);if(a)start=Number(a[1]);if(b && start!==null){const end=Math.min(duration,Number(b[1]));if(end>start)ranges.push({start:part.start+Math.max(0,start),end:part.start+end});start=null}}
    // Without a measured end, never assume missing decode output is silence.
    resolve(ranges)
  }
  child.stderr.on('data',chunk=>{stderr+=chunk.toString();if(stderr.length>512*1024)child.kill('SIGTERM')})
  child.once('error',done);child.once('close',code=>done(code===0 && !owner.manager.closed?null:Error('Bounded silence measurement unavailable')))
})}
async function ranges(owner,item,unit,assetRevision,full,confirmation){
  const manager=owner.manager,proofs=[]
  for(const part of unit.parts)proofs.push([part.fileId,(await manager.sourceIdentity.inspect(part.track)).signature])
  const key='rule-silence-'+hash([VERSION,assetRevision,unit.id,unit.version,full.start,full.end,proofs]),cached=await manager.read(key)
  let values=cached?.ranges
  if(!values){values=[];for(const part of sourceParts(unit,full.start,Math.min(full.end,unit.end)))values.push(...await measure(manager.automatic.options.ffmpeg||process.env.FFMPEG_PATH||manager.v2Bridge?.ffmpegPath||'ffmpeg',part,owner));await manager.write(key,{version:VERSION,assetRevision,unitId:unit.id,unitVersion:unit.version,ranges:values,thresholdDb:-65,allOriginalAudioChannels:true,newASR:0})}
  return values.map(r=>({...r,unitId:unit.id,unitVersion:unit.version,method:'silence-measured',evidenceId:key,transcriptIds:[full.id,confirmation.id]}))
}
module.exports={VERSION,ranges}
