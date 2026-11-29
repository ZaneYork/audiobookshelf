<template>
  <div
    class="bv2-root w-full min-w-0 max-w-full"
    @touchstart.passive="markUserInteraction"
    @touchmove.passive="markUserInteraction"
    @wheel.passive="markUserInteraction"
    @pointerdown.passive="markUserInteraction"
  >
    <boundaries-episode-review v-if="episodeId" :item-id="itemId" :episode-id="episodeId" />
    <section v-if="canManage && !episodeId" class="boundary-review w-full min-w-0" :aria-label="$strings.BoundaryHeader">
      <!-- 1. Top Glanceable Summary & Action Bar -->
      <div class="bv2-summary-card bg-primary/60 border border-white/10 rounded-lg p-3.5 mb-3">
        <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 min-w-0">
          <div class="flex flex-wrap items-center gap-2 min-w-0">
            <button type="button" class="bv2-btn bv2-btn-primary" :disabled="busy || running || !!editing" @click="requestRecognize">
              <span v-if="running" class="bv2-spinner" aria-hidden="true" />
              <span>{{ recognizeButtonLabel }}</span>
            </button>
            <template v-if="manifest">
              <span class="bv2-stat-chip">{{ fmt('BoundarySummaryReadyChapters', readyChapterCount, rows.length) }}</span>
              <span class="bv2-stat-chip bv2-stat-intro">{{ fmt('BoundarySummaryIntroCount', introPresentCount) }}</span>
              <span class="bv2-stat-chip bv2-stat-outro">{{ fmt('BoundarySummaryOutroCount', outroPresentCount) }}</span>
              <span class="bv2-stat-chip" :class="unresolvedChapterCount > 0 ? 'bv2-stat-amber' : 'bv2-stat-muted'">
                {{ fmt('BoundarySummaryPendingCount', unresolvedChapterCount) }}
              </span>
            </template>
          </div>
          <label class="bv2-personal-toggle flex items-center gap-2 shrink-0 select-none">
            <span class="text-xs text-gray-200">{{ $strings.BoundaryPersonalSkipToggle || '本机播放自动跳过' }}</span>
            <ui-toggle-switch v-model="personalSkipEnabled" size="sm" :label="$strings.BoundaryPersonalSkipToggle || '本机播放自动跳过'" :disabled="autoBusy || !autoProfile" @input="savePersonalSkip" />
          </label>
        </div>
      </div>

      <!-- Notices & Alerts -->
      <div v-if="saveNotice" role="status" class="bv2-toast-banner mb-3 flex items-center justify-between gap-2">
        <span class="text-xs">{{ saveNotice }}</span>
        <button type="button" class="bv2-icon-close" aria-label="Close" @click="saveNotice = ''">✕</button>
      </div>
      <div v-if="error" role="alert" class="bv2-error-banner mb-3 flex items-center justify-between gap-2">
        <span class="text-xs">{{ error }}</span>
        <button type="button" class="bv2-icon-close" aria-label="Close" @click="error = ''">✕</button>
      </div>

      <!-- 2. Two Clean Segmented Sub-Tabs -->
      <div role="tablist" class="bv2-subtabs mb-3">
        <button type="button" role="tab" :aria-selected="activeSubTab === 'chapters'" class="bv2-subtab" :class="{ 'is-active': activeSubTab === 'chapters' }" @click="activeSubTab = 'chapters'">
          {{ $strings.BoundaryTabChapters || '章节结果' }} ({{ rows.length }})
        </button>
        <button type="button" role="tab" :aria-selected="activeSubTab === 'rules'" class="bv2-subtab" :class="{ 'is-active': activeSubTab === 'rules' }" @click="activeSubTab = 'rules'">
          {{ $strings.BoundaryTabRules || '识别规则' }} ({{ ruleCount }})
        </button>
      </div>

      <!-- Tab 2: Recognition Rules (mounted via v-show so live rule count stays synced, hidden by default) -->
      <div v-show="activeSubTab === 'rules'" class="min-w-0">
        <boundaries-album-rules
          ref="albumRules"
          :item-id="itemId"
          :segments="activeSubTab === 'rules' && manifest ? manifest.segments : emptyArray"
          :disabled="busy || running || !!editing"
          @applied="onRulesApplied"
          @rules-loaded="ruleCount = $event"
        />
      </div>

      <!-- Tab 1: Chapter Results (Default Active) -->
      <div v-show="activeSubTab === 'chapters'" class="min-w-0">
        <template v-if="manifest">
          <!-- Filter Bar -->
          <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-3 min-w-0">
            <input
              v-model="searchInput"
              type="search"
              class="bv2-search-input"
              :aria-label="$strings.BoundaryFindChapter"
              :placeholder="$strings.BoundarySearchPlaceholder || '搜索章节...'"
            />
            <div class="bv2-filter-pills flex flex-wrap items-center gap-1">
              <button type="button" class="bv2-filter-pill" :class="{ 'is-active': filterMode === 'all' }" @click="setFilter('all')">
                {{ $strings.BoundaryFilterAll || '全部' }} ({{ rows.length }})
              </button>
              <button type="button" class="bv2-filter-pill" :class="{ 'is-active': filterMode === 'unresolved' }" @click="setFilter('unresolved')">
                {{ $strings.BoundaryFilterPending || '待处理' }} ({{ unresolvedChapterCount }})
              </button>
              <button type="button" class="bv2-filter-pill" :class="{ 'is-active': filterMode === 'no-intro' }" @click="setFilter('no-intro')">
                {{ $strings.BoundaryFilterNoIntro || '无片头' }} ({{ noIntroChapterCount }})
              </button>
              <button type="button" class="bv2-filter-pill" :class="{ 'is-active': filterMode === 'no-outro' }" @click="setFilter('no-outro')">
                {{ $strings.BoundaryFilterNoOutro || '无片尾' }} ({{ noOutroChapterCount }})
              </button>
              <button type="button" class="bv2-filter-pill" :class="{ 'is-active': filterMode === 'no-both' }" @click="setFilter('no-both')">
                {{ $strings.BoundaryFilterNoBoth || '无片头片尾' }} ({{ noBothChapterCount }})
              </button>
              <button type="button" class="bv2-filter-pill" :class="{ 'is-active': filterMode === 'manual' }" @click="setFilter('manual')">
                {{ $strings.BoundaryFilterManual || '已人工修正' }} ({{ manualChapterCount }})
              </button>
            </div>
          </div>

          <!-- Inline Sticky Mini Audition Bar -->
          <div v-if="audition" class="bv2-audition-bar mb-3">
            <div class="flex flex-col gap-0.5 min-w-0 flex-1">
              <div class="flex items-center justify-between gap-2 min-w-0">
                <span class="text-xs text-gray-100 truncate">{{ audition.title }}</span>
                <span v-if="audition.loading" class="text-xs text-gray-400 shrink-0">...</span>
              </div>
              <div v-if="audition.rangeHint" class="text-xs font-mono text-emerald-300 break-words leading-snug">
                {{ audition.rangeHint }}
              </div>
            </div>
            <div class="flex items-center gap-2 w-full sm:w-auto min-w-0">
              <audio v-if="previewUrl" ref="miniAudio" controls autoplay :src="previewUrl" :aria-label="$strings.BoundaryAudition" class="bv2-mini-audio" />
              <button type="button" class="bv2-icon-close shrink-0" :aria-label="$strings.ButtonClose" @click="stopPreview">✕</button>
            </div>
          </div>

          <p v-if="manifest.chapterModel === 'tracks'" class="text-xs text-gray-400 mb-2">{{ $strings.BoundaryTrackFallback }}</p>

          <!-- Clean Chapter Rows -->
          <ol class="bv2-chapter-list" :aria-label="$strings.BoundaryChapterList">
            <li v-for="chapter in visible" :key="chapter.id" class="bv2-chapter-row" :data-chapter-id="chapter.id">
              <div class="bv2-row-main">
                <!-- Left: #Index Title + Duration -->
                <div class="bv2-ch-meta min-w-0">
                  <span class="bv2-ch-num">#{{ chapter.number }}</span>
                  <span class="bv2-ch-title" :title="chapter.title || chapter.sourceName">{{ chapter.title || chapter.sourceName || $strings.BoundaryChapterList }}</span>
                  <span class="bv2-ch-dur">{{ shortTime(chapter.end - chapter.start) }}</span>
                </div>

                <!-- Center: Two Clean Horizontal Pills (Zero duplicate text, Zero raw hashes) -->
                <div class="bv2-ch-pills min-w-0">
                  <!-- Intro Pill -->
                  <div v-if="primarySegment(chapter, 'intro')" class="bv2-pill bv2-pill-intro">
                    <span class="bv2-pill-kind">{{ $strings.BoundaryIntro }}</span>
                    <span class="bv2-pill-time font-mono">
                      {{ shortTime(primarySegment(chapter, 'intro').start - chapter.start) }} → {{ shortTime(primarySegment(chapter, 'intro').end - chapter.start) }}
                      <span class="bv2-pill-sec">({{ (primarySegment(chapter, 'intro').end - primarySegment(chapter, 'intro').start).toFixed(1) }}s)</span>
                    </span>
                    <span class="bv2-source-tag">{{ sourceBadge(chapter, 'intro', primarySegment(chapter, 'intro')) }}</span>
                    <button
                      type="button"
                      class="bv2-play-btn"
                      :disabled="auditionBusy"
                      :title="$strings.BoundaryQuickAudition || '试听切点'"
                      :aria-label="($strings.BoundaryQuickAudition || '试听切点') + ' ' + $strings.BoundaryIntro"
                      @click.stop="quickAudition(chapter, 'intro')"
                    >▶</button>
                  </div>
                  <div v-else-if="isConfirmedNone(chapter, 'intro')" class="bv2-pill bv2-pill-none">
                    <span class="bv2-pill-kind">{{ $strings.BoundaryIntro }}</span>
                    <span>{{ $strings.BoundaryNoneShort || '无' }}</span>
                    <span v-if="isEdgeManual(chapter, 'intro')" class="bv2-source-tag">{{ $strings.BoundarySourceManual || '人工修正' }}</span>
                  </div>
                  <div v-else class="bv2-pill bv2-pill-pending">
                    <span class="bv2-pill-kind">{{ $strings.BoundaryIntro }}</span>
                    <span>{{ $strings.BoundaryPendingShort || '待处理' }}</span>
                  </div>

                  <!-- Outro Pill -->
                  <div v-if="primarySegment(chapter, 'outro')" class="bv2-pill bv2-pill-outro">
                    <span class="bv2-pill-kind">{{ $strings.BoundaryOutro }}</span>
                    <span class="bv2-pill-time font-mono">
                      {{ shortTime(primarySegment(chapter, 'outro').start - chapter.start) }} → {{ shortTime(primarySegment(chapter, 'outro').end - chapter.start) }}
                      <span class="bv2-pill-sec">({{ fmt('BoundaryTailShort', (primarySegment(chapter, 'outro').end - primarySegment(chapter, 'outro').start).toFixed(1)) }})</span>
                    </span>
                    <span class="bv2-source-tag">{{ sourceBadge(chapter, 'outro', primarySegment(chapter, 'outro')) }}</span>
                    <button
                      type="button"
                      class="bv2-play-btn"
                      :disabled="auditionBusy"
                      :title="$strings.BoundaryQuickAudition || '试听切点'"
                      :aria-label="($strings.BoundaryQuickAudition || '试听切点') + ' ' + $strings.BoundaryOutro"
                      @click.stop="quickAudition(chapter, 'outro')"
                    >▶</button>
                  </div>
                  <div v-else-if="isConfirmedNone(chapter, 'outro')" class="bv2-pill bv2-pill-none">
                    <span class="bv2-pill-kind">{{ $strings.BoundaryOutro }}</span>
                    <span>{{ $strings.BoundaryNoneShort || '无' }}</span>
                    <span v-if="isEdgeManual(chapter, 'outro')" class="bv2-source-tag">{{ $strings.BoundarySourceManual || '人工修正' }}</span>
                  </div>
                  <div v-else class="bv2-pill bv2-pill-pending">
                    <span class="bv2-pill-kind">{{ $strings.BoundaryOutro }}</span>
                    <span>{{ $strings.BoundaryPendingShort || '待处理' }}</span>
                  </div>
                </div>

                <!-- Right: Compact Fine-Tune & Details Actions -->
                <div class="bv2-ch-actions shrink-0">
                  <button type="button" class="bv2-btn bv2-btn-ghost" :class="{ 'is-active': editing === chapter.id }" :disabled="busy" @click="toggleEdit(chapter)">
                    {{ $strings.BoundaryBtnFineTune || '微调' }}
                  </button>
                  <button type="button" class="bv2-btn bv2-btn-ghost" :disabled="busy" @click="assist(chapter)">
                    {{ $strings.BoundaryBtnDetails || '详情' }}
                  </button>
                </div>
              </div>

              <!-- Ultra-Simple Inline Editor (微调) -->
              <div v-if="editing === chapter.id && editor" class="bv2-inline-editor mt-3">
                <div v-for="kind in ['intro', 'outro']" :key="kind" class="bv2-edit-row">
                  <div class="flex flex-wrap items-center gap-2 min-w-0">
                    <span class="bv2-edit-kind" :class="kind === 'intro' ? 'text-emerald-300' : 'text-sky-300'">
                      {{ $strings[kind === 'intro' ? 'BoundaryIntro' : 'BoundaryOutro'] }}
                    </span>
                    <div class="bv2-seg-group" role="group">
                      <button
                        type="button"
                        class="bv2-seg-btn"
                        :class="{ 'is-active': editor[kind].mode === 'present' }"
                        :disabled="busy"
                        @click="setEditMode(chapter, kind, 'present')"
                      >{{ $strings.BoundaryEditSkipRange || '跳过区间' }}</button>
                      <button
                        type="button"
                        class="bv2-seg-btn"
                        :class="{ 'is-active': editor[kind].mode === 'none' }"
                        :disabled="busy"
                        @click="setEditMode(chapter, kind, 'none')"
                      >{{ $strings.BoundaryEditConfirmNone || '确认无' }}</button>
                      <button
                        type="button"
                        class="bv2-seg-btn"
                        :class="{ 'is-active': editor[kind].mode === 'unreviewed' }"
                        :disabled="busy"
                        @click="setEditMode(chapter, kind, 'unreviewed')"
                      >{{ $strings.BoundaryEditAuto || '交回自动' }}</button>
                    </div>
                  </div>

                  <div v-if="editor[kind].mode === 'present'" class="bv2-edit-controls mt-2 flex flex-wrap items-center gap-2 min-w-0">
                    <label class="bv2-pin-check flex items-center gap-1 text-xs text-gray-300 select-none">
                      <input type="checkbox" v-model="editor[kind].pinEdge" :disabled="busy" @change="onPinEdgeChange(chapter, kind)" />
                      <span>{{ kind === 'intro' ? ($strings.BoundaryPinChapterStart || '从章头(0:00)起') : ($strings.BoundaryPinChapterEnd || '到章末结束') }}</span>
                    </label>

                    <div class="flex items-center gap-1 min-w-0">
                      <input
                        v-model="editor[kind].startText"
                        type="text"
                        inputmode="decimal"
                        class="bv2-time-input font-mono"
                        :disabled="busy || (kind === 'intro' && editor[kind].pinEdge)"
                        :aria-label="$strings.BoundaryStart"
                        @input="onTimeInput(chapter, kind, 'start')"
                      />
                      <span class="text-xs text-gray-400">→</span>
                      <input
                        v-model="editor[kind].endText"
                        type="text"
                        inputmode="decimal"
                        class="bv2-time-input font-mono"
                        :disabled="busy || (kind === 'outro' && editor[kind].pinEdge)"
                        :aria-label="$strings.BoundaryEnd"
                        @input="onTimeInput(chapter, kind, 'end')"
                      />
                    </div>

                    <div class="flex flex-wrap items-center gap-1">
                      <button type="button" class="bv2-nudge-btn" :disabled="busy" @click="nudgeCutPoint(chapter, kind, -5)">-5s</button>
                      <button type="button" class="bv2-nudge-btn" :disabled="busy" @click="nudgeCutPoint(chapter, kind, -0.5)">-0.5s</button>
                      <button type="button" class="bv2-nudge-btn" :disabled="busy" @click="nudgeCutPoint(chapter, kind, 0.5)">+0.5s</button>
                      <button type="button" class="bv2-nudge-btn" :disabled="busy" @click="nudgeCutPoint(chapter, kind, 5)">+5s</button>
                    </div>

                    <span v-if="draftDurationLabel(chapter, kind)" class="bv2-draft-dur font-mono text-xs">
                      {{ draftDurationLabel(chapter, kind) }}
                    </span>

                    <button
                      v-if="kind === 'intro'"
                      type="button"
                      class="bv2-btn bv2-btn-ghost bv2-btn-xs"
                      :disabled="busy || auditionBusy"
                      @click="previewDraftCut(chapter, 'intro', 'after')"
                    >
                      ▶ 试听起播
                    </button>
                    <template v-else>
                      <button
                        type="button"
                        class="bv2-btn bv2-btn-ghost bv2-btn-xs"
                        :disabled="busy || auditionBusy"
                        @click="previewDraftCut(chapter, 'outro', 'before')"
                      >
                        ▶ 听切前
                      </button>
                      <button
                        type="button"
                        class="bv2-btn bv2-btn-ghost bv2-btn-xs"
                        :disabled="busy || auditionBusy"
                        @click="previewDraftCut(chapter, 'outro', 'after')"
                      >
                        ▶ 听切后
                      </button>
                    </template>
                  </div>
                </div>

                <div class="bv2-edit-footer mt-3 pt-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                  <span class="text-xs text-gray-400">{{ $strings.BoundarySaveSyncHint || '保存后将自动学习特征并同步匹配同书相似章节' }}</span>
                  <div class="flex items-center justify-end gap-2 shrink-0">
                    <button type="button" class="bv2-btn bv2-btn-ghost" :disabled="busy" @click="cancel">{{ $strings.ButtonCancel }}</button>
                    <button type="button" class="bv2-btn bv2-btn-primary" :disabled="busy" @click="save(chapter)">
                      {{ $strings.BoundarySaveAndSync || '保存并同步' }}
                    </button>
                  </div>
                </div>
              </div>
            </li>
          </ol>

          <p v-if="!filtered.length" class="my-6 text-center text-sm text-gray-400">{{ $strings.BoundaryNoMatchingChapters }}</p>

          <!-- Pagination -->
          <nav v-if="filtered.length > pageSize" class="flex items-center justify-center gap-3 my-4" :aria-label="$strings.BoundaryChapterPages">
            <button type="button" class="bv2-btn bv2-btn-ghost" :disabled="page === 0 || busy" @click="page--">{{ $strings.ButtonPrevious }}</button>
            <span class="text-xs text-gray-300 font-mono">{{ page + 1 }} / {{ Math.ceil(filtered.length / pageSize) }}</span>
            <button type="button" class="bv2-btn bv2-btn-ghost" :disabled="(page + 1) * pageSize >= filtered.length || busy" @click="page++">{{ $strings.ButtonNext }}</button>
          </nav>
        </template>
      </div>

      <!-- On-Demand Details Modal (ASR Transcripts, Word Timestamps, Raw Evidence) -->
      <div v-if="assistance" class="bv2-assist-overlay" @click.self="closeAssist" @keydown.esc.stop="closeAssist">
        <div ref="assistance" role="dialog" aria-modal="true" tabindex="-1" :aria-label="$strings.BoundaryAssist" class="bv2-assist-dialog rounded-lg shadow-xl p-4">
          <div class="flex items-start justify-between gap-3 mb-3">
            <h3 class="font-semibold text-sm sm:text-base break-words min-w-0">{{ assistance.chapter.title || assistance.chapter.sourceName }}</h3>
            <button type="button" class="bv2-btn bv2-btn-ghost shrink-0" @click="closeAssist">{{ $strings.ButtonClose }}</button>
          </div>
          <div class="flex flex-wrap gap-2 mb-3">
            <button v-for="kind in ['intro', 'outro']" :key="kind" type="button" class="bv2-btn bv2-btn-ghost" :disabled="auditionBusy" @click="quickAudition(assistance.chapter, kind, true)">
              ▶ {{ $strings.BoundaryListen }} · {{ $strings[kind === 'intro' ? 'BoundaryIntro' : 'BoundaryOutro'] }}
            </button>
          </div>
          <audio v-if="assistPreviewUrl" controls autoplay :src="assistPreviewUrl" :aria-label="$strings.BoundaryAudition" class="w-full max-w-full h-8 mb-3" />
          <p v-if="assistance.loading" role="status" class="text-xs text-gray-400">{{ $strings.BoundaryChapterState_pending }}</p>
          <p v-if="!assistance.loading && !assistance.transcripts.length" class="text-xs text-gray-400">{{ $strings.BoundaryNoTranscript }}</p>
          <article v-for="(row, index) in assistance.transcripts" :key="index" class="py-3 border-t border-white/10">
            <div class="text-xs text-gray-400 break-words font-mono">
              {{ row.provider || row.modelId || 'ASR' }} · {{ detailTime(row.start - assistance.chapter.start) }}–{{ detailTime(row.end - assistance.chapter.start) }}
            </div>
            <p class="text-sm whitespace-pre-wrap break-words my-2 text-gray-100">{{ row.text }}</p>
            <p v-if="row.reason" class="text-xs text-gray-400 whitespace-pre-wrap break-words mb-2">{{ row.reason }}</p>
            <details v-if="row.words && row.words.length">
              <summary class="text-xs text-gray-300 cursor-pointer select-none">{{ $strings.BoundaryWordTimes }}</summary>
              <div class="text-xs font-mono break-words mt-2 text-gray-300 leading-relaxed">
                <span v-for="(word, i) in row.words" :key="i">{{ detailTime(word.start - assistance.chapter.start) }} {{ word.word || word.text }} · </span>
              </div>
            </details>
          </article>
          <details v-if="assistance.evidence.length" class="mt-3 pt-2 border-t border-white/10">
            <summary class="text-xs text-gray-400 cursor-pointer select-none">{{ $strings.BoundaryEvidence }}</summary>
            <pre class="text-xs font-mono whitespace-pre-wrap break-words mt-2 text-gray-300 bg-black/30 p-2.5 rounded">{{ JSON.stringify(assistance.evidence, null, 2) }}</pre>
          </details>
        </div>
      </div>

      <!-- Recognize / Re-recognize Secondary Confirmation Modal -->
      <div
        v-if="confirmRecognizeOpen"
        class="bv2-confirm-overlay"
        @click.self="confirmRecognizeOpen = false"
        @keydown.esc.stop="confirmRecognizeOpen = false"
      >
        <div role="alertdialog" aria-modal="true" class="bv2-confirm-dialog rounded-lg shadow-xl p-4">
          <h3 class="font-semibold text-base text-white mb-2">{{ recognizeConfirmTitle }}</h3>
          <p class="text-xs sm:text-sm text-gray-300 leading-relaxed mb-4">{{ recognizeConfirmMessage }}</p>
          <div class="flex items-center justify-end gap-2">
            <button type="button" class="bv2-btn bv2-btn-ghost" :disabled="busy" @click="confirmRecognizeOpen = false">
              {{ $strings.ButtonCancel || '取消' }}
            </button>
            <button type="button" class="bv2-btn bv2-btn-primary" :disabled="busy" @click="confirmAndRecognize">
              {{ recognizeConfirmActionLabel }}
            </button>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>

