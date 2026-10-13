// A data-only, album-scoped DSL. No user expression is evaluated as code or regex.
const { pinyin } = require('pinyin-pro')
const { hash } = require('./contract')
const { simplify } = require('./TextNormalization')
const AnchorExpression=require('./AnchorExpression')
const VERSION = 'album-rule-v1'
const normalize = text => [...simplify(String(text).normalize('NFKC'))].filter(c => /[\p{L}\p{N}]/u.test(c)).join('')
const numeric = c => /^[零〇一二三四五六七八九十百千万两亿\d]$/u.test(c)
function tokens(text, mode) { return mode === 'pinyin' ? pinyin(text, { toneType:'none', type:'array', nonZh:'spaced' }) : [...text] }
function collapse(chars, indices) {
  const out=[], map=[]
  for(let i=0;i<chars.length;i++) {
    if(numeric(chars[i])) { let j=i;while(j+1<chars.length && numeric(chars[j+1]) && j-i<15)j++;out.push('#');map.push([indices[i][0],indices[j][1]]);i=j }
    else {out.push(chars[i]);map.push(indices[i])}
  }
  return {chars:out,map}
}
function compile(value, albumId, references, prior = null) {
  const fields=['id','name','kind','expression','mode','referenceIds','version','maxGapSyllables','window'],anchorMode=AnchorExpression.MODES.includes(value?.mode)
  if(!value || Object.keys(value).some(k=>!fields.includes(k)) || !['intro','outro'].includes(value.kind) || !['text','pinyin',...AnchorExpression.MODES].includes(value.mode) || !anchorMode&&value.maxGapSyllables!==undefined || typeof value.expression!=='string' || value.expression.length>1024 || typeof value.name!=='string' || value.name.length>100 || !Array.isArray(value.referenceIds) || !value.referenceIds.length || value.referenceIds.length>8)throw Error('Invalid album rule')
  const refs=value.referenceIds.map(id=>references.find(r=>r.id===id && r.albumId===albumId && r.kind===value.kind && r.approved===true))
  if(refs.some(r=>!r) || refs.some(r=>normalize(r.text).length<(anchorMode?3:12) || !Number.isFinite(r.duration) || r.duration<=0))throw Error('Rule needs approved complete-block references from this album')
  if(anchorMode){
    if(value.window!==undefined&&(!value.window||Object.keys(value.window).some(k=>!['initial','fallback'].includes(k))||!Number.isInteger(value.window.initial)||value.window.initial<1||value.window.initial>180||!Number.isInteger(value.window.fallback)||value.window.fallback!==0&&(value.window.fallback<value.window.initial||value.window.fallback>180)))throw Error('Invalid initial/fallback bounded windows')
    const pattern=AnchorExpression.compile(value.expression,value.mode,value.maxGapSyllables)
    if(!refs.some(ref=>AnchorExpression.occurrences(pattern,[...ref.text].map(text=>({text}))).length))throw Error('Anchor does not occur in an approved same-album complete block')
    const identity={name:value.name.trim(),kind:value.kind,expression:pattern.expression,mode:value.mode,referenceIds:[...new Set(value.referenceIds)],maxGapSyllables:pattern.maxGap,...(value.window?{window:{...value.window}}:{})},id=value.id||'rule-'+hash([albumId,value.kind,pattern.expression,value.mode,pattern.maxGap]).slice(0,24)
    if(typeof id!=='string'||!/^[a-zA-Z0-9_-]{1,100}$/.test(id))throw Error('Invalid rule ID')
    const priorIdentity=prior&&Object.fromEntries(Object.keys(identity).map(k=>[k,prior[k]])),version=prior&&hash(identity)===hash(priorIdentity)?prior.version:(prior?.version||0)+1
    return {id,version,albumId,...identity,engineVersion:VERSION,pattern,parts:pattern.patterns.map(p=>[{tokens:p.map(a=>a.gap?'*':a.choices.join('|')),number:false}]),references:refs}
  }
  const variants=value.expression.split('||').map(s=>s.trim())
  if(!variants.length || variants.length>6 || variants.some(s=>!s))throw Error('Invalid alternatives')
  const parts=variants.map(v=>{
    const anchors=v.split('>>').map(s=>s.trim())
    if(anchors.length>2 || anchors.some(a=>!a || /[\[\]()*?^$\\<>|]/u.test(a.replaceAll('{{number}}','')) || /[{}]/u.test(a.replaceAll('{{number}}',''))))throw Error('Only literals, ||, >> and {{number}} are supported')
    if(anchors.some(a=>normalize(a.replaceAll('{{number}}','')).length<(anchors.length===2?6:12)))throw Error('Anchor is too short')
    return anchors.map(a=>{
      const number=a.includes('{{number}}'),plain=normalize(a.replaceAll('{{number}}','PLACEHOLDER'))
      const normalized=plain.replaceAll('placeholder','#')
      return {text:normalized,number,tokens:tokens(normalized,value.mode)}
    })
  })
  const expression=variants.join(' || '),id=value.id || 'rule-'+hash([albumId,value.kind,expression,value.mode]).slice(0,24)
  if(typeof id!=='string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(id))throw Error('Invalid rule ID')
  const identity={name:value.name.trim(),kind:value.kind,expression,mode:value.mode,referenceIds:[...new Set(value.referenceIds)]}
  const version=prior && hash(identity)===hash({name:prior.name,kind:prior.kind,expression:prior.expression,mode:prior.mode,referenceIds:prior.referenceIds})?prior.version:(prior?.version||0)+1
  return {id,version,albumId,...identity,engineVersion:VERSION,parts,references:refs}
}
function distance(a,b) {
  let row=Array.from({length:b.length+1},(_,i)=>i)
  for(let i=0;i<a.length;i++){const next=[i+1];for(let j=0;j<b.length;j++)next[j+1]=Math.min(next[j]+1,row[j+1]+1,row[j]+(a[i]===b[j]?0:1));row=next}
  return row[b.length]
}
// Bounded approximate substring search; word boundaries always come from ASR.
function occurrences(pattern, stream, mode) {
  const {chars,map}=pattern.number?collapse(stream.chars,stream.map):stream,t=tokens(chars.join(''),mode),p=pattern.tokens
  if(p.length>256 || t.length>1600)return []
  let row=new Array(t.length+1).fill(0),starts=Array.from({length:t.length+1},(_,i)=>i)
  for(let i=0;i<p.length;i++) {
    const next=[i+1],ns=[0]
    for(let j=0;j<t.length;j++){
      const candidates=[[row[j]+(p[i]===t[j]?0:1),starts[j]],[row[j+1]+1,starts[j+1]],[next[j]+1,ns[j]]]
      candidates.sort((a,b)=>a[0]-b[0]);next[j+1]=candidates[0][0];ns[j+1]=candidates[0][1]
    }
    row=next;starts=ns
  }
  const hits=[]
  for(let j=1;j<=t.length;j++){
    const begin=starts[j],score=1-row[j]/Math.max(p.length,j-begin)
    if(score<(mode==='pinyin'?.94:.9) || begin>=j || !map[begin] || !map[j-1])continue
    const first=map[begin][0],last=map[j-1][1]
    if(begin>0 && map[begin-1][1]===first || j<map.length && map[j][0]===last)continue
    if(!hits.some(h=>h.first===first&&h.last===last))hits.push({first,last,score})
  }
  // Keep overlapping alternatives until complete-block/body guards run. A tie
  // between a substituted last syllable and a deleted last syllable must not
  // discard the physically complete closing before its terminal check.
  return hits.sort((a,b)=>b.score-a.score || (b.last-b.first)-(a.last-a.first)).slice(0,128)
}
function stream(words) { const chars=[],map=[];words.forEach((w,i)=>{for(const c of normalize(w.text||w.word||'')){chars.push(c);map.push([i,i])}});return {chars,map} }
function negativeHit(rule,texts){return !rule.pattern&&(texts||[]).some(text=>anchors(rule,{words:[...normalize(text)].map(text=>({text,start:0,end:1})),start:0}).length>0)}
function validTranscript(t,unit) {
  if(!t?.realInference || !require('./AlignmentEvidence').inspectable(t) || !t.id || !t.modelId || !t.words?.length || t.words.length>1600 || t.unitId!==unit.id || ![t.start,t.end,t.duration].every(Number.isFinite) || Math.abs(t.end-t.start-t.duration)>.02 || t.start<unit.start-.02 || t.end>unit.end+.25 || t.alignmentComplete===false && !require('./AlignmentEvidence').scoped(t) && !t.excludedInitialUnits?.length && !t.excludedTerminalUnits?.length)return false
  let end=0;for(const w of t.words){if(!Number.isFinite(w.start)||!Number.isFinite(w.end)||w.start<end-1e-6||w.end<=w.start||w.end>t.duration)return false;end=w.end}return true
}
function anchors(rule,t) {
  if(rule.pattern)return AnchorExpression.occurrences(rule.pattern,t.words||[]).map(h=>({...h,text:t.words.slice(h.first,h.last+1).map(w=>w.text||w.word).join(''),start:t.start+t.words[h.first].start,end:t.start+t.words[h.last].end}))
  const s=stream(t.words||[]),all=[]
  for(const variant of rule.parts) {
    const a=occurrences(variant[0],s,rule.mode)
    if(variant.length===1)all.push(...a)
    else for(const left of a)for(const right of occurrences(variant[1],s,rule.mode))if(right.first>left.last && right.last-left.first<350)all.push({first:left.first,last:right.last,score:Math.min(left.score,right.score)})
  }
  return all.map(h=>({...h,text:t.words.slice(h.first,h.last+1).map(w=>w.text||w.word).join(''),start:t.start+t.words[h.first].start,end:t.start+t.words[h.last].end}))
}
function candidate(rule,t,unit,negativeTexts=[]) {
  if(!validTranscript(t,unit))return {ok:false,reason:'invalid-or-incomplete-real-alignment'}
  if(rule.kind==='outro' && t.excludedTerminalUnits?.length)return {ok:false,reason:'unrecognized-terminal-unit-preserved'}
  if(rule.pattern){const found=anchors(rule,t);return {ok:false,anchorHits:found.length,reason:found.length?'anchor-needs-complete-non-body-proof':'no-anchor-pattern-hit',blocks:found.length?['complete-non-body-proof-required']:[]}}
  const found=anchors(rule,t),accepted=[],blocks=new Set()
  for(const h of found) {
    const body=rule.kind==='intro'?t.words[h.last+1]:t.words[h.first-1]
    if(!body || rule.kind==='outro' && h.last!==t.words.length-1){blocks.add('adjacent-body-or-terminal-completeness');continue}
    if(!require('./AlignmentEvidence').boundary(t,h.first,h.last,rule.kind)){blocks.add('unsupported-candidate-or-adjacent-body');continue}
    const preservation=require('./SemanticEdgeAnnotation').preservationIssue(t,{firstWord:h.first,lastWord:h.last},rule.kind);if(preservation){blocks.add(preservation);continue}
    const duration=h.end-h.start
    if(duration<1 || duration>90 || duration>(unit.end-unit.start)*.45){blocks.add('block-duration-or-chapter-body-limit');continue}
    const reference=rule.references.map(ref=>{const a=tokens(normalize(h.text),rule.mode),b=tokens(normalize(ref.text),rule.mode);return {ref,score:1-distance(a,b)/Math.max(a.length,b.length)}}).sort((a,b)=>b.score-a.score)[0]
    if(!reference || reference.score<.8 || duration>reference.ref.duration*1.6+2){blocks.add('complete-reference-disagreement');continue}
    // A welcome quoted after narrative is not a chapter opening. A confirmed
    // cold-open reference can preserve its own preceding body, but that body
    // arrangement is not generalized to unreviewed chapters by pronunciation.
    if(rule.kind==='intro' && h.first>0 && !rule.references.some(r=>r.unitId===unit.id)){blocks.add('opening-after-body-needs-chapter-context-proof');continue}
    if(require('./AutomaticPolicy').disallowed(h.text)){blocks.add('body-preservation-negative');continue}
    const ht=tokens(normalize(h.text),rule.mode),rt=tokens(normalize(reference.ref.text),rule.mode),n=Math.min(8,ht.length,rt.length)
    if(distance(ht.slice(0,n),rt.slice(0,n))/n>.25 || distance(ht.slice(-n),rt.slice(-n))/n>.25){blocks.add('complete-block-prefix-or-suffix-disagreement');continue}
    if(negativeHit(rule,negativeTexts))return {ok:false,reason:'same-album-body-or-opposite-edge-negative-hit',anchorHits:found.length,blocks:['same-album-body-or-opposite-edge-negative-hit']}
    accepted.push({...h,referenceId:reference.ref.id,fullBlockScore:reference.score,bodyStart:t.start+body.start,bodyEnd:t.start+body.end,firstWord:h.first,lastWord:h.last})
  }
  const best=[]
  for(const hit of accepted.sort((a,b)=>b.score-a.score || (b.last-b.first)-(a.last-a.first)))if(!best.some(h=>hit.first<=h.last && h.first<=hit.last))best.push(hit)
  if(best.length!==1)return {ok:false,reason:best.length?'ambiguous-rule-hit':'no-safe-complete-block-hit',anchorHits:found.length,blocks:[...blocks]}
  return {ok:true,...best[0]}
}
function covers(ranges,start,end,unit,transcriptIds) {
  if(end-start<.002)return true
  let cursor=start
  for(const r of (ranges||[]).filter(r=>r.unitId===unit.id && r.unitVersion===unit.version && ['silence-measured','human-reviewed-non-body','audio-verified-non-speech'].includes(r.method) && r.evidenceId && r.transcriptIds?.every(id=>transcriptIds.includes(id)) && [r.start,r.end].every(Number.isFinite) && r.start>=unit.start && r.end<=unit.end && r.end>r.start).sort((a,b)=>a.start-b.start)){
    if(r.end<=cursor)continue;if(r.start>cursor+.002)return false;cursor=Math.max(cursor,r.end);if(cursor>=end-.002)return true
  }
  return false
}
function expand(kind,anchor,unit,proof) {
  let start=anchor.start,end=anchor.end;const reasons=[],ids=[proof.fullTranscriptId,proof.confirmationTranscriptId]
  // Transcription gaps are never proof of silence, music or absent body.
  if(kind==='intro') {
    if(proof.firstWord===0 && proof.windowStart<=unit.start+.02 && covers(proof.nonBodyRanges,unit.start,start,unit,ids)){start=unit.start;reasons.push('chapter-leading-audio-verified-non-body')}
    if(covers(proof.nonBodyRanges,end,proof.bodyStart,unit,ids)){end=proof.bodyStart;reasons.push('verified-gap-before-body')}
  } else {
    if(covers(proof.nonBodyRanges,proof.bodyEnd,start,unit,ids)){start=proof.bodyEnd;reasons.push('verified-gap-after-body')}
    if(proof.lastWord===proof.wordCount-1 && proof.windowEnd>=unit.end-.25 && covers(proof.nonBodyRanges,end,unit.end,unit,ids)){end=unit.end;reasons.push('chapter-trailing-audio-verified-non-body')}
  }
  return {start,end,reasons,anchor:{...anchor},nonBodyEvidenceIds:(proof.nonBodyRanges||[]).filter(r=>r.start<end && r.end>start).map(r=>r.evidenceId)}
}
function match(rule,full,confirmation,unit,options={}) {
  if(rule.pattern)return matchAnchor(rule,full,confirmation,unit,options)
  const a=candidate(rule,full,unit,options.negativeTexts),b=candidate(rule,confirmation,unit,options.negativeTexts)
  const fail=reason=>({ok:false,route:VERSION,ruleId:rule.id,ruleVersion:rule.version,mode:rule.mode,reason,textMatched:a.ok||a.anchorHits>0,candidateBlockReasons:a.ok?b.blocks||[]:a.blocks||[]})
  if(!a.ok)return fail(a.reason);if(!b.ok)return fail('independent-confirmation-'+b.reason)
  if(full.id===confirmation.id || full.modelId!==confirmation.modelId || confirmation.start<full.start-.02 || confirmation.end>full.end+.02 || !(rule.kind==='intro'?Math.abs(full.start-confirmation.start)<=.02 && full.end-confirmation.end>=.5:Math.abs(full.end-confirmation.end)<=.02 && confirmation.start-full.start>=.5))return fail('confirmation-not-distinct-contained-source-input')
  const delta=Math.max(Math.abs(a.start-b.start),Math.abs(a.end-b.end),Math.abs(a.bodyStart-b.bodyStart),Math.abs(a.bodyEnd-b.bodyEnd))
  if(delta>.18)return fail('independent-boundary-disagrees')
  const anchor={start:Math.max(a.start,b.start),end:Math.min(a.end,b.end)},proof={fullTranscriptId:full.id,confirmationTranscriptId:confirmation.id,windowStart:full.start,windowEnd:full.end,firstWord:full.excludedInitialUnits?.length || confirmation.excludedInitialUnits?.length?-1:a.firstWord,lastWord:a.lastWord,wordCount:full.words.length,bodyStart:Math.min(a.bodyStart,b.bodyStart),bodyEnd:Math.max(a.bodyEnd,b.bodyEnd),nonBodyRanges:options.nonBodyRanges||[]}
  const range=expand(rule.kind,anchor,unit,proof)
  if(range.start<unit.start || range.end>unit.end || range.end<=range.start || rule.kind==='intro' && unit.end-range.end<10 || rule.kind==='outro' && range.start-unit.start<10)return fail('range-outside-chapter-or-body-context')
  return {ok:true,policy:VERSION,route:VERSION,kind:rule.kind,mode:rule.mode,textMatched:true,ruleId:rule.id,ruleVersion:rule.version,albumId:rule.albumId,engineVersion:VERSION,start:range.start,end:range.end,windowStart:0,text:a.text,fullTranscriptId:full.id,confirmationTranscriptId:confirmation.id,referenceId:a.referenceId,score:Math.min(a.score,b.score),fullBlockScore:a.fullBlockScore,boundaryDelta:delta,anchor:range.anchor,boundaryProof:{...proof,nonBodyRanges:undefined},extensionReasons:range.reasons,nonBodyEvidenceIds:range.nonBodyEvidenceIds,bodyNegative:true,independentConfirmed:true,unitId:unit.id,unitVersion:unit.version}
}
function matchAnchor(rule,full,confirmation,unit,options){
  const found=validTranscript(full,unit)?anchors(rule,full):[],fail=reason=>({ok:false,route:VERSION,ruleId:rule.id,ruleVersion:rule.version,mode:rule.mode,reason,textMatched:found.length>0,candidateBlockReasons:found.length?['complete-non-body-proof-required']:[]}),saved=options.independentReview
  if(!found.length)return fail('no-anchor-pattern-hit')
  if(!saved||saved.unitVersion!==unit.version||saved.fullTranscriptId!==full.id||saved.confirmationTranscriptId!==confirmation?.id||!validTranscript(confirmation,unit))return fail('anchor-needs-complete-non-body-proof')
  if([saved.fullAnnotation,saved.confirmationAnnotation].some(a=>a?.quality?.context!=='adequate'))return fail('anchor-needs-adequate-chapter-context')
  const Edge=require('./SemanticEdgeAnnotation'),Decision=require('./SemanticEdgeDecision');let decision,a,b
  try{decision=Decision.decide({transcript:full,annotation:saved.fullAnnotation,judgeIdentity:saved.judgeIdentity},{transcript:confirmation,annotation:saved.confirmationAnnotation,judgeIdentity:saved.judgeIdentity},rule.kind);a=Edge.candidate(full,saved.fullAnnotation,rule.kind);b=Edge.candidate(confirmation,saved.confirmationAnnotation,rule.kind)}catch{return fail('invalid-independent-complete-block-proof')}
  if(!decision.ok||!a||!b)return fail('independent-complete-block-not-confirmed')
  const inside=(hit,annotation)=>hit.first>=annotation.firstWord&&hit.last<=annotation.lastWord,aa=found.filter(h=>inside(h,saved.fullAnnotation)),bb=anchors(rule,confirmation).filter(h=>inside(h,saved.confirmationAnnotation))
  const pairs=aa.flatMap(left=>bb.filter(right=>Math.min(left.end,right.end)-Math.max(left.start,right.start)>.1).map(right=>({left,right}))).sort((x,y)=>Math.min(y.left.score,y.right.score)-Math.min(x.left.score,x.right.score))
  if(!pairs.length)return fail('anchor-not-within-both-confirmed-non-body-blocks')
  const {left,right}=pairs[0],first=saved.fullAnnotation.firstWord,last=saved.fullAnnotation.lastWord
  if(rule.kind==='intro'&&first>0&&!rule.references.some(r=>r.unitId===unit.id&&r.transcriptId===full.id))return fail('anchor-after-body-needs-scoped-complete-reference')
  if(rule.kind==='outro'&&last!==full.words.length-1||require('./AutomaticPolicy').disallowed(decision.text))return fail('complete-block-body-preservation-veto')
  const proof={fullTranscriptId:full.id,confirmationTranscriptId:confirmation.id,windowStart:full.start,windowEnd:full.end,firstWord:full.excludedInitialUnits?.length||confirmation.excludedInitialUnits?.length?-1:first,lastWord:last,wordCount:full.words.length,bodyStart:Math.min(a.adjacentBodyStart??unit.end,b.adjacentBodyStart??unit.end),bodyEnd:Math.max(a.adjacentBodyEnd??unit.start,b.adjacentBodyEnd??unit.start),nonBodyRanges:options.nonBodyRanges||[]},range=expand(rule.kind,{start:decision.start,end:decision.end},unit,proof)
  if(range.start<unit.start||range.end>unit.end||range.end<=range.start||(rule.kind==='intro'?unit.end-range.end:range.start-unit.start)<10)return fail('range-outside-chapter-or-body-context')
  return {ok:true,policy:VERSION,route:VERSION,recognitionRoute:'bounded-anchor-independent-block-v1',kind:rule.kind,mode:rule.mode,textMatched:true,ruleId:rule.id,ruleVersion:rule.version,albumId:rule.albumId,engineVersion:VERSION,start:range.start,end:range.end,windowStart:0,text:decision.text,fullTranscriptId:full.id,confirmationTranscriptId:confirmation.id,referenceId:rule.references.find(ref=>AnchorExpression.occurrences(rule.pattern,[...ref.text].map(text=>({text}))).length).id,score:Math.min(left.score,right.score),fullBlockScore:decision.textSimilarity,anchor:{start:Math.max(left.start,right.start),end:Math.min(left.end,right.end)},completeBlock:{start:decision.start,end:decision.end},anchorEvidence:{full:{firstWord:left.first,lastWord:left.last,syllableEdits:left.syllableEdits,gapSyllables:left.gapSyllables},confirmation:{firstWord:right.first,lastWord:right.last,syllableEdits:right.syllableEdits,gapSyllables:right.gapSyllables}},boundaryProof:{...proof,nonBodyRanges:undefined},extensionReasons:range.reasons,nonBodyEvidenceIds:range.nonBodyEvidenceIds,bodyNegative:true,independentConfirmed:true,unitId:unit.id,unitVersion:unit.version}
}
module.exports={VERSION,normalize,compile,anchors,candidate,match,expand,validTranscript,negativeHit}
