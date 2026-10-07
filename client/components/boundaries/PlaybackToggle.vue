<template>
  <section v-if="available" class="py-3 space-y-3" :aria-label="$strings.BoundaryHeader">
    <div class="flex items-center gap-3"><ui-toggle-switch v-model="enabled" :label="$strings.BoundaryPersonalEnabled" :disabled="busy || !profile" @input="save" /><span>{{ $strings.BoundaryPersonalEnabled }}</span></div>
    <p class="text-sm opacity-80">{{ $strings.BoundaryPersonalHelp }}</p>
    <p class="text-sm opacity-80">{{ $strings.BoundarySupport }}</p>
    <p v-if="profile" role="status" class="text-sm">{{ statusText }}</p>
    <p v-if="error" role="alert" class="text-sm text-error">{{ error }}</p>
    <ui-btn v-if="error" small :disabled="busy" @click="load">{{ $strings.BoundaryReload }}</ui-btn>
  </section>
</template>
<script>
export default {
  props: { itemId: { type: String, required: true } },
  data() { return { busy: false, profile: null, enabled: false, error: '', generation: 0 } },
  computed: {
    available() { return !!this.itemId && !this.itemId.startsWith('local') },
    endpoint() { return `/api/items/${encodeURIComponent(this.itemId)}/boundary-auto` },
    accountScope() { return `${this.$store?.state?.user?.serverConnectionConfig?.id || 'web'}:${this.$store?.state?.user?.user?.id || ''}` },
    statusText() { return !this.enabled ? this.$strings.BoundaryPersonalOff : this.profile?.state?.startsWith('reliable-') ? this.$strings.BoundaryReady : this.profile?.state === 'unavailable' ? this.$strings.BoundaryUnavailable : this.$strings.BoundaryLearning }
  },
  watch: { itemId() { this.reset(); this.load() }, accountScope() { this.reset(); this.load() } },
  methods: {
    reset() { this.generation++; this.busy = false; this.profile = null; this.enabled = false; this.error = '' },
    async load() {
      if (!this.available) return
      const generation = ++this.generation, account = this.accountScope; this.busy = true; this.error = ''
      try { const { data } = await this.$axios.get(this.endpoint); if (generation === this.generation && account === this.accountScope) { this.profile = data; this.enabled = data.enabled } }
      catch { if (generation === this.generation) this.error = this.$strings.BoundaryReadError }
      finally { if (generation === this.generation) this.busy = false }
    },
    async save() {
      if (!this.profile) return
      const generation = this.generation, account = this.accountScope; this.busy = true; this.error = ''
      try {
        const { data } = await this.$axios.put(this.endpoint, { enabled: this.enabled, introText: this.profile.introText || '', outroText: this.profile.outroText || '', expectedRevision: this.profile.revision })
        if (generation !== this.generation || account !== this.accountScope) return
        this.profile = data; this.enabled = data.enabled
        this.$eventBus?.$emit('automatic-boundaries-changed', { itemId: this.itemId, enabled: this.enabled, userId: this.$store?.state?.user?.user?.id, configId: this.$store?.state?.user?.serverConnectionConfig?.id })
      } catch(error) { if (generation === this.generation) { this.enabled = this.profile.enabled; this.error = error.response?.status === 409 ? this.$strings.BoundaryConflict : this.$strings.BoundarySaveError } }
      finally { if (generation === this.generation) this.busy = false }
    }
  },
  mounted() { this.load() }, beforeDestroy() { this.reset() }
}
</script>
