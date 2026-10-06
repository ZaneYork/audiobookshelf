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
  async learn(item, support, windows, pattern, assetRevision) {
    const stages = []
    const context = this.options.semanticJudge ? { judge: this.options.semanticJudge, identity: this.options.semanticJudgeIdentity } : await this.automatic.manager.llm?.context()
    let firstRows = null
    const needsUpgrade = row => !row.transcript.alignmentValid || ['low','uncertain'].includes(row.transcript.semanticAnnotation?.transcriptionQuality) || row.overlap?.ok === false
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
          // Include previous body context and the entire closing cue. A fixed
          // maximum12s confirmation never becomes a whole-track ASR retry.
          const offset = Math.max(0, c.sourceStart - 4), end = Math.min(row.transcript.duration, offset + 12)
          if (c.sourceEnd > end) { row.overlap = { ok: false, reason: 'cue-exceeds-confirmation-window' }; continue }
          const clip = await this.annotate({ ...await this.transcript(item, row.unit, [row.range[0] + offset, row.range[0] + end], assetRevision, row.transcriptionStage, 'overlap-boundary-confirmation'), bookId: item.id }, context)
          row.overlap = { ...Policy.overlapStable(row.transcript, clip, offset), transcriptId: clip.id, offset }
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
