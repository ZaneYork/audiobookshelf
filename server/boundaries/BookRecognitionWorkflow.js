const { hash } = require('./contract')
const Matcher = require('./AlbumRuleMatcher')
const { publicRule } = require('./AlbumRules')
const Review = require('./ChapterReview')
const ManualEdges = require('./ManualEdges')
const Edge = require('./SemanticEdgeAnnotation')
const Decision = require('./SemanticEdgeDecision')
const { BookRecognitionAdapter, annotationInput } = require('./BookRecognitionAdapter')
const Logger = require('../Logger')

const VERSION = 'book-rule-workflow-v1'
const solved = new Set(['present', 'none', 'manual-locked'])
const stamp = c => hash([c.source.assetRevision, c.model.geometryRevision, c.state.revision, c.corpusRevision, c.markerRevision, ...(c.recognitionUnitIds ? [c.recognitionUnitIds] : [])])

function semanticState(c) {
  const rules = [...new Set(c.state.rules.map(r => JSON.stringify({
    kind: r.kind,
    mode: r.mode,
    parts: r.parts.map(p => JSON.stringify(p.map(({ tokens, number }) => ({ tokens, number })))).sort(),
    references: r.references.map(ref => JSON.stringify([Matcher.normalize(ref.text), ref.duration, ref.unitId])).sort(),
    gap: r.maxGapSyllables ?? null,
    window: r.window || null
  })))].sort()
  return hash([rules, c.corpusRevision, c.markerRevision])
}

function noneStamp(c, key) {
  const edge = c.corpus.edges.find(e => e.key === key), unit = edge && c.model.units.find(u => u.id === edge.unitId)
  return hash([c.source.assetRevision, c.model.geometryRevision, edge?.full || null, edge?.confirmation || null, unit && ManualEdges.state(c.manual, unit, edge.kind)])
}

function failure(message) {
  const e = Error(message)
  e.status = 409
  return e
}

class BookRecognitionWorkflow {
  constructor(manager, options = {}) {
    this.manager = manager
    this.options = options
    this.customAdapter = Boolean(options.adapter || options.cacheOnly !== undefined)
    this.adapter = options.adapter || new BookRecognitionAdapter(manager, options)
    this.running = new Map()
    this.maxRounds = options.maxRounds || null
  }

  key(item) {
    return 'book-rule-workflow-' + hash(item.id)
  }

  canSyncV2(item) {
    return Boolean(!this.customAdapter && this.manager.v2Bridge?.canUseForBook(item))
  }

  async progressOnly(item) {
    const running = this.running.get(item.id)
    if (running) {
      return {
        state: 'running',
        total: Number.isFinite(running.status?.total) ? running.status.total : 0,
        completed: Number.isFinite(running.status?.completed) ? running.status.completed : 0,
        counts: running.status?.counts || null,
        reason: running.status?.phase || null,
        round: 0
      }
    }
    const state = await this.manager.read(this.key(item))
    if (!state || state.workflowVersion !== VERSION) return null
    return {
      state: state.state === 'running' ? 'partial' : state.state,
      total: state.total || 0,
      completed: state.completed || 0,
      counts: state.counts || null,
      reason: state.state === 'running' ? 'interrupted-resumable' : state.reason || null,
      round: state.round || 0,
      updatedAt: state.updatedAt || null
    }
  }

  async context(item, scope = this.running.get(item.id)?.unitIds) {
    const c = await this.manager.albumRules.context(item)
    return scope ? { ...c, recognitionUnitIds: scope } : c
  }

