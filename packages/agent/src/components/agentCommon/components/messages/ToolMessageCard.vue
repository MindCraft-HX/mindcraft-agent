<template>
  <div class="msg-tool" :class="[`tool-${effectiveStatus}`, toolMeta.className, `tool-kind-${toolMeta.detailKind}`, { 'msg-tool--stage': stageMode, 'msg-tool--awaiting-decision': needsInlineDecision }]">
    <div v-if="!stageMode" class="tool-header" @click="toggleCardExpanded">
      <ToolIcon :icon="toolMeta.icon" :size="15" />
      <div class="tool-header-main">
        <ToolOrchestrator
          v-if="orchestratorCard"
          part="header"
          :msg="msg"
          :card="orchestratorCard"
          :expanded="isCardExpanded"
        />
        <ToolAgent
          v-else-if="subagentCard"
          part="header"
          :msg="msg"
          :card="subagentCard"
          :expanded="isCardExpanded"
        />
        <template v-else>
          <span class="tool-name">{{ getDisplayLabel(k => $t(k)) }}</span>
          <span
            class="tool-mcp-info"
            v-if="toolType === 'mcp_tool_call' && (msg.mcpToolName || msg.serverName)"
            :title="msg.serverName && msg.mcpToolName ? `${msg.serverName}/${msg.mcpToolName}` : (msg.mcpToolName || msg.serverName)"
          >
            {{ msg.serverName && msg.mcpToolName ? `${msg.serverName}/` : '' }}{{ msg.mcpToolName || msg.serverName }}
          </span>
          <span
            v-if="msg.filePath"
            class="tool-path"
            :class="{ 'doc-file-link': Boolean(msg.filePath) }"
            @click.stop="openInDocumentViewer()"
          >{{ msg.filePath }}</span>
          <code class="tool-cmd" v-else-if="msg.bashCmd">{{ msg.bashCmd }}</code>
          <span class="tool-thinking-preview" v-else-if="isThinking && !msg.expanded && thinkingPreview" :title="thinkingPreview">{{ thinkingPreview }}</span>
          <span class="tool-task-preview" v-else-if="isTaskTrailTool && !msg.expanded && getTaskInlineSummary((k, p) => $t(k, p))" :title="getTaskInlineSummary((k, p) => $t(k, p))">{{ getTaskInlineSummary((k, p) => $t(k, p)) }}</span>
        </template>
      </div>
      <span v-if="needsInlineDecision" class="tool-decision-badge">{{ inlineDecisionLabel }}</span>
      <ToolStatusBadge :status="effectiveStatus" />
      <span class="tool-chevron">{{ isCardExpanded ? '▲' : '▼' }}</span>
    </div>

    <div v-if="isCardExpanded" class="tool-detail">
      <details v-if="!orchestratorCard && !subagentCard && msg.status === 'error' && msg.toolError" class="tool-error-details">
        <summary class="tool-error-summary">{{ $t('agent.errorInfo') }}</summary>
        <pre class="tool-error-output">{{ msg.toolError }}</pre>
      </details>

      <component :is="detailComponent" v-if="detailComponent" :msg="msg" v-bind="detailProps" @expand="showDiffModal = true" />

      <div v-if="msg.status === 'pending' && toolMeta.detailKind !== 'question'" class="tool-permission">
        <div class="perm-desc">{{ msg.permDesc }}</div>
        <div class="perm-actions">
          <button class="perm-btn allow-once" @click.stop="emit('respondPermission', msg, true)">{{ $t('agent.allow') }}</button>
          <button class="perm-btn deny" @click.stop="emit('respondPermission', msg, false)">{{ $t('agent.deny') }}</button>
        </div>
      </div>
    </div>
  </div>

  <DiffModal
    v-if="showDiffModal"
    :visible="showDiffModal"
    :title="modalTitle"
    :diffLines="modalDiffLines"
    :filePath="modalFilePath"
    :rawContent="modalRawContent"
    @close="showDiffModal = false"
  />
</template>

