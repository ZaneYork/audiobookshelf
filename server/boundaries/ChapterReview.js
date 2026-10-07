const { hash, validate } = require('./contract')
const { logicalUnits } = require('./LogicalUnits')
const Policy = require('./AutomaticPolicy')

function chapters(item, episodeId = null) {
  const model = logicalUnits(item, episodeId)
  return { ...model, units: model.units.map(unit => ({ ...unit, chapterId: hash([item.id, episodeId, unit.kind, unit.metadataId]) })) }
}
async function snapshot(manager, item, manifest, episodeId = null) {
  const model = chapters(item, episodeId), automatic = await manager.read(manager.automatic.key(item))
  const same = automatic?.assetRevision === manifest.assetRevision && automatic.geometryRevision === model.geometryRevision && manager.automatic.configured && automatic.providerModelId === await manager.automatic.providerIdentity()
  const book = await manager.automatic.bookSettings(item)
  const patterns = new Set((same ? automatic.patterns || [] : []).filter(p => Policy.canUse(p, book)).map(p => p.id))
  const semantics = new Set((same ? automatic.semantics || [] : []).filter(p => Policy.canUseSemantic(p, book)).map(p => p.id))
  const currentChapters=new Map(model.units.map(u=>[u.chapterId,u]))
  const merged = manifest.segments.filter(segment=>{if(segment.evidence?.route==='album-rule-v1')return false;if(!segment.chapterId)return true;const unit=currentChapters.get(segment.chapterId);return unit && segment.chapterVersion===unit.version && segment.start>=unit.start && segment.end<=unit.end})
  // Build an interval union once; thousands of chapter rows must not scan all
  // existing markers for every candidate or every displayed chapter.
  const occupied=[]
  for(const segment of [...merged].sort((a,b)=>a.start-b.start)){
    const last=occupied[occupied.length-1]
    if(last && segment.start<last.end)last.end=Math.max(last.end,segment.end)
    else occupied.push({start:segment.start,end:segment.end})
  }
  let cursor=0,acceptedEnd=-1
  if (same) for (const segment of [...automatic.segments || []].sort((a,b)=>a.start-b.start)) {
    if (!patterns.has(segment.evidence?.patternId) && !semantics.has(segment.evidence?.semanticEvidenceId)) continue
    const owner=ownerOf(model.units,segment.start)
    if(!owner || segment.end>owner.end || manifest.chapterEdits?.[owner.chapterId]===owner.version)continue
    while(cursor<occupied.length && occupied[cursor].end<=segment.start)cursor++
    if(segment.start<acceptedEnd || occupied[cursor]?.start<segment.end)continue
    merged.push({...segment,reviewStatus:'approved'});acceptedEnd=segment.end
  }
  merged.sort((a,b)=>a.start-b.start)
  const overlay=manager.albumRules && !episodeId?await manager.albumRules.overlay(item,{...manifest,segments:merged}):{segments:merged}
  const displayed=overlay.segments
  const groups=new Map(model.units.map(u=>[u.id,[]]));for(const segment of displayed){const unit=ownerOf(model.units,segment.start);if(unit)groups.get(unit.id).push(segment)}
  const processed=new Set(same?automatic.processedIds||[]:[]),uncertain=new Set(same?(automatic.semantics||[]).filter(s=>!s.ok).map(s=>s.unitId):[])
  const run = manager.automatic.recognitionRuns?.get(item.id)
  const workflow=!episodeId && manager.bookRecognition?await manager.bookRecognition.status(item,manifest,model):null
  const edgeStates=new Map((workflow?.rows||[]).map(row=>[row.unitId+':'+row.kind,row]))
  return {
    ...manifest, segments: displayed, manifestRevision: hash(overlay.albumRuleRevision?[manifest.assetRevision,manifest.enabled,displayed,overlay.albumRuleRevision]:[manifest.assetRevision,manifest.enabled,displayed]),
    chapterModel: model.state,
    logicalChapters: model.units.map(unit => ({ id: unit.chapterId, unitId: unit.id, version: unit.version, metadataId: unit.metadataId, kind: unit.kind, title: unit.title, sourceName: unit.parts[0]?.track.metadata?.filename || '', start: unit.start, end: unit.end, parts: unit.parts.map(({fileId,start,end,fileStart,fileEnd})=>({fileId,start,end,fileStart,fileEnd})), chapterRevision: hash([manifest.assetRevision,unit.version,groups.get(unit.id),manifest.chapterEdits?.[unit.chapterId]||null]), edgeStates:Object.fromEntries(['intro','outro'].map(kind=>{const locked=manifest.chapterEdits?.[unit.chapterId]===unit.version,present=groups.get(unit.id).some(s=>s.kind===kind&&s.reviewStatus==='approved');return [kind,edgeStates.get(unit.id+':'+kind)||{status:locked?'manual-locked':present?'present':'queued',reason:locked?'manual-locked':present?null:'not-started'}]})), recognitionState: manifest.chapterEdits?.[unit.chapterId]===unit.version ? groups.get(unit.id).length?'reviewed':'no-markers' : groups.get(unit.id).some(s=>s.reviewStatus==='approved')?'marked':same && processed.has(unit.id) ? uncertain.has(unit.id) ? 'uncertain' : groups.get(unit.id).length?'analyzed':'uncertain' : 'pending' })),
    recognition: workflow ? {state:workflow.state,total:workflow.total,completed:workflow.completed,counts:workflow.counts,reason:workflow.reason,round:workflow.round} : run && run.assetRevision === manifest.assetRevision ? { state:run.state,total:run.total,completed:run.completed } : { state:'idle',total:model.units.length,completed:model.units.filter(u=>groups.get(u.id).some(s=>s.reviewStatus==='approved') || manifest.chapterEdits?.[u.chapterId]===u.version || processed.has(u.id)).length }
  }
}
function ownerOf(units,position){let lo=0,hi=units.length;while(lo<hi){const mid=(lo+hi)>>1;if(units[mid].start<=position)lo=mid+1;else hi=mid}const unit=units[lo-1];return unit && position<unit.end?unit:null}
function owned(segments,unit){return segments.filter(s=>s.start>=unit.start && s.start<unit.end)}
async function put(manager,item,input){
  if(!input || Object.keys(input).some(k=>!['chapterId','chapterVersion','assetRevision','expectedChapterRevision','intro','outro'].includes(k)))throw Error('Invalid chapter edit')
  const model=chapters(item),unit=model.units.find(u=>u.chapterId===input.chapterId),source=await manager.sourceEnvelope(item.getTrackList(null),0,true)
  if(!unit || unit.version!==input.chapterVersion || source.assetRevision!==input.assetRevision){const error=Error('Chapter source changed');error.status=409;throw error}
  const replacements=[]
  for(const kind of ['intro','outro']){
    const values=input[kind]===null?[]:Array.isArray(input[kind])?input[kind]:[input[kind]]
    if(values.length>50)throw Error('Too many chapter markers')
    for(const value of values){
    if(!value || !Number.isFinite(value.start) || !Number.isFinite(value.end) || value.start<0 || value.end<=value.start || value.end>unit.end-unit.start)throw Error('Boundary outside chapter')
    replacements.push({id:'chapter-'+hash([unit.chapterId,kind,value.start,value.end]),chapterId:unit.chapterId,chapterVersion:unit.version,unitId:unit.id,kind,start:unit.start+value.start,end:unit.start+value.end,reviewStatus:'approved',evidence:{approval:'manual-chapter-edit'}})
    }
  }
  if(replacements.reduce((n,s)=>n+s.end-s.start,0)>=unit.end-unit.start)throw Error('Cannot skip all chapter content')
  let saved
  const key=manager.key(item.id,null)
  await manager.transact(key,async latest=>{
    const base=latest?.assetRevision===source.assetRevision?latest:{version:1,enabled:true,state:'ready',...source,manifestRevision:'',segments:[]}
    const current=await snapshot(manager,item,base),chapter=current.logicalChapters.find(c=>c.id===unit.chapterId)
    if(input.expectedChapterRevision!==chapter.chapterRevision){const error=Error('Chapter markers changed');error.status=409;throw error}
    const segments=[...current.segments.filter(s=>!owned([s],unit).length),...replacements]
    saved={...validate({...base,enabled:true,segments},source.assetRevision,source.duration),itemId:item.id,episodeId:null,origin:'manual',chapterEdits:{...(base.chapterEdits||{}),[unit.chapterId]:unit.version}}
    manager.generations.set(key,(manager.generations.get(key)||0)+1)
    return saved
  })
  return snapshot(manager,item,saved)
}
module.exports = { chapters, snapshot, put, ownerOf }
