<template>
  <div>
  <boundaries-episode-review v-if="episodeId" :item-id="itemId" :episode-id="episodeId" />
  <section v-if="canManage && !episodeId" class="boundary-review" :aria-label="$strings.BoundaryHeader">
    <div class="flex items-center justify-between flex-wrap gap-2 mb-4">
      <ui-btn :disabled="busy || running || !!editing" @click="recognize">{{ $strings[manifest && manifest.recognition && manifest.recognition.state === 'partial' ? 'BoundaryRecognizeResume' : 'BoundaryRecognize'] }}</ui-btn>
      <span class="text-sm text-gray-400" role="status" aria-live="polite">{{ runLabel }}</span>
    </div>
    <p v-if="manifest && manifest.recognition && manifest.recognition.state === 'partial'" class="text-sm text-gray-400 mb-3">{{ $strings.BoundaryPartialHelp }}</p>
    <p v-if="error" class="text-red-400 my-2" role="alert">{{ error }}</p>
    <boundaries-album-rules ref="albumRules" :item-id="itemId" :disabled="busy || running || !!editing" @applied="load" />
    <template v-if="manifest">
      <div class="flex items-center justify-between gap-2 mb-3">
        <input v-model="search" type="search" class="chapter-search" :aria-label="$strings.BoundaryFindChapter" :placeholder="$strings.BoundaryFindChapter" />
        <label class="text-sm"><input v-model="onlyUnresolved" type="checkbox" @change="page=0" /> {{ $strings.BoundaryOnlyUnresolved }}</label>
        <span class="text-sm text-gray-400 whitespace-nowrap">{{ filtered.length }} {{ $strings.BoundaryChapters }}</span>
      </div>
      <p v-if="manifest.chapterModel === 'tracks'" class="text-xs text-gray-400 mb-3">{{ $strings.BoundaryTrackFallback }}</p>
      <div class="chapter-heading text-xs uppercase text-gray-400"><span>{{ $strings.BoundaryChapterList }}</span><span>{{ $strings.BoundaryIntro }} / {{ $strings.BoundaryOutro }}</span></div>
      <ol class="chapter-markers" :aria-label="$strings.BoundaryChapterList">
        <li v-for="chapter in visible" :key="chapter.id" class="chapter-row" :data-chapter-id="chapter.id">
          <div class="chapter-summary">
            <div class="chapter-title"><span class="text-gray-400 mr-2">{{ chapter.number }}</span><span>{{ chapter.title || chapter.sourceName || $strings.BoundaryChapterList }}</span><div class="text-xs text-gray-400 mt-1">{{ time(chapter.start) }} · {{ time(chapter.end-chapter.start) }}</div></div>
            <div class="chapter-boundaries text-sm"><div>{{ $strings.BoundaryIntro }} <span class="font-mono">{{ ranges(chapter, 'intro') }}</span><span class="edge-state text-xs text-gray-400">{{ edgeLabel(chapter,'intro') }}</span></div><div>{{ $strings.BoundaryOutro }} <span class="font-mono">{{ ranges(chapter, 'outro') }}</span><span class="edge-state text-xs text-gray-400">{{ edgeLabel(chapter,'outro') }}</span></div><span class="text-xs text-gray-400">{{ $strings['BoundaryChapterState_' + chapter.recognitionState] || chapter.recognitionState }}</span><div v-for="segment in ruleSegments(chapter)" :key="segment.id" class="text-xs text-gray-400 break-words">{{ $strings.BoundaryRuleUsed }} {{ segment.evidence.ruleId }} · v{{ segment.evidence.ruleVersion || 1 }}<details v-if="segment.evidence.anchor"><summary class="cursor-pointer">{{ $strings.BoundaryRuleAnchor }}</summary>{{ time(segment.evidence.anchor.start-chapter.start) }}–{{ time(segment.evidence.anchor.end-chapter.start) }} · {{ (segment.evidence.extensionReasons||[]).map(r=>$strings['BoundaryRuleReason_'+r]||r).join(' · ') || $strings.BoundaryRuleNoExpansion }}</details></div></div>
            <div class="chapter-actions"><ui-btn small :disabled="busy" @click="edit(chapter)">{{ $strings.ButtonEdit }}</ui-btn><ui-btn small :disabled="busy" @click="assist(chapter)">{{ $strings.BoundaryAssist }}</ui-btn></div>
          </div>
          <div v-if="editing === chapter.id" class="chapter-edit mt-3">
            <p class="text-xs text-gray-400 mb-2">{{ $strings.BoundaryChapterSeconds }}</p>
            <p class="text-xs text-gray-400 mb-2">{{ $strings.BoundaryIndependentReviewHelp }}</p>
            <div v-for="kind in ['intro','outro']" :key="kind" class="mb-2 text-sm"><label>{{ $strings[kind === 'intro' ? 'BoundaryIntro' : 'BoundaryOutro'] }} <select v-model="draftStates[kind]" :disabled="busy" class="edge-review-state"><option value="preserve">{{ $strings.BoundaryReviewPreserve }}</option><option value="present">{{ $strings.BoundaryReviewPresent }}</option><option value="none">{{ $strings.BoundaryReviewNone }}</option><option value="unreviewed">{{ $strings.BoundaryReviewUnreviewed }}</option></select></label></div>
            <div v-for="(interval,index) in draft" :key="index" class="interval-edit">
              <span class="text-sm">{{ $strings[interval.kind === 'intro' ? 'BoundaryIntro' : 'BoundaryOutro'] }}</span>
              <label class="text-xs">{{ $strings.BoundaryStart }}<input v-model="interval.start" @input="draftStates[interval.kind]='present'" type="number" min="0" :max="chapter.end-chapter.start" step="0.01" :disabled="busy" /></label>
              <label class="text-xs">{{ $strings.BoundaryEnd }}<input v-model="interval.end" @input="draftStates[interval.kind]='present'" type="number" min="0" :max="chapter.end-chapter.start" step="0.01" :disabled="busy" /></label>
            </div>
            <div class="flex gap-2 mt-3"><ui-btn small :disabled="busy" @click="save(chapter)">{{ $strings.ButtonSave }}</ui-btn><ui-btn small :disabled="busy" @click="cancel">{{ $strings.ButtonCancel }}</ui-btn></div>
          </div>
        </li>
      </ol>
      <p v-if="!filtered.length" class="my-4 text-sm text-gray-400">{{ $strings.BoundaryNoMatchingChapters }}</p>
      <nav v-if="filtered.length > pageSize" class="flex items-center justify-center gap-3 my-4" :aria-label="$strings.BoundaryChapterPages"><ui-btn small :disabled="page === 0 || busy" @click="page--">{{ $strings.ButtonPrevious }}</ui-btn><span class="text-sm">{{ page+1 }} / {{ Math.ceil(filtered.length/pageSize) }}</span><ui-btn small :disabled="(page+1)*pageSize >= filtered.length || busy" @click="page++">{{ $strings.ButtonNext }}</ui-btn></nav>
    </template>
    <div v-if="assistance" class="assistance-overlay" @click.self="closeAssist" @keydown.esc.stop="closeAssist">
      <div ref="assistance" role="dialog" aria-modal="true" tabindex="-1" :aria-label="$strings.BoundaryAssist" class="assistance-dialog bg-primary rounded-lg shadow-xl p-4">
        <div class="flex items-start justify-between gap-3 mb-3"><h3 class="font-semibold break-words">{{ assistance.chapter.title || assistance.chapter.sourceName }}</h3><ui-btn small @click="closeAssist">{{ $strings.ButtonClose }}</ui-btn></div>
        <p class="text-xs text-gray-400 mb-3">{{ $strings.BoundaryChapterSeconds }}</p>
        <div class="flex flex-wrap gap-2 mb-3"><ui-btn v-for="kind in ['intro','outro']" :key="kind" small :disabled="busy" @click="listen(assistance.chapter,kind)">{{ $strings.BoundaryListen }} · {{ $strings[kind === 'intro' ? 'BoundaryIntro' : 'BoundaryOutro'] }}</ui-btn></div>
        <audio v-if="previewUrl" ref="audio" controls :src="previewUrl" :aria-label="$strings.BoundaryAudition" class="w-full mb-3" />
        <p v-if="assistance.loading" role="status">{{ $strings.BoundaryChapterState_pending }}</p>
        <p v-if="!assistance.loading && !assistance.transcripts.length" class="text-sm text-gray-400">{{ $strings.BoundaryNoTranscript }}</p>
        <article v-for="(row,index) in assistance.transcripts" :key="index" class="py-3 border-t border-gray-600"><div class="text-xs text-gray-400 break-words">{{ row.modelId || row.provider || 'ASR' }} · {{ time(row.start-assistance.chapter.start) }}–{{ time(row.end-assistance.chapter.start) }}</div><p class="text-sm whitespace-pre-wrap break-words my-2">{{ row.text }}</p><p v-if="row.reason" class="text-xs text-gray-400 whitespace-pre-wrap break-words mb-2">{{ row.reason }}</p><details v-if="row.words && row.words.length"><summary class="text-sm cursor-pointer">{{ $strings.BoundaryWordTimes }}</summary><div class="text-xs font-mono break-words mt-2"><span v-for="(word,i) in row.words" :key="i">{{ time(word.start-assistance.chapter.start) }} {{ word.word || word.text }} · </span></div></details></article>
        <details v-if="assistance.evidence.length" class="mt-3"><summary class="text-sm cursor-pointer">{{ $strings.BoundaryEvidence }}</summary><pre class="text-xs whitespace-pre-wrap break-words mt-2">{{ JSON.stringify(assistance.evidence,null,2) }}</pre></details>
      </div>
    </div>
  </section>
  </div>