<script>
const EMPTY_ARRAY = Object.freeze([])

function freezeManifest(data) {
  if (!data || typeof data !== 'object') return data
  if (Array.isArray(data.logicalChapters)) {
    for (let i = 0; i < data.logicalChapters.length; i++) {
      const ch = data.logicalChapters[i]
      if (ch && typeof ch === 'object') {
        if (Array.isArray(ch.parts)) Object.freeze(ch.parts)
        if (ch.edgeStates && typeof ch.edgeStates === 'object') Object.freeze(ch.edgeStates)
        if (ch.manualEdges && typeof ch.manualEdges === 'object') Object.freeze(ch.manualEdges)
        Object.freeze(ch)
      }
    }
    Object.freeze(data.logicalChapters)
  }
  if (Array.isArray(data.segments)) {
    for (let i = 0; i < data.segments.length; i++) {
      if (data.segments[i] && typeof data.segments[i] === 'object') Object.freeze(data.segments[i])
    }
    Object.freeze(data.segments)
  }
  return Object.freeze(data)
}

export default {
  props: {
    embedded: Boolean,
    itemId: { type: String, required: true },
    episodeId: { type: String, default: null }
  },
  data() {
    return {
      manifest: null,
      liveRecognition: null,
      emptyArray: EMPTY_ARRAY,
      busy: false,
      auditionBusy: false,
      error: '',
      saveNotice: '',
      activeSubTab: 'chapters',
      ruleCount: 0,
      searchInput: '',
      search: '',
      filterMode: 'all',
      page: 0,
      pageSize: 20,
      editing: '',
      editRevision: '',
      editor: null,
      audition: null,
      previewUrl: null,
      assistPreviewUrl: null,
      assistance: null,
      autoProfile: null,
      personalSkipEnabled: false,
      autoBusy: false,
      generation: 0,
      poll: null,
      loadingManifest: false,
      pollingProgress: false,
      pendingFullReload: false,
      lastLoadAt: 0,
      lastProgressAt: 0,
      pollErrors: 0,
      confirmRecognizeOpen: false
    }
  },
  computed: {
    canManage() {
      return !!this.$store.getters['user/getUserCanUpdate'] && !this.itemId.startsWith('local')
    },
    endpoint() {
      return `/api/items/${encodeURIComponent(this.itemId)}`
    },
    autoEndpoint() {
      return `${this.endpoint}/boundary-auto`
    },
    activeRecognition() {
      return this.liveRecognition || this.manifest?.recognition || null
    },
    running() {
      return this.activeRecognition?.state === 'running'
    },
    hasExistingRecognition() {
      const state = this.activeRecognition?.state
      return state === 'completed' || this.readyChapterCount > 0
    },
    recognizeButtonLabel() {
      const run = this.activeRecognition
      if (run?.state === 'running') {
        return this.fmt('BoundaryRecognizingProgress', run.completed || 0, run.total || 0)
      }
      if (run?.state === 'partial') {
        return this.$strings.BoundaryRecognizeShortResume || '继续识别'
      }
      if (this.hasExistingRecognition) {
        return this.$strings.BoundaryRecognizeAgain || '重新识别全书'
      }
      return this.$strings.BoundaryRecognizeAll || '自动识别全书'
    },
    recognizeConfirmTitle() {
      const state = this.activeRecognition?.state
      if (state === 'partial') return '确认继续识别？'
      if (this.hasExistingRecognition) return '确认重新识别全书？'
      return '确认开始自动识别？'
    },
    recognizeConfirmActionLabel() {
      const state = this.activeRecognition?.state
      if (state === 'partial') return '确认继续'
      if (this.hasExistingRecognition) return '确认重新识别'
      return '确认开始'
    },
    recognizeConfirmMessage() {
      const total = this.rows.length
      const ready = this.readyChapterCount
      const state = this.activeRecognition?.state
      if (state === 'partial') {
        return `本书共 ${total} 集，当前已完成 ${ready} 集。确认继续在后台识别剩余章节吗？`
      }
      if (this.hasExistingRecognition) {
        return `本书共 ${total} 集，当前已有 ${ready} 集识别结果。重新识别将在后台重新分析未锁定章节（大部头书籍可能需要数分钟；已人工修正的章节会保留）。确定要继续吗？`
      }
      return `本书共 ${total} 集，将在后台自动分析全书片头/片尾（大部头书籍可能需要数分钟）。确定开始识别吗？`
    },
    chapterIndex() {
      const logical = this.manifest?.logicalChapters || EMPTY_ARRAY
      const segs = this.manifest?.segments || EMPTY_ARRAY
      const n = logical.length
      const rows = new Array(n)
      const byChapter = new Map()
      for (let i = 0; i < n; i++) {
        const ch = logical[i]
        byChapter.set(ch.id, [])
        rows[i] = {
          ...ch,
          number: i + 1,
          _searchText: `${i + 1} ${ch.title || ''} ${ch.sourceName || ''}`.toLocaleLowerCase()
        }
      }
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i]
        let lo = 0
        let hi = n
        while (lo < hi) {
          const mid = (lo + hi) >> 1
          if (rows[mid].start <= s.start) lo = mid + 1
          else hi = mid
        }
        const c = rows[lo - 1]
        if (c && s.start < c.end) byChapter.get(c.id).push(s)
      }
      let ready = 0
      let introPresent = 0
      let outroPresent = 0
      let introNoneCount = 0
      let outroNoneCount = 0
      let bothNoneCount = 0
      let unresolved = 0
      let manual = 0
      for (let i = 0; i < n; i++) {
        const ch = rows[i]
        const list = byChapter.get(ch.id)
        let firstIntro = null
        let lastOutro = null
        for (let j = 0; j < list.length; j++) {
          const s = list[j]
          if (s.reviewStatus === 'rejected') continue
          if (s.kind === 'intro' && !firstIntro) firstIntro = s
          else if (s.kind === 'outro') lastOutro = s
        }
        const introManual = ch.edgeStates?.intro?.status === 'manual-locked' || Boolean(ch.manualEdges?.intro && ['present', 'none', 'confirmed'].includes(ch.manualEdges.intro.status))
        const outroManual = ch.edgeStates?.outro?.status === 'manual-locked' || Boolean(ch.manualEdges?.outro && ['present', 'none', 'confirmed'].includes(ch.manualEdges.outro.status))
        const introStatus = ch.edgeStates?.intro?.status || 'queued'
        const outroStatus = ch.edgeStates?.outro?.status || 'queued'
        const introNone = !firstIntro && (introStatus === 'none' || introStatus === 'manual-locked' || ch.manualEdges?.intro?.status === 'none')
        const outroNone = !lastOutro && (outroStatus === 'none' || outroStatus === 'manual-locked' || ch.manualEdges?.outro?.status === 'none')
        const introUnresolved = !firstIntro && !['present', 'none', 'manual-locked'].includes(introStatus)
        const outroUnresolved = !lastOutro && !['present', 'none', 'manual-locked'].includes(outroStatus)
        const isUnresolved = introUnresolved || outroUnresolved
        const isManual = introManual || outroManual
        ch._introSeg = firstIntro
        ch._outroSeg = lastOutro
        ch._isIntroNone = introNone
        ch._isOutroNone = outroNone
        ch._isUnresolved = isUnresolved
        ch._isManual = isManual
        Object.freeze(ch)
        if (firstIntro) introPresent++
        if (lastOutro) outroPresent++
        if (introNone) introNoneCount++
        if (outroNone) outroNoneCount++
        if (introNone && outroNone) bothNoneCount++
        if (isUnresolved) unresolved++
        else ready++
        if (isManual) manual++
      }
      return Object.freeze({
        rows: Object.freeze(rows),
        byChapter,
        stats: Object.freeze({ ready, introPresent, outroPresent, introNoneCount, outroNoneCount, bothNoneCount, unresolved, manual })
      })
    },
    rows() {
      return this.chapterIndex.rows
    },
    byChapter() {
      return this.chapterIndex.byChapter
    },
    readyChapterCount() {
      return this.chapterIndex.stats.ready
    },
    introPresentCount() {
      return this.chapterIndex.stats.introPresent
    },
    outroPresentCount() {
      return this.chapterIndex.stats.outroPresent
    },
    noIntroChapterCount() {
      return this.chapterIndex.stats.introNoneCount
    },
    noOutroChapterCount() {
      return this.chapterIndex.stats.outroNoneCount
    },
    noBothChapterCount() {
      return this.chapterIndex.stats.bothNoneCount
    },
    unresolvedChapterCount() {
      return this.chapterIndex.stats.unresolved
    },
    manualChapterCount() {
      return this.chapterIndex.stats.manual
    },
    filtered() {
      const query = this.search.trim().toLocaleLowerCase()
      const rows = this.rows
      if (this.filterMode === 'all' && !query) return rows
      return rows.filter((row) => {
        if (this.filterMode === 'unresolved' && !row._isUnresolved) return false
        if (this.filterMode === 'no-intro' && !row._isIntroNone) return false
        if (this.filterMode === 'no-outro' && !row._isOutroNone) return false
        if (this.filterMode === 'no-both' && !(row._isIntroNone && row._isOutroNone)) return false
        if (this.filterMode === 'manual' && !row._isManual) return false
        if (!query) return true
        return row._searchText.includes(query)
      })
    },
    visible() {
      return this.filtered.slice(this.page * this.pageSize, (this.page + 1) * this.pageSize)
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
    },
    search() {
      this.page = 0
    },
    itemId() {
      this.reset()
      this.load()
      this.loadAutoProfile()
    },
    canManage() {
      this.reset()
      this.load()
      this.loadAutoProfile()
    }
  },
  methods: {
    fmt(key, ...args) {
      const tpl = this.$strings?.[key] || key
      return args.reduce((acc, val, idx) => acc.split(`{${idx}}`).join(String(val)), tpl)
    },
    shortTime(value) {
      const total = Math.max(0, Math.round(Number(value) || 0))
      const hrs = Math.floor(total / 3600)
      const mins = Math.floor((total % 3600) / 60)
      const secs = String(total % 60).padStart(2, '0')
      return hrs > 0 ? `${hrs}:${String(mins).padStart(2, '0')}:${secs}` : `${mins}:${secs}`
    },
    detailTime(value) {
      const clamped = Math.max(0, Number(value) || 0)
      const totalCenti = Math.round(clamped * 100)
      const minutes = Math.floor(totalCenti / 6000)
      const remCenti = totalCenti - minutes * 6000
      const secs = Math.floor(remCenti / 100)
      const centi = remCenti % 100
      return `${minutes}:${String(secs).padStart(2, '0')}.${String(centi).padStart(2, '0')}`
    },
    formatEditTime(value) {
      const clamped = Math.max(0, Number(value) || 0)
      const totalCenti = Math.round(clamped * 100)
      const mins = Math.floor(totalCenti / 6000)
      const remCenti = totalCenti - mins * 6000
      const secs = Math.floor(remCenti / 100)
      const centi = remCenti % 100
      const frac = centi % 10 === 0 ? String(centi / 10) : String(centi).padStart(2, '0')
      return `${mins}:${String(secs).padStart(2, '0')}.${frac}`
    },
    parseEditTime(raw) {
      const text = String(raw ?? '').trim().replace(/：/g, ':')
      if (!text) return NaN
      if (/^\d+(?:\.\d+)?$/.test(text)) return Number(text)
      const mmss = /^(\d+):(\d{1,2}(?:\.\d+)?)$/.exec(text)
      if (mmss) {
        const sec = Number(mmss[2])
        if (sec >= 60) return NaN
        return Number(mmss[1]) * 60 + sec
      }
      const hhmmss = /^(\d+):(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/.exec(text)
      if (hhmmss) {
        const m = Number(hhmmss[2])
        const s = Number(hhmmss[3])
        if (m >= 60 || s >= 60) return NaN
        return Number(hhmmss[1]) * 3600 + m * 60 + s
      }
      return NaN
    },
    setFilter(mode) {
      this.filterMode = mode
      this.page = 0
    },
    segments(chapter, kind) {
      return (this.byChapter.get(chapter.id) || []).filter((s) => s.kind === kind && s.reviewStatus !== 'rejected')
    },
    primarySegment(chapter, kind) {
      if (kind === 'intro' && '_introSeg' in chapter) return chapter._introSeg
      if (kind === 'outro' && '_outroSeg' in chapter) return chapter._outroSeg
      const list = this.segments(chapter, kind)
      if (!list.length) return null
      return kind === 'intro' ? list[0] : list[list.length - 1]
    },
    edgeStatus(chapter, kind) {
      return chapter.edgeStates?.[kind]?.status || 'queued'
    },
    isEdgeManual(chapter, kind) {
      const m = chapter.manualEdges?.[kind]
      return chapter.edgeStates?.[kind]?.status === 'manual-locked' || Boolean(m && ['present', 'none', 'confirmed'].includes(m.status))
    },
    isChapterManual(chapter) {
      if ('_isManual' in chapter) return chapter._isManual
      return this.isEdgeManual(chapter, 'intro') || this.isEdgeManual(chapter, 'outro')
    },
    isConfirmedNone(chapter, kind) {
      if (this.primarySegment(chapter, kind)) return false
      const st = this.edgeStatus(chapter, kind)
      if (st === 'none') return true
      if (st === 'manual-locked') return true
      return chapter.manualEdges?.[kind]?.status === 'none'
    },
    isChapterUnresolved(chapter) {
      if ('_isUnresolved' in chapter) return chapter._isUnresolved
      return ['intro', 'outro'].some((kind) => {
        if (this.primarySegment(chapter, kind)) return false
        return !['present', 'none', 'manual-locked'].includes(this.edgeStatus(chapter, kind))
      })
    },
    sourceBadge(chapter, kind, seg) {
      if (!seg) return ''
      const ev = seg.evidence || {}
      if (this.isEdgeManual(chapter, kind) || ev.approval === 'manual-chapter-edit' || ev.route === 'manual-chapter-edit') {
        return this.$strings.BoundarySourceManual || '人工修正'
      }
      if (ev.route === 'v2-human-acoustic' || ev.approval === 'human-template-reuse') {
        return this.$strings.BoundarySourceLearned || '人工复用'
      }
      const rid = String(ev.ruleId || '')
      const tier = String(ev.tier || '')
      const reason = String(ev.reason || '')
      if (tier.startsWith('L1') || rid.startsWith('tmpl-') || reason.includes('l1') || ev.acousticVerified) {
        return this.$strings.BoundarySourceAcoustic || '声学模板'
      }
      if (rid || tier.startsWith('L3') || ev.route === 'album-rule-v1') {
        return this.$strings.BoundarySourceRule || '规则匹配'
      }
      return this.$strings.BoundarySourceSmart || '智能识别'
    },
    fail(error) {
      this.error =
        error.response?.status === 409
          ? this.$strings.BoundarySourceConflict
          : error.response?.status === 403
            ? this.$strings.BoundaryPermission
            : this.$strings.BoundaryRequestError
    },
    async loadAutoProfile() {
      if (!this.itemId || this.itemId.startsWith('local') || this.episodeId) return
      const generation = this.generation
      this.autoBusy = true
      try {
        const { data } = await this.$axios.get(this.autoEndpoint)
        if (generation === this.generation) {
          this.autoProfile = data
          this.personalSkipEnabled = !!data.enabled
        }
      } catch {
        // Non-fatal in review modal
      } finally {
        if (generation === this.generation) this.autoBusy = false
      }
    },
    async savePersonalSkip() {
      if (!this.autoProfile) return
      const generation = this.generation
      this.autoBusy = true
      this.error = ''
      try {
        const { data } = await this.$axios.put(this.autoEndpoint, {
          enabled: this.personalSkipEnabled,
          introText: this.autoProfile.introText || '',
          outroText: this.autoProfile.outroText || '',
          expectedRevision: this.autoProfile.revision
        })
        if (generation !== this.generation) return
        this.autoProfile = data
        this.personalSkipEnabled = !!data.enabled
        this.$eventBus?.$emit('automatic-boundaries-changed', {
          itemId: this.itemId,
          enabled: this.personalSkipEnabled,
          userId: this.$store?.state?.user?.user?.id,
          configId: this.$store?.state?.user?.serverConnectionConfig?.id
        })
      } catch (error) {
        if (generation === this.generation) {
          this.personalSkipEnabled = !!this.autoProfile.enabled
          this.fail(error)
        }
      } finally {
        if (generation === this.generation) this.autoBusy = false
      }
    },
    onExternalAutoChanged(payload) {
      if (payload && payload.itemId === this.itemId && typeof payload.enabled === 'boolean') {
        this.personalSkipEnabled = payload.enabled
        this.loadAutoProfile()
      }
    },
    markUserInteraction() {
      this._lastInteractionAt = Date.now()
    },
    isUserInteracting() {
      return Date.now() - (this._lastInteractionAt || 0) < 650
    },
    async pollProgress() {
      if (!this.canManage || this.episodeId || this.pollingProgress || this.loadingManifest) return
      const generation = this.generation
      this.pollingProgress = true
      this.lastProgressAt = Date.now()
      try {
        const { data } = await this.$axios.get(this.endpoint + '/boundaries?review=1&progress=1')
        if (generation !== this.generation) return
        this.pollErrors = 0
        const nextRec = data?.recognition || null
        if (nextRec) {
          const wasRunning = this.running
          this.liveRecognition = nextRec
          if (wasRunning && nextRec.state !== 'running') {
            if (this.isUserInteracting() || this.editing) {
              this.pendingFullReload = true
            } else {
              this.pendingFullReload = false
              this.load()
            }
          }
        }
      } catch (error) {
        if (generation === this.generation) {
          this.pollErrors++
          if (this.pollErrors >= 3) this.fail(error)
        }
      } finally {
        if (generation === this.generation) {
          this.pollingProgress = false
          this.lastProgressAt = Date.now()
        }
      }
    },
    async load(isPoll = false) {
      if (!this.canManage || this.episodeId) return
      if (isPoll && this.loadingManifest) return
      const generation = this.generation
      this.loadingManifest = true
      this.lastLoadAt = Date.now()
      try {
        const { data } = await this.$axios.get(this.endpoint + '/boundaries?review=1&compact=1')
        if (generation === this.generation) {
          this.pollErrors = 0
          this.error = ''
          this.pendingFullReload = false
          const prior = this.manifest
          const wasRunning = this.running
          this.manifest = freezeManifest(data)
          this.liveRecognition = data?.recognition || null
          if (prior?.manifestRevision && prior.manifestRevision !== data.manifestRevision) {
            this.$eventBus?.$emit('boundary-markers-changed', {
              itemId: this.itemId,
              userId: this.$store?.state?.user?.user?.id,
              configId: this.$store?.state?.user?.serverConnectionConfig?.id
            })
          }
          if (wasRunning && data.recognition?.state !== 'running') {
            this.$refs.albumRules?.load()
            this.loadAutoProfile()
          }
        }
      } catch (error) {
        if (generation === this.generation) {
          if (isPoll) {
            this.pollErrors++
            if (this.pollErrors >= 2) this.fail(error)
          } else {
            this.fail(error)
          }
        }
      } finally {
        if (generation === this.generation) {
          this.loadingManifest = false
          this.lastLoadAt = Date.now()
        }
      }
    },
    async onRulesApplied() {
      await this.load()
      await this.loadAutoProfile()
    },
    requestRecognize() {
      if (this.busy || this.running || this.editing) return
      this.confirmRecognizeOpen = true
    },
    async confirmAndRecognize() {
      this.confirmRecognizeOpen = false
      await this.recognize()
    },
    async recognize() {
      this.busy = true
      this.error = ''
      this.saveNotice = ''
      const generation = this.generation
      try {
        const { data } = await this.$axios.post(this.endpoint + '/boundary-recognize')
        if (generation === this.generation) {
          this.cancel()
          this.liveRecognition = data
          this.lastProgressAt = Date.now()
          if (!this.manifest) {
            await this.load()
          } else if (data?.state !== 'running') {
            await this.load()
            await this.$refs.albumRules?.load()
            await this.loadAutoProfile()
          }
        }
      } catch (error) {
        if (generation === this.generation) this.fail(error)
      } finally {
        if (generation === this.generation) this.busy = false
      }
    },
    toggleEdit(chapter) {
      if (this.editing === chapter.id) {
        this.cancel()
        return
      }
      this.edit(chapter)
    },
    edit(chapter) {
      this.error = ''
      this.saveNotice = ''
      this.editing = chapter.id
      this.editRevision = chapter.chapterRevision
      const dur = Math.max(0.1, chapter.end - chapter.start)
      const stateFor = (kind) => {
        const seg = this.primarySegment(chapter, kind)
        if (seg) {
          const relStart = Math.max(0, seg.start - chapter.start)
          const relEnd = Math.min(dur, seg.end - chapter.start)
          const pinEdge = kind === 'intro' ? relStart <= 0.05 : Math.abs(dur - relEnd) <= 0.08
          return {
            mode: 'present',
            dirty: false,
            pinEdge,
            startText: this.formatEditTime(pinEdge && kind === 'intro' ? 0 : relStart),
            endText: this.formatEditTime(pinEdge && kind === 'outro' ? dur : relEnd)
          }
        }
        const defaultStart = kind === 'intro' ? 0 : Math.max(0, dur - Math.min(15, dur * 0.2))
        const defaultEnd = kind === 'intro' ? Math.min(20, dur * 0.25) : dur
        return {
          mode: this.isConfirmedNone(chapter, kind) ? 'none' : 'unreviewed',
          dirty: false,
          pinEdge: true,
          startText: this.formatEditTime(defaultStart),
          endText: this.formatEditTime(defaultEnd)
        }
      }
      this.editor = {
        intro: stateFor('intro'),
        outro: stateFor('outro')
      }
    },
    setEditMode(chapter, kind, mode) {
      if (!this.editor) return
      const side = this.editor[kind]
      side.mode = mode
      side.dirty = true
      if (mode === 'present') {
        this.onPinEdgeChange(chapter, kind)
      }
    },
    onPinEdgeChange(chapter, kind) {
      if (!this.editor) return
      const side = this.editor[kind]
      side.dirty = true
      const dur = Math.max(0.1, chapter.end - chapter.start)
      if (side.pinEdge) {
        if (kind === 'intro') side.startText = this.formatEditTime(0)
        else side.endText = this.formatEditTime(dur)
      }
    },
    onTimeInput(chapter, kind, field) {
      if (!this.editor) return
      const side = this.editor[kind]
      side.dirty = true
      if (kind === 'intro' && field === 'start') side.pinEdge = false
      if (kind === 'outro' && field === 'end') side.pinEdge = false
    },
    nudgeCutPoint(chapter, kind, delta) {
      if (!this.editor) return
      const side = this.editor[kind]
      side.mode = 'present'
      side.dirty = true
      const dur = Math.max(0.1, chapter.end - chapter.start)
      let s = kind === 'intro' && side.pinEdge ? 0 : this.parseEditTime(side.startText)
      let e = kind === 'outro' && side.pinEdge ? dur : this.parseEditTime(side.endText)
      if (!Number.isFinite(s)) s = 0
      if (!Number.isFinite(e)) e = dur
      if (kind === 'intro') {
        e = Math.min(dur - 0.1, Math.max(s + 0.2, Number((e + delta).toFixed(2))))
        side.endText = this.formatEditTime(e)
      } else {
        s = Math.max(0, Math.min(Math.min(dur, e) - 0.2, Number((s + delta).toFixed(2))))
        side.startText = this.formatEditTime(s)
      }
    },
    draftDurationLabel(chapter, kind) {
      const side = this.editor?.[kind]
      if (!side || side.mode !== 'present') return ''
      const dur = chapter.end - chapter.start
      const s = kind === 'intro' && side.pinEdge ? 0 : this.parseEditTime(side.startText)
      const e = kind === 'outro' && side.pinEdge ? dur : this.parseEditTime(side.endText)
      if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) return ''
      return this.fmt(kind === 'intro' ? 'BoundarySkipShort' : 'BoundaryTailShort', (e - s).toFixed(1))
    },
    cancel() {
      this.editing = ''
      this.editRevision = ''
      this.editor = null
    },
    async save(chapter) {
      if (!this.editor) return
      this.error = ''
      const dur = chapter.end - chapter.start
      const edgeReviews = { intro: 'preserve', outro: 'preserve' }
      const values = { intro: [], outro: [] }

      for (const kind of ['intro', 'outro']) {
        const side = this.editor[kind]
        if (!side.dirty) {
          edgeReviews[kind] = 'preserve'
          continue
        }
        edgeReviews[kind] = side.mode
        if (side.mode === 'present') {
          const rawStart = kind === 'intro' && side.pinEdge ? 0 : this.parseEditTime(side.startText)
          const rawEnd = kind === 'outro' && side.pinEdge ? dur : this.parseEditTime(side.endText)
          if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd) || rawStart < 0 || rawEnd <= rawStart || rawEnd > dur + 0.02) {
            this.error = this.$strings.BoundaryInvalidInterval
            return
          }
          const clampedStart = Math.max(0, Math.min(dur, Number(rawStart.toFixed(6))))
          const clampedEnd = Math.min(dur, Number(Math.min(dur, rawEnd).toFixed(6)))
          if (clampedEnd <= clampedStart) {
            this.error = this.$strings.BoundaryInvalidInterval
            return
          }
          values[kind].push({
            start: clampedStart,
            end: clampedEnd
          })
        }
      }

      if (edgeReviews.intro === 'preserve' && edgeReviews.outro === 'preserve') {
        this.cancel()
        return
      }

      const generation = this.generation
      this.busy = true
      try {
        const { data } = await this.$axios.put(this.endpoint + '/boundary-chapter', {
          chapterId: chapter.id,
          chapterVersion: chapter.version,
          assetRevision: this.manifest.assetRevision,
          expectedChapterRevision: this.editRevision,
          edgeReviews,
          ...values
        })
        if (generation === this.generation) {
          this.manifest = freezeManifest(data)
          this.liveRecognition = data?.recognition || null
          const chTitle = chapter.title || chapter.sourceName || `#${chapter.number}`
          this.saveNotice = this.fmt('BoundarySavedToast', chTitle)
          this.cancel()
          await this.$refs.albumRules?.load()
          await this.loadAutoProfile()
          this.$eventBus?.$emit('boundary-markers-changed', {
            itemId: this.itemId,
            userId: this.$store?.state?.user?.user?.id,
            configId: this.$store?.state?.user?.serverConnectionConfig?.id
          })
        }
      } catch (error) {
        if (generation === this.generation) this.fail(error)
      } finally {
        if (generation === this.generation) this.busy = false
      }
    },
    async previewDraftCut(chapter, kind, direction = null) {
      const side = this.editor?.[kind]
      if (!side) return
      const dur = chapter.end - chapter.start
      const s = kind === 'intro' && side.pinEdge ? 0 : this.parseEditTime(side.startText)
      const e = kind === 'outro' && side.pinEdge ? dur : this.parseEditTime(side.endText)
      if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) {
        this.error = this.$strings.BoundaryInvalidInterval
        return
      }
      const cutBookTime = kind === 'intro' ? chapter.start + e : chapter.start + s
      const dir = direction || (kind === 'intro' ? 'after' : 'before')
      await this.playPreviewAround(chapter, kind, cutBookTime, false, dir)
    },
    async quickAudition(chapter, kind, inAssistModal = false) {
      const marks = this.segments(chapter, kind)
      const position = marks.length
        ? kind === 'intro'
          ? marks[marks.length - 1].end
          : marks[0].start
        : kind === 'intro'
          ? chapter.start + Math.min(8, (chapter.end - chapter.start) * 0.2)
          : Math.max(chapter.start, chapter.end - 8)
      await this.playPreviewAround(chapter, kind, position, inAssistModal, kind === 'intro' ? 'after' : 'before')
    },
    async playPreviewAround(chapter, kind, bookPosition, inAssistModal = false, direction = null) {
      if (!this.manifest) return
      this.error = ''
      const dir = direction || (kind === 'intro' ? 'after' : 'before')
      const clampedPos = Math.min(chapter.end - 0.05, Math.max(chapter.start, bookPosition))
      const part = (chapter.parts || []).find((p) => clampedPos >= p.start && clampedPos < p.end) || chapter.parts?.[0]
      if (!part) return
      const fileCut = part.fileStart + (clampedPos - part.start)
      const windowSec = kind === 'intro' ? 6 : 5
      // dir === 'after': [cut, cut + windowSec] (first words after intro cut, or skipped outro tail starting at cut)
      // dir === 'before': [cut - windowSec, cut] (last words before outro cut)
      const rawStart = dir === 'after' ? Math.max(part.fileStart, fileCut) : Math.max(part.fileStart, fileCut - windowSec)
      const rawEnd = dir === 'after' ? Math.min(part.fileEnd, rawStart + windowSec) : Math.min(part.fileEnd, fileCut)
      const start = Math.max(part.fileStart, Number(rawStart.toFixed(6)))
      const end = Math.min(part.fileEnd, Number(rawEnd.toFixed(6)))
      if (end <= start + 0.05) {
        this.error = dir === 'after' ? '当前切点已接近章末，切点后无可试听片段。' : '当前切点已接近章头，切点前无可试听片段。'
        return
      }

      const chName = chapter.title || chapter.sourceName || `#${chapter.number}`
      const kindName = this.$strings[kind === 'intro' ? 'BoundaryIntro' : 'BoundaryOutro']
      const relPlayStart = this.formatEditTime(Math.max(0, part.start + (start - part.fileStart) - chapter.start))
      const relPlayEnd = this.formatEditTime(Math.max(0, part.start + (end - part.fileStart) - chapter.start))
      const cueHint =
        kind === 'intro'
          ? '切点后：跳过片头从此起播'
          : dir === 'after'
            ? '切点后：将被跳过的片尾'
            : '切点前：播至此处截断跳过'

      if (!inAssistModal) {
        this.stopPreview()
        this.audition = {
          title: this.fmt('BoundaryAuditioningLabel', chName, kindName),
          rangeHint: `${relPlayStart} → ${relPlayEnd}（${cueHint}）`,
          loading: true
        }
      } else if (this.assistPreviewUrl) {
        URL.revokeObjectURL(this.assistPreviewUrl)
        this.assistPreviewUrl = null
      }

      const generation = this.generation
      this.auditionBusy = true
      try {
        const { data } = await this.$axios.get(this.endpoint + '/boundary-preview', {
          params: { fileId: part.fileId, start, end, assetRevision: this.manifest.assetRevision },
          responseType: 'blob'
        })
        if (generation !== this.generation) return
        const url = URL.createObjectURL(data)
        if (inAssistModal) {
          if (this.assistance?.chapter.id === chapter.id) this.assistPreviewUrl = url
          else URL.revokeObjectURL(url)
        } else if (this.audition) {
          this.previewUrl = url
          this.audition.loading = false
        } else {
          URL.revokeObjectURL(url)
        }
      } catch (error) {
        if (generation === this.generation) {
          this.fail(error)
          if (!inAssistModal) this.audition = null
        }
      } finally {
        if (generation === this.generation) this.auditionBusy = false
      }
    },
    stopPreview() {
      this.$refs.miniAudio?.pause?.()
      if (this.previewUrl) URL.revokeObjectURL(this.previewUrl)
      this.previewUrl = null
      this.audition = null
    },
    async assist(chapter) {
      if (this.assistPreviewUrl) {
        URL.revokeObjectURL(this.assistPreviewUrl)
        this.assistPreviewUrl = null
      }
      this.assistance = {
        chapter,
        loading: true,
        transcripts: [],
        evidence: [
          ...(chapter.edgeStates ? [{ chapterRecognition: chapter.edgeStates }] : []),
          ...(this.byChapter.get(chapter.id) || []).map((s) => ({
            kind: s.kind,
            start: Number((s.start - chapter.start).toFixed(6)),
            end: Number((s.end - chapter.start).toFixed(6)),
            evidence: s.evidence
          }))
        ]
      }
      await this.$nextTick()
      this.$refs.assistance?.focus?.()
      const generation = this.generation
      try {
        const { data } = await this.$axios.get(this.endpoint + '/boundary-assistance', { params: { chapterId: chapter.id } })
        if (generation === this.generation && this.assistance?.chapter.id === chapter.id) {
          this.assistance.transcripts = data.transcripts || []
          this.assistance.loading = false
        }
      } catch (error) {
        if (generation === this.generation) {
          this.fail(error)
          if (this.assistance) this.assistance.loading = false
        }
      }
    },
    closeAssist() {
      if (this.assistPreviewUrl) {
        URL.revokeObjectURL(this.assistPreviewUrl)
        this.assistPreviewUrl = null
      }
      this.assistance = null
    },
    reset() {
      this.generation++
      clearTimeout(this._searchTimer)
      this.closeAssist()
      this.stopPreview()
      this.cancel()
      this.manifest = null
      this.liveRecognition = null
      this.searchInput = ''
      this.search = ''
      this.filterMode = 'all'
      this.page = 0
      this.error = ''
      this.saveNotice = ''
      this.busy = false
      this.loadingManifest = false
      this.pollingProgress = false
      this.pendingFullReload = false
      this.pollErrors = 0
      this.confirmRecognizeOpen = false
    }
  },
  mounted() {
    this._lastInteractionAt = 0
    this.load()
    this.loadAutoProfile()
    this.$eventBus?.$on?.('automatic-boundaries-changed', this.onExternalAutoChanged)
    this.poll = setInterval(() => {
      if (this.pendingFullReload && !this.busy && !this.loadingManifest && !this.editing && !this.isUserInteracting()) {
        this.pendingFullReload = false
        this.load()
        return
      }
      const intervalMs = 4000
      if (this.running && !this.busy && !this.loadingManifest && !this.pollingProgress && Date.now() - this.lastProgressAt >= intervalMs) {
        this.pollProgress()
      }
    }, 1000)
  },
  beforeDestroy() {
    this.generation++
    clearTimeout(this._searchTimer)
    clearInterval(this.poll)
    this.$eventBus?.$off?.('automatic-boundaries-changed', this.onExternalAutoChanged)
    this.stopPreview()
    this.closeAssist()
  }
}
</script>

