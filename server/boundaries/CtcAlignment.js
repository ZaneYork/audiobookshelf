const fs=require('node:fs/promises'),Path=require('node:path'),{existsSync}=require('node:fs'),{hash}=require('./contract'),{FunAsrProcess}=require('./FunAsrProcess'),{run}=require('./LocalAsr')
const VERSION='source-edge-isolated-ffmpeg-ctc-v2'
class CtcAlignment {
  constructor(automatic,options){this.automatic=automatic;this.options=options;this.worker=Path.join(Path.dirname(options.worker||''),'local-ctc-align.py');this.provider=new FunAsrProcess({...options,worker:this.worker,diagnoseCif:false},automatic.manager)}
  get configured(){return !!this.options.python&&existsSync(this.worker)}
  close(){this.provider.close()}
  async identity(){return this.provider.identity('sensevoice-small')}
  async align(item,unit,raw,assetRevision){
    const manager=this.automatic.manager,proofs=[];for(const p of unit.parts)proofs.push([p.fileId,(await manager.sourceIdentity.inspect(p.track)).signature])
    const identity=await this.identity(),key='tiered-ctc-'+hash([assetRevision,proofs,unit.id,raw.id,raw.text,[raw.start,raw.end],identity])
    const materialize = result => ({...raw,...result,id:key+'-forced',recognitionTranscriptId:raw.id,recognitionModelId:raw.modelId,modelId:'paired-ctc-'+hash([raw.modelId,identity]),ctcAlignment:{cacheKey:key,mode:'forced',result},alignmentRecovery:{available:true,engineVersion:VERSION,alignmentValid:result.alignmentValid===true,reason:result.alignmentReason||null},realInference:true})
    const cached=await manager.read(key);if(cached)return materialize(cached.ctcAlignment.result)
    const kind=['intro','outro'].includes(raw.kind)?raw.kind:Math.abs(raw.start-unit.start)<=.02?'intro':'outro'
    await this.automatic.charge(item,unit,kind,[raw.start,raw.end],true)
    const pcm=await this.automatic.pcm(unit,[raw.start,raw.end]),temporary=await fs.mkdtemp(Path.join(manager.directory,'ctc-align-'))
    try{
      const source=Path.join(temporary,'source.pcm'),wav=Path.join(temporary,'source.wav');await fs.writeFile(source,pcm)
      await run(this.options.ffmpeg||process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-nostdin','-f','s16le','-ar','8000','-ac','1','-i',source,'-ar','16000','-ac','1','-c:a','pcm_s16le',wav],manager)
      this.provider.inferenceCalls++
      const result=await this.provider.request('sensevoice-small',{op:'align',path:wav,text:raw.text.replace(/<\|[^|]*\|>/gu,'')})
      if(result.modelId!==identity||!result.realInference||Math.abs(result.duration-raw.duration)>.02)throw Error('Untrusted CTC alignment result')
      // Native hypothesis is diagnostic evidence, never an automatic replacement
      // for the better model's text when external alignment is unsupported.
      const value=materialize(result)
      await manager.write(key,value);return value
    }finally{await fs.rm(temporary,{recursive:true,force:true})}
  }
}
module.exports={CtcAlignment,VERSION}
