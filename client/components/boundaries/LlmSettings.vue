<template>
  <section aria-label="智能标注设置" class="llm-settings">
    <button type="button" :aria-expanded="open" @click="toggle">智能标注设置</button>
    <form v-if="open && config" @submit.prevent="save">
      <p>使用兼容 OpenAI Chat Completions 的 API。只发送有限窗口的转写文字和时间戳，不发送音频；按所配置服务的规则计费。</p>
      <p>这是服务端设置。开启后仅对已开启书级自动跳过的书籍进行标注，人工仍可修改、批准或撤销候选。</p>
      <label><input v-model="config.enabled" type="checkbox" /> 启用 LLM 智能标注</label>
      <label>API 基础地址 <input v-model.trim="config.baseUrl" type="url" maxlength="600" placeholder="https://api.example.com/v1" /></label>
      <label>模型名 <input v-model.trim="config.model" maxlength="150" placeholder="服务商提供的模型名称" /></label>
      <label>API key <input v-model="apiKey" type="password" maxlength="4096" autocomplete="new-password" :placeholder="config.hasApiKey ? '已保存；留空保持原 key' : '由你填写；本地服务可留空'" /></label>
      <label><input v-model="clearApiKey" type="checkbox" /> 删除已保存的 key</label>
      <label>每书累计标注请求上限 <input v-model.number="config.maxRequestsPerBook" type="number" min="6" max="128" /></label>
      <p>Key 仅保存在 ABS 服务端，不回传到页面。模型返回的标注仍要核对真实时间轴；证据不足时照常播放。</p>
      <button type="submit" :disabled="busy">保存设置</button>
      <button type="button" :disabled="busy" @click="load">重新载入</button>
    </form>
    <p v-if="message" role="status">{{ message }}</p>
    <p v-if="error" role="alert">{{ error }}</p>
  </section>
</template>
<script>
export default {
  props: { itemId: { type: String, required: true } },
  data() { return { open: false, busy: false, config: null, apiKey: '', clearApiKey: false, message: '', error: '', generation: 0 } },
  computed: { endpoint() { return `/api/items/${encodeURIComponent(this.itemId)}/boundary-llm-config` } },
  watch: { itemId() { this.reset() } },
  beforeDestroy() { this.reset() },
  methods: {
    reset() { this.generation++; this.apiKey = ''; this.config = null; this.open = false; this.busy = false; this.error = ''; this.message = '' },
    async toggle() { this.open = !this.open; this.apiKey = ''; if (this.open) await this.load() },
    async load() {
      const generation = ++this.generation; this.busy = true; this.error = ''; this.apiKey = ''
      try { const { data } = await this.$axios.get(this.endpoint); if (generation === this.generation) { this.config = data; this.clearApiKey = false } }
      catch { if (generation === this.generation) this.error = '无法读取设置；需要管理员及修改权限，并连接支持智能标注的服务端。' }
      finally { if (generation === this.generation) this.busy = false }
    },
    async save() {
      const generation = this.generation; this.busy = true; this.error = ''; this.message = ''
      const body = { enabled: this.config.enabled, baseUrl: this.config.baseUrl, model: this.config.model, maxRequestsPerBook: this.config.maxRequestsPerBook, expectedRevision: this.config.revision, clearApiKey: this.clearApiKey, ...(this.apiKey ? { apiKey: this.apiKey } : {}) }
      try { const { data } = await this.$axios.put(this.endpoint, body); if (generation === this.generation) { this.config = data; this.apiKey = ''; this.clearApiKey = false; this.message = '设置已保存。转写模型就绪后按书级开关后台标注；首次调用状态可在本书转写中查看。' } }
      catch { if (generation === this.generation) this.error = '保存失败；检查地址、模型和请求上限。如果设置已被修改，请重新载入。' }
      finally { if (generation === this.generation) this.busy = false }
    }
  }
}
</script>
<style scoped>
.llm-settings { margin: 1rem 0; }
label { display: block; margin: .6rem 0; }
input:not([type='checkbox']) { display: block; width: 100%; max-width: 34rem; padding: .4rem; color: #111; background: #fff; }
button { padding: .4rem; border: 1px solid currentColor; margin: .25rem; }
</style>