  async status(item, source = null, model = null) {
    const state = await this.manager.read(this.key(item))
    if (!state || state.workflowVersion !== VERSION || (source && source.assetRevision !== state.assetRevision) || (model && model.geometryRevision !== state.geometryRevision)) {
      return null
    }
    if (state.v2State === true) {
      const running = this.running.get(item.id)
      const resolvedModel = model || Review.chapters(item)
      const resolvedSource = source || await this.manager.sourceEnvelope(item.getTrackList(null), 0, true)
      if (state.assetRevision !== resolvedSource.assetRevision || state.geometryRevision !== resolvedModel.geometryRevision) return null
      const ruleState = await this.manager.albumRules.v2StateFor(item, resolvedSource, resolvedModel)
      const rawManual = await this.manager.read(this.manager.key(item.id))
      const manual = rawManual?.assetRevision === resolvedSource.assetRevision ? rawManual : null
      const markerRev = ManualEdges.revision(manual)
      if ((ruleState && state.ruleRevision !== ruleState.revision) || state.markerRevision !== markerRev) {
        const hitByEdge = new Map((ruleState?.hits || []).map(h => [h.unitId + ':' + h.kind, h]))
        const priorByEdge = new Map((state.rows || []).map(r => [(r.edgeKey || r.unitId + ':' + r.kind), r]))
        const units = resolvedModel.units.filter(u => !state.recognitionUnitIds || state.recognitionUnitIds.includes(u.id))
        const rows = units.flatMap(u => ['intro', 'outro'].map(kind => {
          const ek = u.id + ':' + kind
          const locked = ManualEdges.locked(manual, u, kind)
          const hit = hitByEdge.get(ek)
          const prior = priorByEdge.get(ek)
          if (locked) {
            return { ...(prior || {}), key: prior?.key || hash([u.id, kind]), edgeKey: ek, unitId: u.id, chapterId: u.chapterId, title: u.title, kind, status: 'manual-locked', reason: 'manual-locked', match: null, ruleAttempts: [] }
          }
          if (hit) {
            return {
              ...(prior || {}),
              key: prior?.key || hash([u.id, kind]),
              edgeKey: ek,
              unitId: u.id,
              chapterId: u.chapterId,
              title: u.title,
              kind,
              status: 'present',
              reason: null,
              range: { start: hit.start, end: hit.end },
              match: prior?.match || { ruleId: hit.ruleId || 'v2', ruleVersion: hit.ruleVersion || 1, score: 1, anchor: hit.evidence?.anchor || { start: hit.start, end: hit.end }, range: { start: hit.start, end: hit.end }, extensionReasons: hit.evidence?.extensionReasons || [] },
              ruleAttempts: prior?.ruleAttempts || []
            }
          }
          if (prior?.status === 'none') return prior
          return { key: prior?.key || hash([u.id, kind]), edgeKey: ek, unitId: u.id, chapterId: u.chapterId, title: u.title, kind, status: 'unresolved', reason: 'no-safe-rule-hit', match: null, ruleAttempts: [] }
        }))
        const counts = {
          present: rows.filter(r => r.status === 'present').length,
          none: rows.filter(r => r.status === 'none').length,
          manual: rows.filter(r => r.status === 'manual-locked').length,
          unresolved: rows.filter(r => r.status === 'unresolved').length,
          conflict: rows.filter(r => r.status === 'conflict').length
        }
        const allSolved = rows.length > 0 && rows.every(r => solved.has(r.status))
        return {
          ...state,
          state: running ? 'running' : allSolved ? 'complete' : 'partial',
          reason: running ? (running.status?.phase || state.reason) : allSolved ? null : 'versions-changed-resumable',
          rows,
          total: running && Number.isFinite(running.status?.total) ? running.status.total : state.total,
          completed: running && Number.isFinite(running.status?.completed) ? running.status.completed : rows.filter(r => solved.has(r.status)).length,
          counts
        }
      }
      if (running) {
        return {
          ...state,
          state: 'running',
          reason: running.status?.phase || state.reason,
          total: Number.isFinite(running.status?.total) ? running.status.total : state.total,
          completed: Number.isFinite(running.status?.completed) ? running.status.completed : state.completed
        }
      }
      return {
        ...state,
        state: state.state === 'running' ? 'partial' : state.state,
        reason: state.state === 'running' ? 'interrupted-resumable' : state.reason
      }
    }

    const c = await this.context(item, state.recognitionUnitIds)
    if (state.ruleRevision !== c.state.revision || state.corpusRevision !== c.corpusRevision || state.markerRevision !== c.markerRevision) {
      const none = new Map(state.rows.filter(r => r.status === 'none' && r.evidence?.validationStamp).map(r => [r.key, { stamp: r.evidence.validationStamp, reason: r.reason, evidence: r.evidence }]))
      const rows = this.rows(c, this.manager.albumRules.evaluate(c.state.rules, c), none)
      return {
        ...state,
        state: this.running.has(item.id) ? 'running' : 'partial',
        reason: 'versions-changed-resumable',
        rows,
        completed: rows.filter(r => solved.has(r.status)).length,
        counts: {
          present: rows.filter(r => r.status === 'present').length,
          none: rows.filter(r => r.status === 'none').length,
          manual: rows.filter(r => r.status === 'manual-locked').length,
          unresolved: rows.filter(r => r.status === 'unresolved').length,
          conflict: rows.filter(r => r.status === 'conflict').length
        }
      }
    }
    return {
      ...state,
      state: state.state === 'running' && !this.running.has(item.id) ? 'partial' : state.state,
      reason: state.state === 'running' && !this.running.has(item.id) ? 'interrupted-resumable' : state.reason
    }
  }

  async start(item, user, input = {}) {
    if (item.mediaType !== 'book') throw Error('Book required')
    if (!user?.canUpdate) throw Error('Editor required')

    if (this.canSyncV2(item)) {
      return this.startV2(item, user, input)
    }

    const initial = await this.context(item, null), scope = input?.unitIds
    if (scope !== undefined && (!Array.isArray(scope) || !scope.length || scope.length > 10000 || scope.some(id => typeof id !== 'string' || !initial.model.units.some(u => u.id === id)) || new Set(scope).size !== scope.length)) {
      throw Error('Invalid selected chapter scope')
    }
    const unitIds = scope ? [...scope].sort() : null, existing = this.running.get(item.id)
    if (existing) {
      if (hash(existing.unitIds) !== hash(unitIds)) throw failure('Different selected chapter scope already running')
      return existing.status
    }
    const c = unitIds ? { ...initial, recognitionUnitIds: unitIds } : initial
    let prior = await this.status(item, c.source, c.model)
    if (hash(prior?.recognitionUnitIds || null) !== hash(unitIds)) prior = null
    const status = { state: 'running', total: (unitIds?.length || c.model.units.length) * 2, completed: 0 }
    const operation = { status, promise: null, unitIds, budgetUnitIds: unitIds || c.model.units.filter(u => u.eligible).map(u => u.id) }
    this.running.set(item.id, operation)
    try {
      await this.persist(item, c, prior?.rows || this.rows(c, this.manager.albumRules.evaluate(c.state.rules, c)), 'running', 0, 'starting')
    } catch (error) {
      this.running.delete(item.id)
      throw error
    }
    operation.promise = this.run(item, user).catch(async error => {
      const saved = await this.manager.read(this.key(item))
      if (saved) await this.manager.write(this.key(item), { ...saved, state: 'partial', reason: error.status === 409 ? 'versions-changed-resumable' : 'analysis-unavailable-resumable' })
    }).finally(() => this.running.delete(item.id))
    return status
  }

