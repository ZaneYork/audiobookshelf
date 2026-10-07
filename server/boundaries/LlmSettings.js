// Compatibility adapter for existing boundary consumers and cache identities.
const { ModelConnection, endpoint, boundedPayload } = require('../intelligence/ModelConnection')
const { hash } = require('./contract')
const DEFAULT_OUTPUT_TOKENS = 32 * 1024
class LlmSettings extends ModelConnection {
  async context() {
    const config = await this.settings()
    const context = await super.context(config)
    if (!context) return null
    return { ...context, judge: input => this.judge(config, input) }
  }
  async judge(config, input) {
    if (this.manager.closed) throw Error('Analysis closed')
    await this.manager.transact('llm-budget-' + hash(input.bookId || input.inputId), old => {
      const attempts = (old?.attempts || 0) + 1
      return { attempts }
    })
    const Review = require('./SemanticBoundaryReview')
    const Edge = require('./SemanticEdgeAnnotation')
    const fields = input.schema === Review.VERSION ? Review.REQUIRED_FIELDS : input.schema === Edge.VERSION ? Edge.REQUIRED_FIELDS : 'version=1, inputId, classification, transcriptionQuality, firstWord, lastWord, reason'
    return this.request(config, { model: config.model, temperature: 0, max_tokens: config.maxOutputTokens || DEFAULT_OUTPUT_TOKENS, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: input.instruction + ' Answer as JSON. Required fields: ' + fields + '.' }, { role: 'user', content: JSON.stringify({ ...input, instruction: undefined }) }] })
  }
}
module.exports = { LlmSettings, endpoint, boundedPayload }