<style scoped>
.bv2-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.35rem;
  border-radius: 0.375rem;
  padding: 0.35rem 0.7rem;
  font-size: 0.75rem;
  line-height: 1.1rem;
  font-weight: 600;
  transition: background-color 0.15s ease, border-color 0.15s ease, opacity 0.15s ease;
  white-space: nowrap;
}
.bv2-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.bv2-btn-primary {
  background: #1ad691;
  color: #102019;
  border: 1px solid #1ad691;
}
.bv2-btn-primary:hover:not(:disabled) {
  background: #2ae39e;
}
.bv2-btn-ghost {
  background: rgba(255, 255, 255, 0.05);
  color: #e5e7eb;
  border: 1px solid rgba(255, 255, 255, 0.14);
}
.bv2-btn-ghost:hover:not(:disabled),
.bv2-btn-ghost.is-active {
  background: rgba(255, 255, 255, 0.12);
  border-color: rgba(255, 255, 255, 0.28);
  color: #ffffff;
}
.bv2-btn-xs {
  padding: 0.22rem 0.5rem;
  font-size: 0.7rem;
}

.bv2-spinner {
  width: 0.75rem;
  height: 0.75rem;
  border: 2px solid rgba(16, 32, 25, 0.3);
  border-top-color: #102019;
  border-radius: 9999px;
  animation: bv2-spin 0.75s linear infinite;
}
@keyframes bv2-spin {
  to {
    transform: rotate(360deg);
  }
}

