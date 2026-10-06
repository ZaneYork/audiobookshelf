<template>
  <section v-if="canManage" class="boundary-review" aria-label="Intro and outro review">
    <button type="button" :aria-expanded="open" @click="toggle">Review intro / outro skips</button>
    <div v-if="open">
      <p>Advanced manual overrides. Automatic book mode does not require reviewing every track. Chapter gaps are never treated as skips.</p>
      <p role="status" aria-live="polite">{{ message }}</p>
      <p v-if="error" role="alert">{{ error }}</p>
      <button type="button" :disabled="busy" @click="reload">Reload candidates</button>
      <template v-if="draft">
        <p v-if="!analysisEnabled">Background template matching is disabled on this server. You can still add and review intervals manually.</p>
        <p>State: {{ draft.state }} · {{ draft.segments.length }} intervals · {{ draft.duration.toFixed(2) }} seconds</p>
        <label><input v-model="draft.enabled" type="checkbox" :disabled="busy || conflict" /> Enable approved skips for this item</label>
        <p>Only approved intervals run. Unready recognition continues normal playback. Direct and offline playback are supported; automatic HLS / Cast skips remain unavailable.</p>
        <fieldset :disabled="busy || conflict">
          <legend>Add a reviewed interval or reference template (seconds in the source file)</legend>
          <label>Source file <select aria-label="Source file" v-model="fileId"><option v-for="file in files" :key="file.fileId" :value="file.fileId">{{ file.filename }}</option></select></label>
          <label>Type <select v-model="kind"><option value="intro">Intro</option><option value="outro">Outro</option></select></label>
          <label>Start <input v-model.number="start" type="number" min="0" step="0.01" /></label>
          <label>End <input v-model.number="end" type="number" min="0" step="0.01" /></label>
          <button type="button" @click="previewFile">Listen (up to 30 seconds)</button>
          <button type="button" @click="add">Add interval</button>
          <button type="button" :disabled="!analysisEnabled" @click="template">Use as reference template</button>
        </fieldset>
        <audio v-if="previewUrl" ref="audio" controls :src="previewUrl" aria-label="Source audition" />
        <div v-for="segment in pageSegments" :key="segment.id" class="boundary-row">
          <label>Type <select v-model="segment.kind" :disabled="busy || conflict"><option value="intro">Intro</option><option value="outro">Outro</option></select></label>
          <label>Start (book / episode seconds) <input v-model.number="segment.start" type="number" min="0" :max="draft.duration" step="0.01" :disabled="busy || conflict" /></label>
          <label>End <input v-model.number="segment.end" type="number" min="0" :max="draft.duration" step="0.01" :disabled="busy || conflict" /></label>
          <label>Review <select aria-label="Review status" v-model="segment.reviewStatus" :disabled="busy || conflict"><option value="pending">Pending</option><option value="approved">Approved</option><option value="rejected">Rejected</option></select></label>
          <span v-if="segment.evidence">Template match {{ Number(segment.evidence.score).toFixed(3) }} (needs review)</span>
          <button type="button" :disabled="busy || conflict" @click="previewSegment(segment, false)">Listen to start</button>
          <button type="button" :disabled="busy || conflict" @click="previewSegment(segment, true)">Listen to end</button>
          <button type="button" :disabled="busy || conflict" @click="remove(segment)">Remove</button>
        </div>
        <nav v-if="draft.segments.length > pageSize" aria-label="Review pages">
          <button type="button" :disabled="page === 0" @click="page--">Previous</button>
          <span>{{ page + 1 }} / {{ Math.ceil(draft.segments.length / pageSize) }}</span>
          <button type="button" :disabled="(page + 1) * pageSize >= draft.segments.length" @click="page++">Next</button>
        </nav>
        <button type="button" :disabled="busy || conflict || !dirty" @click="save()">Save review</button>
        <button type="button" :disabled="busy || !dirty" @click="discard">Undo unsaved edits</button>
        <button type="button" :disabled="busy || conflict || !previous" @click="undoSave">Undo last save</button>
      </template>
    </div>
  </section>