</template>
<script>
export default {
  props: { embedded: Boolean, itemId: { type: String, required: true }, episodeId: { type: String, default: null } },
  data() { return { manifest: null, busy: false, error: '', search: '', page: 0, pageSize: 20, editing: '', draft: [], draftStates:{intro:'preserve',outro:'preserve'}, onlyUnresolved:false, editRevision: '', assistance: null, previewUrl: null, generation: 0, poll: null } },
  computed: {
    canManage() { return !!this.$store.getters['user/getUserCanUpdate'] && !this.itemId.startsWith('local') },
    endpoint() { return `/api/items/${encodeURIComponent(this.itemId)}` },
    running() { return this.manifest?.recognition?.state === 'running' },
    runLabel() { const run=this.manifest?.recognition; return run ? `${this.$strings['BoundaryRun_' + run.state] || this.$strings.BoundaryRun_idle} · ${run.completed}/${run.total}` : '' },
    rows() { return (this.manifest?.logicalChapters || []).map((row,index)=>({...row,number:index+1})) },
    filtered() { const query=this.search.trim().toLocaleLowerCase(); return this.rows.filter(row=>(!this.onlyUnresolved || ['intro','outro'].some(kind=>!['present','none','manual-locked'].includes(row.edgeStates?.[kind]?.status))) && (!query || `${row.number} ${row.title} ${row.sourceName}`.toLocaleLowerCase().includes(query))) },
    visible() { return this.filtered.slice(this.page*this.pageSize,(this.page+1)*this.pageSize) },
    byChapter() { const map=new Map(this.rows.map(c=>[c.id,[]])); const rows=this.rows; for(const s of this.manifest?.segments || []){let lo=0,hi=rows.length;while(lo<hi){const mid=(lo+hi)>>1;if(rows[mid].start<=s.start)lo=mid+1;else hi=mid}const c=rows[lo-1];if(c && s.start<c.end)map.get(c.id).push(s)}return map }
  },
  watch: { search() { this.page=0 }, itemId() { this.reset(); this.load() }, canManage() { this.reset(); this.load() } },
  methods: {
    time(value) { const seconds=Math.max(0,Number(value)||0); const minutes=Math.floor(seconds/60); return `${minutes}:${(seconds%60).toFixed(2).padStart(5,'0')}` },
    segments(chapter,kind) { return (this.byChapter.get(chapter.id)||[]).filter(s=>s.kind===kind && s.reviewStatus !== 'rejected') },
    ruleSegments(chapter) { return (this.byChapter.get(chapter.id)||[]).filter(s=>s.evidence?.ruleId) },
    ranges(chapter,kind) { return this.segments(chapter,kind).map(s=>`${this.time(s.start-chapter.start)}–${this.time(s.end-chapter.start)}`).join(', ') || '—' },
    edgeLabel(chapter,kind) { const edge=chapter.edgeStates?.[kind],state=edge?.status || 'queued';if(state==='unresolved' && edge.ruleAttempts?.some(a=>a.textMatched))return this.$strings['BoundaryEdge_boundary-review'];return this.$strings['BoundaryEdge_'+state] || this.$strings.BoundaryEdge_unresolved },
    fail(error) { this.error=error.response?.status===409?this.$strings.BoundarySourceConflict:error.response?.status===403?this.$strings.BoundaryPermission:this.$strings.BoundaryRequestError },
    async load() { if(!this.canManage || this.episodeId)return;const generation=this.generation;try{const {data}=await this.$axios.get(this.endpoint+'/boundaries?review=1');if(generation===this.generation){const prior=this.manifest;this.manifest=data;if(prior?.manifestRevision && prior.manifestRevision!==data.manifestRevision)this.$eventBus?.$emit('boundary-markers-changed',{itemId:this.itemId,userId:this.$store?.state?.user?.user?.id,configId:this.$store?.state?.user?.serverConnectionConfig?.id});if(prior?.recognition?.state==='running' && data.recognition?.state!=='running')this.$refs.albumRules?.load()}}catch(error){if(generation===this.generation)this.fail(error)} },
    async recognize() { this.busy=true;this.error='';const generation=this.generation;try{const {data}=await this.$axios.post(this.endpoint+'/boundary-recognize');if(generation===this.generation){this.cancel();if(this.manifest)this.$set(this.manifest,'recognition',data);await this.load();await this.$refs.albumRules?.load()}}catch(error){if(generation===this.generation)this.fail(error)}finally{if(generation===this.generation)this.busy=false} },
    edit(chapter) { this.error='';this.editing=chapter.id;this.draftStates={intro:'preserve',outro:'preserve'};this.editRevision=chapter.chapterRevision;this.draft=['intro','outro'].flatMap(kind=>{const values=this.segments(chapter,kind);return values.length?values.map(s=>({kind,start:Number((s.start-chapter.start).toFixed(6)),end:Number((s.end-chapter.start).toFixed(6))})):[{kind,start:'',end:''}]}) },
    cancel() { this.editing='';this.draft=[];this.editRevision='' },
    async save(chapter) { this.error='';const values={intro:[],outro:[]};for(const interval of this.draft){if(this.draftStates[interval.kind]!=='present')continue;if(interval.start==='' && interval.end==='')continue;const start=Number(interval.start),end=Number(interval.end);if(interval.start==='' || interval.end==='' || !Number.isFinite(start)||!Number.isFinite(end)||start<0||end<=start||end>chapter.end-chapter.start){this.error=this.$strings.BoundaryInvalidInterval;return}values[interval.kind].push({start,end})}if(['intro','outro'].some(kind=>this.draftStates[kind]==='present'&&!values[kind].length)){this.error=this.$strings.BoundaryInvalidInterval;return}const generation=this.generation;this.busy=true;try{const {data}=await this.$axios.put(this.endpoint+'/boundary-chapter',{chapterId:chapter.id,chapterVersion:chapter.version,assetRevision:this.manifest.assetRevision,expectedChapterRevision:this.editRevision,edgeReviews:{...this.draftStates},...values});if(generation===this.generation){this.manifest=data;this.cancel();await this.$refs.albumRules?.load();this.$eventBus?.$emit('boundary-markers-changed',{itemId:this.itemId,userId:this.$store?.state?.user?.user?.id,configId:this.$store?.state?.user?.serverConnectionConfig?.id})}}catch(error){if(generation===this.generation)this.fail(error)}finally{if(generation===this.generation)this.busy=false} },
    async assist(chapter) { this.stopPreview();this.assistance={chapter,loading:true,transcripts:[],evidence:[...(chapter.edgeStates?[{chapterRecognition:chapter.edgeStates}]:[]),...(this.byChapter.get(chapter.id)||[]).map(s=>({kind:s.kind,start:Number((s.start-chapter.start).toFixed(6)),end:Number((s.end-chapter.start).toFixed(6)),evidence:s.evidence}))]};await this.$nextTick();this.$refs.assistance?.focus();const generation=this.generation;try{const {data}=await this.$axios.get(this.endpoint+'/boundary-assistance',{params:{chapterId:chapter.id}});if(generation===this.generation && this.assistance?.chapter.id===chapter.id){this.assistance.transcripts=data.transcripts||[];this.assistance.loading=false}}catch(error){if(generation===this.generation){this.fail(error);if(this.assistance)this.assistance.loading=false}} },
    closeAssist() { this.stopPreview();this.assistance=null },
    async listen(chapter,kind) { const marks=this.segments(chapter,kind);const position=marks.length?(kind==='intro'?marks[marks.length-1].end:marks[0].start):kind==='intro'?chapter.start:Math.max(chapter.start,chapter.end-8);const part=chapter.parts.find(p=>position>=p.start && position<p.end);if(!part)return;const start=Math.max(part.fileStart,part.fileStart+position-part.start-2),end=Math.min(part.fileEnd,start+10);this.stopPreview();const generation=this.generation;this.busy=true;try{const {data}=await this.$axios.get(this.endpoint+'/boundary-preview',{params:{fileId:part.fileId,start,end,assetRevision:this.manifest.assetRevision},responseType:'blob'});if(generation===this.generation && this.assistance?.chapter.id===chapter.id)this.previewUrl=URL.createObjectURL(data)}catch(error){if(generation===this.generation)this.fail(error)}finally{if(generation===this.generation)this.busy=false} },
    stopPreview() { this.$refs.audio?.pause();if(this.previewUrl)URL.revokeObjectURL(this.previewUrl);this.previewUrl=null },
    reset() { this.generation++;this.closeAssist();this.cancel();this.manifest=null;this.search='';this.page=0;this.error='';this.busy=false }
  },
  mounted() { this.load();this.poll=setInterval(()=>{if(this.running && !this.busy)this.load()},2000) },
  beforeDestroy() { this.generation++;clearInterval(this.poll);this.stopPreview() }
}
</script>
<style scoped>
.edge-review-state { color:inherit;background:var(--color-primary);border:1px solid #666;padding:.3rem; }
.chapter-search { min-width: 0; width: 20rem; max-width: 100%; border: 1px solid #666; border-radius: .25rem; padding: .45rem .6rem; background: var(--color-primary); color: inherit; }
.chapter-heading { display:flex;justify-content:space-between;padding:.5rem 0;border-bottom:1px solid #555; }
.chapter-row { padding:.9rem 0;border-bottom:1px solid #555; }
.chapter-summary { display:grid;grid-template-columns:minmax(0,1fr) minmax(11rem,auto) auto;gap:.7rem;align-items:center; }
.chapter-title { min-width:0;overflow-wrap:anywhere; }
.edge-state { display:block; }.chapter-actions { display:flex;gap:.3rem;flex-wrap:wrap; }
.interval-edit { display:grid;grid-template-columns:3rem minmax(0,1fr) minmax(0,1fr);gap:.5rem;align-items:center;margin:.4rem 0; }
.interval-edit input { display:block;width:100%;max-width:9rem;color:inherit;background:var(--color-primary);border:1px solid #666;border-radius:.25rem;padding:.35rem; }
.assistance-overlay { position:fixed;inset:0;z-index:90;background:#000a;display:flex;align-items:center;justify-content:center;padding:1rem; }
.assistance-dialog { width:38rem;max-width:100%;max-height:85vh;overflow:auto; }
@media(max-width:600px) { .chapter-summary { grid-template-columns:minmax(0,1fr) auto; }.chapter-title { grid-column:1/-1; }.chapter-heading { gap:.5rem; }.chapter-boundaries { min-width:0; }.chapter-actions { flex-direction:column; } }
</style>
