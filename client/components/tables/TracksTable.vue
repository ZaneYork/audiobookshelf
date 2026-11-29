<template>
  <div class="w-full my-2">
    <div class="w-full bg-primary px-4 md:px-6 py-2 flex items-center cursor-pointer" role="button" tabindex="0" :aria-expanded="showTracks" @keydown.enter.self.prevent="clickBar" @keydown.space.self.prevent="clickBar" @click.stop="clickBar">
      <p class="pr-2 md:pr-4">{{ title }}</p>
      <div class="h-5 md:h-7 w-5 md:w-7 rounded-full bg-white/10 flex items-center justify-center">
        <span class="text-sm font-mono">{{ tracks.length }}</span>
      </div>
      <div class="grow" />
      <ui-btn v-if="userIsAdmin" small :color="showFullPath ? 'bg-gray-600' : 'bg-primary'" class="mr-2 hidden md:block" @click.stop="toggleFullPath">{{ $strings.ButtonFullPath }}</ui-btn>
      <nuxt-link v-if="userCanUpdate && !isFile" :to="`/audiobook/${libraryItemId}/edit`" class="mr-2 md:mr-4" @mousedown.prevent>
        <ui-btn small color="bg-primary">{{ $strings.ButtonManageTracks }}</ui-btn>
      </nuxt-link>
      <div class="cursor-pointer h-10 w-10 rounded-full hover:bg-black-400 flex justify-center items-center duration-500" :class="showTracks ? 'transform rotate-180' : ''">
        <span class="material-symbols text-4xl">&#xe313;</span>
      </div>
    </div>
    <transition name="slide">
      <div v-if="showTracks" class="w-full">
        <div class="flex items-center gap-2 px-4 py-2 bg-bg/60 border-b border-white/10">
          <div class="relative flex-1 min-w-0 max-w-md">
            <input
              v-model="searchInput"
              type="search"
              class="w-full bg-primary/70 text-white text-sm rounded-md border border-white/15 pl-3 pr-7 py-1.5 focus:outline-none focus:border-yellow-400/70"
              placeholder="搜索音轨序号或文件名..."
              aria-label="搜索音轨"
              @click.stop
            />
            <button
              v-if="searchInput"
              type="button"
              class="absolute right-1.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-white text-xs px-1 py-0.5"
              aria-label="Clear search"
              @click.stop="clearSearch"
            >✕</button>
          </div>
          <span v-if="search" class="text-xs font-mono text-gray-400 shrink-0">{{ filteredTracks.length }} / {{ tracks.length }}</span>
        </div>
        <p v-if="search && !filteredTracks.length" class="text-center text-sm text-gray-400 py-6">未找到匹配音轨</p>
        <tables-windowed-table v-else :rows="filteredTracks" :columns="7" :label="$strings.HeaderAudioTracks" :initial-scroll="tableScroll" @scroll-position="tableScroll = $event">
          <template #header><tr>
              <th class="w-10">#</th>
              <th class="text-left">{{ $strings.LabelFilename }}</th>
              <th v-if="!showFullPath" class="text-left w-20 hidden lg:table-cell">{{ $strings.LabelCodec }}</th>
              <th v-if="!showFullPath" class="text-left w-20 hidden xl:table-cell">{{ $strings.LabelBitrate }}</th>
              <th class="text-left w-20 hidden md:table-cell">{{ $strings.LabelSize }}</th>
              <th class="text-left w-20 hidden sm:table-cell">{{ $strings.LabelDuration }}</th>
              <th class="text-center w-16"></th>
            </tr></template>
          <template #row="{ row, index }"><tables-audio-tracks-table-row :key="row.index" :aria-rowindex="index + 2" :track="row" :library-item-id="libraryItemId" :showFullPath="showFullPath" :playable="!!libraryItem" @showMore="showMore" @playTrack="goToTimestamp" /></template>
        </tables-windowed-table>
      </div>
    </transition>

    <modals-audio-file-data-modal v-model="showAudioFileDataModal" :library-item-id="libraryItemId" :audio-file="selectedAudioFile" />
  </div>