.bv2-stat-chip {
  display: inline-flex;
  align-items: center;
  border-radius: 9999px;
  padding: 0.2rem 0.55rem;
  font-size: 0.72rem;
  line-height: 1rem;
  background: rgba(255, 255, 255, 0.07);
  color: #e5e7eb;
  border: 1px solid rgba(255, 255, 255, 0.1);
}
.bv2-stat-intro {
  background: rgba(16, 185, 129, 0.14);
  color: #a7f3d0;
  border-color: rgba(16, 185, 129, 0.28);
}
.bv2-stat-outro {
  background: rgba(14, 165, 233, 0.14);
  color: #bae6fd;
  border-color: rgba(14, 165, 233, 0.28);
}
.bv2-stat-amber {
  background: rgba(245, 158, 11, 0.18);
  color: #fde68a;
  border-color: rgba(245, 158, 11, 0.36);
}
.bv2-stat-muted {
  color: #9ca3af;
}

.bv2-toast-banner {
  background: rgba(16, 185, 129, 0.15);
  border: 1px solid rgba(16, 185, 129, 0.35);
  color: #d1fae5;
  border-radius: 0.5rem;
  padding: 0.45rem 0.75rem;
}
.bv2-error-banner {
  background: rgba(239, 68, 68, 0.16);
  border: 1px solid rgba(239, 68, 68, 0.38);
  color: #fecaca;
  border-radius: 0.5rem;
  padding: 0.45rem 0.75rem;
}
.bv2-icon-close {
  color: #9ca3af;
  font-size: 0.8rem;
  line-height: 1;
  padding: 0.15rem 0.35rem;
  border-radius: 0.25rem;
}
.bv2-icon-close:hover {
  color: #ffffff;
  background: rgba(255, 255, 255, 0.1);
}

