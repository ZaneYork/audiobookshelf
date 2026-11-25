<template>
  <div class="w-full h-full overflow-y-auto overflow-x-hidden px-3 sm:px-5 py-4">
    <boundaries-review :item-id="libraryItem.id" embedded />
    <div class="mt-5 flex justify-end"><ui-btn small @click="$emit('close')">{{ $strings.ButtonClose }}</ui-btn></div>
  </div>
</template>
<script>
export default { props: { libraryItem: { type: Object, required: true } } }
</script>
