// Deprecated compatibility surface. New renderer code should use localDraft.mjs.
export {
  hasInstructionContent,
  hasVisibleUserMessage,
  isDefaultDraftTitle,
  isMeaningfulLocalDraft,
  isEmptyLocalDraft,
  /** @deprecated Use isDefaultDraftTitle. */
  isDefaultDraftTitle as isDefaultCodexDraftTitle,
  /** @deprecated Use isMeaningfulLocalDraft. */
  isMeaningfulLocalDraft as isMeaningfulCodexLocalDraft,
  /** @deprecated Use isEmptyLocalDraft. */
  isEmptyLocalDraft as isEmptyCodexLocalDraft,
} from './localDraft.mjs'
