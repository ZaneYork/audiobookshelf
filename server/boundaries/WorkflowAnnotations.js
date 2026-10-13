const {hash}=require('./contract')
// Some providers put the two exact supplied ASR inputs in separate annotate
// actions, or put confirmation under `full`. Resolve by the supplied input ID,
// never by indices, guessed text, or an invented/mutated annotation.
function normalize(answer,payload){
  if(answer?.version!==1 || answer.inputId!==payload.inputId || !Array.isArray(answer.actions) || answer.actions.length>8)throw Error('Invalid workflow response')
  const target=payload.target,slots=new Map(),actions=[];let position=null
  const allowedKeys=new Set([target.key,target.full?.id,target.confirmation?.id].filter(Boolean))
  for(const action of answer.actions){
    if(action.type!=='annotate'){actions.push(action);continue}
    if(!allowedKeys.has(action.key))throw Error('Foreign annotation target')
    if(position===null)position=actions.length
    let fields=0
    for(const field of ['full','confirmation'])if(action[field]!==undefined){
      fields++;const value=action[field],role=['full','confirmation'].find(role=>target[role]?.annotationInput?.inputId===value?.inputId)
      if(!role)throw Error('Annotation input mismatch')
      if(action.key!==target.key&&action.key!==target[role].id)throw Error('Annotation source target mismatch')
      if(slots.has(role)&&hash(slots.get(role))!==hash(value))throw Error('Conflicting duplicate annotation')
      slots.set(role,value)
    }
    if(!fields)throw Error('Empty annotation action')
  }
  if(position!==null){if(!slots.has('full')||!slots.has('confirmation'))throw Error('Incomplete independent annotation pair');actions.splice(position,0,{type:'annotate',key:target.key,full:slots.get('full'),confirmation:slots.get('confirmation')})}
  return {...answer,actions}
}
function validate(answer,payload){
  const normalized=normalize(answer,payload)
  for(const action of normalized.actions){
    if(!['annotate','upsert-rule','remove-rule','upgrade-asr','extend-window','unresolved'].includes(action.type))throw Error('Unsupported workflow action')
    if(['annotate','upgrade-asr','extend-window','unresolved'].includes(action.type)&&action.key!==payload.target.key)throw Error('Foreign workflow target')
    if(action.type==='annotate')for(const role of ['full','confirmation'])require('./SemanticEdgeAnnotation').validate(payload.target[role].annotationInput,action[role])
  }
  return normalized
}
module.exports={normalize,validate}
