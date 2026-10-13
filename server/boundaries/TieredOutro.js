const { hash } = require('./contract')
const Budget = require('./WindowBudget')
const Policy = require('./TieredOutroPolicy')
const Robust = require('./RobustPatterns')
const { CtcAlignment } = require('./CtcAlignment')
const { FunAsrProcess, STAGES } = require('./FunAsrProcess')
class TieredOutro {
  constructor(automatic, options) {
    this.automatic = automatic
    this.provider = new FunAsrProcess(options, automatic.manager)
    this.options = options
    this.aligner = new CtcAlignment(automatic, options)
    this.clockNormalizations = new Map()
  }
  get configured() { return this.provider.configured }
  get scopedEdges() { return !this.options.semanticJudge || this.options.semanticContract === require('./SemanticEdgeAnnotation').VERSION }
  close() { this.provider.close(); this.aligner.close(); this.clockNormalizations.clear() }
  async identity() { const ids = []; for (const stage of STAGES) ids.push(await this.provider.identity(stage)); return hash([Policy.VERSION, require('./BoundedCifAlignment').VERSION, require('./LlmOutroAnnotation').VERSION, this.scopedEdges ? require('./SemanticEdgeAnnotation').VERSION : null, this.scopedEdges ? require('./SemanticEdgeDecision').VERSION : null, require('./KnownEdgeTemplate').VERSION, this.options.semanticJudgeIdentity || (await this.automatic.manager.llm?.context())?.identity || null, ...ids, this.aligner.configured ? await this.aligner.identity() : null]) }
  async annotate(transcript, context) {
    try { return await require('./LlmOutroAnnotation').annotate(this.automatic.manager, transcript, context?.judge, context?.identity) }
    catch { return { ...transcript, semanticAnnotation: { classification: 'uncertain', executable: false, reason: 'Configured semantic annotator unavailable or result invalid' } } }
  }
  async cacheIdentity(unit, assetRevision, stage) {
    const proofs = []
    for (const part of unit.parts) proofs.push([part.fileId, (await this.automatic.manager.sourceIdentity.inspect(part.track)).signature])
    const modelId = await this.provider.identity(stage)
    return { proofs, modelId, pcmIdentity:'source-mono16k-v1', windowsKey: 'tiered-asr-windows-' + hash([assetRevision, proofs, unit.id, modelId, 'source-mono16k-v1']) }
  }
  async rememberWindow(info, id, range, transcript) {
    if (!transcript.realInference || (!transcript.alignmentValid && !this.aligner.configured)) return
    const manager = this.automatic.manager
    const update = rows => rows?.some(row => row.id === id) ? undefined : [...(rows || []), { id, range }].slice(-16)
    if (manager.transact) await manager.transact(info.windowsKey, update)
    else { const value = update(await manager.read(info.windowsKey)); if (value) await manager.write(info.windowsKey, value) }
  }
  async cachedWindow(unit, assetRevision, stage, outer, mustCover = null) {
    const manager = this.automatic.manager, info = await this.cacheIdentity(unit, assetRevision, stage)
    const entries = ((await manager.read(info.windowsKey)) || []).filter(row => Array.isArray(row.range) && row.range.length === 2 && row.range.every(Number.isFinite) && row.range[0] >= outer[0] && row.range[1] === outer[1] && row.range[1] > row.range[0] && row.range[1]-row.range[0] <= Budget.DEFAULT_WINDOW && (mustCover ? row.range[0] > outer[0] && row.range[0] <= mustCover[0] : row.range[1]-row.range[0] >= Math.min(20,outer[1]-outer[0]))).sort((a,b) => a.range[0]-b.range[0])
    for (const row of entries) {
      const key = 'tiered-asr-' + hash([assetRevision, info.proofs, unit.id, row.range, info.modelId, info.pcmIdentity])
      if (row.id !== key) continue
      const stored = await manager.read(key)
      if (stored?.id !== key || stored.modelId !== info.modelId || stored.unitId !== unit.id || stored.start !== row.range[0]) continue
      const value = await this.normalizeCached(unit, row.range, stored)
      const mapped = value.sourceClock && require('./DecodedSourceClock').verified(value.sourceClock, value.duration)
      if (value.realInference && (value.alignmentValid || this.aligner.configured) && (mapped || value.end === row.range[1] && Math.abs(value.duration-(row.range[1]-row.range[0]))<=.02)) return { range: row.range, transcript: value }
    }
    return null
  }
  async normalizeCached(unit, range, cached) {
    let value = cached
    if (cached.sourceClock && (cached.sourceClock.version !== require('./DecodedSourceClock').VERSION || cached.sourceClock.start !== range[0] || cached.sourceClock.requestedRange?.[0] !== range[0] || cached.sourceClock.requestedRange?.[1] !== range[1] || cached.sourceDurationMatches && (!require('./DecodedSourceClock').verified(cached.sourceClock,cached.duration) || cached.end !== cached.sourceClock.end))) throw Error('Untrusted ASR cache sample clock')
    if (cached?.alignmentReason === 'decoded-source-duration-mismatch' && cached.alignmentComplete && cached.words?.length && !cached.ctcAlignment) {
      const proofs = []
      for (const part of unit.parts) proofs.push([part.fileId,(await this.automatic.manager.sourceIdentity.inspect(part.track)).signature])
      const key = hash([require('./DecodedSourceClock').VERSION,proofs,unit.id,range,cached.id,cached.modelId,cached.text,cached.duration,cached.words,cached.raw?.timestamp,cached.originalAlignmentWords])
      if (!this.clockNormalizations.has(key)) {
        if (this.clockNormalizations.size >= 128) this.clockNormalizations.delete(this.clockNormalizations.keys().next().value)
        const operation = this.automatic.pcm(unit, range).then(pcm => require('./DecodedSourceClock').recover(cached,pcm.sourceClock))
        this.clockNormalizations.set(key,operation)
        operation.catch(()=>{if(this.clockNormalizations.get(key)===operation)this.clockNormalizations.delete(key)})
      }
      value = await this.clockNormalizations.get(key)
    }
    return require('./BoundedCifAlignment').recover(value)
  }
  async transcript(item, unit, range, assetRevision, stage, purpose = 'terminal-default-window', kind = 'outro') {
    const manager = this.automatic.manager, info = await this.cacheIdentity(unit, assetRevision, stage), { proofs, modelId } = info
    // An overlapping confirmation is a new model input and consumes work.
    // Unique source seconds still deduplicate in the original book ledger.
    const key = 'tiered-asr-' + hash([assetRevision, proofs, unit.id, range, modelId, info.pcmIdentity])
    const cached = await manager.read(key)
    if (cached) { if (cached.id !== key || cached.modelId !== modelId || cached.unitId !== unit.id || cached.start !== range[0] || cached.end !== range[1] && !cached.sourceClock) throw Error('Untrusted ASR cache identity'); const bounded=await this.normalizeCached(unit,range,cached);await this.rememberWindow(info, key, range, bounded); return bounded }
    await this.automatic.charge(item, unit, kind, range, true)
    const pcm = await (this.automatic.asrPcm ? this.automatic.asrPcm(unit, range) : this.automatic.pcm(unit, range))
    const result = await this.provider.transcribe(stage, pcm, range[1] - range[0], manager.directory)
    if (result.modelId !== modelId) throw Error('Local ASR identity changed')
    const value = { ...result, id: key, unitId: unit.id, kind, start: range[0], end: result.sourceClock && result.sourceDurationMatches ? result.sourceClock.end : range[1], requestedRange: [...range], purpose, pcmIdentity:info.pcmIdentity }
    await manager.write(key, value)
    const bounded=require('./BoundedCifAlignment').recover(value)
    await this.rememberWindow(info, key, range, bounded)
    return bounded
  }
  async align(item, unit, transcript, assetRevision, stage) {
    if (stage !== 'paraformer-zh' || !this.aligner.configured || transcript.alignmentValid && transcript.alignmentComplete) return transcript
    try { return await this.aligner.align(item, unit, transcript, assetRevision) }
    catch (error) { return { ...transcript, alignmentRecovery: { available: false, engineVersion:require('./CtcAlignment').VERSION, reason: /budget|limit/i.test(error.message || '') ? 'alignment-budget-exhausted' : 'alignment-unavailable' } } }
  }
  async prepareRecovery(item, row, assetRevision, window) {
    const planned = Policy.recoveryWindow(window)
    if (!planned.ok) return { available: false, reason: planned.reason }
    const stage = STAGES[STAGES.indexOf(row.transcriptionStage) + 1] || row.transcriptionStage
    // Prepare both real model inputs before semantic evaluation. In particular,
    // a missing upgraded-full annotation must not hide the ASR upgrade itself.
    const full = stage === row.transcriptionStage ? row.transcript : await this.transcript(item, row.unit, row.range, assetRevision, stage)
    const range = [row.range[0] + planned.offset, row.range[0] + planned.end]
    const clip = await this.transcript(item, row.unit, range, assetRevision, stage, 'overlap-boundary-confirmation')
    return { available: true, trigger: 'poor-short-confirmation', stage, full, clip, window: planned }
  }
  async confirm(item, row, assetRevision, context, prepared = null) {
    let window = prepared?.available && prepared.stage === row.transcriptionStage ? prepared.window : Policy.confirmationWindow(row.transcript)
    if (!window.ok) return { overlap: { ok: false, reason: window.reason }, window }
    try {
      let range = [row.range[0] + window.offset, row.range[0] + window.end]
      const reused = !prepared?.available && await this.cachedWindow(row.unit, assetRevision, row.transcriptionStage, row.range, range)
      if (reused) { range = reused.range; window = { ...window, offset: range[0]-row.range[0], end: range[1]-row.range[0], duration: range[1]-range[0], reusedIndependentInput: true } }
      const raw = prepared?.available && prepared.stage === row.transcriptionStage ? prepared.clip : reused?.transcript || await this.transcript(item, row.unit, range, assetRevision, row.transcriptionStage, 'overlap-boundary-confirmation')
      const aligned = await this.align(item, row.unit, raw, assetRevision, row.transcriptionStage)
      const clip = await this.annotate({ ...aligned, purpose: 'overlap-boundary-confirmation', bookId: item.id }, context)
      const result = { clip, window, overlap: { ...Policy.overlapStable(row.transcript, clip, window.offset), transcriptId: clip.id, offset: window.offset } }
      if (prepared?.available) return { ...result, contextRecovery: prepared }
      const poor = !clip.alignmentValid || clip.semanticAnnotation?.verifiedInputId && ['low', 'uncertain'].includes(clip.semanticAnnotation.transcriptionQuality)
      if (!poor) return result
      const recovery = await this.prepareRecovery(item, row, assetRevision, window)
      if (!recovery.available) return { ...result, contextRecovery: recovery }
      if (recovery.stage !== row.transcriptionStage) return { ...result, recovery }
      // The largest installed model gets one context recovery, never another
      // attempt on the same already-rejected short input.
      const expanded = await this.confirm(item, row, assetRevision, context, recovery)
      return { ...expanded, initialClip: clip }
    } catch (error) {
      const budgetBlocked = /budget|limit/i.test(error.message || '')
      return { window, overlap: { ok: false, reason: budgetBlocked ? 'confirmation-budget-exhausted' : 'confirmation-unavailable', retryable: !budgetBlocked } }
    }
  }
  async semantic(item, unit, assetRevision) {
    const context = this.options.semanticJudge ? { judge: this.options.semanticJudge, identity: this.options.semanticJudgeIdentity } : await this.automatic.manager.llm?.context(), stages = []
    let prepared = null
    try {
      for (const stage of STAGES) {
        let range = Budget.plan(unit, 'outro')
        const cached = !prepared && await this.cachedWindow(unit, assetRevision, stage, range)
        const next = STAGES[STAGES.indexOf(stage)+1]
        if (!cached && !prepared && next && await this.cachedWindow(unit, assetRevision, next, range)) { stages.push({ stage, skipped: 'reuse-cached-upgraded-transcript' }); continue }
        if (cached) range = cached.range
        const raw = prepared?.stage === stage ? prepared.full : cached?.transcript || await this.transcript(item, unit, range, assetRevision, stage)
        // A stale/unavailable template is not a failure of fresh recognition.
        let known=null
        if(!prepared)try{known=await this.knownTemplate(item,unit,assetRevision,raw)}catch{}
        if (known) return { ...known, stages }
        if (!context?.judge) return { ok: false, reason: 'semantic-annotator-unconfigured', stages }
        const transcript = await this.annotate({ ...await this.align(item, unit, raw, assetRevision, stage), bookId: item.id }, context)
        const row = { unit, range, transcript, transcriptionStage: stage }; stages.push({ stage, range, transcript, preparedRecovery: prepared?.stage === stage ? prepared : null })
        if (!transcript.alignmentValid || ['low', 'uncertain'].includes(transcript.semanticAnnotation?.transcriptionQuality)) continue
        if (!transcript.semanticAnnotation?.verifiedInputId) return { ok: false, reason: 'semantic-annotation-unavailable', retryable: true, stages }
        const c = Policy.cue(transcript)
        if (!c.ok) return { ok: false, reason: c.reason, retryable: !transcript.semanticAnnotation?.verifiedInputId, stages }
        const confirmed = await this.confirm(item, row, assetRevision, context, prepared?.stage === stage ? prepared : null)
        stages.at(-1).confirmation = confirmed.clip || null
        stages.at(-1).confirmationWindow = confirmed.window
        stages.at(-1).contextRecovery = confirmed.contextRecovery || confirmed.recovery || null
        stages.at(-1).initialConfirmation = confirmed.initialClip || null
        prepared = confirmed.recovery || null
        if (!confirmed.clip) return { ok: false, reason: confirmed.overlap.reason, retryable: confirmed.overlap.retryable, stages }
        const decision = Policy.semanticDecision(transcript, confirmed.clip, confirmed.window.offset)
        if (decision.ok) return { ...decision, windowStart: range[0], unitId: unit.id, stages }
        // An unavailable semantic service is not evidence of bad local ASR.
        if (!confirmed.clip.semanticAnnotation?.verifiedInputId) return { ok: false, reason: 'semantic-annotation-unavailable', retryable: true, stages }
      }
      const last = stages.findLast(s => s.transcript && s.confirmation)
      const proposalComparison = last && Policy.semanticDecision(last.transcript,last.confirmation,last.confirmationWindow.offset).proposalComparison
      return { ok: false, reason: 'semantic-evidence-not-confirmed', ...(proposalComparison ? { proposalComparison } : {}), stages }
    } catch (error) { const budgetBlocked = /budget|limit/i.test(error.message || ''); return { ok: false, reason: budgetBlocked ? 'semantic-analysis-budget-exhausted' : 'semantic-analysis-unavailable', retryable: !budgetBlocked, stages } }
  }
  async knownTemplate(item,unit,assetRevision,raw,kind='outro') {
    if(typeof item.getTrackList!=='function'||!raw.alignmentValid)return null
    const manager=this.automatic.manager,record=await manager.read(this.automatic.key(item))
    const model=require('./LogicalUnits').logicalUnits(item),sameRecord=record?.assetRevision===assetRevision&&record.geometryRevision===model.geometryRevision
    const usableIds=new Set((sameRecord?record.semantics||[]:[]).filter(value=>require('./AutomaticPolicy').canUseTemplateReference(value)).map(value=>value.id))
    const referenceIds=new Set((sameRecord?record.segments||[]:[]).filter(segment=>segment.kind===kind&&segment.unitId!==unit.id&&usableIds.has(segment.evidence?.semanticEvidenceId)).map(segment=>segment.unitId))
    const refs=(sameRecord?record.transcripts||[]:[]).filter(t=>referenceIds.has(t.unitId)&&t.annotation?.classification===kind&&(t.annotation.transcriptionQuality==='adequate'||t.annotation.quality?.transition==='adequate'&&t.annotation.quality?.segment==='adequate'))
    const manual=manager.key&&await manager.read(manager.key(item.id,null))
    if(manual?.origin==='manual'&&manual.assetRevision===assetRevision)for(const segment of manual.segments||[]){
      if(segment.kind!==kind||segment.reviewStatus!=='approved')continue
      const sourceUnit=model.units.find(u=>u.id!==unit.id&&segment.start>=u.start&&segment.end<=u.end)
      if(!sourceUnit)continue
      for(const stage of STAGES){
        const range=Budget.plan(sourceUnit,kind),info=await this.cacheIdentity(sourceUnit,assetRevision,stage),id='tiered-asr-'+hash([assetRevision,info.proofs,sourceUnit.id,range,info.modelId,info.pcmIdentity]),t=require('./BoundedCifAlignment').recover(await manager.read(id))
        if(!t?.realInference||!t.alignmentValid||!t.words?.length)continue
        const first=t.words.findIndex(w=>Math.abs(t.start+w.start-segment.start)<=.18),last=t.words.findIndex(w=>Math.abs(t.start+w.end-segment.end)<=.18)
        if(first<0||last<first)continue
        const Edge=require('./SemanticEdgeAnnotation'),annotation={version:1,schema:Edge.VERSION,inputId:Edge.buildInput(t,kind).inputId,classification:kind,firstWord:first,lastWord:last,quality:{context:'adequate',transition:'adequate',segment:'adequate'},issues:[],reason:'Previously approved human label, bounded to unchanged aligned source words.',semanticOnly:true,executable:false}
        if(Edge.candidate(t,annotation,kind))refs.push({id:t.id,unitId:sourceUnit.id,annotation,referenceReviewRevision:manual.manifestRevision,referenceMethod:'human-approved'})
        break
      }
    }
    if(!refs.length)return null
    const window=await this.automatic.window(item,unit,kind,assetRevision),opposite=await this.automatic.window(item,unit,kind==='intro'?'outro':'intro',assetRevision),Known=require('./KnownEdgeTemplate')
    for(const summary of refs.slice(-16)){
      const sourceUnit=model.units.find(u=>u.id===summary.unitId),t=require('./BoundedCifAlignment').recover(await manager.read(summary.id))
      if(!sourceUnit||!t?.realInference||!t.alignmentValid)continue
      const proofs=[];for(const part of sourceUnit.parts)proofs.push([part.fileId,(await manager.sourceIdentity.inspect(part.track)).signature])
      if(![[],['source-mono16k-v1']].some(suffix=>t.id==='tiered-asr-'+hash([assetRevision,proofs,sourceUnit.id,t.requestedRange||[t.start,t.end],t.modelId,...suffix])))continue
      const referenceRaw=summary.supportingTranscriptId?{...t,supportingTranscript:await manager.read(summary.supportingTranscriptId)}:t
      const reference={albumId:item.id,assetRevision,unitId:sourceUnit.id,kind,transcript:referenceRaw,annotation:summary.annotation,window:await this.automatic.window(item,sourceUnit,kind,assetRevision)},target={albumId:item.id,assetRevision,unitId:unit.id,kind,transcript:raw,window}
      const label=Known.match(reference,target,{unitId:unit.id,kind:kind==='intro'?'outro':'intro',window:opposite})
      if(label)return {ok:true,reason:'previously-verified-same-album-complete-template',policy:Policy.VERSION,route:'semantic-template-v1',kind,windowStart:raw.start,start:label.start-raw.start,end:label.end-raw.start,text:raw.words.slice(label.firstWord,label.lastWord+1).map(w=>w.text).join(''),fullTranscriptId:raw.id,referenceTranscriptId:t.id,referenceUnitId:sourceUnit.id,referenceMethod:summary.referenceMethod||'independent-confirmation',referenceReviewRevision:summary.referenceReviewRevision,templateId:label.templateId,fullBlockPreserved:true,bodyNegative:true,oppositeEdgeNegative:true,acousticVerified:true,preservedUntranscribedTailSeconds:raw.end-label.end}
    }
    return null
  }
  async semanticEdge(item,unit,assetRevision,kind) {
    const cachedRule=await this.automatic.manager.albumRules?.cachedCurrent(item,unit,assetRevision,kind)
    if(cachedRule)return {...cachedRule,stages:[]}
    const Edge=require('./SemanticEdgeAnnotation'),Decision=require('./SemanticEdgeDecision'),context=this.options.semanticJudge?{judge:this.options.semanticJudge,identity:this.options.semanticJudgeIdentity}:await this.automatic.manager.llm?.context(),stages=[]
    const evaluate=async(raw,stage,mode='default')=>{
      let annotation=await Edge.annotate(this.automatic.manager,raw,kind,context.judge,context.identity,mode)
      if(kind==='intro'&&mode==='default'&&annotation.quality.transition==='adequate'&&annotation.quality.segment==='adequate'&&Edge.preservationIssue(raw,annotation,kind)){
        mode='preserve-chapter-review-v1'
        annotation=await Edge.annotate(this.automatic.manager,raw,kind,context.judge,context.identity,mode)
      }
      const transcript={...raw,kind,edgeAnnotation:annotation},candidate=Edge.candidate(raw,annotation,kind)
      const row={stage,range:[raw.start,raw.end],transcript};stages.push(row)
      if(annotation.classification==='body'&&annotation.quality.transition==='adequate')return {ok:false,kind,reason:'coherent-body-no-edge',stages}
      if(!candidate)return null
      const range=kind==='intro'?[raw.start,raw.end-5]:[raw.start+5,raw.end],adjacent=kind==='intro'?candidate.adjacentBodyEnd:candidate.adjacentBodyStart
      if(kind==='intro'?adjacent>range[1]:adjacent<range[0])return {ok:false,kind,reason:'distinct-window-would-truncate-adjacent-body',stages}
      const confirmation=await this.transcript(item,unit,range,assetRevision,stage,'independent-'+kind+'-confirmation',kind),clip=mode==='cross-model-context-v1'?{...confirmation,supportingTranscript:raw.supportingTranscript}:confirmation
      const confirmed=await Edge.annotate(this.automatic.manager,clip,kind,context.judge,context.identity,mode);row.confirmation={...clip,kind,edgeAnnotation:confirmed}
      const decision=Decision.decide({transcript:raw,annotation,judgeIdentity:context.identity},{transcript:clip,annotation:confirmed,judgeIdentity:context.identity},kind)
      return {...decision,...(decision.ok?{independentReview:{fullAnnotation:annotation,confirmationAnnotation:confirmed,judgeIdentity:context.identity}}:{}),windowStart:0,stages}
    }
    let small=null,large=null
    try {
      for(const stage of STAGES){let range=Budget.plan(unit,kind)
        // Keep the full default context. A cached shortened confirmation must
        // not silently replace the primary input and hide an earlier sign-off.
        const info=await this.cacheIdentity(unit,assetRevision,stage),exact=await this.automatic.manager.read('tiered-asr-'+hash([assetRevision,info.proofs,unit.id,range,info.modelId,info.pcmIdentity]))
        if(!exact){const cached=await this.cachedWindow(unit,assetRevision,stage,range);if(cached)range=cached.range}
        const raw=await this.transcript(item,unit,range,assetRevision,stage,kind+'-default-window',kind)
        if(stage===STAGES[0])small=raw;else large=raw
        // Apply active album rules before asking a per-edge model. The shortened
        // confirmation is cached by its real audio input, never an invented crop.
        const ruleManager=this.automatic.manager.albumRules
        if(ruleManager){let matched=null;try{matched=await ruleManager.matchCurrent(item,unit,assetRevision,kind,raw,()=>this.transcript(item,unit,kind==='intro'?[raw.start,raw.end-5]:[raw.start+5,raw.end],assetRevision,stage,'album-rule-independent-confirmation',kind))}catch{}
          if(matched){await ruleManager.recordCurrent(item,unit,assetRevision,matched);return {...matched,stages}}
        }
        let known=null;try{known=await this.knownTemplate(item,unit,assetRevision,raw,kind)}catch{}
        if(known)return {...known,stages}
        if(!context?.judge)return {ok:false,kind,reason:'semantic-annotator-unconfigured',stages}
        if(!raw.words?.length)continue
        const result=await evaluate(raw,stage)
        if(result?.ok||result?.reason==='coherent-body-no-edge')return result
      }
      if(small?.alignmentValid&&small.words?.length&&large?.text){const result=await evaluate({...small,supportingTranscript:large},STAGES[0],'cross-model-context-v1');if(result)return result}
      return {ok:false,kind,reason:'scoped-edge-evidence-not-confirmed',stages}
    }catch(error){const budget=/budget|limit/i.test(error.message||'');return {ok:false,kind,reason:budget?'semantic-edge-budget-exhausted':'semantic-edge-unavailable',retryable:!budget,stages}}
  }
  async learn(item, support, windows, pattern, assetRevision) {
    const stages = []
    const context = this.options.semanticJudge ? { judge: this.options.semanticJudge, identity: this.options.semanticJudgeIdentity } : await this.automatic.manager.llm?.context()
    let firstRows = null
    const needsUpgrade = row => !row.transcript.alignmentValid || ['low','uncertain'].includes(row.transcript.semanticAnnotation?.transcriptionQuality) || row.overlap?.ok === false && !['confirmation-unavailable', 'confirmation-budget-exhausted'].includes(row.overlap.reason)
    for (const stage of STAGES) {
      const rows = []
      for (const unit of support) {
        const prior = firstRows?.find(row => row.unitId === unit.id)
        if (prior && !needsUpgrade(prior)) { rows.push({ ...prior, reusedSmallModel: true }); continue }
        const range = Budget.plan(unit, 'outro'), transcript = await this.annotate({ ...await this.align(item, unit, await this.transcript(item, unit, range, assetRevision, stage), assetRevision, stage), bookId: item.id }, context)
        const match = pattern && Robust.matchEdge(windows.find((w) => w.unit.id === unit.id), pattern)
        rows.push({ unitId: unit.id, unit, range, transcript, transcriptionStage: stage, acousticStart: match ? match.start - range[0] : null })
      }
      const cues = rows.map((r) => Policy.cue(r.transcript))
      if (pattern && rows.length >= 3 && cues.every((c) => c.ok)) {
        for (let i = 0; i < rows.length; i++) {
          const row = rows[i], c = cues[i]
          if (row.reusedSmallModel && row.overlap?.ok) continue
          const prior = firstRows?.find(value => value.unitId === row.unitId)
          const confirmed = await this.confirm(item, row, assetRevision, context, prior?.confirmationRecovery)
          row.overlap = confirmed.overlap
          row.confirmationWindow = confirmed.window
          row.confirmationRecovery = confirmed.recovery || null
          row.contextRecovery = confirmed.contextRecovery || confirmed.recovery || null
        }
      }
      const decision = Policy.decide(rows, pattern)
      stages.push({ stage, rows: rows.map(({ unit, range, ...row }) => row), decision })
      if (decision.ok) return { ok: true, stage, decision, stages, policy: Policy.VERSION }
      if (stage === STAGES[0]) {
        firstRows = rows
        if (!rows.some(needsUpgrade)) return { ok: false, decision, stages, policy: Policy.VERSION, escalationSkipped: true, reason: 'No-transcription-quality-upgrade-required; keep-current-candidates' }
      }
    }
    return { ok: false, decision: stages.at(-1).decision, stages, policy: Policy.VERSION, fallbackReason: stages[0].decision.reason }
  }
}
module.exports = { TieredOutro }