.bv2-subtabs {
  display: inline-flex;
  max-width: 100%;
  background: rgba(17, 17, 19, 0.65);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 0.5rem;
  padding: 0.2rem;
  gap: 0.2rem;
}
.bv2-subtab {
  border-radius: 0.375rem;
  padding: 0.35rem 0.85rem;
  font-size: 0.8rem;
  font-weight: 600;
  color: #9ca3af;
  transition: all 0.15s ease;
  white-space: nowrap;
}
.bv2-subtab:hover {
  color: #f3f4f6;
}
.bv2-subtab.is-active {
  background: rgba(255, 255, 255, 0.12);
  color: #ffffff;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
}

.bv2-search-input {
  width: 100%;
  max-width: 100%;
  min-width: 0;
  background: rgba(17, 17, 19, 0.65);
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 0.4rem;
  padding: 0.38rem 0.65rem;
  font-size: 0.8rem;
  color: #f3f4f6;
}
@media (min-width: 640px) {
  .bv2-search-input {
    width: 14rem;
  }
}
.bv2-search-input:focus {
  outline: none;
  border-color: #1ad691;
}

.bv2-filter-pill {
  border-radius: 9999px;
  padding: 0.25rem 0.65rem;
  font-size: 0.73rem;
  color: #9ca3af;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.1);
  white-space: nowrap;
}
.bv2-filter-pill.is-active {
  color: #ffffff;
  background: rgba(26, 214, 145, 0.18);
  border-color: rgba(26, 214, 145, 0.45);
}

