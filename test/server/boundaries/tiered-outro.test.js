const assert = require('node:assert/strict')
const Policy = require('../../../server/boundaries/TieredOutroPolicy')
const { TieredOutro } = require('../../../server/boundaries/TieredOutro')
const Budget = require('../../../server/boundaries/WindowBudget')
// Deliberately constructed policy vectors, not ASR quality/gold evidence.
const transcript = (prefix = '正文保留', ending = '本集播讲完毕更多精彩内容请搜索测试') => {
  const words = [...prefix].map((text, i) => ({ text, start: 40 + i * 0.2, end: 40.1 + i * 0.2 }))
  words.push(...[...ending].map((text, i) => ({ text, start: 50 + i * 0.2, end: 50.1 + i * 0.2 })))
  return { realInference: true, alignmentValid: true, words, text: 'display text deliberately differs from units', duration: 60 }
}
const rows = () => ['a', 'b', 'c'].map((unitId) => ({ unitId, transcript: transcript(), acousticStart: 50.2, overlap: { ok: true } }))
const pattern = () => ({ kind: 'outro', acousticVerified: true, negative: false, supportUnitIds: ['a', 'b', 'c'] })
describe('Tiered local outro policy', () => {
  it('places a closing candidate from aligned units and retains the preceding body', () => {
    const c = Policy.cue(transcript()); assert.equal(c.ok, true); assert.equal(c.sourceStart, 50); assert.ok(c.candidateStart > c.precedingBodyEnd)
  })
  it('accepts three aligned independent sources with acoustic/body proof and stable overlap', () => {
    const d = Policy.decide(rows(), pattern()); assert.ok(d.ok); assert.equal(d.boundaries[0].sourceStart, 50.2); assert.ok(d.noUniversalTokenProbabilityClaim)
  })
  it('rejects ending words in quoted story or lyrics context', () => {
    assert.equal(Policy.cue(transcript('他说')).reason, 'quoted-or-story-context')
    assert.equal(Policy.cue(transcript('歌词')).reason, 'quoted-or-story-context')
  })
  it('rejects chapter/body after ending, including excluded terminal units', () => {
    assert.equal(Policy.cue(transcript('正文', '本集播讲完毕第一章')).ok, false)
    const t = transcript(); t.excludedTerminalUnits = [{ text: '第二章' }]; assert.equal(Policy.cue(t).ok, false)
  })
  it('rejects musical repetition or body text without a complete ending cue', () => {
    assert.equal(Policy.cue(transcript('正文', '重复故事没有结束播讲')).ok, false)
    assert.equal(Policy.decide(rows(), null).ok, false)
  })
  it('rejects missing, out-of-source or nonmonotonic alignment', () => {
    const t = transcript(); t.words[0].end = 61; assert.equal(Policy.cue(t).ok, false)
    t.words = [{ text: '本集', start: 2, end: 3 }, { text: '完毕', start: 1, end: 2 }]; assert.equal(Policy.cue(t).ok, false)
  })
  it('rejects two/reused template sources and retains a template prefix before the semantic body boundary', () => {
    assert.equal(Policy.decide(rows().slice(0, 2), pattern()).ok, false)
    const r = rows(); r[2].unitId = 'a'; assert.equal(Policy.decide(r, pattern()).ok, false)
    const r2 = rows(); r2[0].acousticStart = 40.5; const result=Policy.decide(r2, pattern()); assert.equal(result.ok, true); assert.equal(result.boundaries[0].sourceStart,50); assert.equal(result.boundaries[0].preservedAcousticPrefixSeconds,9.5)
  })
  it('maps overlap offset and rejects displaced timestamps', () => {
    const full = transcript(), overlap = { ...full, duration: 18, words: full.words.map(w => ({ ...w, start: w.start - 39, end: w.end - 39 })) }
    assert.equal(Policy.overlapStable(full, overlap, 39).ok, true)
    assert.equal(Policy.overlapStable(full, overlap, 40).ok, false)
  })
  it('rejects opposite/body reuse and unstable overlap', () => {
    const p = pattern(); p.negative = true; assert.equal(Policy.decide(rows(), p).ok, false)
    const r = rows(); r[1].overlap.ok = false; assert.equal(Policy.decide(r, pattern()).reason, 'overlap-confirmation-required')
  })
  it('rejects a shifted ending endpoint even when the first cue timestamp agrees', () => {
    const full=transcript(),offset=39,overlap={...full,duration:18,words:full.words.map(w=>({...w,start:w.start-offset,end:w.end-offset}))}
    const end=Policy.cue(full).sourceEnd
    overlap.words=overlap.words.map(w=>w.end+offset>=end?{...w,start:w.start+.25,end:w.end+.25}:w)
    const result=Policy.overlapStable(full,overlap,offset);assert.equal(result.delta,0);assert.equal(result.ok,false);assert.ok(result.endDelta>.18)
  })
  it('keeps the shared book budget across both models and repeated windows', () => {
    const u = { id: 'a', start: 0, end: 60, eligible: true }
    let ledger = Budget.reserve({}, u, 'outro', [0, 60], true)
    ledger = Budget.reserve(ledger, u, 'outro', [0, 60], true)
    assert.equal(ledger.asrUniqueSeconds, 60); assert.equal(ledger.asrWorkSeconds, 120)
    assert.throws(() => Budget.reserve({ ...ledger, asrWorkSeconds: 1790 }, u, 'outro', [0, 60], true), /budget/)
  })
  it('uses model-specific exact cache and charges before decode/inference', async () => {
    const events = [], cache = new Map()
    const automatic = { manager: { read: async k => cache.get(k), write: async (k,v) => cache.set(k,v), sourceIdentity: { inspect: async () => ({ signature: 'source' }) } }, charge: async () => events.push('reserve'), pcm: async () => { events.push('decode'); return Buffer.alloc(0) } }
    const tiered = new TieredOutro(automatic, {})
    tiered.provider = { identity: async stage => stage, transcribe: async stage => { events.push('infer'); return { modelId: stage } } }
    const u = { id: 'a', parts: [{ fileId: 'file', track: {} }] }
    await tiered.transcript({},u,[0,60],'asset','sensevoice-small'); await tiered.transcript({},u,[0,60],'asset','sensevoice-small')
    assert.deepEqual(events, ['reserve', 'decode', 'infer'])
    await tiered.transcript({},u,[0,60],'asset','paraformer-zh'); assert.equal(events.length, 6)
  })
})