  async startV2(item, user, input = {}) {
    const model = Review.chapters(item)
    const source = await this.manager.sourceEnvelope(item.getTrackList(null), 0, true)
    const scope = input?.unitIds
    if (scope !== undefined && (!Array.isArray(scope) || !scope.length || scope.length > 10000 || scope.some(id => typeof id !== 'string' || !model.units.some(u => u.id === id)) || new Set(scope).size !== scope.length)) {
      throw Error('Invalid selected chapter scope')
    }
    const unitIds = scope ? [...scope].sort() : null
    const existing = this.running.get(item.id)
    if (existing) {
      if (hash(existing.unitIds) !== hash(unitIds)) throw failure('Different selected chapter scope already running')
      return existing.status
    }

    if (input?.resetManual === true) {
      const mKey = this.manager.key(item.id, null)
      await this.manager.transact(mKey, latest => {
        if (!latest) return undefined
        return {
          version: 1,
          itemId: item.id,
          episodeId: null,
          origin: 'manual',
          enabled: latest.enabled !== false,
          state: 'ready',
          assetRevision: source.assetRevision,
          duration: source.duration,
          manifestRevision: hash([source.assetRevision, latest.enabled !== false, []]),
          segments: []
        }
      })
    }

    const targetUnits = unitIds ? model.units.filter(u => unitIds.includes(u.id)) : model.units.filter(u => u.eligible)
    const total = targetUnits.length * 2
    const status = { state: 'running', total, completed: 0 }
    const operation = { status, promise: null, unitIds, forceAsr: input?.forceAsr === true }
    this.running.set(item.id, operation)

    const rawManual = await this.manager.read(this.manager.key(item.id))
    const manual = rawManual?.assetRevision === source.assetRevision ? rawManual : null
    const v2Rules = await this.manager.albumRules.v2StateFor(item, source, model)
    const initialRows = targetUnits.flatMap(u => ['intro', 'outro'].map(kind => {
      const locked = ManualEdges.locked(manual, u, kind)
      return {
        key: hash([u.id, kind]),
        edgeKey: u.id + ':' + kind,
        unitId: u.id,
        chapterId: u.chapterId,
        title: u.title,
        kind,
        status: locked ? 'manual-locked' : 'unresolved',
        reason: locked ? 'manual-locked' : 'starting',
        match: null,
        ruleAttempts: []
      }
    }))

    try {
      await this.persistV2(item, {
        source,
        model,
        ruleRevision: v2Rules?.revision || hash([source.assetRevision, model.geometryRevision, Matcher.VERSION]),
        markerRevision: ManualEdges.revision(manual),
        corpusRevision: hash(v2Rules?.references || []),
        recognitionUnitIds: unitIds,
        rows: initialRows,
        state: 'running',
        round: 0,
        reason: 'starting'
      })
    } catch (error) {
      this.running.delete(item.id)
      throw error
    }

    operation.promise = this.runV2(item, user, operation).catch(async error => {
      Logger.error(`[BookRecognitionWorkflow] v2 recognition failed for item ${item.id}: ${error?.message || error}`)
      const saved = await this.manager.read(this.key(item))
      if (saved) {
        await this.manager.write(this.key(item), {
          ...saved,
          state: 'partial',
          reason: error.status === 409 ? 'versions-changed-resumable' : 'analysis-unavailable-resumable',
          updatedAt: Date.now()
        })
      }
    }).finally(() => this.running.delete(item.id))

    return status
  }

  async persistV2(item, params) {
    const { source, model, ruleRevision, markerRevision, corpusRevision, recognitionUnitIds, rows, state, round, reason = null, extra = {} } = params
    const counts = { present: 0, none: 0, manual: 0, unresolved: 0, conflict: 0 }
    for (const row of rows) {
      if (row.status === 'manual-locked') counts.manual++
      else if (row.status in counts) counts[row.status]++
      else counts.unresolved++
    }
    const completed = rows.filter(r => solved.has(r.status)).length
    const value = {
      workflowVersion: VERSION,
      v2State: true,
      assetRevision: source.assetRevision,
      geometryRevision: model.geometryRevision,
      ruleRevision,
      markerRevision,
      corpusRevision,
      state,
      round,
      reason,
      ...(recognitionUnitIds ? { recognitionUnitIds } : {}),
      total: rows.length,
      completed,
      counts,
      rows,
      ...extra,
      updatedAt: Date.now()
    }
    await this.manager.write(this.key(item), value)
    const running = this.running.get(item.id)
    if (running) running.status = { state, total: value.total, completed: value.completed }
    return value
  }

  async runV2(item, user, operation) {
    const bridge = this.manager.v2Bridge
    const model = Review.chapters(item)
    const source = await this.manager.sourceEnvelope(item.getTrackList(null), 0, true)
    if (!model.units.some(u => u.eligible)) {
      return this.persistV2(item, {
        source,
        model,
        ruleRevision: hash([source.assetRevision, model.geometryRevision, Matcher.VERSION]),
        markerRevision: '',
        corpusRevision: '',
        recognitionUnitIds: operation.unitIds,
        rows: [],
        state: 'partial',
        round: 0,
        reason: 'no-reliable-chapters'
      })
    }

    const rawManual = await this.manager.read(this.manager.key(item.id))
    const manual = rawManual?.assetRevision === source.assetRevision ? rawManual : null
    const initialMarkerRev = ManualEdges.revision(manual)
    const priorRuleState = await this.manager.albumRules.v2StateFor(item, source, model)
    const activeUserRules = priorRuleState?.userRules || []
    const existingCache = await bridge.readBookCache(item.id, source.assetRevision)
    const manualOverrides = bridge.extractManualOverrides(item, model, source, manual, existingCache)
    const book = bridge.buildBookPayload(item, model, source)

    const res = await bridge.recognizeBook(
      {
        book,
        ...(operation.unitIds ? { unitIds: operation.unitIds } : {}),
        activeRules: activeUserRules,
        manualOverrides,
        emitProgress: true,
        forceAsr: operation.forceAsr === true
      },
      ev => {
        const running = this.running.get(item.id)
        if (running && Number.isFinite(ev.completed) && Number.isFinite(ev.total)) {
          running.status = {
            state: 'running',
            total: ev.total,
            completed: ev.completed,
            ...(ev.phase ? { phase: ev.phase } : {})
          }
        }
      }
    )

    const latestSource = await this.manager.sourceEnvelope(item.getTrackList(null), 0, true)
    const latestModel = Review.chapters(item)
    if (latestSource.assetRevision !== source.assetRevision || latestModel.geometryRevision !== model.geometryRevision) {
      throw failure('Versions changed')
    }

    const latestRawManual = await this.manager.read(this.manager.key(item.id))
    const latestManual = latestRawManual?.assetRevision === source.assetRevision ? latestRawManual : null
    const latestMarkerRev = ManualEdges.revision(latestManual)

    let finalRes = res
    if (latestMarkerRev !== initialMarkerRev) {
      const freshCache = await bridge.readBookCache(item.id, source.assetRevision)
      const freshOverrides = bridge.extractManualOverrides(item, latestModel, latestSource, latestManual, freshCache)
      finalRes = await bridge.matchRules({
        book,
        rules: activeUserRules.length ? activeUserRules : res.rules,
        manualOverrides: freshOverrides,
        includeL1: true,
        classifyExplicitNone: true
      })
      finalRes.references = [...(freshOverrides.humanReferences || []), ...(res.references || []).filter(r => !String(r.id).startsWith('human-ref-'))]
    }

    const norm = bridge.normalizeResults(finalRes, latestModel)
    const scopedSet = operation.unitIds ? new Set(operation.unitIds) : null
    const mergedHits = scopedSet
      ? [...(priorRuleState?.hits || []).filter(h => !scopedSet.has(h.unitId)), ...norm.hits]
      : norm.hits

    const rulesKey = this.manager.albumRules.key(item)
    let savedRuleState = null
    await this.manager.transact(rulesKey, latest => {
      const baseHistory = latest?.v2State && latest.assetRevision === source.assetRevision && latest.geometryRevision === latestModel.geometryRevision ? latest.history || [] : []
      const contentHash = hash([source.assetRevision, latestModel.geometryRevision, norm.rules, mergedHits, norm.references])
      const prevContentHash = latest?.v2State ? hash([latest.assetRevision, latest.geometryRevision, latest.rules || [], latest.hits || [], latest.references || []]) : null
      const revision = latest?.v2State && prevContentHash === contentHash ? latest.revision : contentHash
      savedRuleState = {
        version: 1,
        v2State: true,
        engineVersion: 'v2.0.0',
        assetRevision: source.assetRevision,
        geometryRevision: latestModel.geometryRevision,
        revision,
        rules: norm.rules,
        userRules: latest?.v2State ? latest.userRules || null : null,
        references: norm.references,
        hits: mergedHits,
        cachedEdges: latestModel.units.length * 2,
        history: baseHistory
      }
      return savedRuleState
    })

    const allSolved = norm.rows.length > 0 && norm.rows.every(r => solved.has(r.status))
    return this.persistV2(item, {
      source: latestSource,
      model: latestModel,
      ruleRevision: savedRuleState.revision,
      markerRevision: latestMarkerRev,
      corpusRevision: hash(norm.references),
      recognitionUnitIds: operation.unitIds,
      rows: norm.rows,
      state: allSolved ? 'complete' : 'partial',
      round: 1,
      reason: allSolved ? null : 'unresolved-edges-remaining',
      extra: {
        stats: res.stats || null,
        tokenEstimate: res.tokenEstimate || null,
        coalescedPairs: res.coalescedPairs || []
      }
    })
  }

