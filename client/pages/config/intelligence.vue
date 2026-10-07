<template>
  <div>
    <app-settings-content :header-text="$strings.IntelligenceModels" :description="$strings.IntelligenceModelsHelp">
      <settings-intelligence-models v-if="allowed" />
      <p v-else role="alert">{{ $strings.BoundaryAdminPermission }}</p>
    </app-settings-content>
  </div>
</template>
<script>
export default {
  computed: { allowed() { return this.$store.getters['user/getIsAdminOrUp'] && this.$store.getters['user/getUserCanUpdate'] } }
}
</script>