.bv2-audition-bar {
  position: sticky;
  top: 0;
  z-index: 20;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  background: rgba(20, 24, 28, 0.96);
  border: 1px solid rgba(26, 214, 145, 0.38);
  border-radius: 0.5rem;
  padding: 0.45rem 0.65rem;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35);
}
.bv2-mini-audio {
  height: 1.9rem;
  width: 100%;
  max-width: 100%;
}
@media (min-width: 640px) {
  .bv2-mini-audio {
    width: 15rem;
  }
}

.bv2-chapter-list {
  list-style: none;
  margin: 0;
  padding: 0;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}
.bv2-chapter-row {
  padding: 0.65rem 0.2rem;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  contain: layout style;
}
.bv2-row-main {
  display: grid;
  grid-template-columns: minmax(7.5rem, 1.15fr) minmax(0, 2.5fr) auto;
  gap: 0.65rem;
  align-items: center;
}
@media (max-width: 680px) {
  .bv2-row-main {
    grid-template-columns: minmax(0, 1fr) auto;
    row-gap: 0.5rem;
  }
  .bv2-ch-pills {
    grid-column: 1 / -1;
  }
}

.bv2-ch-meta {
  display: flex;
  align-items: baseline;
  gap: 0.4rem;
  flex-wrap: wrap;
}
.bv2-ch-num {
  font-family: 'Ubuntu Mono', ui-monospace, monospace;
  font-size: 0.73rem;
  color: #9ca3af;
  flex-shrink: 0;
}
.bv2-ch-title {
  font-size: 0.85rem;
  font-weight: 600;
  color: #f3f4f6;
  overflow-wrap: anywhere;
}
.bv2-ch-dur {
  font-family: 'Ubuntu Mono', ui-monospace, monospace;
  font-size: 0.72rem;
  color: #9ca3af;
  flex-shrink: 0;
}

