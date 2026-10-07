<template>
  <div class="w-full h-full overflow-y-auto overflow-x-hidden px-4 py-6">
    <boundaries-review :item-id="libraryItem.id" embedded />
    <div class="mt-6"><ui-btn small @click="$emit('close')">{{ $strings.ButtonClose }}</ui-btn></div>
  </div>
</template>
<script>
export default { props: { libraryItem: { type: Object, required: true } } }
</script>
