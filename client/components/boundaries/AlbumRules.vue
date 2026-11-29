<template>
  <div class="album-rules w-full min-w-0 max-w-full">
    <!-- Header Bar -->
    <div class="ar2-toolbar flex flex-wrap items-center justify-between gap-2 mb-3">
      <div class="flex flex-wrap items-center gap-1.5 min-w-0">
        <button type="button" class="ar2-btn ar2-btn-ghost" :disabled="busy || disabled || proposing" @click="add('intro')">
          {{ $strings.BoundaryRuleAddIntro || '+ 新增片头规则' }}
        </button>
        <button type="button" class="ar2-btn ar2-btn-ghost" :disabled="busy || disabled || proposing" @click="add('outro')">
          {{ $strings.BoundaryRuleAddOutro || '+ 新增片尾规则' }}
        </button>
        <button type="button" class="ar2-btn ar2-btn-ghost" :disabled="busy || disabled || proposing" @click="propose">
          {{ $strings.BoundaryRuleAutoInduce || '自动归纳规则' }}
        </button>
        <button v-if="state && state.canUndo" type="button" class="ar2-btn ar2-btn-ghost" :disabled="busy || disabled || proposing" @click="undo">
          {{ $strings.BoundaryRuleUndoLast || '撤销上次应用' }}
        </button>
        <span v-if="busy || proposing" role="status" class="text-xs text-gray-300 ml-1">{{ $strings.BoundaryRuleWorking }}</span>
      </div>

      <div class="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          class="ar2-btn"
          :class="isDirty && (!result || previewStale) ? 'ar2-btn-primary' : 'ar2-btn-ghost'"
          :disabled="busy || disabled || proposing"
          @click="preview"
        >
          {{ $strings.BoundaryRulePreviewChanges || '预览变化' }}
        </button>
        <button
          v-if="result && !previewStale"
          type="button"
          class="ar2-btn ar2-btn-primary"
          :disabled="busy || disabled || proposing"
          @click="apply"
        >
          {{ $strings.BoundaryRuleApplyAll || '应用到全书' }}
        </button>
      </div>
    </div>

    <div v-if="acousticDirectCount > 0" class="mb-2.5">
      <span class="ar2-acoustic-note">{{ fmt('BoundaryRuleAcousticDirectChip', acousticDirectCount) }}</span>
    </div>

    <p v-if="error" role="alert" class="ar2-error mb-3">{{ error }}</p>

    <!-- Empty State -->
    <div v-if="state && !rules.length" class="ar2-empty text-xs text-gray-400 py-5 px-4 text-center rounded-lg">
      {{ $strings.BoundaryRuleEmptyHint || '当前尚无文本规则（声学模板仍可独立生效）。可点击上方「自动归纳规则」或手动新增。' }}
    </div>

    <!-- Compact Rule Cards (Collapsed by default) -->
    <div v-if="rules.length" class="ar2-card-list space-y-2">
      <div v-for="(rule, index) in rules" :key="rule.id || index" class="ar2-card">
        <!-- Card Header -->
        <div class="flex flex-wrap items-center justify-between gap-2 min-w-0">
          <div class="flex flex-wrap items-center gap-1.5 min-w-0">
            <span class="ar2-kind-badge" :class="rule.kind === 'intro' ? 'is-intro' : 'is-outro'">
              {{ $strings[rule.kind === 'intro' ? 'BoundaryIntro' : 'BoundaryOutro'] }}
            </span>
            <span class="ar2-rule-title text-xs sm:text-sm font-semibold text-gray-100">{{ friendlyRuleName(rule) }}</span>
            <span class="ar2-hit-badge font-mono">{{ fmt('BoundaryRuleHitChapters', ruleHitCount(rule)) }}</span>
            <span class="ar2-mode-pill">{{ modeShortLabel(rule.mode) }}</span>
          </div>

          <div class="flex items-center gap-1.5 shrink-0">
            <button type="button" class="ar2-btn ar2-btn-ghost ar2-btn-xs" :disabled="busy || disabled || proposing" @click="toggleExpand(index)">
              {{ expandedIndex === index ? ($strings.BoundaryRuleCollapse || '收起') : $strings.ButtonEdit }}
            </button>
            <button type="button" class="ar2-btn ar2-btn-danger ar2-btn-xs" :disabled="busy || disabled || proposing" @click="remove(index)">
              {{ $strings.ButtonDelete || $strings.ButtonRemove }}
            </button>
          </div>
        </div>

        <!-- Collapsed Body: Crisp 1-line truncated expression preview -->
        <div v-if="expandedIndex !== index" class="mt-1.5 min-w-0">
          <code class="block w-full truncate font-mono text-xs text-gray-300">{{ rule.expression || '—' }}</code>
        </div>

        <!-- Expanded Edit Body -->
        <div v-else class="ar2-card-editor mt-3 pt-2.5 border-t border-white/10 min-w-0">
          <div class="flex flex-wrap items-end gap-2.5 min-w-0">
            <label class="text-xs text-gray-300 min-w-0 flex-1 sm:flex-initial">
              <span class="block mb-1 text-gray-400">{{ $strings.BoundaryRuleName }}</span>
              <input v-model="rule.name" maxlength="100" class="ar2-input w-full sm:w-48" :disabled="busy || disabled || proposing" @input="markDirty" />
            </label>
            <label class="text-xs text-gray-300">
              <span class="block mb-1 text-gray-400">{{ $strings.BoundaryRuleMode }}</span>
              <select v-model="rule.mode" class="ar2-select" :disabled="busy || disabled || proposing" :aria-label="$strings.BoundaryRuleMode" @change="changeMode(rule)">
                <option value="syllables">{{ $strings.BoundaryRuleModeShort_syllables || $strings.BoundaryRuleSyllables }}</option>
                <option value="han-pattern">{{ $strings['BoundaryRuleModeShort_han-pattern'] || $strings.BoundaryRuleHanPattern }}</option>
                <option value="pinyin">{{ $strings.BoundaryRuleModeShort_pinyin || $strings.BoundaryRulePinyin }}</option>
                <option value="text">{{ $strings.BoundaryRuleModeShort_text || $strings.BoundaryRuleText }}</option>
              </select>
            </label>
            <label class="text-xs text-gray-300">
              <span class="block mb-1 text-gray-400">{{ $strings.BoundaryIntro }} / {{ $strings.BoundaryOutro }}</span>
              <select v-model="rule.kind" class="ar2-select" :disabled="busy || disabled || proposing" @change="markDirty">
                <option value="intro">{{ $strings.BoundaryIntro }}</option>
                <option value="outro">{{ $strings.BoundaryOutro }}</option>
              </select>
            </label>
          </div>

          <label class="block text-xs text-gray-300 mt-2.5 min-w-0">
            <span class="block mb-1 text-gray-400">{{ $strings.BoundaryRuleExpression }}</span>
            <textarea v-model="rule.expression" rows="2" maxlength="1024" class="ar2-textarea font-mono" :disabled="busy || disabled || proposing" @input="markDirty" />
          </label>

          <!-- Collapsed Advanced Options -->
          <details class="mt-2.5">
            <summary class="text-xs text-gray-400 cursor-pointer select-none hover:text-gray-200">
              {{ $strings.BoundaryRuleAdvancedOptions || '高级选项（间隙上限、转写窗口、语法说明）' }}
            </summary>
            <div class="mt-2 p-2.5 rounded bg-black/25 border border-white/5 space-y-2">
              <div v-if="isAnchor(rule)" class="flex flex-wrap items-center gap-3 text-xs text-gray-300">
                <label class="flex items-center gap-1.5">
                  <span>{{ $strings.BoundaryRuleGap }}</span>
                  <input v-model.number="rule.maxGapSyllables" type="number" min="0" max="64" class="ar2-input w-16 font-mono" :disabled="busy || disabled || proposing" @input="markDirty" />
                </label>
                <label class="flex items-center gap-1.5">
                  <span>{{ $strings.BoundaryRuleInitial }}</span>
                  <input :value="rule.window ? rule.window.initial : 60" type="number" min="1" max="180" class="ar2-input w-16 font-mono" :disabled="busy || disabled || proposing" @change="windowChange(rule, 'initial', $event)" />
                </label>
                <label class="flex items-center gap-1.5">
                  <span>{{ $strings.BoundaryRuleFallback }}</span>
                  <input :value="rule.window ? rule.window.fallback : 0" type="number" min="0" max="180" class="ar2-input w-16 font-mono" :disabled="busy || disabled || proposing" @change="windowChange(rule, 'fallback', $event)" />
                </label>
              </div>
              <p class="text-xs text-gray-400 leading-relaxed">{{ $strings.BoundaryRuleSyntax }}</p>
            </div>
          </details>
        </div>
      </div>
    </div>

    <!-- Diff-First Preview Panel -->
    <div v-if="result" class="ar2-preview-box mt-4 p-3 rounded-lg" aria-live="polite">
      <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-2.5 border-b border-white/10">
        <p class="text-xs sm:text-sm font-semibold text-gray-100">
          {{ fmt('BoundaryRuleDiffSummary', result.counts.matched, diffSummary.added, diffSummary.removed, result.counts.uncovered, result.counts.conflicts) }}
        </p>
        <label v-if="diffSummary.totalChanges > 0" class="flex items-center gap-1.5 text-xs text-gray-300 select-none shrink-0">
          <input v-model="onlyChanged" type="checkbox" @change="page = 0" />
          <span>{{ $strings.BoundaryRuleOnlyChanged || '仅看有变化的章节' }}</span>
        </label>
      </div>

      <p v-if="diffSummary.totalChanges === 0" class="text-xs text-gray-400 mt-2">
        {{ $strings.BoundaryRuleNoDiffChanges || '预览结果与当前生效区间一致，无新增或移除章节。' }}
      </p>

      <ol v-if="previewRows.length" class="ar2-preview-list mt-2">
        <li v-for="row in previewRows" :key="row.key" class="py-2 border-b border-white/10 text-xs flex flex-wrap items-center justify-between gap-2 min-w-0">
          <div class="flex flex-wrap items-center gap-1.5 min-w-0">
            <span v-if="row.diffType === 'added'" class="ar2-diff-badge is-added">{{ $strings.BoundaryRuleDiffAdded || '+新增' }}</span>
            <span v-else-if="row.diffType === 'removed'" class="ar2-diff-badge is-removed">{{ $strings.BoundaryRuleDiffRemoved || '-移除' }}</span>
            <span v-else-if="row.diffType === 'changed'" class="ar2-diff-badge is-changed">{{ $strings.BoundaryRuleDiffAdjusted || '调整' }}</span>
            <span class="font-semibold text-gray-200">{{ row.title }}</span>
            <span class="text-gray-400">· {{ $strings[row.kind === 'intro' ? 'BoundaryIntro' : 'BoundaryOutro'] }}</span>
            <span class="text-gray-400">· {{ $strings['BoundaryRuleStatus_' + row.status] || row.status }}</span>
          </div>
          <div v-if="row.match && row.match.range" class="font-mono text-gray-200">
            {{ time(row.match.range.start) }} → {{ time(row.match.range.end) }}
          </div>
          <div v-else-if="row.currentSeg" class="font-mono text-gray-400 line-through">
            {{ time(row.currentSeg.start) }} → {{ time(row.currentSeg.end) }}
          </div>
        </li>
      </ol>

      <nav v-if="filteredPreviewRows.length > 20" class="flex gap-2 items-center justify-center mt-2.5">
        <button type="button" class="ar2-btn ar2-btn-ghost ar2-btn-xs" :disabled="page === 0" @click="page--">{{ $strings.ButtonPrevious }}</button>
        <span class="text-xs font-mono text-gray-300">{{ page + 1 }} / {{ Math.ceil(filteredPreviewRows.length / 20) }}</span>
        <button type="button" class="ar2-btn ar2-btn-ghost ar2-btn-xs" :disabled="(page + 1) * 20 >= filteredPreviewRows.length" @click="page++">{{ $strings.ButtonNext }}</button>
      </nav>
    </div>
  </div>