.bv2-ch-pills {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.4rem;
}
.bv2-pill {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.32rem;
  max-width: 100%;
  border-radius: 0.4rem;
  padding: 0.24rem 0.5rem;
  font-size: 0.74rem;
  line-height: 1.1rem;
  border: 1px solid transparent;
}
.bv2-pill-kind {
  font-weight: 600;
  opacity: 0.9;
}
.bv2-pill-sec {
  opacity: 0.8;
  font-size: 0.7rem;
}
.bv2-pill-intro {
  background: rgba(16, 185, 129, 0.13);
  border-color: rgba(16, 185, 129, 0.32);
  color: #d1fae5;
}
.bv2-pill-outro {
  background: rgba(14, 165, 233, 0.13);
  border-color: rgba(14, 165, 233, 0.32);
  color: #e0f2fe;
}
.bv2-pill-none {
  background: rgba(255, 255, 255, 0.04);
  border-color: rgba(255, 255, 255, 0.09);
  color: #9ca3af;
}
.bv2-pill-pending {
  background: rgba(245, 158, 11, 0.14);
  border-color: rgba(245, 158, 11, 0.35);
  color: #fde68a;
}

.bv2-source-tag {
  font-size: 0.66rem;
  line-height: 0.95rem;
  padding: 0.08rem 0.35rem;
  border-radius: 0.25rem;
  background: rgba(0, 0, 0, 0.28);
  color: rgba(255, 255, 255, 0.82);
}