  async syncManualEditV2(item, savedManual, user = null) {
    if (!this.canSyncV2(item)) return
    const bridge = this.manager.v2Bridge
    const model = Review.chapters(item)
    const source = { assetRevision: savedManual.assetRevision, duration: savedManual.duration }
    const priorRuleState = await this.manager.albumRules.v2StateFor(item, source, model)
    const priorWorkflow = await this.manager.read(this.key(item))
    const bookCache = await bridge.readBookCache(item.id, source.assetRevision)
    const hasBookCache = Boolean(bookCache)
    const manualOverrides = bridge.extractManualOverrides(item, model, source, savedManual, bookCache)

    if (!hasBookCache && !priorRuleState && !priorWorkflow?.v2State && !manualOverrides.humanReferences.length) {
      return
    }

    const res = await bridge.matchRules({
      book: bridge.buildBookPayload(item, model, source),
      rules: priorRuleState?.userRules || (hasBookCache ? null : []),
      manualOverrides,
      includeL1: hasBookCache,
      classifyExplicitNone: hasBookCache && Boolean(priorWorkflow?.v2State)
    })

    const norm = bridge.normalizeResults(res, model)
    const preservedRefs = [
      ...(norm.references || []),
      ...((priorRuleState?.references || []).filter(r => !String(r.id).startsWith('human-ref-') && !(norm.references || []).some(nr => nr.id === r.id)))
    ]

    const rulesKey = this.manager.albumRules.key(item)
    let nextRuleState = null
    await this.manager.transact(rulesKey, latest => {
      const base = latest?.v2State && latest.assetRevision === source.assetRevision && latest.geometryRevision === model.geometryRevision
        ? latest
        : { version: 1, v2State: true, engineVersion: 'v2.0.0', assetRevision: source.assetRevision, geometryRevision: model.geometryRevision, rules: [], userRules: null, references: [], hits: [], history: [] }
      const effectiveRules = base.rules?.length ? base.rules : norm.rules
      const revision = hash([source.assetRevision, model.geometryRevision, effectiveRules, norm.hits, preservedRefs, ManualEdges.revision(savedManual)])
      nextRuleState = {
        ...base,
        v2State: true,
        engineVersion: 'v2.0.0',
        rules: effectiveRules,
        references: preservedRefs,
        hits: norm.hits,
        revision
      }
      return nextRuleState
    })

    if (priorWorkflow?.v2State && priorWorkflow.assetRevision === source.assetRevision && priorWorkflow.geometryRevision === model.geometryRevision) {
      const scopedSet = priorWorkflow.recognitionUnitIds ? new Set(priorWorkflow.recognitionUnitIds) : null
      const wfRows = scopedSet ? norm.rows.filter(r => scopedSet.has(r.unitId)) : norm.rows
      const allSolved = wfRows.length > 0 && wfRows.every(r => solved.has(r.status))
      await this.persistV2(item, {
        source,
        model,
        ruleRevision: nextRuleState.revision,
        markerRevision: ManualEdges.revision(savedManual),
        corpusRevision: hash(preservedRefs),
        recognitionUnitIds: priorWorkflow.recognitionUnitIds || null,
        rows: wfRows,
        state: allSolved ? 'complete' : 'partial',
        round: priorWorkflow.round || 1,
        reason: allSolved ? null : 'versions-changed-resumable'
      })
    }
  }

