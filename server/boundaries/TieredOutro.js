const { hash } = require('./contract')
const Budget = require('./WindowBudget')
const Policy = require('./TieredOutroPolicy')
const Robust = require('./RobustPatterns')
const { FunAsrProcess, STAGES } = require('./FunAsrProcess')
class TieredOutro {
  constructor(automatic, options) {
    this.automatic = automatic
    this.provider = new FunAsrProcess(options, automatic.manager)
    this.options = options
  }
  get configured() { return this.provider.configured }
  close() { this.provider.close() }
  async identity() { const ids = []; for (const stage of STAGES) ids.push(await this.provider.identity(stage)); return hash([Policy.VERSION, require('./LlmOutroAnnotation').VERSION, this.options.semanticJudgeIdentity || (await this.automatic.manager.llm?.context())?.identity || null, ...ids]) }
  async annotate(transcript, context) {
    try { return await require('./LlmOutroAnnotation').annotate(this.automatic.manager, transcript, context?.judge, context?.identity) }
    catch { return { ...transcript, semanticAnnotation: { classification: 'uncertain', executable: false, reason: 'Configured semantic annotator unavailable or result invalid' } } }
  }
  async transcript(item, unit, range, assetRevision, stage, purpose = 'terminal-default-window') {
    const manager = this.automatic.manager, proofs = []
    for (const part of unit.parts) proofs.push([part.fileId, (await manager.sourceIdentity.inspect(part.track)).signature])
    const modelId = await this.provider.identity(stage)
    // An overlapping confirmation is a new model input and consumes work.
    // Unique source seconds still deduplicate in the original book ledger.
    const key = 'tiered-asr-' + hash([assetRevision, proofs, unit.id, range, modelId])
    const cached = await manager.read(key)
    if (cached) return cached
    await this.automatic.charge(item, unit, 'outro', range, true)
    const pcm = await this.automatic.pcm(unit, range)
    const result = await this.provider.transcribe(stage, pcm, range[1] - range[0], manager.directory)
    if (result.modelId !== modelId) throw Error('Local ASR identity changed')
    const value = { ...result, id: key, unitId: unit.id, kind: 'outro', start: range[0], end: range[1], purpose }
    await manager.write(key, value)
    return value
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
    const window = prepared?.available && prepared.stage === row.transcriptionStage ? prepared.window : Policy.confirmationWindow(row.transcript)
    if (!window.ok) return { overlap: { ok: false, reason: window.reason }, window }
    try {
      const range = [row.range[0] + window.offset, row.range[0] + window.end]
      const clip = await this.annotate({ ...(prepared?.available && prepared.stage === row.transcriptionStage ? prepared.clip : await this.transcript(item, row.unit, range, assetRevision, row.transcriptionStage, 'overlap-boundary-confirmation')), bookId: item.id }, context)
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
    if (!context?.judge) return { ok: false, reason: 'semantic-annotator-unconfigured', stages }
    let prepared = null
    try {
      for (const stage of STAGES) {
        const range = Budget.plan(unit, 'outro'), transcript = await this.annotate({ ...(prepared?.stage === stage ? prepared.full : await this.transcript(item, unit, range, assetRevision, stage)), bookId: item.id }, context)
        const row = { unit, range, transcript, transcriptionStage: stage }; stages.push({ stage, transcript, preparedRecovery: prepared?.stage === stage ? prepared : null })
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
      return { ok: false, reason: 'semantic-evidence-not-confirmed', stages }
    } catch (error) { const budgetBlocked = /budget|limit/i.test(error.message || ''); return { ok: false, reason: budgetBlocked ? 'semantic-analysis-budget-exhausted' : 'semantic-analysis-unavailable', retryable: !budgetBlocked, stages } }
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
        const range = Budget.plan(unit, 'outro'), transcript = await this.annotate({ ...await this.transcript(item, unit, range, assetRevision, stage), bookId: item.id }, context)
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
