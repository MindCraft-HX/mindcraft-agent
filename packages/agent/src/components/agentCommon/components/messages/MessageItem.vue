<template>
  <template v-if="msg.role === 'user'">
    <UserMessageBubble
      v-if="hasUserContent(msg)"
      :msg="msg"
      @openImage="(src) => emit('openImage', src)"
    />
  </template>

  <template v-else-if="msg.role === 'assistant'">
    <AssistantMessageBubble :msg="msg" :avatar-class="avatarClass" />
  </template>

  <template v-else-if="msg.role === 'tool'">
    <ApiErrorCard v-if="toolApiError" :error="toolApiError" />
    <component v-else :is="toolMessageComponent"
      :msg="msg"
      :toolIcon="toolIcon"
      :toolLabel="toolLabel"
      :isWriteTool="isWriteTool"
      :isEditTool="isEditTool"
      :isBashTool="isBashTool"
      :isReadTool="isReadTool"
      :stage-mode="stageMode"
      @respondPermission="(message, allow) => emit('respondPermission', message, allow)"
    />
  </template>

  <template v-else-if="msg.role === 'system'">
    <SystemMessageCard :msg="msg" />
  </template>

  <template v-else-if="standaloneApiError">
    <ApiErrorCard :error="standaloneApiError" />
  </template>
</template>

<script setup>
import { computed } from 'vue'
import UserMessageBubble from './UserMessageBubble.vue'
import AssistantMessageBubble from './AssistantMessageBubble.vue'
import ToolMessageCard from './ToolMessageCard.vue'
import SystemMessageCard from './SystemMessageCard.vue'
import ApiErrorCard from './ApiErrorCard.vue'
import { parseApiError } from '../../utils/apiErrorParser.mjs'

const props = defineProps({
  msg: { type: Object, required: true },
  toolIcon: { type: Function, required: true },
  toolLabel: { type: Function, required: true },
  isWriteTool: { type: Function, required: true },
  isEditTool: { type: Function, required: true },
  isBashTool: { type: Function, required: true },
  isReadTool: { type: Function, required: true },
  toolMessageComponent: { type: [Object, Function], default: ToolMessageCard },
  stageMode: { type: Boolean, default: false },
  avatarClass: { type: String, default: '' },
})

const emit = defineEmits(['openImage', 'respondPermission'])

const toolApiError = computed(() => {
  if (props.msg?.role !== 'tool') return null
  const toolType = String(props.msg.toolName || props.msg.rawType || '').trim().toLowerCase()
  if (toolType !== 'error') return null
  return parseApiError(props.msg, { explicitError: true })
})

const standaloneApiError = computed(() => {
  if (!props.msg) return null
  if (['user', 'assistant', 'tool', 'system'].includes(props.msg.role)) return null
  return parseApiError(props.msg)
})

function hasUserContent(msg) {
  if (!msg) return false
  if (msg.text && msg.text.trim()) return true
  if (Array.isArray(msg.images) && msg.images.length > 0) return true
  if (Array.isArray(msg.files) && msg.files.length > 0) return true
  if (msg.content && Array.isArray(msg.content)) {
    return msg.content.some(item =>
      item && (
        ((item.type === 'text' || item.type === 'input_text' || item.type === 'output_text') && item.text && item.text.trim()) ||
        (item.type === 'image' && item.source) ||
        (item.type === 'input_image' && item.image_url) ||
        (item.type === 'file' && item.source) ||
        (item.type === 'input_file' && (item.file_url || item.filename || item.source))
      )
    )
  }
  return false
}
</script>