  async syncWorkflowFromRulesV2(item, source, model, manual) {
    const priorWorkflow = await this.manager.read(this.key(item))
    if (!priorWorkflow?.v2State || priorWorkflow.assetRevision !== source.assetRevision || priorWorkflow.geometryRevision !== model.geometryRevision) return
    const v2Rules = await this.manager.albumRules.v2StateFor(item, source, model)
    if (!v2Rules) return
    const bridge = this.manager.v2Bridge
    const bookCache = await bridge.readBookCache(item.id, source.assetRevision)
    const hasBookCache = Boolean(bookCache)
    const manualOverrides = bridge.extractManualOverrides(item, model, source, manual, bookCache)
    const res = await bridge.matchRules({
      book: bridge.buildBookPayload(item, model, source),
      rules: v2Rules.rules || [],
      manualOverrides,
      includeL1: (v2Rules.rules || []).length > 0 && hasBookCache,
      classifyExplicitNone: hasBookCache
    })
    const norm = bridge.normalizeResults(res, model)
    const scopedSet = priorWorkflow.recognitionUnitIds ? new Set(priorWorkflow.recognitionUnitIds) : null
    const wfRows = scopedSet ? norm.rows.filter(r => scopedSet.has(r.unitId)) : norm.rows
    const allSolved = wfRows.length > 0 && wfRows.every(r => solved.has(r.status))
    await this.persistV2(item, {
      source,
      model,
      ruleRevision: v2Rules.revision,
      markerRevision: ManualEdges.revision(manual),
      corpusRevision: hash(v2Rules.references || []),
      recognitionUnitIds: priorWorkflow.recognitionUnitIds || null,
      rows: wfRows,
      state: allSolved ? 'complete' : 'partial',
      round: priorWorkflow.round || 1,
      reason: allSolved ? null : 'versions-changed-resumable'
    })
  }

  async wait(item) {
    return this.running.get(item.id)?.promise
  }

  async persist(item, c, rows, state, round, reason = null) {
    const counts = { present: 0, none: 0, manual: 0, unresolved: 0, conflict: 0 }
    for (const row of rows) {
      if (row.status === 'manual-locked') counts.manual++
      else if (row.status in counts) counts[row.status]++
      else counts.unresolved++
    }
    const value = { workflowVersion: VERSION, assetRevision: c.source.assetRevision, geometryRevision: c.model.geometryRevision, ruleRevision: c.state.revision, markerRevision: c.markerRevision, corpusRevision: c.corpusRevision, state, round, reason, ...(c.recognitionUnitIds ? { recognitionUnitIds: c.recognitionUnitIds } : {}), total: rows.length, completed: rows.filter(r => solved.has(r.status)).length, counts, rows, updatedAt: Date.now() }
    await this.manager.write(this.key(item), value)
    const running = this.running.get(item.id)
    if (running) running.status = { state, total: value.total, completed: value.completed }
    return value
  }

  rows(c, evaluation, none = new Map()) {
    const byKey = new Map(evaluation.rows.map(r => [r.unitId + ':' + r.kind, r])), edges = new Map(c.corpus.edges.map(e => [e.unitId + ':' + e.kind, e]))
    return c.model.units.filter(unit => !c.recognitionUnitIds || c.recognitionUnitIds.includes(unit.id)).flatMap(unit => ['intro', 'outro'].map(kind => {
      const found = byKey.get(unit.id + ':' + kind), edge = edges.get(unit.id + ':' + kind), locked = ManualEdges.locked(c.manual, unit, kind)
      const row = { key: edge?.key || hash([unit.id, kind]), unitId: unit.id, chapterId: unit.chapterId, kind, status: locked ? 'manual-locked' : found?.status === 'matched' ? 'present' : found?.status === 'conflict' ? 'conflict' : 'unresolved', reason: locked ? 'manual-locked' : found?.status === 'matched' ? null : found?.reason || (!edge ? 'transcript-not-ready' : 'no-safe-rule-hit'), ruleAttempts: found?.ruleAttempts || [], match: found?.match || null }
      if (locked && found?.status === 'manual-protected') row.reason = 'manual-rule-conflict'
      if (!locked && row.status !== 'present' && none.get(row.key)?.stamp === noneStamp(c, row.key)) { row.status = 'none'; row.reason = none.get(row.key).reason; row.evidence = none.get(row.key).evidence }
      return row
    }))
  }

  async commitHits(item, c, evaluated) {
    if (stamp(await this.context(item)) !== stamp(c)) throw failure('Versions changed')
    const rules = this.manager.albumRules
    await this.manager.transact(rules.key(item), latest => {
      if (latest?.revision && latest.revision !== c.state.revision && latest.assetRevision === c.source.assetRevision && latest.geometryRevision === c.model.geometryRevision) throw failure('Rules changed')
      return { ...c.state, hits: evaluated.hits }
    })
  }

  payload(item, c, row, round) {
    const edge = c.corpus.edges.find(e => e.key === row.key)
    const data = {
      version: 1,
      decisionContract: 'book-recognition-actions-v3-blind-review',
      workflowVersion: VERSION,
      albumId: item.id,
      assetRevision: c.source.assetRevision,
      geometryRevision: c.model.geometryRevision,
      ruleRevision: c.state.revision,
      markerRevision: c.markerRevision,
      ...(c.recognitionUnitIds ? { recognitionUnitIds: c.recognitionUnitIds } : {}),
      rules: c.state.rules.map(publicRule),
      references: c.corpus.references.map(({ id, kind, text, duration }) => ({ id, kind, text, duration })),
      negativeExamples: c.corpus.negativeTexts || [],
      target: {
        key: row.key,
        unitId: row.unitId,
        kind: row.kind,
        reason: row.reason,
        failedRules: row.ruleAttempts,
        full: edge?.full ? { id: edge.full.id, annotationInput: annotationInput(edge.full, row.kind) } : null,
        confirmation: edge?.confirmation ? { id: edge.confirmation.id, annotationInput: annotationInput(edge.confirmation, row.kind) } : null
      }
    }
    return { ...data, inputId: hash(data) }
  }

