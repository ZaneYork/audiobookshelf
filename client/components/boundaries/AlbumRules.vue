<template>
  <div class="album-rules mb-4">
    <div class="flex gap-2 flex-wrap items-center"><ui-btn v-if="state && state.canUndo" small :disabled="busy || disabled || proposing" @click="undo">{{ $strings.BoundaryRuleUndo }}</ui-btn><span v-if="busy || proposing" class="text-sm" role="status">{{ $strings.BoundaryRuleWorking }}</span></div>
    <p class="text-xs text-gray-400 my-2">{{ $strings.BoundaryRuleHelp }}</p>
    <p v-if="error" role="alert" class="text-sm text-red-400 my-2">{{ error }}</p>
    <details v-if="state" :open="rules.length > 0" class="rule-editor"><summary class="text-sm cursor-pointer">{{ $strings.BoundaryRuleAlbum }} · {{ rules.length }}</summary>
      <ui-btn small :disabled="busy || disabled || proposing" @click="propose">{{ $strings.BoundaryRuleLearn }}</ui-btn>
      <div v-for="(rule,index) in rules" :key="rule.id || index" class="rule-row py-3 border-b border-gray-600">
        <div class="flex gap-2 items-center flex-wrap"><label class="text-xs">{{ $strings.BoundaryRuleName }}<input v-model="rule.name" maxlength="100" :disabled="busy || disabled || proposing" @input="invalidate" /></label><select v-model="rule.mode" :disabled="busy || disabled || proposing" :aria-label="$strings.BoundaryRuleMode" @change="changeMode(rule)"><option value="pinyin">{{ $strings.BoundaryRulePinyin }}</option><option value="text">{{ $strings.BoundaryRuleText }}</option><option value="syllables">{{ $strings.BoundaryRuleSyllables }}</option><option value="han-pattern">{{ $strings.BoundaryRuleHanPattern }}</option></select><span class="text-sm">{{ $strings[rule.kind === 'intro' ? 'BoundaryIntro' : 'BoundaryOutro'] }}</span><ui-btn small :disabled="busy || disabled || proposing" @click="remove(index)">{{ $strings.ButtonRemove }}</ui-btn></div>
        <label class="block text-xs mt-2">{{ $strings.BoundaryRuleExpression }}<textarea v-model="rule.expression" rows="3" maxlength="1024" :disabled="busy || disabled || proposing" @input="invalidate" /></label>
        <div v-if="isAnchor(rule)" class="text-xs mt-2 flex flex-wrap gap-2 items-center"><label>{{ $strings.BoundaryRuleGap }}<input v-model.number="rule.maxGapSyllables" type="number" min="0" max="64" class="gap-limit" :disabled="busy || disabled || proposing" @input="invalidate" /></label><details><summary>{{ $strings.BoundaryRuleWindow }}</summary><label>{{ $strings.BoundaryRuleInitial }}<input :value="rule.window ? rule.window.initial : 60" type="number" min="1" max="180" :disabled="busy || disabled || proposing" @change="windowChange(rule,'initial',$event)" /></label><label>{{ $strings.BoundaryRuleFallback }}<input :value="rule.window ? rule.window.fallback : 0" type="number" min="0" max="180" :disabled="busy || disabled || proposing" @change="windowChange(rule,'fallback',$event)" /></label></details></div>
      </div>
      <div class="flex gap-2 flex-wrap my-3"><ui-btn v-for="kind in ['intro','outro']" :key="kind" small :disabled="busy || disabled || proposing || !references(kind).length" @click="add(kind)">{{ $strings.BoundaryRuleAdd }} · {{ $strings[kind === 'intro' ? 'BoundaryIntro' : 'BoundaryOutro'] }}</ui-btn><ui-btn small :disabled="busy || disabled || proposing" @click="preview">{{ $strings.BoundaryRulePreview }}</ui-btn><ui-btn v-if="result" small :disabled="busy || disabled || proposing || previewStale" @click="apply">{{ $strings.BoundaryRuleApply }}</ui-btn></div>
      <p class="text-xs text-gray-400">{{ $strings.BoundaryRuleSyntax }}</p>
      <div v-if="result" class="my-3" aria-live="polite"><p class="text-sm">{{ $strings.BoundaryRuleMatched }} {{ result.counts.matched }} · {{ $strings.BoundaryRuleUncovered }} {{ result.counts.uncovered }} · {{ $strings.BoundaryRuleConflicts }} {{ result.counts.conflicts }}</p>
        <ol class="rule-preview"><li v-for="row in previewRows" :key="row.key" class="py-2 border-b border-gray-600 text-sm"><div>{{ row.title }} · {{ $strings[row.kind === 'intro' ? 'BoundaryIntro' : 'BoundaryOutro'] }} · {{ $strings['BoundaryRuleStatus_'+row.status] || row.status }}</div><template v-if="row.match"><label v-if="row.status==='matched'" class="block text-xs my-2"><input v-model="approvals[row.key]" type="checkbox" :disabled="busy || disabled || proposing" @change="previewStale=true" /> {{ $strings.BoundaryRuleConfirmGaps }}</label><div v-if="row.match.anchor" class="text-xs font-mono">{{ $strings.BoundaryRuleAnchor }} {{ time(row.match.anchor.start) }}–{{ time(row.match.anchor.end) }}</div><div v-if="row.match.range" class="text-xs font-mono">{{ $strings.BoundaryRuleRange }} {{ time(row.match.range.start) }}–{{ time(row.match.range.end) }}</div><div class="text-xs text-gray-400">{{ ruleName(row.match.ruleId) }} · v{{ row.match.ruleVersion || 1 }} · {{ (row.match.extensionReasons || []).map(reason=>$strings['BoundaryRuleReason_'+reason] || reason).join(' · ') || $strings.BoundaryRuleNoExpansion }}</div></template></li></ol>
        <nav v-if="result.rows.length>20" class="flex gap-2 items-center justify-center mt-2"><ui-btn small :disabled="page===0" @click="page--">{{ $strings.ButtonPrevious }}</ui-btn><span class="text-xs">{{ page+1 }} / {{ Math.ceil(result.rows.length/20) }}</span><ui-btn small :disabled="(page+1)*20>=result.rows.length" @click="page++">{{ $strings.ButtonNext }}</ui-btn></nav>
      </div>
    </details>
  </div>