</template>

<script>
const SLUG_LABELS_ZH = {
  'dawei-intro-full': '片头完整欢迎规则',
  'dawei-outro': '片尾播讲完毕规则',
  'burang-intro-span': '片头欢迎至精彩内容',
  'burang-intro-closing': '片头收听精彩内容锚点',
  'burang-outro': '片尾为您播讲完毕规则',
  'yichang-intro': '片头制作与听友群规则',
  'yichang-outro': '片尾故事结束规则',
  'induced-intro-welcome-to-closing': '自动归纳 · 片头欢迎至收尾',
  'induced-intro-welcome-to-title': '自动归纳 · 片头欢迎至书名',
  'induced-intro-studio-skit-credit': '自动归纳 · 出品制作片头',
  'induced-intro-welcome-book': '自动归纳 · 片头欢迎收听',
  'induced-outro-weini-wanbi': '自动归纳 · 为您播讲完毕',
  'induced-outro-benji-wanbi': '自动归纳 · 本集播讲完毕',
  'induced-outro-story-stop': '自动归纳 · 故事先讲到这',
  'induced-outro-xiatingshuo': '自动归纳 · 下期再见'
}

export default {
  props: {
    itemId: { type: String, required: true },
    disabled: Boolean,
    segments: { type: Array, default: () => [] }
  },
  data() {
    return {
      state: null,
      rules: [],
      expandedIndex: -1,
      isDirty: false,
      result: null,
      onlyChanged: false,
      page: 0,
      busy: false,
      error: '',
      generation: 0,
      proposing: false,
      poll: null,
      previewStale: false,
      approvals: {}
    }
  },
  computed: {
    endpoint() {
      return `/api/items/${encodeURIComponent(this.itemId)}/boundary-rules`
    },
    isZh() {
      return (this.$strings?.BoundaryIntro || '') === '片头'
    },
    currentSegmentsByEdge() {
      const map = new Map()
      for (const s of this.segments || []) {
        if (s.reviewStatus === 'rejected') continue
        if (s.unitId && s.kind) map.set(`${s.unitId}:${s.kind}`, s)
      }
      return map
    },
    hitCountsByRuleId() {
      const map = {}
      if (this.result && !this.previewStale) {
        for (const r of this.result.rows || []) {
          const rid = r.match?.ruleId
          if (r.status === 'matched' && rid) map[rid] = (map[rid] || 0) + 1
        }
        return map
      }
      for (const s of this.segments || []) {
        if (s.reviewStatus === 'rejected') continue
        const rid = s.evidence?.ruleId || s.ruleId
        if (rid) map[rid] = (map[rid] || 0) + 1
      }
      return map
    },
    acousticDirectCount() {
      let count = 0
      for (const s of this.segments || []) {
        if (s.reviewStatus === 'rejected') continue
        const ev = s.evidence || {}
        const rid = String(ev.ruleId || '')
        const tier = String(ev.tier || '')
        if (tier.startsWith('L1') || rid.startsWith('tmpl-')) count++
      }
      return count
    },
    enrichedPreviewRows() {
      if (!this.result) return []
      return (this.result.rows || []).map((row) => {
        const cur = this.currentSegmentsByEdge.get(`${row.unitId}:${row.kind}`) || null
        const next = row.status === 'matched' && row.match?.range ? row.match.range : null
        let diffType = 'unchanged'
        if (!cur && next) diffType = 'added'
        else if (cur && !next && row.status !== 'manual-protected') diffType = 'removed'
        else if (cur && next && (Math.abs(cur.start - next.start) > 0.08 || Math.abs(cur.end - next.end) > 0.08)) diffType = 'changed'
        return { ...row, currentSeg: cur, diffType }
      })
    },
    diffSummary() {
      let added = 0
      let removed = 0
      let changed = 0
      for (const r of this.enrichedPreviewRows) {
        if (r.diffType === 'added') added++
        else if (r.diffType === 'removed') removed++
        else if (r.diffType === 'changed') changed++
      }
      return { added, removed, changed, totalChanges: added + removed + changed }
    },
    filteredPreviewRows() {
      if (this.onlyChanged && this.diffSummary.totalChanges > 0) {
        return this.enrichedPreviewRows.filter((r) => r.diffType !== 'unchanged')
      }
      return this.enrichedPreviewRows.filter((r) => r.status === 'matched' || r.diffType !== 'unchanged' || r.status === 'conflict')
    },
    previewRows() {
      return this.filteredPreviewRows.slice(this.page * 20, (this.page + 1) * 20)
    }
  },
  watch: {
    itemId() {
      this.generation++
      this.state = null
      this.rules = []
      this.expandedIndex = -1
      this.isDirty = false
      this.proposing = false
      this.busy = false
      this.invalidate()
      this.load()
    },
    rules: {
      handler(val) {
        this.$emit('rules-loaded', Array.isArray(val) ? val.length : 0)
      },
      immediate: true
    }
  },
  methods: {
    fmt(key, ...args) {
      const tpl = this.$strings?.[key] || key
      return args.reduce((acc, val, idx) => acc.split(`{${idx}}`).join(String(val)), tpl)
    },
    time(value) {
      const n = Math.max(0, Number(value) || 0)
      return `${Math.floor(n / 60)}:${(n % 60).toFixed(1).padStart(4, '0')}`
    },
    friendlyRuleName(rule) {
      const raw = String(rule?.name || '').trim()
      if (!raw) return this.$strings[rule?.kind === 'intro' ? 'BoundaryIntro' : 'BoundaryOutro']
      if (this.isZh && SLUG_LABELS_ZH[raw]) return SLUG_LABELS_ZH[raw]
      if (this.isZh && raw.startsWith('induced-intro-')) return '自动归纳 · 片头规则'
      if (this.isZh && raw.startsWith('induced-outro-')) return '自动归纳 · 片尾规则'
      return raw
    },
    modeShortLabel(mode) {
      return this.$strings['BoundaryRuleModeShort_' + mode] || mode
    },
    ruleHitCount(rule) {
      if (!rule?.id) return 0
      return this.hitCountsByRuleId[rule.id] || 0
    },
    references(kind) {
      return (this.state?.references || []).filter((r) => r.kind === kind)
    },
    isAnchor(rule) {
      return ['syllables', 'han-pattern'].includes(rule.mode)
    },
    toggleExpand(index) {
      this.expandedIndex = this.expandedIndex === index ? -1 : index
    },
    changeMode(rule) {
      if (this.isAnchor(rule)) {
        this.$set(rule, 'maxGapSyllables', rule.maxGapSyllables ?? 16)
      } else {
        this.$delete(rule, 'maxGapSyllables')
        this.$delete(rule, 'window')
      }
      this.markDirty()
    },
    windowChange(rule, field, event) {
      this.$set(rule, 'window', { initial: 60, fallback: 0, ...rule.window, [field]: Number(event.target.value) })
      this.markDirty()
    },
    markDirty() {
      this.isDirty = true
      this.invalidate()
    },
    invalidate() {
      this.result = null
      this.page = 0
      this.previewStale = false
      this.approvals = {}
    },
    remove(index) {
      this.rules.splice(index, 1)
      if (this.expandedIndex === index) this.expandedIndex = -1
      else if (this.expandedIndex > index) this.expandedIndex--
      this.markDirty()
    },
    add(kind) {
      const refs = this.references(kind).slice(0, 3).map((r) => r.id)
      this.rules.push({
        name: this.$strings[kind === 'intro' ? 'BoundaryIntro' : 'BoundaryOutro'] + ' ' + (this.rules.length + 1),
        kind,
        mode: 'syllables',
        maxGapSyllables: 16,
        expression: '',
        ...(refs.length ? { referenceIds: refs } : {})
      })
      this.expandedIndex = this.rules.length - 1
      this.markDirty()
    },
    fail(error) {
      this.error = error.response?.status === 409 ? this.$strings.BoundarySourceConflict : this.$strings.BoundaryRuleError
    },
    async load() {
      const generation = this.generation
      try {
        const { data } = await this.$axios.get(this.endpoint)
        if (generation === this.generation) {
          this.state = Object.freeze(data)
          if (this.proposing && data.proposal?.state === 'complete') {
            this.proposing = false
            this.rules = JSON.parse(JSON.stringify(data.proposal.result.rules || []))
            this.expandedIndex = -1
            this.isDirty = true
            if (!this.rules.length) this.error = this.$strings.BoundaryRuleNoProposal
          } else if (this.proposing && data.proposal?.state === 'failed') {
            this.proposing = false
            this.error = this.$strings.BoundaryRuleError
          } else if (!this.proposing) {
            this.rules = JSON.parse(JSON.stringify(data.rules || []))
            this.isDirty = false
          }
          this.$emit('rules-loaded', this.rules.length)
        }
      } catch (error) {
        if (generation === this.generation) this.fail(error)
      }
    },
    async action(name, body) {
      if (this.busy || this.disabled) return
      this.busy = true
      this.error = ''
      const generation = this.generation
      try {
        const { data } = await this.$axios.post(this.endpoint + '/' + name, body)
        if (generation !== this.generation) return
        if (name === 'preview') {
          this.result = Object.freeze(data)
          this.rules = JSON.parse(JSON.stringify(data.rules || []))
          this.page = 0
          this.previewStale = false
          this.$nextTick(() => {
            this.onlyChanged = this.diffSummary.totalChanges > 0
          })
        } else if (name === 'propose') {
          this.proposing = data.state === 'running'
          this.invalidate()
          if (!this.proposing) {
            this.rules = JSON.parse(JSON.stringify(data.rules || []))
            this.expandedIndex = -1
            this.isDirty = true
            if (!this.rules.length) this.error = this.$strings.BoundaryRuleNoProposal
          }
        } else {
          this.state = Object.freeze(data)
          this.rules = JSON.parse(JSON.stringify(data.rules || []))
          this.expandedIndex = -1
          this.isDirty = false
          this.invalidate()
          this.$eventBus?.$emit('boundary-markers-changed', {
            itemId: this.itemId,
            userId: this.$store?.state?.user?.user?.id,
            configId: this.$store?.state?.user?.serverConnectionConfig?.id
          })
          this.$emit('applied')
        }
        this.$emit('rules-loaded', this.rules.length)
        return data
      } catch (error) {
        if (generation === this.generation) this.fail(error)
      } finally {
        if (generation === this.generation) this.busy = false
      }
    },
    propose() {
      return this.action('propose', { background: true })
    },
    preview() {
      return this.action('preview', {
        expectedRevision: this.state?.revision || '',
        rules: this.rules,
        nonBodyApprovals: Object.keys(this.approvals).filter((key) => this.approvals[key])
      })
    },
    apply() {
      return this.action('apply', { previewId: this.result.previewId })
    },
    undo() {
      return this.action('undo', { expectedRevision: this.state?.revision || '' })
    }
  },
  mounted() {
    this.load()
    this.poll = setInterval(() => {
      if (this.proposing && !this.busy) this.load()
    }, 2000)
  },
  beforeDestroy() {
    this.generation++
    clearInterval(this.poll)
  }
}
</script>