  async seed(item, c) {
    if (!c.corpus.references.length) return false
    const drafts = c.state.rules.map(publicRule); let added = false
    for (const ref of c.corpus.references) {
      if (drafts.length >= 20) break
      if (c.state.rules.length && ref.evidence?.approval !== 'human-edge-review' || drafts.some(d => d.referenceIds.includes(ref.id))) continue
      try {
        const draft = { name: ref.kind + ' complete sample', kind: ref.kind, expression: ref.text, mode: 'pinyin', referenceIds: [ref.id] }, rule = Matcher.compile(draft, item.id, c.corpus.references)
        if (!drafts.some(d => d.expression === draft.expression && d.kind === draft.kind) && (ref.evidence?.approval === 'human-edge-review' || this.manager.albumRules.evaluate([rule], c).counts.matched)) { drafts.push(draft); added = true }
      } catch {}
    }
    if (!added) return false
    const preview = await this.manager.albumRules.preview(item, { expectedRevision: c.state.revision, rules: drafts })
    await this.manager.albumRules.apply(item, { previewId: preview.previewId })
    return true
  }

  async saveEdge(item, c, edge) {
    if (stamp(await this.context(item)) !== stamp(c)) throw failure('Evidence changed')
    await this.manager.write('album-rule-corpus-' + hash(item.id), { ...c.corpus, assetRevision: c.source.assetRevision, geometryRevision: c.model.geometryRevision, edges: [...c.corpus.edges.filter(e => e.unitId !== edge.unitId || e.kind !== edge.kind), edge] })
  }

  validateNone(edge, unit, kind, full, confirmation) {
    if (full.classification !== 'body' || confirmation.classification !== 'body' || [full, confirmation].some(a => ['context', 'transition', 'segment'].some(q => a.quality[q] !== 'adequate'))) return false
    const a = edge.full, b = edge.confirmation
    if (!Matcher.validTranscript(a, unit) || !Matcher.validTranscript(b, unit) || !a.alignmentComplete || !b.alignmentComplete || a.id === b.id || a.modelId !== b.modelId || !a.words.length || !b.words.length || Matcher.normalize(a.words.map(w => w.text).join('')).length < 12) return false
    return kind === 'intro' ? Math.abs(a.start - unit.start) <= .02 && Math.abs(a.start - b.start) <= .02 && a.end - b.end >= .5 : Math.abs(a.end - unit.end) <= .25 && Math.abs(a.end - b.end) <= .02 && b.start - a.start >= .5
  }