.bv2-play-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.25rem;
  height: 1.25rem;
  border-radius: 9999px;
  font-size: 0.62rem;
  background: rgba(255, 255, 255, 0.14);
  color: #ffffff;
  transition: background-color 0.15s ease;
}
.bv2-play-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.28);
}

.bv2-ch-actions {
  display: flex;
  align-items: center;
  gap: 0.35rem;
}

.bv2-inline-editor {
  background: rgba(17, 17, 19, 0.72);
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 0.5rem;
  padding: 0.75rem;
}
.bv2-edit-row + .bv2-edit-row {
  margin-top: 0.65rem;
  padding-top: 0.65rem;
  border-top: 1px solid rgba(255, 255, 255, 0.07);
}
.bv2-edit-kind {
  font-size: 0.78rem;
  font-weight: 700;
  min-width: 2.2rem;
}
.bv2-seg-group {
  display: inline-flex;
  flex-wrap: wrap;
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 0.375rem;
  padding: 0.12rem;
  gap: 0.12rem;
}
.bv2-seg-btn {
  border-radius: 0.28rem;
  padding: 0.22rem 0.55rem;
  font-size: 0.72rem;
  color: #9ca3af;
  white-space: nowrap;
}
.bv2-seg-btn.is-active {
  background: rgba(26, 214, 145, 0.2);
  color: #ffffff;
  font-weight: 600;
}

.bv2-time-input {
  width: 5.1rem;
  min-width: 0;
  background: #18181b;
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 0.32rem;
  padding: 0.24rem 0.45rem;
  font-size: 0.76rem;
  color: #f3f4f6;
}
.bv2-time-input:disabled {
  opacity: 0.5;
}
.bv2-nudge-btn {
  border-radius: 0.3rem;
  padding: 0.22rem 0.45rem;
  font-size: 0.7rem;
  font-family: 'Ubuntu Mono', ui-monospace, monospace;
  background: rgba(255, 255, 255, 0.07);
  border: 1px solid rgba(255, 255, 255, 0.14);
  color: #e5e7eb;
}
.bv2-nudge-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.15);
}
.bv2-draft-dur {
  color: #a7f3d0;
  background: rgba(16, 185, 129, 0.12);
  padding: 0.15rem 0.42rem;
  border-radius: 0.25rem;
}
.bv2-edit-footer {
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}

.bv2-assist-overlay {
  position: fixed;
  inset: 0;
  z-index: 90;
  background: rgba(0, 0, 0, 0.72);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0.75rem;
}
.bv2-assist-dialog {
  width: 38rem;
  max-width: 100%;
  max-height: 85vh;
  overflow-y: auto;
  overflow-x: hidden;
  background: #232323;
  border: 1px solid rgba(255, 255, 255, 0.14);
}
.bv2-confirm-overlay {
  position: fixed;
  inset: 0;
  z-index: 95;
  background: rgba(0, 0, 0, 0.72);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1rem;
}
.bv2-confirm-dialog {
  width: 24rem;
  max-width: 100%;
  background: #232323;
  border: 1px solid rgba(255, 255, 255, 0.16);
}
</style>