</template>
<script>
const copy = value => JSON.parse(JSON.stringify(value))
export default {
  props: { itemId: { type: String, required: true }, episodeId: { type: String, default: null } },
  data() { return { open: false, busy: false, analysisEnabled: false, draft: null, saved: null, previous: null, files: [], fileId: '', kind: 'intro', start: 0, end: 3, page: 0, pageSize: 20, error: '', message: '', conflict: false, previewUrl: null, generation: 0 } },
  computed: {
    canManage() { return !!this.$store.getters['user/getIsAdminOrUp'] && !!this.$store.getters['user/getUserCanUpdate'] && !this.itemId.startsWith('local') },
    endpoint() { return `/api/items/${encodeURIComponent(this.itemId)}` },
    query() { return this.episodeId ? `?episode=${encodeURIComponent(this.episodeId)}` : '' },
    dirty() { return this.draft && this.saved && JSON.stringify(this.draft) !== JSON.stringify(this.saved) },
    pageSegments() { return this.draft.segments.slice(this.page * this.pageSize, (this.page + 1) * this.pageSize) }
  },
  watch: { itemId() { this.reset() }, episodeId() { this.reset() }, canManage(value) { if (!value) this.reset() } },
  methods: {
    stopPreview() { if (this.$refs.audio) this.$refs.audio.pause(); if (this.previewUrl) URL.revokeObjectURL(this.previewUrl); this.previewUrl = null },
    reset() { this.generation++; this.stopPreview(); this.open = false; this.draft = this.saved = this.previous = null; this.busy = false; this.files = []; this.error = ''; this.message = ''; this.conflict = false },
    async toggle() { if (this.open) { this.open = false; this.stopPreview() } else { this.open = true; if (!this.draft) await this.load() } },
    async reload() { if (this.dirty && !window.confirm('Discard unsaved review edits and reload?')) return; await this.load() },
    fail(error) { const status = error.response?.status; this.conflict = status === 409; this.error = this.conflict ? 'Source or review changed. Reload candidates and review again before saving.' : status === 403 ? 'Administrator update permission is required.' : 'Unable to complete this request. Check the interval and server availability.' },
    async load() {
      if (!this.canManage) return
      const generation = ++this.generation; this.busy = true; this.error = ''; this.stopPreview()
      try {
        const { data } = await this.$axios.get(this.endpoint + '/boundaries' + this.query + (this.query ? '&' : '?') + 'review=1')
        if (generation !== this.generation) return
        this.files = data.sourceFiles || []; this.fileId = this.files[0]?.fileId || ''
        this.analysisEnabled = data.analysisEnabled === true
        const { sourceFiles, analysisEnabled, ...manifest } = data
        this.saved = copy(manifest); this.draft = copy(manifest); this.previous = null; this.page = 0; this.conflict = false
        this.message = data.state === 'pending' ? 'Analysis is running. Playback continues; reload later to review candidates.' : ''
      } catch (error) { if (generation === this.generation) this.fail(error) }
      finally { if (generation === this.generation) this.busy = false }
    },
    discard() { this.draft = copy(this.saved); this.page = 0 },
    add() {
      const file = this.files.find(f => f.fileId === this.fileId)
      if (!file || !Number.isFinite(this.start) || !Number.isFinite(this.end) || this.start < 0 || this.end <= this.start || this.end > file.duration) { this.error = 'Choose a valid source-file interval.'; return }
      this.error = ''; this.draft.segments.push({ id: `manual-${Date.now()}-${Math.random().toString(36).slice(2)}`, kind: this.kind, reviewStatus: 'pending', fileId: file.fileId, start: file.startOffset + this.start, end: file.startOffset + this.end })
      this.page = Math.floor((this.draft.segments.length - 1) / this.pageSize)
    },
    remove(segment) { this.draft.segments.splice(this.draft.segments.indexOf(segment), 1); this.page = Math.min(this.page, Math.max(0, Math.ceil(this.draft.segments.length / this.pageSize) - 1)) },
    async save(value = this.draft) {
      if (!this.canManage || this.conflict) return false
      const generation = this.generation; this.busy = true; this.error = ''
      try {
        const before = copy(this.saved)
        const { data } = await this.$axios.put(this.endpoint + '/boundaries' + this.query, { ...copy(value), expectedManifestRevision: this.saved.manifestRevision })
        if (generation !== this.generation) return false
        this.previous = before; this.saved = copy(data); this.draft = copy(data); this.message = 'Review saved. Only enabled, approved intervals can run.'; return true
      } catch (error) { if (generation === this.generation) this.fail(error); return false }
      finally { if (generation === this.generation) this.busy = false }
    },
    async undoSave() { const previous = this.previous; if (previous && await this.save(previous)) { this.previous = null; this.message = 'Last saved review undone.' } },
    async template() {
      this.busy = true; this.error = ''; const generation = this.generation
      try { await this.$axios.post(this.endpoint + '/boundary-templates' + this.query, { assetRevision: this.saved.assetRevision, fileId: this.fileId, kind: this.kind, start: this.start, end: this.end }); if (generation === this.generation) this.message = 'Reference queued (2–30 seconds required). Reload later; matches still need approval.' }
      catch (error) { if (generation === this.generation) this.fail(error) }
      finally { if (generation === this.generation) this.busy = false }
    },
    previewFile() { const file = this.files.find(f => f.fileId === this.fileId); return this.audition(file, this.start, Math.min(this.end, this.start + 30)) },
    previewSegment(segment, tail) {
      const position = tail ? Math.max(segment.start, segment.end - 5) : segment.start
      const file = this.files.find(f => position >= f.startOffset && position < f.startOffset + f.duration)
      if (!file) { this.error = 'Interval is outside the current source.'; return }
      const start = Math.max(0, position - file.startOffset - 2)
      return this.audition(file, start, Math.min(file.duration, start + 10))
    },
    async audition(file, start, end) {
      if (!file) return
      this.stopPreview(); this.busy = true; this.error = ''; const generation = this.generation
      try {
        const params = { ...(this.episodeId ? { episode: this.episodeId } : {}), fileId: file.fileId, start, end, assetRevision: this.saved.assetRevision }
        const { data } = await this.$axios.get(this.endpoint + '/boundary-preview', { params, responseType: 'blob' })
        if (generation !== this.generation || !this.open) return
        this.previewUrl = URL.createObjectURL(data); await this.$nextTick(); this.message = 'Source preview ready. Use the audio controls; listening progress is unchanged.'
      } catch (error) { if (generation === this.generation) this.fail(error) }
      finally { if (generation === this.generation) this.busy = false }
    }
  },
  beforeDestroy() { this.generation++; this.stopPreview() }
}
</script>
<style scoped>
.boundary-review { margin: 1rem 0; padding: .75rem; border: 1px solid currentColor; border-radius: .4rem; font-size: .875rem; }
.boundary-review p { margin: .5rem 0; }
.boundary-review button, .boundary-review input, .boundary-review select { border: 1px solid currentColor; border-radius: .25rem; padding: .35rem; margin: .25rem; color: inherit; background: transparent; }
.boundary-review select option { color: #111; background: #fff; }
.boundary-review select { max-width: 100%; }
.boundary-review input[type=number] { width: 7rem; }
.boundary-review button:disabled { opacity: .45; }
.boundary-review fieldset { margin: .75rem 0; }
.boundary-row { padding: .5rem 0; border-top: 1px solid currentColor; }
.boundary-review label { display: inline-block; }
.boundary-review audio { width: 100%; }
</style>
