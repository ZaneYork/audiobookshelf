<template>
  <section v-if="available" class="automatic-boundaries" aria-label="本书自动跳过">
    <button type="button" :aria-expanded="open" @click="toggle">自动跳过片头片尾</button>
    <div v-if="open">
      <p>本书开启一次即可。先从少量章节学习模式，再按需识别；不确定时照常播放，无需逐轨确认。</p>
      <p v-if="error" role="alert">{{ error }}</p>
      <template v-if="profile">
        <label><input v-model="enabled" type="checkbox" :disabled="busy" @change="save" /> 为我开启本书自动跳过</label>
        <p role="status" aria-live="polite">{{ statusText }}</p>
        <p>手动拖回可回听，播放器可撤销刚才的跳过。直接与离线播放可使用已识别结果；HLS / Cast 暂不自动跳过。</p>
        <button type="button" :disabled="busy" @click="load">刷新状态</button>
        <p v-if="profile.llmEnabled">服务器已启用智能标注。可在下方查看结果；人工更正是可选项。</p>
        <p>模型地址和密钥统一由服务器管理员在服务端设置中管理，本书无需重复配置。</p>
        <nuxt-link v-if="profile.canConfigureLLM" to="/config/boundaries">打开服务端智能标注设置</nuxt-link>
        <details>
          <summary>可选：查看转写、校正本书模式</summary>
          <p>只需校正本书模式，无需每章批准。文本本身不会决定切点；仍需跨章声学与位置证据。</p>
          <label>片头文本模式 <input v-model="introText" maxlength="500" placeholder="可留空，使用自动模式" /></label>
          <label>片尾文本模式 <input v-model="outroText" maxlength="500" placeholder="可留空，使用自动模式" /></label>
          <button type="button" :disabled="busy" @click="save">保存本书校正</button>
          <button type="button" :disabled="busy || (!introText && !outroText)" @click="clearCorrection">恢复自动模式</button>
          <article v-for="pattern in profile.textPatterns || []" :key="pattern.id">
            <p>重复转写候选 · {{ pattern.distinctUnits }} 个章节：{{ pattern.text }}</p>
            <p>尚需声学切点及正文排除证据；此候选不会直接触发跳过。</p>
            <button type="button" :disabled="busy || pattern.text.length > 500" @click="useText(pattern)">选作本书文本模式</button>
          </article>
          <article v-for="transcript in profile.transcripts" :key="transcript.id">
            <p>{{ transcript.kind === 'intro' ? '片头窗口' : '片尾窗口' }} · {{ transcript.start.toFixed(2) }}–{{ transcript.end.toFixed(2) }} 秒</p>
            <p v-if="!transcript.sentences.length">{{ transcript.text }}</p>
            <p v-if="transcript.annotation">智能标注：{{ transcript.annotation.classification }} · 转写质量 {{ transcript.annotation.transcriptionQuality || '待判断' }} · {{ transcript.annotation.reason }}</p>
            <p v-if="transcript.candidateInterval">候选范围：{{ transcript.candidateInterval.start.toFixed(2) }}–{{ transcript.candidateInterval.end.toFixed(2) }} 秒，可在审核页面调整。</p>
            <p v-for="(sentence, index) in transcript.sentences" :key="index">{{ sentence.sourceStart.toFixed(2) }}–{{ sentence.sourceEnd.toFixed(2) }}：{{ sentence.text }}</p>
            <button type="button" :disabled="busy || transcript.text.length > 500" @click="useText(transcript)">选作本书文本模式</button>
          </article>
          <p v-if="!profile.transcripts.length">转写尚未就绪，继续播放即可。</p>
          <template v-if="profile.adviceAvailable">
            <button type="button" :disabled="busy" @click="suggest">查看模式建议</button>
            <p v-if="advice">{{ advice.provider }}：仅供校正参考，不直接启用跳过。</p>
            <p v-for="(candidate, index) in advice ? advice.candidates : []" :key="index">{{ candidate.reason }}</p>
          </template>
        </details>
      </template>
    </div>
  </section>
