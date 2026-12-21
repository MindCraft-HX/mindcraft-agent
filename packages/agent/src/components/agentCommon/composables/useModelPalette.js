import { computed, ref } from 'vue'

/**
 * Model palette state machine (open/close/selection Promise). Pure UI state: no IPC,
 * no i18n, no window access. The shell performs the actual model/effort write-back.
 */

export function createEmptyPalettePayload() {
  return {
    titleKey: 'agent.modelPaletteTitle',
    models: [],
    currentModel: '',
    efforts: [],
    currentEffort: '',
    effortDisabled: false,
    effortNoteKey: '',
    versionHintKey: '',
    showThinking: false,
    thinking: false,
    thinkingLabelKey: 'slashCmd.thinking',
    emptyKey: 'agent.composerNotConfigured',
    disabledReasonKey: '',
    navHintKey: 'agent.modelNav',
  }
}

function normalizeModel(model) {
  if (!model || typeof model !== 'object') return null
  const id = model.id == null ? '' : String(model.id)
  const normalized = { ...model, id }
  if (model.name != null) normalized.name = String(model.name)
  if (model.desc != null) normalized.desc = String(model.desc)
  if (model.labelKey != null) normalized.labelKey = String(model.labelKey)
  if (Array.isArray(model.efforts)) {
    normalized.efforts = model.efforts.map(normalizeEffort).filter(Boolean)
  }
  return normalized
}

function normalizeEffort(effort) {
  if (!effort || typeof effort !== 'object') return null
  const id = effort.id == null ? '' : String(effort.id)
  if (!id) return null
  const normalized = { ...effort, id }
  if (effort.name != null) normalized.name = String(effort.name)
  if (effort.labelKey != null) normalized.labelKey = String(effort.labelKey)
  return normalized
}

export function normalizePalettePayload(initial = {}) {
  const base = createEmptyPalettePayload()
  const source = initial && typeof initial === 'object' ? initial : {}
  const models = Array.isArray(source.models)
    ? source.models.map(normalizeModel).filter(Boolean)
    : []
  const efforts = Array.isArray(source.efforts)
    ? source.efforts.map(normalizeEffort).filter(Boolean)
    : []
  const has = key => Object.prototype.hasOwnProperty.call(source, key)
  return {
    ...base,
    ...(has('titleKey') && typeof source.titleKey === 'string' ? { titleKey: source.titleKey } : {}),
    models,
    currentModel: source.currentModel == null ? '' : String(source.currentModel),
    efforts,
    currentEffort: source.currentEffort == null ? '' : String(source.currentEffort),
    effortDisabled: Boolean(source.effortDisabled),
    effortNoteKey: typeof source.effortNoteKey === 'string' ? source.effortNoteKey : '',
    versionHintKey: typeof source.versionHintKey === 'string' ? source.versionHintKey : '',
    showThinking: Boolean(source.showThinking),
    thinking: Boolean(source.thinking),
    thinkingLabelKey: typeof source.thinkingLabelKey === 'string' ? source.thinkingLabelKey : base.thinkingLabelKey,
    emptyKey: typeof source.emptyKey === 'string' ? source.emptyKey : base.emptyKey,
    disabledReasonKey: typeof source.disabledReasonKey === 'string' ? source.disabledReasonKey : '',
    navHintKey: typeof source.navHintKey === 'string' ? source.navHintKey : base.navHintKey,
  }
}

export function normalizePaletteSelection(selection) {
  if (selection == null) return null
  const source = typeof selection === 'object' ? selection : {}
  return {
    model: source.model == null ? '' : String(source.model),
    effort: source.effort == null ? '' : String(source.effort),
  }
}

export function createModelPaletteController() {
  const visible = ref(false)
  const payload = ref(createEmptyPalettePayload())
  let resolver = null

  function open(initial = {}) {
    if (resolver) {
      const previous = resolver
      resolver = null
      previous(null)
    }
    const resolved = typeof initial === 'function' ? initial() : initial
    payload.value = normalizePalettePayload(resolved)
    visible.value = true
    return new Promise(resolve => { resolver = resolve })
  }

  function resolve(selection) {
    const pending = resolver
    resolver = null
    visible.value = false
    const normalized = normalizePaletteSelection(selection)
    if (pending) pending(normalized)
    return normalized
  }

  function confirm(selection) {
    return resolve(selection)
  }

  function cancel() {
    return resolve(null)
  }

  return {
    visible,
    options: computed(() => payload.value.models),
    payload,
    open,
    resolve,
    confirm,
    cancel,
  }
}

export function useModelPalette(options = {}) {
  const controller = createModelPaletteController()
  const getter = options && typeof options.getPayload === 'function' ? options.getPayload : null
  function open(initial = {}) {
    const base = getter ? (getter() || {}) : {}
    return controller.open({ ...(base || {}), ...(initial || {}) })
  }
  return { ...controller, open }
}