<style scoped>
.ar2-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 0.375rem;
  padding: 0.34rem 0.68rem;
  font-size: 0.74rem;
  line-height: 1.05rem;
  font-weight: 600;
  white-space: nowrap;
  transition: background-color 0.15s ease, border-color 0.15s ease, opacity 0.15s ease;
}
.ar2-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.ar2-btn-primary {
  background: #1ad691;
  color: #102019;
  border: 1px solid #1ad691;
}
.ar2-btn-primary:hover:not(:disabled) {
  background: #2ae39e;
}
.ar2-btn-ghost {
  background: rgba(255, 255, 255, 0.05);
  color: #e5e7eb;
  border: 1px solid rgba(255, 255, 255, 0.14);
}
.ar2-btn-ghost:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.12);
  color: #ffffff;
}
.ar2-btn-danger {
  background: rgba(239, 68, 68, 0.12);
  color: #fca5a5;
  border: 1px solid rgba(239, 68, 68, 0.28);
}
.ar2-btn-danger:hover:not(:disabled) {
  background: rgba(239, 68, 68, 0.22);
}
.ar2-btn-xs {
  padding: 0.2rem 0.5rem;
  font-size: 0.7rem;
}

.ar2-acoustic-note {
  display: inline-flex;
  align-items: center;
  border-radius: 9999px;
  padding: 0.18rem 0.6rem;
  font-size: 0.7rem;
  background: rgba(16, 185, 129, 0.12);
  border: 1px solid rgba(16, 185, 129, 0.25);
  color: #a7f3d0;
}