  async actions(item, user, c, row, payload, answer, none) {
    answer = this.adapter.prepareDecision ? await this.adapter.prepareDecision(payload, answer) : require('./WorkflowAnnotations').normalize(answer, payload)
    if (stamp(await this.context(item)) !== stamp(c)) return { changed: false, stale: true }
    let drafts = c.state.rules.map(publicRule), changed = false, reason = 'no-progress', newReference = null, resolution = null
    const edge = c.corpus.edges.find(e => e.key === row.key), unit = c.model.units.find(u => u.id === row.unitId)
    for (const action of answer.actions) {
      if (action.type === 'upsert-rule') {
        try {
          const identity = Matcher.compile(action.rule, item.id, c.corpus.references), active = c.state.rules.find(r => r.id === identity.id)
          const prior = drafts.find(r => r.id === identity.id), compiled = Matcher.compile({ ...action.rule, name: active?.name || action.rule.name }, item.id, c.corpus.references, active)
          if (Matcher.negativeHit(compiled, c.corpus.negativeTexts) || !this.manager.albumRules.evaluate([compiled], c).counts.matched) throw Error('No safe independently confirmed rule hit')
          if (active && compiled.version !== active.version) {
            const before = this.manager.albumRules.evaluate(c.state.rules, c), after = this.manager.albumRules.evaluate(c.state.rules.map(rule => rule.id === compiled.id ? compiled : rule), c)
            if (!after.rows.some(row => row.status === 'matched' && before.rows.find(old => old.key === row.key)?.status !== 'matched')) { reason = 'rule-proposal-no-new-safe-coverage'; continue }
          }
          drafts = drafts.filter(r => r.id !== compiled.id); drafts.push(publicRule(compiled)); changed = changed || hash(prior || null) !== hash(publicRule(compiled))
        } catch { reason = 'unsafe-rule-proposal-rejected' }
      } else if (action.type === 'remove-rule') {
        const length = drafts.length; drafts = drafts.filter(r => r.id !== action.ruleId); changed = changed || length !== drafts.length
      } else if (action.type === 'annotate' && action.key === row.key && edge) {
        const a = Edge.validate(annotationInput(edge.full, row.kind), action.full), b = this.adapter.verifyAnnotation ? await this.adapter.verifyAnnotation(payload, action.confirmation) : Edge.validate(annotationInput(edge.confirmation, row.kind), action.confirmation)
        if (stamp(await this.context(item)) !== stamp(c)) return { changed: false, stale: true }
        if (this.validateNone(edge, unit, row.kind, a, b)) {
          none.set(row.key, { stamp: noneStamp(c, row.key), reason: a.reason, evidence: { validationStamp: noneStamp(c, row.key), inputId: payload.inputId, fullTranscriptId: edge.full.id, confirmationTranscriptId: edge.confirmation.id, ruleRevision: c.state.revision, explicitAbsence: true } }); reason = 'explicit-none'; continue
        }
        const decision = Decision.decide({ transcript: edge.full, annotation: a, judgeIdentity: payload.inputId }, { transcript: edge.confirmation, annotation: b, judgeIdentity: payload.inputId }, row.kind)
        if (!decision.ok) {
          reason = decision.reason
          if (this.adapter.recoverSemantic && [a, b].some(label => label.classification === 'uncertain' || ['transition', 'segment'].some(k => label.quality[k] !== 'adequate') || label.classification === 'body' && !this.validateNone(edge, unit, row.kind, a, b))) {
            const replacement = await this.adapter.recoverSemantic(item, unit, c.source, row.kind, edge)
            if (replacement && hash(replacement) !== hash(edge)) { await this.saveEdge(item, c, replacement); return { changed: true, reason: 'semantic-evidence-upgraded' } }
          }
          continue
        }
        const words = edge.full.words.slice(a.firstWord, a.lastWord + 1), text = words.map(w => w.text).join('')
        newReference = { id: 'ref-' + hash([item.id, edge.full.id, a.firstWord, a.lastWord]).slice(0, 24), albumId: item.id, kind: row.kind, text, duration: decision.end - decision.start, unitId: unit.id, transcriptId: edge.full.id, approved: true, evidence: { ...decision, inputId: payload.inputId, approval: 'independent-workflow-annotation', semanticReview: this.adapter.verifyAnnotation ? 'blind-confirmation-v1' : 'injected-review' } }
        const existingReference = c.corpus.references.find(r => r.id === newReference.id)
        if (existingReference && existingReference.text === newReference.text && existingReference.duration === newReference.duration) newReference = existingReference
        const next = { ...c, corpus: { ...c.corpus, references: [...c.corpus.references.filter(r => r.id !== newReference.id), newReference] } }
        const annotationProof = { unitVersion: unit.version, fullTranscriptId: edge.full.id, confirmationTranscriptId: edge.confirmation.id, fullAnnotation: a, confirmationAnnotation: b, judgeIdentity: payload.inputId }
        const fits = result => result.ok && Math.max(Math.abs((result.completeBlock || result.anchor).start - decision.start), Math.abs((result.completeBlock || result.anchor).end - decision.end)) <= .180001
        const compatible = c.state.rules.filter(r => r.kind === row.kind && !Matcher.negativeHit(r, next.corpus.negativeTexts)).find(r => fits(Matcher.match({ ...r, references: [...r.references, newReference] }, edge.full, edge.confirmation, unit, { independentReview: annotationProof, nonBodyRanges: edge.nonBodyRanges })))
        const identity = compatible || Matcher.compile({ name: row.kind + ' learned block', kind: row.kind, expression: text, mode: 'pinyin', referenceIds: [newReference.id] }, item.id, next.corpus.references)
        const prior = c.state.rules.find(r => r.id === identity.id)
        const compiled = compatible || Matcher.compile({ ...publicRule(identity), name: prior?.name || identity.name }, item.id, next.corpus.references, prior)
        if (Matcher.negativeHit(compiled, next.corpus.negativeTexts) || !fits(Matcher.match({ ...compiled, references: [...compiled.references, newReference] }, edge.full, edge.confirmation, unit, { independentReview: annotationProof, nonBodyRanges: edge.nonBodyRanges }))) { newReference = null; reason = 'annotation-rule-safety-veto'; continue }
        const previousRow = this.manager.albumRules.evaluate(c.state.rules, c).rows.find(r => r.key === row.key)
        const previousMatch = compatible ? Matcher.match(compatible, edge.full, edge.confirmation, unit, { independentReview: require('./AlbumEvidenceReuse').proof(edge, unit, c), nonBodyRanges: edge.nonBodyRanges }) : null
        const audit = { ruleId: compatible?.id || null, ruleVersion: compatible?.version || null, previousStatus: previousRow?.status || 'uncovered', previousReason: previousMatch?.reason || null, previousCandidateBlocks: previousMatch?.candidateBlockReasons || [], classification: !compatible ? 'new-rule-required' : previousRow?.status === 'matched' ? 'already-rule-matched' : previousRow?.status === 'conflict' ? 'existing-rule-conflict' : previousMatch?.ok ? 'unexpected-rule-reuse-miss' : 'existing-rule-safety-blocked', newEvidence: compatible && !previousMatch?.ok ? ['independent-model-transition-review', 'chapter-scoped-approved-reference'] : previousRow?.status === 'conflict' ? ['independent-model-conflict-resolution'] : [] }
        if (audit.classification === 'unexpected-rule-reuse-miss') { newReference = null; reason = 'rule-reuse-gap-needs-local-fix'; continue }
        resolution = { id: hash([unit.version, edge.full.id, edge.confirmation.id, compiled.id, compiled.version, a.firstWord, a.lastWord, b.firstWord, b.lastWord]), ruleId: compiled.id, ruleVersion: compiled.version, referenceId: newReference.id, unitVersion: unit.version, fullTranscriptId: edge.full.id, confirmationTranscriptId: edge.confirmation.id, fullAnnotation: a, confirmationAnnotation: b, judgeIdentity: payload.inputId, ruleReuseAudit: audit }
        drafts = drafts.filter(r => r.id !== compiled.id); drafts.push(publicRule(compiled)); changed = changed || hash(prior ? publicRule(prior) : null) !== hash(publicRule(compiled))
        if (existingReference === newReference) newReference = null
      } else if (['upgrade-asr', 'extend-window'].includes(action.type) && action.key === row.key) {
        if (action.type === 'extend-window' && (!Number.isFinite(action.seconds) || action.seconds <= 0 || action.seconds > 180 || action.seconds <= edge?.full?.duration)) { reason = 'invalid-or-unchanged-window'; continue }
        const replacement = await this.adapter.transcribe(item, unit, c.source, row.kind, edge, action)
        if (!replacement) { reason = 'transcription-unavailable-or-limit'; continue }
        await this.saveEdge(item, c, replacement); return { changed: hash(replacement) !== hash(edge || null), reason: 'transcription-updated' }
      } else if (action.type === 'unresolved' && action.key === row.key) {
        reason = typeof action.reason === 'string' ? action.reason.slice(0, 1000) : reason
      } else throw Error('Unsupported workflow action')
    }
    if (changed || resolution) {
      if (drafts.length > 20) throw Error('Too many album rules')
      if (newReference) { if (stamp(await this.context(item)) !== stamp(c)) return { changed: false, stale: true }; await this.manager.write('album-rule-corpus-' + hash(item.id), { ...c.corpus, assetRevision: c.source.assetRevision, geometryRevision: c.model.geometryRevision, references: [...c.corpus.references.filter(r => r.id !== newReference.id), newReference] }) }
      const current = await this.context(item)
      if (current.state.revision !== c.state.revision || current.markerRevision !== c.markerRevision || current.source.assetRevision !== c.source.assetRevision || current.model.geometryRevision !== c.model.geometryRevision) throw failure('Versions changed')
      if (changed) { const preview = await this.manager.albumRules.preview(item, { expectedRevision: current.state.revision, rules: drafts }); await this.manager.albumRules.apply(item, { previewId: preview.previewId }); reason = 'rule-version-updated' }
      if (resolution) {
        const latest = await this.context(item), rulesSignature = hash(latest.state.rules.map(publicRule)), active = latest.state.rules.find(r => r.id === resolution.ruleId && r.version === resolution.ruleVersion)
        if (active && (edge.modelResolution?.id !== resolution.id || edge.modelResolution?.rulesSignature !== rulesSignature)) {
          await this.saveEdge(item, latest, { ...edge, modelResolution: { ...resolution, rulesSignature } }); return { changed: true, ruleChanged: changed, annotationChanged: true, reason: 'independent-annotation-confirmed' }
        }
      }
    }
    return { changed, ruleChanged: changed, annotationChanged: false, reason }
  }