<script setup>
import { ref, computed, getCurrentInstance } from 'vue'
import DiffModal from '../DiffModal.vue'
import ToolIcon from '../ToolIcon.vue'
import ToolStatusBadge from '../ToolStatusBadge.vue'
import { resolveToolMeta } from '../../tools/toolMeta.js'
import ToolWrite from './tools/ToolWrite.vue'
import ToolBash from './tools/ToolBash.vue'
import ToolRead from './tools/ToolRead.vue'
import ToolThinking from './tools/ToolThinking.vue'
import ToolTodo from './tools/ToolTodo.vue'
import ToolUpdatePlan from './tools/ToolUpdatePlan.vue'
import ToolWebSearch from './tools/ToolWebSearch.vue'
import ToolAskQuestion from './tools/ToolAskQuestion.vue'
import ToolOrchestrator from './tools/ToolOrchestrator.vue'
import ToolAgent from './tools/ToolAgent.vue'
import ToolGeneric from './tools/ToolGeneric.vue'
import {
  normalizeOrchestratorCard,
  shouldExpandOrchestratorCardByDefault,
} from './tools/orchestratorCard.mjs'
import { normalizeSubagentCard } from './tools/subagentCard.mjs'
import { formatTaskToolInlineSummary } from './tools/todoList.mjs'
import { isInlineCollapsibleTaskTool } from '../../utils/taskPanelState.mjs'
import { buildFileChangeDiffLines, formatFileChangeLabel } from '../../utils/fileChangeDiff.mjs'

const props = defineProps({
  msg: { type: Object, required: true },
  // Backward-compatible props
  toolIcon: { type: Function, required: false, default: () => '' },
  toolLabel: { type: Function, required: false, default: () => '' },
  isWriteTool: { type: Function, required: false, default: () => false },
  isEditTool: { type: Function, required: false, default: () => false },
  isBashTool: { type: Function, required: false, default: () => false },
  isReadTool: { type: Function, required: false, default: () => false },
  toolAgentComponent: { type: [Object, Function], default: null },
  stageMode: { type: Boolean, default: false },
})

const emit = defineEmits(['respondPermission'])
const showDiffModal = ref(false)

const toolType = computed(() => String(props.msg.rawType || props.msg.toolName || '').toLowerCase())
const toolName = computed(() => String(props.msg.toolName || '').toLowerCase())
const isThinking = computed(() => toolName.value === 'thinking')
const isTaskTrailTool = computed(() => isInlineCollapsibleTaskTool(props.msg?.toolName))

function getTaskInlineSummary(tFn) {
  if (!isTaskTrailTool.value) return ''
  return formatTaskToolInlineSummary(props.msg, tFn)
}

const toolMeta = computed(() => resolveToolMeta({
  toolName: props.msg.toolName,
  rawType: props.msg.rawType,
  activityLabel: props.msg.activityLabel,
  serverName: props.msg.serverName,
  mcpToolName: props.msg.mcpToolName,
  text: props.msg.text,
}))

const orchestratorCard = computed(() => (
  toolMeta.value.detailKind === 'orchestrator'
    ? normalizeOrchestratorCard(props.msg)
    : null
))

const subagentCard = computed(() => (
  !orchestratorCard.value && toolMeta.value.detailKind === 'agent'
    ? normalizeSubagentCard(props.msg)
    : null
))

const effectiveStatus = computed(() => (
  orchestratorCard.value?.isError || subagentCard.value?.isError ? 'error' : props.msg.status
))

const needsInlineDecision = computed(() => {
  if (props.msg.status !== 'pending') return false
  if (toolMeta.value.detailKind === 'question') return !props.msg.askAnswered && !props.msg.askCancelled
  if (toolMeta.value.detailKind === 'plan') return !props.msg.planReviewAnswered
  return false
})

const globalProperties = getCurrentInstance()?.appContext?.config?.globalProperties || {}
const inlineDecisionLabel = computed(() => {
  const isQuestion = toolMeta.value.detailKind === 'question'
  const key = isQuestion ? 'agent.inlineAnswerRequired' : 'agent.inlineReviewRequired'
  const translate = globalProperties.$t
  const translated = typeof translate === 'function' ? translate(key) : key
  if (translated && translated !== key) return translated
  const localeValue = globalProperties.$i18n?.locale?.value ?? globalProperties.$i18n?.locale
  const isZh = typeof localeValue === 'string'
    ? localeValue.toLowerCase().startsWith('zh')
    : /[一-鿿]/.test(String(typeof translate === 'function' ? translate('agent.thinkingEffort') : ''))
  return isQuestion ? (isZh ? '待回答' : 'Answer required') : (isZh ? '待审查' : 'Review required')
})

