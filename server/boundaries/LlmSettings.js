const https = require('node:https'), http = require('node:http'), crypto = require('node:crypto')
const { hash } = require('./contract')
const KEY = 'llm-config', PROTOCOL = 'openai-chat-completions'
function endpoint(value) {
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || value.length > 600 || ['169.254.169.254','0.0.0.0','::','[::]'].includes(url.hostname)) throw Error('Invalid LLM base URL')
  if (url.protocol === 'http:' && !['localhost','127.0.0.1','[::1]'].includes(url.hostname)) throw Error('Remote LLM requires HTTPS')
  if (!url.pathname.replace(/\/$/, '').endsWith('/chat/completions')) url.pathname = url.pathname.replace(/\/$/, '') + '/chat/completions'
  return url
}
class LlmSettings {
  constructor(manager) { this.manager = manager; this.requests = new Set() }
  async settings() { return await this.manager.read(KEY) || { enabled: false, baseUrl: '', model: '', apiKey: '', revision: '', maxRequestsPerBook: 24 } }
  public(value) { return { enabled: value.enabled, baseUrl: value.baseUrl, model: value.model, hasApiKey: !!value.apiKey, revision: value.revision, maxRequestsPerBook: value.maxRequestsPerBook || 24 } }
  async get() {
    const config = await this.settings(), status = await this.manager.read('llm-connection-status')
    return { ...this.public(config), localTranscription: { state: this.manager.automatic?.tiered?.configured ? 'configured' : 'unavailable', firstModel: 'sensevoice-small', fallbackModel: 'paraformer-zh' }, protocol: config.protocol || PROTOCOL, connectionTest: status?.revision === config.revision ? status : { state: 'not-tested', checkedAt: null } }
  }
  async save(input) {
    if (!input || Object.keys(input).some(k => !['enabled','baseUrl','model','apiKey','clearApiKey','expectedRevision','maxRequestsPerBook','protocol'].includes(k)) || typeof input.enabled !== 'boolean' || typeof input.baseUrl !== 'string' || typeof input.model !== 'string' || input.model.length > 150 || !Number.isInteger(input.maxRequestsPerBook) || input.maxRequestsPerBook < 6 || input.maxRequestsPerBook > 128) throw Error('Invalid LLM settings')
    if (input.protocol !== undefined && input.protocol !== PROTOCOL) throw Error('Unsupported model protocol')
    if (input.clearApiKey !== undefined && typeof input.clearApiKey !== 'boolean') throw Error('Invalid key deletion flag')
    if (input.baseUrl) endpoint(input.baseUrl)
    if (input.enabled && (!input.baseUrl || !input.model.trim())) throw Error('LLM URL and model required')
    if (input.apiKey !== undefined && (typeof input.apiKey !== 'string' || input.apiKey.length > 4096 || /[\r\n]/u.test(input.apiKey))) throw Error('Invalid API key')
    let saved
    await this.manager.transact(KEY, old => {
      if (input.expectedRevision !== (old?.revision || '')) { const error = Error('LLM settings changed'); error.status = 409; throw error }
      saved = { protocol: input.protocol || PROTOCOL, enabled: input.enabled, baseUrl: input.baseUrl.trim(), model: input.model.trim(), maxRequestsPerBook: input.maxRequestsPerBook, apiKey: input.clearApiKey ? '' : input.apiKey || old?.apiKey || '', revision: crypto.randomUUID() }
      return saved
    })
    this.manager.automatic?.validated.clear()
    return this.get()
  }
  async context() {
    const config = await this.settings()
    return config.enabled ? { identity: 'configured-llm-' + config.revision, judge: input => this.judge(config, input) } : null
  }
  async judge(config, input) {
    if (this.manager.closed) throw Error('Analysis closed')
    await this.manager.transact('llm-budget-' + hash(input.bookId || input.inputId), old => {
      const attempts = (old?.attempts || 0) + 1
      if (attempts > config.maxRequestsPerBook) throw Error('Book LLM request budget exhausted')
      return { attempts }
    })
    return this.request(config, { model: config.model, temperature: 0, max_tokens: 1200, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: input.instruction + ' Answer as JSON. Required fields: version=1, inputId, classification, transcriptionQuality, firstWord, lastWord, reason.' }, { role: 'user', content: JSON.stringify({ ...input, instruction: undefined }) }] })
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
    if (this.manager.closed) throw Error('Analysis closed')
    if ((config.protocol || PROTOCOL) !== PROTOCOL) throw Error('Unsupported model protocol')
    const url = endpoint(config.baseUrl), body = JSON.stringify(payload)
    if (Buffer.byteLength(body) > 256 * 1024) throw Error('LLM prompt bound')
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
        response.on('data', chunk => { bytes += chunk.length; if (bytes > 128 * 1024) request.destroy(Error('LLM response bound')); else chunks.push(chunk) })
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
    if (typeof content !== 'string' || content.length > 16000) throw Error('Invalid LLM content')
    return JSON.parse(content)
  }
  close() { for (const request of this.requests) request.destroy(); this.requests.clear() }
}
module.exports = { LlmSettings, endpoint }
