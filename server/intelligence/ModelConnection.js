const https = require('node:https'), http = require('node:http'), crypto = require('node:crypto')
const { hash } = require('../boundaries/contract')
const KEY = 'llm-config', PROTOCOL = 'openai-chat-completions'
const REQUEST_PROFILE = 'bounded-json-v2-deepseek-nonthinking'
const DEFAULT_CONTEXT_TOKENS = 256 * 1024, DEFAULT_OUTPUT_TOKENS = 32 * 1024
function boundedPayload(url, payload) {
  // DeepSeek's official endpoint defaults to thinking. Small JSON annotation
  // budgets must be available for the answer, not exhausted by reasoning.
  // Do not send provider-specific fields to other OpenAI-compatible servers.
  return url.hostname === 'api.deepseek.com' && payload.response_format?.type === 'json_object' ? { ...payload, thinking: { type: 'disabled' } } : payload
}
function endpoint(value) {
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || value.length > 600 || ['169.254.169.254','0.0.0.0','::','[::]'].includes(url.hostname)) throw Error('Invalid LLM base URL')
  if (url.protocol === 'http:' && !['localhost','127.0.0.1','[::1]'].includes(url.hostname)) throw Error('Remote LLM requires HTTPS')
  if (!url.pathname.replace(/\/$/, '').endsWith('/chat/completions')) url.pathname = url.pathname.replace(/\/$/, '') + '/chat/completions'
  return url
}
class ModelConnection {
  constructor(manager) { this.manager = manager; this.requests = new Set() }
  async settings() { return await this.manager.read(KEY) || { enabled: false, baseUrl: '', model: '', apiKey: '', revision: '' } }
  public(value) { return { enabled: value.enabled, baseUrl: value.baseUrl, model: value.model, hasApiKey: !!value.apiKey, revision: value.revision, maxContextTokens: value.maxContextTokens || DEFAULT_CONTEXT_TOKENS, maxOutputTokens: value.maxOutputTokens || DEFAULT_OUTPUT_TOKENS } }
  async get() {
    const config = await this.settings(), status = await this.manager.read('llm-connection-status')
    return { ...this.public(config), localTranscription: { state: this.manager.automatic?.tiered?.configured ? 'configured' : 'unavailable', firstModel: 'sensevoice-small', fallbackModel: 'paraformer-zh' }, protocol: config.protocol || PROTOCOL, connectionTest: status?.revision === config.revision ? status : { state: 'not-tested', checkedAt: null } }
  }
  async save(input) {
    // Accept the old request-limit field from older clients/imports, but ignore
    // it. Request accounting remains durable without imposing a count cap.
    if (!input || Object.keys(input).some(k => !['enabled','baseUrl','model','apiKey','clearApiKey','expectedRevision','maxRequestsPerBook','maxContextTokens','maxOutputTokens','protocol'].includes(k)) || typeof input.enabled !== 'boolean' || typeof input.baseUrl !== 'string' || typeof input.model !== 'string' || input.model.length > 150) throw Error('Invalid LLM settings')
    const maxContextTokens=input.maxContextTokens ?? DEFAULT_CONTEXT_TOKENS,maxOutputTokens=input.maxOutputTokens ?? DEFAULT_OUTPUT_TOKENS
    if (!Number.isInteger(maxContextTokens) || maxContextTokens < 4096 || maxContextTokens > 1048576 || !Number.isInteger(maxOutputTokens) || maxOutputTokens < 64 || maxOutputTokens > 393216 || maxOutputTokens >= maxContextTokens) throw Error('Invalid token limits')
    if (input.protocol !== undefined && input.protocol !== PROTOCOL) throw Error('Unsupported model protocol')
    if (input.clearApiKey !== undefined && typeof input.clearApiKey !== 'boolean') throw Error('Invalid key deletion flag')
    if (input.baseUrl) endpoint(input.baseUrl)
    if (input.enabled && (!input.baseUrl || !input.model.trim())) throw Error('LLM URL and model required')
    if (input.apiKey !== undefined && (typeof input.apiKey !== 'string' || input.apiKey.length > 4096 || /[\r\n]/u.test(input.apiKey))) throw Error('Invalid API key')
    let saved
    await this.manager.transact(KEY, old => {
      if (input.expectedRevision !== (old?.revision || '')) { const error = Error('LLM settings changed'); error.status = 409; throw error }
      saved = { protocol: input.protocol || PROTOCOL, enabled: input.enabled, baseUrl: input.baseUrl.trim(), model: input.model.trim(), maxContextTokens, maxOutputTokens, apiKey: input.clearApiKey ? '' : input.apiKey || old?.apiKey || '', revision: crypto.randomUUID() }
      return saved
    })
    this.manager.automatic?.validated.clear()
    return this.get()
  }
  async context(config = null) {
    config = config || await this.settings()
    return config.enabled ? { identity: 'configured-llm-' + config.revision + '-' + REQUEST_PROFILE + '-' + (config.maxContextTokens || DEFAULT_CONTEXT_TOKENS) + '-' + (config.maxOutputTokens || DEFAULT_OUTPUT_TOKENS), completeJSON: input => this.completeJSON(input, config) } : null
  }
  // Shared server-side connection for future intelligent tasks. Boundary
  // annotation supplies its own schema in the compatibility adapter.
  async completeJSON(input, config = null) {
    config = config || await this.settings()
    if (!config.enabled) throw Error('Model connection disabled')
    if (!input || typeof input.taskId !== 'string' || !input.taskId.trim() || input.taskId.length > 200 || !Array.isArray(input.messages) || !input.messages.length || input.messages.length > 1000 || input.messages.some(m => !m || !['system','user','assistant'].includes(m.role) || typeof m.content !== 'string')) throw Error('Invalid intelligent task')
    const limit = config.maxOutputTokens || DEFAULT_OUTPUT_TOKENS
    const maxTokens = input.maxOutputTokens ?? limit
    if (!Number.isInteger(maxTokens) || maxTokens < 64 || maxTokens > limit) throw Error('Invalid task output limit')
    await this.manager.transact('llm-task-budget-' + hash(input.taskId), old => ({ attempts: (old?.attempts || 0) + 1 }))
    return this.request(config, { model: config.model, temperature: 0, max_tokens: maxTokens, response_format: { type: 'json_object' }, messages: input.messages })
  }
  async testConnection(input) {
    if (!input || Object.keys(input).some(k => k !== 'expectedRevision')) throw Error('Invalid connection test')
    const config = await this.settings()
    if (input.expectedRevision !== config.revision) { const error=Error('Configuration changed');error.status=409;throw error }
    if (!config.baseUrl || !config.model) return { state:'not-configured', checkedAt:null }
    if (this.testing) { const error=Error('Connection test already running');error.status=429;throw error }
    this.testing = true
    let status
    try {
      const response = await this.request(config, {model:config.model,temperature:0,max_tokens:64,response_format:{type:'json_object'},messages:[{role:'user',content:'Connection test only. Reply with JSON {"ok":true}. No media or transcription data is supplied.'}]},15000)
      if (response?.ok !== true) throw Error('Invalid test response')
      status={revision:config.revision,state:'connected',checkedAt:new Date().toISOString(),errorCode:null}
    } catch(error) {
      status={revision:config.revision,state:'failed',checkedAt:new Date().toISOString(),errorCode:error.code || 'request-or-response-failed',httpStatus:error.providerHTTPStatus || null}
    } finally { this.testing=false }
    if ((await this.settings()).revision !== config.revision) { const error=Error('Configuration changed during test');error.status=409;throw error }
    await this.manager.write('llm-connection-status',status)
    return status
  }
  async request(config, payload, timeout=60000) {
    const startedAt = Date.now()
    if (this.manager.closed) throw Error('Analysis closed')
    if ((config.protocol || PROTOCOL) !== PROTOCOL) throw Error('Unsupported model protocol')
    const url = endpoint(config.baseUrl), body = JSON.stringify(boundedPayload(url, payload))
    // Without a provider tokenizer, UTF-8 bytes conservatively upper-bound
    // text tokens. Reserve the requested output plus message framing; never
    // silently truncate aligned words or their indices to fit.
    const promptUpperBound=Buffer.byteLength(JSON.stringify(payload.messages))+256
    if (Buffer.byteLength(body) > 8 * 1024 * 1024 || promptUpperBound + payload.max_tokens > (config.maxContextTokens || DEFAULT_CONTEXT_TOKENS)) throw Error('LLM context limit exceeded')
    const raw = await new Promise((resolve, reject) => {
      const request = (url.protocol === 'https:' ? https : http).request(url, { method: 'POST', timeout, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), ...(config.apiKey ? { Authorization: 'Bearer ' + config.apiKey } : {}) } }, response => {
        if (response.statusCode < 200 || response.statusCode >= 300) {
          response.resume()
          const error=Error('Configured LLM request rejected')
          error.providerHTTPStatus=response.statusCode
          error.code=[401,403].includes(response.statusCode)?'authentication-rejected':response.statusCode===429?'provider-rate-limit':response.statusCode===400?'model-or-protocol-rejected':'provider-http-error'
          return reject(error)
        }
        const chunks = []; let bytes = 0
        response.on('data', chunk => { bytes += chunk.length; if (bytes > Math.min(8*1024*1024,payload.max_tokens*16+65536)) request.destroy(Error('LLM response bound')); else chunks.push(chunk) })
        response.on('error', () => reject(Error('Configured LLM response failed')))
        response.on('end', () => resolve(Buffer.concat(chunks).toString()))
      })
      this.requests.add(request)
      request.on('timeout', () => request.destroy(Error('Configured LLM timeout')))
      request.on('error', () => reject(Error('Configured LLM unavailable')))
      request.on('close', () => this.requests.delete(request))
      request.end(body)
    })
    if ((await this.settings()).revision !== config.revision) throw Error('LLM configuration changed during analysis')
    const response = JSON.parse(raw), content = response.choices?.[0]?.message?.content
    // Optional internal telemetry receives numbers only, never headers, keys,
    // prompts, raw responses or reasoning. It also records truncated responses.
    if (typeof this.usageObserver === 'function') {
      const usage = {}
      for (const key of ['prompt_tokens','completion_tokens','total_tokens','prompt_cache_hit_tokens','prompt_cache_miss_tokens']) {
        const n = response.usage?.[key]
        if (Number.isSafeInteger(n) && n >= 0) usage[key] = n
      }
      const reasoning = response.usage?.completion_tokens_details?.reasoning_tokens
      if (Number.isSafeInteger(reasoning) && reasoning >= 0) usage.reasoning_tokens = reasoning
      try { await this.usageObserver({ startedAt: new Date(startedAt).toISOString(), elapsedMs: Date.now() - startedAt, payloadBytes: Buffer.byteLength(body), usage, finishReason: ['stop','length','content_filter'].includes(response.choices?.[0]?.finish_reason) ? response.choices[0].finish_reason : 'other' }) } catch {}
    }
    if (response.choices?.[0]?.finish_reason === 'length') throw Error('Configured LLM output truncated')
    if (typeof content !== 'string' || Buffer.byteLength(content) > Math.min(8 * 1024 * 1024, payload.max_tokens * 16 + 65536)) throw Error('Invalid LLM content')
    try { return require('./ModelJSON').parse(content) } catch {
      const error = Error('Invalid JSON model response'); error.code = 'invalid-json-response'
      // Internal adapters may request one format-only repair. Keep the content
      // out of serialized errors and logs; it contains task data, never keys.
      Object.defineProperty(error, 'responseContent', {value:content})
      throw error
    }
  }
  close() { for (const request of this.requests) request.destroy(); this.requests.clear() }
}
module.exports = { ModelConnection, endpoint, boundedPayload }