</template>
<script>
export default {
  props:{itemId:{type:String,required:true},disabled:Boolean},
  data(){return {state:null,rules:[],result:null,page:0,busy:false,error:'',generation:0,proposing:false,poll:null,previewStale:false,approvals:{}}},
  computed:{endpoint(){return `/api/items/${encodeURIComponent(this.itemId)}/boundary-rules`},previewRows(){return this.result?.rows.slice(this.page*20,(this.page+1)*20)||[]}},
  watch:{itemId(){this.generation++;this.state=null;this.rules=[];this.proposing=false;this.busy=false;this.invalidate();this.load()}},
  methods:{
    time(value){const n=Math.max(0,Number(value)||0);return `${Math.floor(n/60)}:${(n%60).toFixed(2).padStart(5,'0')}`},
    ruleName(id){return this.rules.find(r=>r.id===id)?.name || id},
    references(kind){return (this.state?.references||[]).filter(r=>r.kind===kind)},
    isAnchor(rule){return ['syllables','han-pattern'].includes(rule.mode)},
    changeMode(rule){if(this.isAnchor(rule))this.$set(rule,'maxGapSyllables',rule.maxGapSyllables ?? 12);else{this.$delete(rule,'maxGapSyllables');this.$delete(rule,'window')}this.invalidate()},
    windowChange(rule,field,event){this.$set(rule,'window',{initial:60,fallback:0,...rule.window,[field]:Number(event.target.value)});this.invalidate()},
    invalidate(){this.result=null;this.page=0;this.previewStale=false;this.approvals={}},
    remove(index){this.rules.splice(index,1);this.invalidate()},
    add(kind){this.rules.push({name:this.$strings[kind==='intro'?'BoundaryIntro':'BoundaryOutro'],kind,mode:'pinyin',expression:'',referenceIds:this.references(kind).slice(0,3).map(r=>r.id)});this.invalidate()},
    fail(error){this.error=error.response?.status===409?this.$strings.BoundarySourceConflict:this.$strings.BoundaryRuleError},
    async load(){const generation=this.generation;try{const {data}=await this.$axios.get(this.endpoint);if(generation===this.generation){this.state=data;if(this.proposing && data.proposal?.state==='complete'){this.proposing=false;this.rules=data.proposal.result.rules||[];if(!this.rules.length)this.error=this.$strings.BoundaryRuleNoProposal}else if(this.proposing && data.proposal?.state==='failed'){this.proposing=false;this.error=this.$strings.BoundaryRuleError}else if(!this.proposing)this.rules=data.rules||[]}}catch(error){if(generation===this.generation)this.fail(error)}},
    async action(name,body){if(this.busy||this.disabled)return;this.busy=true;this.error='';const generation=this.generation;try{const {data}=await this.$axios.post(this.endpoint+'/'+name,body);if(generation!==this.generation)return;
      if(name==='preview'){this.result=data;this.rules=data.rules;this.page=0;this.previewStale=false}
      else if(name==='propose'){this.proposing=data.state==='running';this.invalidate();if(!this.proposing){this.rules=data.rules||[];if(!this.rules.length)this.error=this.$strings.BoundaryRuleNoProposal}}
      else {this.state=data;this.rules=data.rules;this.invalidate();this.$eventBus?.$emit('boundary-markers-changed',{itemId:this.itemId,userId:this.$store?.state?.user?.user?.id,configId:this.$store?.state?.user?.serverConnectionConfig?.id});this.$emit('applied')}
      return data
    }catch(error){if(generation===this.generation)this.fail(error)}finally{if(generation===this.generation)this.busy=false}},
    propose(){return this.action('propose',{background:true})},
    preview(){return this.action('preview',{expectedRevision:this.state.revision,rules:this.rules,nonBodyApprovals:Object.keys(this.approvals).filter(key=>this.approvals[key])})},
    apply(){return this.action('apply',{previewId:this.result.previewId})},
    undo(){return this.action('undo',{expectedRevision:this.state.revision})}
  },
  mounted(){this.load();this.poll=setInterval(()=>{if(this.proposing&&!this.busy)this.load()},2000)},beforeDestroy(){this.generation++;clearInterval(this.poll)}
}
</script>
<style scoped>
.rule-editor { border:1px solid #555;border-radius:.25rem;padding:.6rem; }
.rule-row input,.rule-row select,.rule-row textarea { color:inherit;background:var(--color-primary);border:1px solid #666;border-radius:.25rem;padding:.35rem;max-width:100%;min-width:0; }
.rule-row input { display:block;width:12rem; }.rule-row input.gap-limit { width:5rem; }.rule-row textarea { display:block;width:100%;margin-top:.3rem; }.rule-preview li { overflow-wrap:anywhere; }
</style>