const isCardExpanded = computed(() => {
  if (props.stageMode) return true
  if (needsInlineDecision.value && !props.msg._userToggledExpanded) return true
  if (orchestratorCard.value && !props.msg._userToggledExpanded) {
    return shouldExpandOrchestratorCardByDefault(orchestratorCard.value, props.msg)
  }
  return Boolean(props.msg.expanded)
})

function toggleCardExpanded() {
  const next = !isCardExpanded.value
  if (orchestratorCard.value || needsInlineDecision.value) props.msg._userToggledExpanded = true
  props.msg.expanded = next
}

// Display label: explicit localized override (e.g. auth failure) > toolMeta i18n labelKey > raw fallback
function getDisplayLabel(tFn) {
  if (toolMeta.value.overrideLabel) return toolMeta.value.overrideLabel
  if (toolMeta.value.labelKey && typeof tFn === 'function') return tFn(toolMeta.value.labelKey)
  return toolMeta.value.label
}

const thinkingPreview = computed(() => {
  if (!isThinking.value) return ''
  const txt = typeof props.msg?.text === 'string' ? props.msg.text.trim() : ''
  if (!txt) return ''
  const maxLen = 80
  if (txt.length <= maxLen) return txt
  return txt.slice(0, maxLen).replace(/\s+\S*$/, '') + '…'
})

// detailKind-based routing (local mapping)
const detailComponent = computed(() => {
  const kind = toolMeta.value.detailKind
  if (kind === 'write') return ToolWrite
  if (kind === 'terminal') return ToolBash
  if (kind === 'read') return ToolRead
  if (kind === 'think') return ToolThinking
  if (kind === 'todo') return ToolTodo
  if (kind === 'plan') return ToolUpdatePlan
  if (kind === 'agent') return props.toolAgentComponent || ToolAgent
  if (kind === 'webSearch') return ToolWebSearch
  if (kind === 'question') return ToolAskQuestion
  if (kind === 'orchestrator') return ToolOrchestrator
  return ToolGeneric
})

const detailProps = computed(() => {
  if (orchestratorCard.value) {
    return { card: orchestratorCard.value, part: 'detail', expanded: isCardExpanded.value }
  }
  if (subagentCard.value) {
    return { card: subagentCard.value, part: 'detail', expanded: isCardExpanded.value }
  }
  return {}
})

const modalRawContent = computed(() => {
  const name = toolName.value
  if (['shell', 'bash', 'execute', 'run_command', 'powershell'].includes(name)) return props.msg.bashOutput || ''
  if (['read_file', 'read'].includes(name)) return props.msg.readContent || ''
  if (toolType.value === 'file_change') return props.msg._fileChanges?.map(fc => fc.unified_diff || '').join('\n') || ''
  if (toolType.value === 'apply_patch') return props.msg._fileChanges?.map(fc => fc.unified_diff || '').join('\n') || ''
  return props.msg.newContent || ''
})

function openInDocumentViewer() {
  if (!props.msg.filePath) return
  window.electronAPI?.openMdWin?.({
    filePath: props.msg.filePath,
    content: props.msg.readContent || '',
    source: 'agent-file-link',
  })
}

// file_change / apply_patch get diff lines from _fileChanges, other tools from msg.diffLines
const modalDiffLines = computed(() => {
  if ((toolType.value === 'file_change' || toolType.value === 'apply_patch') && props.msg._fileChanges?.length) {
    const lines = props.msg._fileChanges.map(fc => buildFileChangeDiffLines(fc).diffLines).flat()
    if (lines.length || toolType.value === 'file_change') return lines
  }
  if (toolType.value === 'apply_patch') {
    const input = extractApplyPatchInput(props.msg.text)
    if (input) return parseApplyPatchText(input).hunks
  }
  return props.msg.diffLines || []
})

function extractApplyPatchInput(text) {
  if (!text) return ''
  try {
    const parsed = JSON.parse(text)
    return parsed.input || parsed._inputText || ''
  } catch (_) {}
  if (text.includes('*** Begin Patch') || text.includes('*** Update File:')) return text
  return ''
}