</template>

<script>
export default {
  props: {
    title: {
      type: String,
      default: 'Audio Tracks'
    },
    tracks: {
      type: Array,
      default: () => []
    },
    libraryItemId: String,
    libraryItem: {
      type: Object,
      default: null
    },
    isFile: Boolean
  },
  data() {
    return {
      tableScroll: 0,
      showTracks: false,
      showFullPath: false,
      selectedAudioFile: null,
      showAudioFileDataModal: false,
      searchInput: '',
      search: ''
    }
  },
  watch: {
    searchInput(val) {
      clearTimeout(this._searchTimer)
      if (!val) {
        this.search = ''
        return
      }
      this._searchTimer = setTimeout(() => {
        this.search = val
      }, 150)
    }
  },
  computed: {
    indexedTracks() {
      return (this.tracks || []).map((track, idx) => {
        const filename = track.metadata?.filename || ''
        const path = track.metadata?.path || ''
        return {
          track,
          searchText: `${idx + 1} ${track.index ?? ''} ${filename} ${track.title || ''} ${path}`.toLocaleLowerCase()
        }
      })
    },
    filteredTracks() {
      const q = this.search.trim().toLocaleLowerCase()
      if (!q) return this.tracks
      const tokens = q.split(/\s+/).filter(Boolean)
      return this.indexedTracks.filter((entry) => tokens.every((t) => entry.searchText.includes(t))).map((entry) => entry.track)
    },
    userCanDownload() {
      return this.$store.getters['user/getUserCanDownload']
    },
    userCanUpdate() {
      return this.$store.getters['user/getUserCanUpdate']
    },
    userCanDelete() {
      return this.$store.getters['user/getUserCanDelete']
    },
    userIsAdmin() {
      return this.$store.getters['user/getIsAdminOrUp']
    }
  },
  methods: {
    clearSearch() {
      clearTimeout(this._searchTimer)
      this.searchInput = ''
      this.search = ''
    },
    toggleFullPath() {
      this.showFullPath = !this.showFullPath
      localStorage.setItem('showFullPath', this.showFullPath ? 1 : 0)
    },
    clickBar() {
      this.showTracks = !this.showTracks
    },
    showMore(audioFile) {
      this.selectedAudioFile = audioFile
      this.showAudioFileDataModal = true
    },
    goToTimestamp(track) {
      if (!this.libraryItem || !track) return
      const time = Number.isFinite(track.startOffset) ? track.startOffset : 0
      const media = this.libraryItem.media || {}
      const metadata = media.metadata || {}
      const queueItem = {
        libraryItemId: this.libraryItemId,
        libraryId: this.libraryItem.libraryId,
        episodeId: null,
        title: metadata.title,
        subtitle: (metadata.authors || []).map((au) => au.name).join(', '),
        caption: '',
        duration: media.duration || null,
        coverPath: media.coverPath || null
      }
      if (this.$store.getters['getIsMediaStreaming'](this.libraryItemId)) {
        this.$eventBus.$emit('play-item', {
          libraryItemId: this.libraryItemId,
          episodeId: null,
          startTime: time,
          queueItems: [queueItem]
        })
      } else {
        this.$store.commit('globals/setConfirmPrompt', {
          message: `Start playback for "${metadata.title}" at ${this.$secondsToTimestamp(time)}?`,
          callback: (confirmed) => {
            if (confirmed) {
              this.$eventBus.$emit('play-item', {
                libraryItemId: this.libraryItemId,
                episodeId: null,
                startTime: time,
                queueItems: [queueItem]
              })
            }
          },
          type: 'yesNo'
        })
      }
    }
  },
  mounted() {
    if (this.userIsAdmin) {
      this.showFullPath = !!Number(localStorage.getItem('showFullPath') || 0)
    }
  },
  beforeDestroy() {
    clearTimeout(this._searchTimer)
  }
}
</script>
