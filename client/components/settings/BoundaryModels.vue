<template>
  <section aria-label="服务端智能标注模型">
    <p>API 地址、模型和密钥统一保存在此 ABS 服务端，由所有书籍的后台分析复用。普通 App/Web 客户端只开启本书跳过，不持有模型密钥。</p>
    <form v-if="config" @submit.prevent="save">
      <p>本地转写：{{ config.localTranscription && config.localTranscription.state === 'configured' ? '已配置' : '待管理员安装本地模型' }}。首选 SenseVoiceSmall，必要窗口升级 Paraformer。</p>
      <label><input v-model="config.enabled" type="checkbox" /> 启用服务端 LLM 智能标注</label>
      <label>API 协议 <select v-model="config.protocol"><option value="openai-chat-completions">OpenAI Chat Completions（兼容服务）</option></select></label>
      <label>API 基础地址 <input v-model.trim="config.baseUrl" type="url" maxlength="600" placeholder="https://api.example.com/v1" /></label>
      <label>模型名 <input v-model.trim="config.model" maxlength="150" placeholder="服务商提供的模型名称" /></label>
      <label>API key <input v-model="apiKey" type="password" maxlength="4096" autocomplete="new-password" :placeholder="config.hasApiKey ? '服务端已保存；留空保持原 key' : '由你填写；本地服务可留空'" /></label>
      <label><input v-model="clearApiKey" type="checkbox" /> 删除服务端已保存的 key</label>
      <label>请求上下文上限（tokens） <input v-model.number="config.maxContextTokens" type="number" min="4096" max="1048576" /></label>
      <label>输出上限（tokens） <input v-model.number="config.maxOutputTokens" type="number" min="64" max="393216" /></label>
      <p>默认上下文 256k、输出 32k。上下文包含输入和输出；服务端保守预检，超限时保留原转写并报告，不截断词时间轴。标注请求次数不限。</p>
      <label>导入本人已有配置文件（可选） <input type="file" accept="application/json,.json" @change="importDraft" /></label>
      <p>导入仅加载待保存草稿。核对当前 ABS 服务端后，由你点击保存才写入；不会自动迁移任何旧配置。</p>
      <p>保存仅更新服务端配置。连接测试会由服务端向已保存的地址发送一条无媒体的测试请求，可能按服务商规则计费。正式标注只发送有限窗口的转写和时间戳，不发送音频。</p>
      <button type="submit" :disabled="busy">保存服务端设置</button>
      <button type="button" :disabled="busy" @click="load">重新载入</button>
      <button type="button" :disabled="busy || unsaved || !config.baseUrl || !config.model" @click="testConnection">测试服务端连接</button>
      <p v-if="unsaved">先保存改动，再测试已保存的服务端配置。</p>
      <p role="status">连接状态：{{ connectionStatus }}</p>
      <p>小模型转写 → LLM评估质量 → 仅必要窗口升级；转写和标注都有缓存。可靠结果随书级开关自动生效，人工更正是可选项。</p>
    </form>
    <p v-if="message" role="status">{{ message }}</p>
    <p v-if="error" role="alert">{{ error }}</p>
  </section>
