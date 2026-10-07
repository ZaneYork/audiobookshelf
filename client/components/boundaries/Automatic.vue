<template>
  <section v-if="canEdit" class="space-y-4" :aria-label="$strings.BoundaryHeader">
    <p class="text-sm opacity-80">{{ $strings.BoundaryBookHelp }}</p>
    <p v-if="error" role="alert" class="text-error">{{ error }}</p>
    <p v-if="message" role="status" class="text-success">{{ message }}</p>
    <template v-if="draft">
      <div class="flex items-center gap-3"><ui-toggle-switch v-model="draft.enabled" :label="$strings.BoundaryBookEnabled" :disabled="busy" /><span>{{ $strings.BoundaryBookEnabled }}</span></div>
      <p class="text-sm opacity-80">{{ $strings.BoundaryCorrectionHelp }}</p>
      <ui-text-input-with-label v-model="draft.introText" :label="$strings.BoundaryIntroText" :placeholder="$strings.BoundaryAutomaticPlaceholder" :disabled="busy" :autofocus="false" />
      <ui-text-input-with-label v-model="draft.outroText" :label="$strings.BoundaryOutroText" :placeholder="$strings.BoundaryAutomaticPlaceholder" :disabled="busy" :autofocus="false" />
      <div class="flex flex-wrap gap-2">
        <ui-btn small :disabled="busy || !dirty" @click="save">{{ $strings.ButtonSave }}</ui-btn>
        <ui-btn small :disabled="busy || !dirty" @click="discard">{{ $strings.ButtonCancel }}</ui-btn>
        <ui-btn small :disabled="busy" @click="load">{{ $strings.BoundaryReload }}</ui-btn>
        <ui-btn small :disabled="busy" @click="restore">{{ $strings.BoundaryRestore }}</ui-btn>
      </div>
      <details v-if="profile" class="border-t border-gray-600 pt-4">
        <summary class="cursor-pointer font-semibold">{{ $strings.BoundaryTranscripts }}</summary>
        <p class="text-sm my-3">{{ $strings.BoundaryTieredHelp }}</p>
        <article v-for="pattern in profile.textPatterns || []" :key="pattern.id" class="py-3 border-t border-gray-600">
          <p>{{ $getString('BoundaryPattern', [pattern.distinctUnits]) }}: {{ pattern.text }}</p>
          <ui-btn small :disabled="busy || pattern.text.length > 500" @click="useText(pattern)">{{ $strings.BoundarySelectPattern }}</ui-btn>
        </article>
        <article v-for="transcript in profile.transcripts || []" :key="transcript.id" class="py-3 border-t border-gray-600 break-words">
          <p>{{ transcript.kind === 'intro' ? $strings.BoundaryIntro : $strings.BoundaryOutro }} · {{ transcript.start.toFixed(2) }}–{{ transcript.end.toFixed(2) }} {{ $strings.BoundarySeconds }}</p>
          <p>{{ transcript.text }}</p>
          <p v-if="transcript.annotation">{{ $strings.BoundaryAnnotation }}: {{ transcript.annotation.reason }}</p>
          <p v-if="transcript.candidateInterval">{{ $strings.BoundaryCandidate }}: {{ transcript.candidateInterval.start.toFixed(2) }}–{{ transcript.candidateInterval.end.toFixed(2) }}</p>
          <ui-btn small :disabled="busy || transcript.text.length > 500" @click="useText(transcript)">{{ $strings.BoundarySelectPattern }}</ui-btn>
        </article>
        <p v-if="!(profile.transcripts || []).length" class="py-3">{{ $strings.BoundaryNoTranscripts }}</p>
      </details>
    </template>
  </section>
</template>
<script>
const copy = value => JSON.parse(JSON.stringify(value))
export default {
  props: { itemId: { type: String, required: true } },
  data() { return { busy: false, draft: null, saved: null, profile: null, error: '', message: '', generation: 0 } },
  computed: {
    canEdit() { return !!this.$store.getters['user/getUserCanUpdate'] && !this.itemId.startsWith('local') },
    endpoint() { return `/api/items/${encodeURIComponent(this.itemId)}/boundary-book-settings` },
    accountScope() { return `${this.$store?.state?.user?.serverConnectionConfig?.id || 'web'}:${this.$store?.state?.user?.user?.id || ''}` },
    dirty() { return this.draft && JSON.stringify(this.draft) !== JSON.stringify(this.saved) }
  },
  watch: { itemId() { this.reset(); this.load() }, accountScope() { this.reset(); this.load() }, canEdit(value) { this.reset(); if (value) this.load() } },
  methods: {
    reset() { this.generation++; this.draft = this.saved = this.profile = null; this.busy = false; this.error = ''; this.message = '' },
    discard() { this.draft = copy(this.saved); this.message = '' },
    restore() { this.draft.introText = ''; this.draft.outroText = '' },
    useText(value) { this.draft[value.kind === 'intro' ? 'introText' : 'outroText'] = value.text },
    async load() {
      if (!this.canEdit) return
      const generation = ++this.generation; this.busy = true; this.error = ''; this.message = ''
      try {
        const { data } = await this.$axios.get(this.endpoint)
        if (generation !== this.generation) return
        this.saved = copy(data); this.draft = copy(data)
        const profile = await this.$axios.get(`/api/items/${encodeURIComponent(this.itemId)}/boundary-auto`)
        if (generation === this.generation) this.profile = profile.data
      } catch { if (generation === this.generation) this.error = this.$strings.BoundaryReadError }
      finally { if (generation === this.generation) this.busy = false }
    },
    async save() {
      if (!this.canEdit || !this.draft) return false
      const generation = this.generation; this.busy = true; this.error = ''
      try {
        const { data } = await this.$axios.put(this.endpoint, { enabled: this.draft.enabled, introText: this.draft.introText, outroText: this.draft.outroText, expectedRevision: this.saved.revision })
        if (generation !== this.generation) return false
        this.saved = copy(data); this.draft = copy(data); this.message = this.$strings.BoundarySaved; return true
      } catch(error) { if (generation === this.generation) this.error = error.response?.status === 409 ? this.$strings.BoundaryConflict : this.$strings.BoundarySaveError; return false }
      finally { if (generation === this.generation) this.busy = false }
    }
  },
  mounted() { this.load() },
  beforeDestroy() { this.reset() }
}
</script>