describe('Selective ASR upgrade from LLM quality', () => {
  const fixture = (answers) => {
    const cache = new Map(), calls = [], charges = []
    const manager = { read: async k => cache.get(k), write: async (k,v) => cache.set(k,v), sourceIdentity: { inspect: async () => ({ signature:'source' }) } }
    const automatic = { manager, charge: async (item,unit) => charges.push(unit.id), pcm: async unit => Buffer.from(unit.id) }
    const tiered = new TieredOutro(automatic,{ semanticJudgeIdentity:'quality-fixture', semanticJudge: async data => ({ version:1,inputId:data.inputId,classification:'body',transcriptionQuality:answers[data.units[0].text] || 'adequate',reason:'Constructed quality decision, not real inference.' }) })
    tiered.provider = { identity: async stage => stage, transcribe: async (stage,pcm) => { const unit=pcm.toString();calls.push([stage,unit]);return { modelId:stage,duration:60,alignmentValid:true,words:[{text:unit,start:1,end:2}],text:unit } } }
    const support=['a','b','c'].map(id=>({id,start:0,end:60,eligible:true,parts:[{fileId:id,track:{}}]}))
    return {tiered,support,calls,charges,run:()=>tiered.learn({id:'book'},support,[],null,'asset')}
  }
  it('keeps clearly transcribed body without spending on a larger model', async () => {
    const f=fixture({});const result=await f.run();assert.equal(result.ok,false);assert.equal(result.escalationSkipped,true);assert.equal(f.calls.length,3);assert.ok(f.calls.every(([stage])=>stage==='sensevoice-small'))
  })
  it('upgrades only the low-quality window and reuses both ASR and LLM caches', async () => {
    const f=fixture({b:'low'});const result=await f.run();assert.deepEqual(f.calls,[['sensevoice-small','a'],['sensevoice-small','b'],['sensevoice-small','c'],['paraformer-zh','b']]);assert.equal(result.stages[1].rows.filter(r=>r.reusedSmallModel).length,2)
    await f.run();assert.equal(f.calls.length,4);assert.equal(f.charges.length,4)
  })
  it('upgrades uncertain transcription but does not equate body classification with poor quality', async () => {
    const f=fixture({c:'uncertain'});await f.run();assert.deepEqual(f.calls.at(-1),['paraformer-zh','c']);assert.equal(f.calls.length,4)
  })
  it('does not retry clear ASR just because an annotator is unavailable', async () => {
    const f=fixture({});f.tiered.options.semanticJudge=async()=>{throw Error('Provider unavailable')};await f.run();assert.equal(f.calls.length,3)
  })
  it('upgrades invalid alignment even when the LLM says quality is adequate', async () => {
    const f=fixture({}),original=f.tiered.provider.transcribe;f.tiered.provider.transcribe=async(stage,pcm)=>({...await original(stage,pcm),alignmentValid:!(stage==='sensevoice-small'&&pcm.toString()==='a')});await f.run();assert.deepEqual(f.calls.at(-1),['paraformer-zh','a']);assert.equal(f.calls.length,4)
  })
})
