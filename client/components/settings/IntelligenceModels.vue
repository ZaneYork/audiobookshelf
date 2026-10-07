<template>
  <section class="max-w-3xl space-y-4" :aria-label="$strings.IntelligenceModels">
    <p class="text-sm text-gray-300">{{ $strings.IntelligenceShared }}</p>
    <form v-if="config" class="space-y-4" @submit.prevent="save">
      <div class="flex items-center gap-3"><ui-toggle-switch v-model="config.enabled" :label="$strings.IntelligenceEnable" :disabled="busy" /><span>{{ $strings.IntelligenceEnable }}</span></div>
      <ui-select-input v-model="config.protocol" :label="$strings.BoundaryProtocol" :items="[{text: 'OpenAI Chat Completions', value: 'openai-chat-completions'}]" :disabled="busy" />
      <ui-text-input-with-label v-model="config.baseUrl" type="url" :label="$strings.BoundaryBaseURL" placeholder="https://api.example.com/v1" :disabled="busy" />
      <ui-text-input-with-label v-model="config.model" :label="$strings.BoundaryModelName" :disabled="busy" />
      <ui-text-input-with-label v-model="apiKey" type="password" autocomplete="new-password" :label="$strings.BoundaryAPIKey" :placeholder="config.hasApiKey ? $strings.BoundaryKeySaved : $strings.BoundaryKeyPlaceholder" :disabled="busy" />
      <div class="flex items-center gap-3"><ui-toggle-switch v-model="clearApiKey" :label="$strings.BoundaryDeleteKey" :disabled="busy" /><span>{{ $strings.BoundaryDeleteKey }}</span></div>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <ui-text-input-with-label v-model="config.maxContextTokens" type="number" :min="4096" :label="$strings.BoundaryContextLimit" :disabled="busy" />
        <ui-text-input-with-label v-model="config.maxOutputTokens" type="number" :min="64" :label="$strings.BoundaryOutputLimit" :disabled="busy" />
      </div>
      <p class="text-sm text-gray-300">{{ $strings.BoundaryLimitsHelp }}</p>
      <details class="border-t border-gray-600 pt-3">
        <summary class="cursor-pointer">{{ $strings.BoundaryImportConfig }}</summary>
        <label class="block my-3">{{ $strings.BoundaryImportConfig }}<input class="block mt-2 max-w-full" type="file" accept="application/json,.json" :disabled="busy" @change="importDraft" /></label>
        <p class="text-sm text-gray-300">{{ $strings.BoundaryImportHelp }}</p>
      </details>
      <p class="text-sm text-gray-300">{{ $strings.IntelligenceTestHelp }}</p>
      <div class="flex flex-wrap gap-2">
        <ui-btn type="submit" :disabled="busy" color="bg-success">{{ $strings.ButtonSave }}</ui-btn>
        <ui-btn type="button" :disabled="busy" @click="load">{{ $strings.BoundaryReload }}</ui-btn>
        <ui-btn type="button" :disabled="busy || unsaved || !config.baseUrl || !config.model" @click="testConnection">{{ $strings.BoundaryTestConnection }}</ui-btn>
      </div>
      <p v-if="unsaved" class="text-sm">{{ $strings.BoundarySaveFirst }}</p>
      <p role="status">{{ $strings.BoundaryConnection }}: {{ connectionStatus }}</p>
    </form>
    <p v-if="message" role="status" class="text-success">{{ message }}</p>
    <p v-if="error" role="alert" class="text-error">{{ error }}</p>
  </section>
</template>
<script>
export default {
  data() { return { busy:false,config:null,apiKey:'',clearApiKey:false,message:'',error:'',generation:0,saved:'' } },
  computed: {
    endpoint() { return '/api/settings/intelligence' },
    accountScope() { return this.$store?.state?.user?.user?.id || '' },
    unsaved() { return !!this.apiKey || this.clearApiKey || JSON.stringify(this.config) !== this.saved },
    connectionStatus() {
      const status=this.config?.connectionTest
      if(status?.state==='connected')return this.$strings.BoundaryConnected
      if(status?.state==='failed')return status.errorCode==='authentication-rejected'?this.$strings.BoundaryAuthFailed:status.errorCode==='provider-rate-limit'?this.$strings.BoundaryRateLimited:status.errorCode==='model-or-protocol-rejected'?this.$strings.BoundaryModelRejected:this.$strings.BoundaryConnectFailed
      return status?.state==='not-configured'?this.$strings.BoundaryNotConfigured:this.$strings.BoundaryNotTested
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
      catch { if(generation===this.generation)this.error=this.$strings.BoundaryModelReadError }
      finally { if(generation===this.generation)this.busy=false }
    },
    async save() {
      const generation=this.generation;this.busy=true;this.error='';this.message=''
      const body={enabled:this.config.enabled,protocol:this.config.protocol,baseUrl:this.config.baseUrl,model:this.config.model,maxContextTokens:Number(this.config.maxContextTokens),maxOutputTokens:Number(this.config.maxOutputTokens),expectedRevision:this.config.revision,clearApiKey:this.clearApiKey,...(this.apiKey?{apiKey:this.apiKey}:{})}
      try { const {data}=await this.$axios.put(this.endpoint,body);if(generation===this.generation){this.accept(data);this.message=this.$strings.BoundaryModelSaved} }
      catch { if(generation===this.generation)this.error=this.$strings.BoundaryModelSaveError }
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
        this.apiKey=value.apiKey||'';this.clearApiKey=false;this.message=this.$strings.BoundaryDraftLoaded
      } catch { if(generation===this.generation)this.error=this.$strings.BoundaryImportError }
      finally { event.target.value='' }
    },
    async testConnection() {
      const generation=this.generation;this.busy=true;this.error='';this.message=''
      try { const {data}=await this.$axios.post(this.endpoint+'/test',{expectedRevision:this.config.revision});if(generation===this.generation){this.config={...this.config,connectionTest:data};this.saved=JSON.stringify(this.config)} }
      catch { if(generation===this.generation)this.error=this.$strings.BoundaryTestError }
      finally { if(generation===this.generation)this.busy=false }
    }
  }
}
</script>
