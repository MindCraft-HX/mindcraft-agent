// Deprecated compatibility surface. New code should use localDraft.cjs.
const localDraft = require('./localDraft.cjs')

module.exports = {
  ...localDraft,
  /** @deprecated Use isDefaultDraftTitle. */
  isDefaultCodexDraftTitle: localDraft.isDefaultDraftTitle,
  /** @deprecated Use isMeaningfulLocalDraft. */
  isMeaningfulCodexLocalDraft: localDraft.isMeaningfulLocalDraft,
  /** @deprecated Use isEmptyLocalDraft. */
  isEmptyCodexLocalDraft: localDraft.isEmptyLocalDraft,
}