.ar2-error {
  background: rgba(239, 68, 68, 0.16);
  border: 1px solid rgba(239, 68, 68, 0.38);
  color: #fecaca;
  border-radius: 0.5rem;
  padding: 0.45rem 0.75rem;
  font-size: 0.76rem;
}
.ar2-empty {
  background: rgba(17, 17, 19, 0.55);
  border: 1px dashed rgba(255, 255, 255, 0.14);
}

.ar2-card {
  background: rgba(17, 17, 19, 0.65);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 0.5rem;
  padding: 0.6rem 0.75rem;
}
.ar2-kind-badge {
  border-radius: 0.3rem;
  padding: 0.12rem 0.42rem;
  font-size: 0.7rem;
  font-weight: 700;
}
.ar2-kind-badge.is-intro {
  background: rgba(16, 185, 129, 0.16);
  color: #6ee7b7;
  border: 1px solid rgba(16, 185, 129, 0.32);
}
.ar2-kind-badge.is-outro {
  background: rgba(14, 165, 233, 0.16);
  color: #7dd3fc;
  border: 1px solid rgba(14, 165, 233, 0.32);
}
.ar2-hit-badge {
  border-radius: 9999px;
  padding: 0.1rem 0.45rem;
  font-size: 0.68rem;
  background: rgba(255, 255, 255, 0.08);
  color: #e5e7eb;
}
.ar2-mode-pill {
  border-radius: 0.25rem;
  padding: 0.1rem 0.38rem;
  font-size: 0.68rem;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.1);
  color: #9ca3af;
}

.ar2-input,
.ar2-select,
.ar2-textarea {
  background: #18181b;
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 0.35rem;
  padding: 0.32rem 0.5rem;
  font-size: 0.78rem;
  color: #f3f4f6;
  max-width: 100%;
  min-width: 0;
}
.ar2-textarea {
  display: block;
  width: 100%;
  resize: vertical;
}
.ar2-input:focus,
.ar2-select:focus,
.ar2-textarea:focus {
  outline: none;
  border-color: #1ad691;
}

.ar2-preview-box {
  background: rgba(17, 17, 19, 0.75);
  border: 1px solid rgba(26, 214, 145, 0.28);
}
.ar2-preview-list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.ar2-diff-badge {
  border-radius: 0.25rem;
  padding: 0.08rem 0.36rem;
  font-size: 0.68rem;
  font-weight: 700;
}
.ar2-diff-badge.is-added {
  background: rgba(16, 185, 129, 0.18);
  color: #6ee7b7;
}
.ar2-diff-badge.is-removed {
  background: rgba(239, 68, 68, 0.18);
  color: #fca5a5;
}
.ar2-diff-badge.is-changed {
  background: rgba(245, 158, 11, 0.18);
  color: #fde68a;
}
</style>
