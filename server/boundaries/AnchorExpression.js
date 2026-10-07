// Data-only anchor expressions: token OR, bounded gaps and literal Han groups.
// No user expression is passed to RegExp or evaluated as code.
const {pinyin}=require('pinyin-pro'),{simplify}=require('./TextNormalization')
const MODES=['syllables','han-pattern'],DEFAULT_GAP=12,MAX_GAP=32
const han=c=>/\p{Script=Han}/u.test(c),digits='零一二三四五六七八九'
function syllable(s){return s.toLowerCase().replace(/u:|[üǖǘǚǜ]/g,'v').normalize('NFD').replace(/\p{M}/gu,'').replace(/[1-5]$/,'')}
function plain(s){return [...simplify(String(s).normalize('NFKC'))].filter(c=>/[\p{L}\p{N}]/u.test(c)).map(c=>/\d/.test(c)?digits[Number(c)]:c.toLowerCase()).join('')}
function compile(expression,mode,maxGap=DEFAULT_GAP){
 if(!MODES.includes(mode)||!Number.isInteger(maxGap)||maxGap<0||maxGap>MAX_GAP||typeof expression!=='string'||expression.length>1024)throw Error('Invalid bounded anchor expression')
 const variants=expression.split('||').map(s=>s.trim());if(!variants.length||variants.length>8||variants.some(s=>!s))throw Error('Invalid anchor alternatives')
 const patterns=variants.map(value=>{
  if(mode==='syllables')return value.split(/\s+/).map(slot=>{
   if(slot==='*')return {gap:true}
   const choices=slot.split('|').map(syllable);if(choices.some(c=>!/^[a-zv]{1,12}$/.test(c))||choices.length>16)throw Error('Use whitespace syllable slots, slot OR and bounded *')
   return {choices:[...new Set(choices)]}
  })
  const result=[];for(let i=0;i<value.length;){const c=value[i++];if(c==='*'){result.push({gap:true});continue}if(c==='('){const end=value.indexOf(')',i);if(end<0)throw Error('Unclosed literal group');const choices=value.slice(i,end).split('|').map(plain);if(choices.length<2||choices.length>16||choices.some(s=>[...s].length!==1))throw Error('Han groups contain single literal alternatives');result.push({choices:[...new Set(choices)]});i=end+1;continue}if(/[)|\[\]{}?^$\\.+<>]/u.test(c))throw Error('Only Han literals, single-character groups, || and bounded * are supported');const chars=plain(c);for(const char of chars)result.push({choices:[char]})}return result
 })
 if(patterns.some(p=>p.length>128||p.filter(a=>!a.gap).length<2||p.filter(a=>a.gap).length>3||p[0]?.gap||p.some((a,i)=>a.gap&&p[i-1]?.gap)))throw Error('Anchor needs at least two literal slots and at most three separated bounded gaps')
 return {mode,maxGap,patterns,expression:variants.join(' || ')}
}
function stream(words,mode){const tokens=[],map=[];words.forEach((word,index)=>{for(const c of plain(word.text||word.word||'')){const values=mode==='syllables'?(han(c)?pinyin(c,{toneType:'none',type:'array'}):[c]):[c];for(const v of values){tokens.push(mode==='syllables'?syllable(v):v);map.push(index)}}});return {tokens,map}}
function close(a,b){if(a===b)return true;if(Math.abs(a.length-b.length)>1)return false;let i=0,j=0,edits=0;while(i<a.length&&j<b.length){if(a[i]===b[j]){i++;j++;continue}if(++edits>1)return false;if(a.length>b.length)i++;else if(a.length<b.length)j++;else{i++;j++}}return edits+(a.length-i)+(b.length-j)<=1}
function occurrences(pattern,words){
 const s=stream(words,pattern.mode);if(s.tokens.length>1600)return [];const hits=[]
 for(const slots of pattern.patterns){const literals=slots.filter(x=>!x.gap).length,allowEdit=pattern.mode==='syllables'&&literals>=5?Math.min(2,Math.floor(literals/4)):0
  for(let begin=0;begin<s.tokens.length;begin++){
   const queue=[[0,begin,0,0]],seen=new Set();let work=0
   while(queue.length&&work++<12000){const [at,pos,edits,gaps]=queue.pop(),key=[at,pos,edits,gaps].join(':');if(seen.has(key))continue;seen.add(key)
    if(at===slots.length){if(pos>begin){const first=s.map[begin],last=s.map[pos-1];hits.push({first,last,score:1-edits/literals,syllableEdits:edits,gapSyllables:gaps,matchedSlots:literals,sourceTokenStart:begin,sourceTokenEnd:pos})}continue}
    const atom=slots[at];if(atom.gap){for(let n=0;n<=pattern.maxGap&&pos+n<=s.tokens.length;n++)queue.push([at+1,pos+n,edits,gaps+n]);continue}
    if(pos<s.tokens.length){const exact=atom.choices.includes(s.tokens[pos]);if(exact||edits<allowEdit&&atom.choices.some(c=>close(c,s.tokens[pos])))queue.push([at+1,pos+1,edits+(exact?0:1),gaps])}
    // Up to two missing/extra/near phonetic syllables, scaled by anchor length.
    // anchors. Full non-body range still needs separate independent proof.
    if(edits<allowEdit&&at>0){queue.push([at+1,pos,edits+1,gaps]);if(pos<s.tokens.length)queue.push([at,pos+1,edits+1,gaps])}
   }
  }
 }
 const unique=new Map();for(const h of hits.sort((a,b)=>b.score-a.score||a.gapSyllables-b.gapSyllables||a.first-b.first)){const key=h.first+':'+h.last;if(!unique.has(key))unique.set(key,h)}return [...unique.values()].slice(0,128)
}
module.exports={MODES,DEFAULT_GAP,MAX_GAP,syllable,plain,compile,occurrences,stream}
