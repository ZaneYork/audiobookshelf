<template>
  <modals-modal v-model="show" name="chapters" :width="600" :height="'unset'">
    <div id="chapter-modal-wrapper" ref="container" class="w-full rounded-lg bg-bg box-shadow-md overflow-y-auto overflow-x-hidden" style="max-height: 80vh">
      <div class="sticky top-0 z-10 bg-bg border-b border-white/10 px-4 py-2.5 flex items-center gap-2">
        <div class="relative flex-1 min-w-0">
          <input
            v-model="searchInput"
            type="search"
            class="w-full bg-primary/70 text-white text-sm rounded-md border border-white/15 pl-3 pr-7 py-1.5 focus:outline-none focus:border-yellow-400/70"
            :placeholder="$strings.BoundarySearchPlaceholder || '搜索章节号或标题...'"
            :aria-label="$strings.BoundaryFindChapter || '搜索章节'"
          />
          <button
            v-if="searchInput"
            type="button"
            class="absolute right-1.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-white text-xs px-1 py-0.5"
            aria-label="Clear search"
            @click="clearSearch"
          >✕</button>
        </div>
        <span v-if="search" class="text-xs font-mono text-gray-400 shrink-0">{{ filteredChapters.length }}/{{ chapters.length }}</span>
        <button
          v-else-if="currentChapterId !== undefined && currentChapterId !== null"
          type="button"
          class="text-xs px-2 py-1 rounded border border-white/15 text-gray-200 hover:bg-primary/60 shrink-0"
          @click="scrollToChapter"
        >定位当前</button>
      </div>
      <p v-if="!filteredChapters.length" class="text-center text-sm text-gray-400 py-8">未找到匹配章节</p>
      <template v-for="entry in filteredChapters">
        <div :key="entry.chapter.id" :id="`chapter-row-${entry.chapter.id}`" class="flex items-center px-6 py-3 justify-start cursor-pointer relative" :class="entry.chapter.id === currentChapterId ? 'bg-yellow-400/20 hover:bg-yellow-400/10' : entry.chapter.end / _playbackRate <= currentChapterStart ? 'bg-success/10 hover:bg-success/5' : 'hover:bg-primary/10'" @click="clickChapter(entry.chapter)">
          <p class="chapter-title truncate text-sm md:text-base">
            {{ entry.chapter.title }}
          </p>
          <span class="font-mono text-xxs sm:text-xs text-gray-400 pl-2 whitespace-nowrap">{{ $elapsedPrettyExtended((entry.chapter.end - entry.chapter.start) / _playbackRate) }}</span>
          <span class="grow" />
          <span class="font-mono text-xs sm:text-sm text-gray-300">{{ $secondsToTimestamp(entry.chapter.start / _playbackRate) }}</span>

          <div v-show="entry.chapter.id === currentChapterId" class="w-0.5 h-full absolute top-0 left-0 bg-yellow-400" />
        </div>
      </template>
    </div>
  </modals-modal>
</template>

<script>
export default {
  props: {
    value: Boolean,
    chapters: {
      type: Array,
      default: () => []
    },
    currentChapter: {
      type: Object,
      default: () => null
    },
    playbackRate: Number
  },
  data() {
    return {
      searchInput: '',
      search: ''
    }
  },
  watch: {
    value(newVal) {
      if (newVal) {
        this.clearSearch()
        this.$nextTick(this.scrollToChapter)
      }
    },
    searchInput(val) {
      clearTimeout(this._searchTimer)
      if (!val) {
        this.search = ''
        return
      }
      this._searchTimer = setTimeout(() => {
        this.search = val
        if (this.$refs.container) this.$refs.container.scrollTop = 0
      }, 150)
    }
  },
  computed: {
    show: {
      get() {
        return this.value
      },
      set(val) {
        this.$emit('input', val)
      }
    },
    _playbackRate() {
      if (!this.playbackRate || isNaN(this.playbackRate)) return 1
      return this.playbackRate
    },
    currentChapterId() {
      return this.currentChapter?.id ?? null
    },
    currentChapterStart() {
      return (this.currentChapter?.start || 0) / this._playbackRate
    },
    indexedChapters() {
      return (this.chapters || []).map((chapter, index) => ({
        chapter,
        number: index + 1,
        searchText: `${index + 1} ${chapter.id ?? ''} ${chapter.title || ''}`.toLocaleLowerCase()
      }))
    },
    filteredChapters() {
      const q = this.search.trim().toLocaleLowerCase()
      if (!q) return this.indexedChapters
      const tokens = q.split(/\s+/).filter(Boolean)
      return this.indexedChapters.filter((entry) => tokens.every((t) => entry.searchText.includes(t)))
    }
  },
  methods: {
    clearSearch() {
      clearTimeout(this._searchTimer)
      this.searchInput = ''
      this.search = ''
    },
    clickChapter(chap) {
      this.$emit('select', chap)
    },
    scrollToChapter() {
      if (this.currentChapterId === undefined || this.currentChapterId === null) return

      if (this.$refs.container) {
        const currChapterEl = document.getElementById(`chapter-row-${this.currentChapterId}`)
        if (currChapterEl) {
          const containerHeight = this.$refs.container.clientHeight
          this.$refs.container.scrollTo({ top: Math.max(0, currChapterEl.offsetTop - containerHeight / 2) })
        }
      }
    }
  },
  mounted() {
    if (this.value) {
      this.$nextTick(this.scrollToChapter)
    }
  },
  beforeDestroy() {
    clearTimeout(this._searchTimer)
  }
}
</script>

<style>
#chapter-modal-wrapper .chapter-title {
  max-width: calc(100% - 120px);
}
@media (min-width: 640px) {
  #chapter-modal-wrapper .chapter-title {
    max-width: calc(100% - 150px);
  }
}
</style>