function parseApplyPatchText(input) {
  if (!input || typeof input !== 'string') return { hunks: [], filePath: '' }
  const lines = input.split(/\r?\n/)
  const hunks = []
  let filePath = ''
  let curDel = []
  let curAdd = []

  function parsePatchFileHeader(line) {
    const match = line.match(/^\*\*\*\s+(Update|Add|Delete) File:\s*(.+)$/)
    if (!match) return null
    const [, , rawPath] = match
    return rawPath.trim()
  }

  function flushHunk() {
    if (curDel.length || curAdd.length) {
      hunks.push({ type: 'hunk', del: [...curDel], add: [...curAdd] })
      curDel = []
      curAdd = []
    }
  }

  for (const line of lines) {
    const nextFilePath = parsePatchFileHeader(line)
    if (nextFilePath) {
      filePath = nextFilePath
      flushHunk()
    } else if (line.startsWith('***')) {
      // ignore markers
    } else if (line.startsWith('@@')) { flushHunk(); continue }
    else if (line.startsWith('-')) curDel.push(line.slice(1))
    else if (line.startsWith('+')) curAdd.push(line.slice(1))
  }
  flushHunk()
  return { hunks, filePath }
}

const modalTitle = computed(() => {
  if (toolType.value === 'file_change' && props.msg._fileChanges?.length) return props.msg._fileChanges.map(fc => formatFileChangeLabel(fc) || fc.path).filter(Boolean).join('\n')
  if (toolType.value === 'apply_patch' && props.msg._fileChanges?.length) return props.msg._fileChanges.map(fc => formatFileChangeLabel(fc) || fc.path).filter(Boolean).join('\n')
  return props.msg.filePath || props.msg.bashCmd || ''
})

const modalFilePath = computed(() => {
  if (toolType.value === 'file_change' && props.msg._fileChanges?.length) return props.msg._fileChanges[0]?.move_path || props.msg._fileChanges[0]?.path || ''
  if (toolType.value === 'apply_patch' && props.msg._fileChanges?.length) return props.msg._fileChanges[0]?.move_path || props.msg._fileChanges[0]?.path || ''
  return props.msg.filePath || ''
})
</script>