  async run(item, user) {
    let c = await this.context(item), prior = await this.manager.read(this.key(item))
    if (prior?.assetRevision !== c.source.assetRevision || prior?.geometryRevision !== c.model.geometryRevision) prior = null
    const none = new Map((prior?.rows || []).filter(r => r.status === 'none').map(r => [r.key, { stamp: r.evidence?.validationStamp || (prior.ruleRevision === c.state.revision && prior.corpusRevision === c.corpusRevision && prior.markerRevision === c.markerRevision ? noneStamp(c, r.key) : 'stale'), reason: r.reason, evidence: r.evidence }]))
    const roundLimit = this.maxRounds || Math.min(20000, (c.recognitionUnitIds?.length || c.model.units.length) * 8 + 64)
    const attempted = new Set(), visits = new Map(), reasons = new Map(), seenSemanticStates = new Set(); let evaluated = null, evaluatedStamp = null; await this.seed(item, c)
    for (let round = 0; round < roundLimit && !this.manager.closed; round++) {
      c = await this.context(item)
      let cycle = false
      if (evaluatedStamp !== stamp(c)) {
        if (this.adapter.prepareAlignment && await this.adapter.prepareAlignment(item, c)) c = await this.context(item)
        if (this.adapter.prepareEvidence && await this.adapter.prepareEvidence(item, c)) c = await this.context(item)
        const semantic = semanticState(c); cycle = seenSemanticStates.has(semantic); seenSemanticStates.add(semantic)
        evaluated = this.manager.albumRules.evaluate(c.state.rules, c); await this.commitHits(item, c, evaluated); evaluatedStamp = stamp(c)
      }
      const rows = this.rows(c, evaluated, none)
      for (const row of rows) if (row.status === 'unresolved' && reasons.has(row.key)) row.reason = reasons.get(row.key)
      if (!rows.length) return this.persist(item, c, rows, 'partial', round, 'no-reliable-chapters')
      if (rows.every(r => solved.has(r.status))) return this.persist(item, c, rows, 'complete', round)
      if (cycle) return this.persist(item, c, rows, 'partial', round, 'rule-semantic-cycle-resumable')
      await this.persist(item, c, rows, 'running', round)
      const row = rows.filter(r => !solved.has(r.status)).sort((a, b) => (visits.get(a.key) || 0) - (visits.get(b.key) || 0)).find(r => !attempted.has(this.payload(item, c, r, round).inputId))
      if (!row) return this.persist(item, c, rows, 'partial', round, 'no-progress-resumable')
      const edge = c.corpus.edges.find(e => e.key === row.key), unit = c.model.units.find(u => u.id === row.unitId), payload = this.payload(item, c, row, round)
      const attemptKey = payload.inputId; attempted.add(attemptKey); visits.set(row.key, (visits.get(row.key) || 0) + 1)
      if (!edge?.full || !Matcher.validTranscript(edge.full, unit) || !edge?.confirmation || !Matcher.validTranscript(edge.confirmation, unit)) {
        await this.persist(item, c, rows.map(r => r.key === row.key ? { ...r, status: 'transcribing' } : r), 'running', round)
        let replacement = null; try { replacement = await (this.adapter.recover ? this.adapter.recover(item, unit, c.source, row.kind, edge) : this.adapter.transcribe(item, unit, c.source, row.kind, edge)) } catch { reasons.set(row.key, 'transcription-unavailable-or-budget'); continue }
        if (replacement && hash(replacement) !== hash(edge || null)) { await this.saveEdge(item, c, replacement); continue }
        reasons.set(row.key, this.adapter.cacheOnly ? 'transcription-skipped-cache-only' : 'missing-aligned-independent-evidence'); continue
      }
      if (this.adapter.fallbackWindow) {
        const seconds = await this.adapter.fallbackWindow(item, row.kind, edge)
        if (seconds) {
          let replacement; try { replacement = await this.adapter.transcribe(item, unit, c.source, row.kind, edge, { type: 'extend-window', seconds }) } catch { reasons.set(row.key, 'fallback-transcription-unavailable-or-budget'); continue }
          if (replacement && hash(replacement) !== hash(edge)) { await this.saveEdge(item, c, replacement); continue }
          reasons.set(row.key, 'fallback-transcription-unavailable-or-no-progress'); continue
        }
      }
      await this.persist(item, c, rows.map(r => r.key === row.key ? { ...r, status: 'model-needed' } : r), 'running', round)
      let answer; try { answer = await this.adapter.decide(payload) } catch { reasons.set(row.key, 'model-unavailable-or-invalid-response'); continue }
      if (!answer) { reasons.set(row.key, this.adapter.cacheOnly ? 'model-cache-miss-cache-only' : 'model-cache-or-connection-unavailable'); continue }
      try { const result = await this.actions(item, user, c, row, payload, answer, none); if (result.stale) { attempted.delete(attemptKey); continue } reasons.set(row.key, result.reason) } catch (error) { if (error.status === 409) continue; reasons.set(row.key, 'action-rejected:' + error.message.slice(0, 120)) }
    }
    c = await this.context(item); evaluated = this.manager.albumRules.evaluate(c.state.rules, c); await this.commitHits(item, c, evaluated)
    const rows = this.rows(c, evaluated, none).map(r => r.status === 'unresolved' && reasons.has(r.key) ? { ...r, reason: reasons.get(r.key) } : r)
    return this.persist(item, c, rows, 'partial', roundLimit, 'local-iteration-limit-resumable')
  }
}

module.exports = { BookRecognitionWorkflow, VERSION, stamp }