</template>
<script>
export default {
  data() { return { busy:false,config:null,apiKey:'',clearApiKey:false,message:'',error:'',generation:0,saved:'' } },
  computed: {
    endpoint() { return '/api/settings/boundary-models' },
    accountScope() { return this.$store?.state?.user?.user?.id || '' },
    unsaved() { return !!this.apiKey || this.clearApiKey || JSON.stringify(this.config) !== this.saved },
    connectionStatus() {
      const status=this.config?.connectionTest
      if(status?.state==='connected')return '连接成功（仅测试请求）'
      if(status?.state==='failed')return status.errorCode==='authentication-rejected'?'认证失败：检查服务端key及服务商权限':status.errorCode==='provider-rate-limit'?'服务商限流：稍后重试':status.errorCode==='model-or-protocol-rejected'?'请求被拒绝：检查模型名及协议支持':'连接失败：检查地址、协议、模型、key与服务商状态'
      return status?.state==='not-configured'?'尚未配置':'尚未测试'
    }
  },
  watch: { accountScope() { this.reset() } },
  mounted() { this.load() },
  beforeDestroy() { this.reset() },
  methods: {
    reset() { this.generation++;this.apiKey='';this.config=null;this.busy=false;this.error='';this.message='';this.saved='' },
    accept(data) { this.config=data;this.apiKey='';this.clearApiKey=false;this.saved=JSON.stringify(data) },
    async load() {
      const generation=++this.generation;this.busy=true;this.error='';this.apiKey=''
      try { const {data}=await this.$axios.get(this.endpoint);if(generation===this.generation)this.accept(data) }
      catch { if(generation===this.generation)this.error='无法读取服务端设置；需要管理员及修改权限。' }
      finally { if(generation===this.generation)this.busy=false }
    },
    async save() {
      const generation=this.generation;this.busy=true;this.error='';this.message=''
      const body={enabled:this.config.enabled,protocol:this.config.protocol,baseUrl:this.config.baseUrl,model:this.config.model,maxContextTokens:this.config.maxContextTokens,maxOutputTokens:this.config.maxOutputTokens,expectedRevision:this.config.revision,clearApiKey:this.clearApiKey,...(this.apiKey?{apiKey:this.apiKey}:{})}
      try { const {data}=await this.$axios.put(this.endpoint,body);if(generation===this.generation){this.accept(data);this.message='服务端配置已保存，全服务复用；无需在各书籍或客户端重复配置。'} }
      catch { if(generation===this.generation)this.error='保存失败；检查字段。设置已变更时请重新载入。' }
      finally { if(generation===this.generation)this.busy=false }
    },
    async importDraft(event) {
      const file=event.target.files && event.target.files[0],generation=this.generation
      this.error='';this.message=''
      try {
        if(!file || file.size>32768) throw Error('Invalid import')
        const value=JSON.parse(await file.text())
        if(!value || typeof value.baseUrl!=='string' || typeof value.model!=='string' || typeof value.enabled!=='boolean' || (value.apiKey!==undefined && (typeof value.apiKey!=='string' || value.apiKey.length>4096)) || (value.protocol && value.protocol!=='openai-chat-completions')) throw Error('Invalid import')
        if(generation!==this.generation)return
        this.config={...this.config,enabled:value.enabled,protocol:value.protocol||'openai-chat-completions',baseUrl:value.baseUrl,model:value.model,maxContextTokens:value.maxContextTokens||262144,maxOutputTokens:value.maxOutputTokens||32768}
        this.apiKey=value.apiKey||'';this.clearApiKey=false;this.message='已载入待保存草稿。请核对当前服务端，然后由你点击保存；尚未写入服务器。'
      } catch { if(generation===this.generation)this.error='无法导入；请选择本人此前保存的模型配置 JSON。' }
      finally { event.target.value='' }
    },
    async testConnection() {
      const generation=this.generation;this.busy=true;this.error='';this.message=''
      try { const {data}=await this.$axios.post(this.endpoint+'/test',{expectedRevision:this.config.revision});if(generation===this.generation){this.config={...this.config,connectionTest:data};this.saved=JSON.stringify(this.config)} }
      catch { if(generation===this.generation)this.error='无法完成连接测试；保存改动后重试。' }
      finally { if(generation===this.generation)this.busy=false }
    }
  }
}
</script>
<style scoped>
label { display:block;margin:.75rem 0; }
input:not([type='checkbox']),select { display:block;width:100%;max-width:36rem;padding:.4rem;color:#111;background:#fff; }
button { padding:.5rem;border:1px solid currentColor;margin:.3rem; }
p { margin:.75rem 0; }
</style>