</template>
<script>
export default {
  props: { itemId: { type: String, required: true } },
  data() {
    return { open: false, busy: false, profile: null, enabled: false, introText: '', outroText: '', error: '', generation: 0, timer: null, advice: null }
  },
  computed: {
    available() {
      return !this.itemId.startsWith('local')
    },
    accountScope() {
      return `${this.$store?.state?.user?.serverConnectionConfig?.id || 'web'}:${this.$store?.state?.user?.user?.id || ''}`
    },
    endpoint() {
      return `/api/items/${encodeURIComponent(this.itemId)}/boundary-auto`
    },
    statusText() {
      const state = this.profile?.state
      if (!this.enabled) return '已关闭；照常播放。'
      if (state === 'reliable-patterns') return '已找到可靠的本书模式。匹配失败或证据不足的章节仍照常播放。'
      if (state === 'reliable-segments') return '已确认当前章节的片尾。未确认的语段仍照常播放。'
      if (state === 'insufficient-distinct-units' || state === 'insufficient-evidence') return '暂未找到足够可靠的模式；照常播放。校正是可选项。'
      if (state === 'unavailable' || state === 'budget-exhausted' || state === 'unavailable-or-budget-exhausted') return '自动识别暂不可用，已保留开启设置；照常播放。'
      return '正在学习少量代表章节；识别未就绪时照常播放。'
    }
  },
  watch: {
    itemId() {
      this.reset()
    },
    accountScope() {
      this.reset()
    }
  },
  methods: {
    reset() {
      this.generation++
      clearTimeout(this.timer)
      this.open = false
      this.profile = null
      this.busy = false
      this.error = ''
      this.advice = null
    },
    async toggle() {
      this.open = !this.open
      if (this.open && !this.profile) await this.load()
      if (!this.open) clearTimeout(this.timer)
    },
    poll() {
      clearTimeout(this.timer)
      if (this.open && this.enabled && ['idle', 'learning'].includes(this.profile?.state)) this.timer = setTimeout(() => this.load(), 3000)
    },
    async load() {
      const generation = this.generation
      this.busy = true
      this.error = ''
      try {
        const { data } = await this.$axios.get(this.endpoint)
        if (generation !== this.generation) return
        this.profile = data
        this.enabled = data.enabled
        this.introText = data.introText
        this.outroText = data.outroText
        this.poll()
      } catch {
        if (generation === this.generation) this.error = '暂时无法读取设置；播放不受影响。'
      } finally {
        if (generation === this.generation) this.busy = false
      }
    },
    async save() {
      const generation = this.generation
      this.busy = true
      this.error = ''
      try {
        const { data } = await this.$axios.put(this.endpoint, { enabled: this.enabled, introText: this.introText, outroText: this.outroText, expectedRevision: this.profile.revision })
        if (generation !== this.generation) return
        this.profile = data
        this.enabled = data.enabled
        this.introText = data.introText
        this.outroText = data.outroText
        this.$eventBus?.$emit('automatic-boundaries-changed', { itemId: this.itemId, enabled: this.enabled, userId: this.$store?.state?.user?.user?.id, configId: this.$store?.state?.user?.serverConnectionConfig?.id })
        this.poll()
      } catch (error) {
        if (generation === this.generation) {
          this.enabled = this.profile.enabled
          this.error = error.response?.status === 409 ? '设置已改变，请刷新后再保存。' : '设置未保存；播放不受影响。'
        }
      } finally {
        if (generation === this.generation) this.busy = false
      }
    },
    useText(transcript) {
      if (transcript.kind === 'intro') this.introText = transcript.text
      else this.outroText = transcript.text
    },
    async clearCorrection() {
      this.introText = ''
      this.outroText = ''
      await this.save()
    },
    async suggest() {
      const generation = this.generation
      this.busy = true
      try {
        const { data } = await this.$axios.get(this.endpoint + '/advice')
        if (generation === this.generation) this.advice = data
      } catch {
        if (generation === this.generation) this.error = '建议暂不可用；已有模式和播放不受影响。'
      } finally {
        if (generation === this.generation) this.busy = false
      }
    }
  },
  beforeDestroy() {
    this.reset()
  }
}
</script>
<style scoped>
.automatic-boundaries {
  margin: 1rem 0;
  padding: 0.75rem;
  border: 1px solid currentColor;
  border-radius: 0.4rem;
  font-size: 0.875rem;
}
.automatic-boundaries p {
  margin: 0.5rem 0;
}
.automatic-boundaries button,
.automatic-boundaries input {
  border: 1px solid currentColor;
  border-radius: 0.25rem;
  padding: 0.35rem;
  margin: 0.25rem;
  color: inherit;
  background: transparent;
}
.automatic-boundaries input[type='text'],
.automatic-boundaries input:not([type]) {
  width: min(100%, 30rem);
}
.automatic-boundaries label {
  display: block;
}
.automatic-boundaries button:disabled {
  opacity: 0.45;
}
.automatic-boundaries article {
  border-top: 1px solid currentColor;
  padding: 0.5rem 0;
}
</style>