<style scoped>
.msg-tool {
  position: relative;
  display: block;
  box-sizing: border-box;
  margin: 2px 0 2px 31px;
  width: calc(100% - 31px);
  max-width: 960px;
  border-radius: 7px;
  border: 1px solid var(--cc-tool-border);
  background: var(--cc-bg-tertiary); overflow: hidden;
}
.msg-tool::before {
  content: '';
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 3px;
  background: var(--tool-group-color, var(--cc-tool-color-other));
  pointer-events: none;
}
.msg-tool:hover {
  box-shadow: 0 0 0 1px var(--cc-border-hover);
}
.msg-tool--stage,
.msg-tool--stage:hover {
  display: block;
  box-sizing: border-box;
  width: 100%;
  max-width: none;
  margin: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  overflow: visible;
}
.msg-tool--stage::before { display: none; }
.msg-tool--stage .tool-detail,
.msg-tool--stage.tool-kind-terminal .tool-detail {
  border-top: 0;
  background: transparent;
}
.tool-running { border-color: var(--cc-success-border); }
.tool-pending { border-color: var(--cc-attention-border, #164e63); }
.tool-pending::before { background: var(--cc-attention, #38bdf8); }
.msg-tool--awaiting-decision {
  border-color: color-mix(in srgb, var(--cc-primary) 55%, var(--cc-border));
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--cc-primary) 12%, transparent);
}
.msg-tool--awaiting-decision::before { background: var(--cc-primary); }
.tool-decision-badge {
  flex-shrink: 0; padding: 1px 7px; border-radius: 9px;
  background: color-mix(in srgb, var(--cc-primary) 12%, var(--cc-bg-tertiary));
  color: var(--cc-primary); font-size: 10px; font-weight: 600;
}
.tool-denied { border-color: var(--cc-error-border); opacity: 0.7; }
.tool-error { border-color: var(--cc-error-border); }
.tool-header {
  display: flex; align-items: center; gap: 7px;
  padding: 6px 10px; cursor: pointer; user-select: none;
}
.tool-header:hover { background: var(--cc-tool-hover-bg); }
.tool-header-main { flex: 1; min-width: 0; display: flex; align-items: baseline; gap: 7px; overflow: hidden; }
.tool-kind-orchestrator .tool-header-main,
.tool-kind-agent .tool-header-main { align-items: center; }
.tool-name { font-size: 11px; font-weight: 600; color: var(--cc-text); flex-shrink: 0; }
.tool-status-badge { opacity: 0.86; }
.tool-mcp-info {
  font-size: 11px; color: var(--cc-tool-label);
  font-family: 'Cascadia Code', Consolas, monospace;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  opacity: 0.85;
}
.tool-path {
  font-size: 11px; color: var(--cc-tool-label);
  font-family: 'Cascadia Code', Consolas, monospace;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.tool-path.doc-file-link {
  cursor: pointer; color: var(--cc-link, var(--cc-assistant-heading));
  text-decoration: underline; text-underline-offset: 2px;
}
.tool-path.doc-file-link:hover { color: var(--cc-primary); }
.tool-cmd {
  font-size: 11px; color: var(--cc-tool-done);
  font-family: 'Cascadia Code', Consolas, monospace;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.tool-chevron { font-size: 9px; color: var(--cc-tool-chevron); flex-shrink: 0; }
.tool-detail { background: var(--cc-bg-tertiary); }
.tool-kind-terminal .tool-detail {
  border-top: 1px solid var(--cc-border);
  background: var(--cc-bg-code-deep);
}
.tool-error-output {
  margin: 0; padding: 8px 10px; font-size: 11px; color: var(--cc-error-text);
  font-family: 'Cascadia Code', Consolas, monospace;
  white-space: pre-wrap; word-break: break-all;
  background: var(--cc-error-bg); border-bottom: 1px solid var(--cc-error-border);
}
.tool-error-details { border-top: 1px solid var(--cc-border); }
.tool-error-details > summary {
  cursor: pointer; font-size: 11px; color: var(--cc-error-text);
  padding: 6px 10px 4px; user-select: none;
}
.tool-permission {
  padding: 8px 12px 10px; border-top: 1px solid var(--cc-border);
  display: flex; flex-direction: column; gap: 8px;
}
.perm-desc { font-size: 12px; color: var(--cc-panel-text); line-height: 1.5; }
.perm-actions { display: flex; gap: 6px; }
.perm-btn {
  height: 26px; padding: 0 12px; border-radius: 5px;
  font-size: 11px; cursor: pointer; border: 1px solid transparent;
}
.perm-btn.allow-once { background: var(--cc-tool-allow-bg); border-color: var(--cc-tool-allow-border); color: var(--cc-tool-allow-text); }
.perm-btn.allow-once:hover { background: var(--cc-tool-allow-hover-bg); color: var(--cc-tool-allow-hover-text); }
.perm-btn.deny { background: var(--cc-tool-deny-bg); border-color: var(--cc-tool-deny-border); color: var(--cc-tool-deny-text); }
.perm-btn.deny:hover { background: var(--cc-tool-deny-hover-bg); color: var(--cc-tool-deny-hover-text); }
.tool-thinking-preview {
  font-size: 10px; color: var(--cc-text-dim);
  font-family: 'Cascadia Code', Consolas, monospace;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  max-width: 240px; opacity: 0.7;
}
.tool-task-preview {
  font-size: 11px; color: var(--cc-text-muted);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  max-width: 480px;
}

/* Tool group left stripe colors */
.tool-group-write    { --tool-group-color: var(--cc-tool-color-write); }
.tool-group-edit     { --tool-group-color: var(--cc-tool-color-edit); }
.tool-group-read     { --tool-group-color: var(--cc-tool-color-read); }
.tool-group-terminal { --tool-group-color: var(--cc-tool-color-terminal); }
.tool-group-search   { --tool-group-color: var(--cc-tool-color-search); }
.tool-group-plan     { --tool-group-color: var(--cc-tool-color-plan); }
.tool-group-todo     { --tool-group-color: var(--cc-tool-color-todo); }
.tool-group-think    { --tool-group-color: var(--cc-tool-color-think); }
.tool-group-change   { --tool-group-color: var(--cc-tool-color-change); }
.tool-group-plugin   { --tool-group-color: var(--cc-tool-color-plugin); }
.tool-group-agent    { --tool-group-color: var(--cc-tool-color-agent); }
.tool-group-other    { --tool-group-color: var(--cc-tool-color-other); }
</style>
