const fs=require('node:fs/promises'),Path=require('node:path'),{existsSync}=require('node:fs'),{hash}=require('./contract'),{FunAsrProcess}=require('./FunAsrProcess'),{run}=require('./LocalAsr')
const VERSION='source-edge-isolated-ffmpeg-ctc-v3'
const cleanText = text => text.replace(/<\|[^|]*\|>/gu,'').replace(/\s/gu,'')
function validateResult(result, raw, identity) {
  if (!result?.realInference || result.modelId !== identity || result.identity?.modelId !== identity || result.alignmentPolicy !== 'sensevoice-external-ctc-v1' || !require('./DecodedSourceClock').sampleEqual(result.duration,raw.duration,16000) || result.text !== cleanText(raw.text) || !Array.isArray(result.words) || result.words.length > 4000 || typeof result.alignmentValid !== 'boolean') throw Error('Untrusted CTC alignment result')
  let previous=0
  for(const word of result.words){
    if(typeof word.text!=='string'||!word.text||!Number.isFinite(word.start)||!Number.isFinite(word.end)||word.start<previous-1e-6||word.end<=word.start||word.end>result.duration||typeof word.supported!=='boolean'||!Number.isInteger(word.greedySupportedFrames)||word.greedySupportedFrames<0)throw Error('Untrusted CTC word clock')
    if(word.supported !== (word.greedySupportedFrames>0))throw Error('Untrusted CTC emission support')
    previous=word.end
  }
  if(result.words.length && result.words.map(w=>w.text).join('')!==result.text)throw Error('Untrusted CTC word/text mapping')
  if(result.alignmentValid && (!result.words.length || !result.words.every(w=>w.supported) || result.alignmentReason))throw Error('Untrusted CTC alignment validity')
  return result
}
function validateCache(cached, key, raw, identity) {
  if(cached?.ctcAlignment?.cacheKey!==key||cached.ctcAlignment.mode!=='forced'||cached.recognitionTranscriptId!==raw.id||cached.recognitionModelId!==raw.modelId||cached.start!==raw.start||cached.end!==raw.end||cached.duration!==raw.duration)throw Error('Untrusted CTC cache identity')
  return validateResult(cached.ctcAlignment.result,raw,identity)
}
class CtcAlignment {
  constructor(automatic,options){this.automatic=automatic;this.options=options;this.worker=Path.join(Path.dirname(options.worker||''),'local-ctc-align.py');this.provider=new FunAsrProcess({...options,worker:this.worker,diagnoseCif:false},automatic.manager)}
  get configured(){return !!this.options.python&&existsSync(this.worker)}
  close(){this.provider.close()}
  async identity(){return this.provider.identity('sensevoice-small')}
  async align(item,unit,raw,assetRevision){
    const manager=this.automatic.manager,proofs=[];for(const p of unit.parts)proofs.push([p.fileId,(await manager.sourceIdentity.inspect(p.track)).signature])
    if(!raw?.realInference||raw.sourceDurationMatches===false||!raw.id||!raw.modelId||typeof raw.text!=='string'||![raw.start,raw.end,raw.duration].every(Number.isFinite)||raw.duration<=0||Math.abs(raw.end-raw.start-raw.duration)>.02)throw Error('Invalid CTC source input')
    const identity=await this.identity(),legacyKey='tiered-ctc-'+hash([assetRevision,proofs,unit.id,raw.id,raw.text,[raw.start,raw.end],identity]),key='tiered-ctc-'+hash([VERSION,assetRevision,proofs,unit.id,raw.id,raw.modelId,raw.text,[raw.start,raw.end],raw.duration,raw.sourceClock||null,identity])
    const materialize = result => ({...raw,...result,id:key+'-forced',recognitionTranscriptId:raw.id,recognitionModelId:raw.modelId,modelId:'paired-ctc-'+hash([raw.modelId,identity]),ctcAlignment:{cacheKey:key,mode:'forced',result},alignmentComplete:result.alignmentValid===true,scopedAlignment:'supported-block-and-adjacent-body-v1',alignmentRecovery:{available:true,engineVersion:VERSION,alignmentValid:result.alignmentValid===true,reason:result.alignmentReason||null},realInference:true})
    const cached=await manager.read(key);if(cached)return materialize(validateCache(cached,key,raw,identity))
    // Older keys omitted model/clock/version. Reuse only a fully consistent
    // stored input and worker result; never spend inference to mask corruption.
    const legacy=await manager.read(legacyKey)
    if(legacy)return {...materialize(validateCache(legacy,legacyKey,raw,identity)),ctcCacheRecovery:{version:VERSION,legacyCacheKey:legacyKey,newInference:false}}
    const kind=['intro','outro'].includes(raw.kind)?raw.kind:Math.abs(raw.start-unit.start)<=.02?'intro':'outro'
    await this.automatic.charge(item,unit,kind,[raw.start,raw.end],true)
    const pcm=await (this.automatic.asrPcm ? this.automatic.asrPcm(unit,[raw.start,raw.end]) : this.automatic.pcm(unit,[raw.start,raw.end])),temporary=await fs.mkdtemp(Path.join(manager.directory,'ctc-align-'))
    try{
      const source=Path.join(temporary,'source.pcm'),wav=Path.join(temporary,'source.wav');await fs.writeFile(source,pcm)
      await run(this.options.ffmpeg||process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-nostdin','-f','s16le','-ar',String(pcm.sampleRate||pcm.sourceClock?.sampleRate||8000),'-ac','1','-i',source,'-ar','16000','-ac','1','-c:a','pcm_s16le',wav],manager)
      this.provider.inferenceCalls++
      const result=await this.provider.request('sensevoice-small',{op:'align',path:wav,text:raw.text.replace(/<\|[^|]*\|>/gu,'')})
      validateResult(result,raw,identity)
      // Native hypothesis is diagnostic evidence, never an automatic replacement
      // for the better model's text when external alignment is unsupported.
      const value=materialize(result)
      await manager.write(key,value);return value
    }finally{await fs.rm(temporary,{recursive:true,force:true})}
  }
}
module.exports={CtcAlignment,VERSION,validateResult,validateCache}
