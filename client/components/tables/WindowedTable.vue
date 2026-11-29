<template>
  <div>
    <div class="windowed-navigation">
      <label>Row <input type="number" min="1" :max="rows.length || 1" :value="rows.length ? first + 1 : 0" :disabled="!rows.length" @change="goToRow($event.target.value - 1)" /></label>
      <span aria-live="polite">{{ rows.length ? first + 1 : 0 }}–{{ Math.min(rows.length, last) }} / {{ rows.length }}</span>
    </div>
    <div ref="viewport" class="windowed-viewport" tabindex="0" :aria-label="label" @scroll="onScroll" @keydown="onKey">
      <table class="tracksTable windowed-table" :aria-rowcount="rows.length + 1">
        <thead><slot name="header" /></thead>
        <tbody>
          <tr v-if="first" aria-hidden="true" role="presentation"><td :colspan="columns" :style="spacer(first * rowHeight)" /></tr>
          <slot v-for="(row, offset) in visibleRows" name="row" :row="row" :index="first + offset" />
          <tr v-if="last < rows.length" aria-hidden="true" role="presentation"><td :colspan="columns" :style="spacer((rows.length - last) * rowHeight)" /></tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
<script>
export default {
  props: {
    rows: { type: Array, default: () => [] },
    columns: { type: Number, default: 2 },
    label: { type: String, default: 'Rows' },
    initialScroll: { type: Number, default: 0 }
  },
  data() { return { scrollTop: this.initialScroll, rowHeight: 48, height: 384, overscan: 4 } },
  computed: {
    first() { return Math.max(0, Math.min(this.rows.length - 1, Math.floor(this.scrollTop / this.rowHeight) - this.overscan)) },
    last() { return Math.min(this.rows.length, this.first + Math.ceil(this.height / this.rowHeight) + this.overscan * 2) },
    visibleRows() { return this.rows.slice(this.first, this.last) }
  },
  watch: { rows() { this.goToRow(0) } },
  methods: {
    spacer(height) { return { height: height + 'px', padding: 0, border: 0 } },
    onScroll(event) { this.scrollTop = event.target.scrollTop; this.$emit('scroll-position', this.scrollTop) },
    goToRow(index) {
      const top = Math.max(0, Math.min(Math.max(0, this.rows.length - 1), Number(index) || 0)) * this.rowHeight
      this.scrollTop = top
      if (this.$refs.viewport) this.$refs.viewport.scrollTop = top
    },
    onKey(event) {
      if (event.target !== this.$refs.viewport) return
      const offsets = { ArrowDown: 48, ArrowUp: -48, PageDown: 384, PageUp: -384 }
      if (event.key in offsets) { event.preventDefault(); this.$refs.viewport.scrollTop += offsets[event.key] }
      else if (event.key === 'Home' || event.key === 'End') { event.preventDefault(); this.goToRow(event.key === 'Home' ? 0 : this.rows.length - 1) }
    }
  },
  mounted() { this.$refs.viewport.scrollTop = this.initialScroll }
}
</script>
<style scoped>
.windowed-viewport { max-height: 384px; overflow: auto; overscroll-behavior: contain; }
.windowed-table { table-layout: fixed; }
.windowed-table ::v-deep thead { position: sticky; top: 0; z-index: 1; background: rgb(var(--color-bg)); }
.windowed-table ::v-deep tbody tr[aria-rowindex] { height: 48px; }
.windowed-table ::v-deep tbody tr[aria-rowindex] td { height: 48px; box-sizing: border-box; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.windowed-table ::v-deep tbody tr[aria-rowindex] p { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.windowed-navigation { display: flex; justify-content: space-between; align-items: center; padding: 6px 8px; font-size: 12px; }
.windowed-navigation input { width: 5em; color: inherit; background: transparent; border: 1px solid currentColor; }
</style>
