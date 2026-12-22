<template>
  <UserMessageBubble
    v-if="msg.role === 'user' && hasUserContent(msg)"
    :msg="msg"
    @openImage="(src) => emit('openImage', src)"
  />
  <AssistantMessageBubble
    v-else-if="msg.role === 'assistant'"
    :msg="msg"
  />
  <ToolMessageCard
    v-else-if="msg.role === 'tool'"
    :msg="msg"
    :toolIcon="toolIcon"
    :toolLabel="toolLabel"
    :isWriteTool="isWriteTool"
    :isEditTool="isEditTool"
    :isBashTool="isBashTool"
    :isReadTool="isReadTool"
    @respondPermission="(toolMsg, allowed) => emit('respondPermission', toolMsg, allowed)"
  />
  <SystemMessageCard
    v-else-if="msg.role === 'system'"
    :msg="msg"
  />
</template>

<script setup>
import UserMessageBubble from '../../../agentCommon/components/messages/UserMessageBubble.vue'
import AssistantMessageBubble from './AssistantMessageBubble.vue'
import ToolMessageCard from './ToolMessageCard.vue'
import SystemMessageCard from './SystemMessageCard.vue'

defineProps({
  msg: { type: Object, required: true },
  toolIcon: { type: Function, required: true },
  toolLabel: { type: Function, required: true },
  isWriteTool: { type: Function, required: true },
  isEditTool: { type: Function, required: true },
  isBashTool: { type: Function, required: true },
  isReadTool: { type: Function, required: true },
  // 公共 MessageList 透传助手头像类；Claude 私有气泡自带品牌图标，这里声明以吸收该 prop。
  avatarClass: { type: String, default: '' },
})

const emit = defineEmits(['openImage', 'respondPermission'])

// 检查用户消息是否有实际内容
function hasUserContent(msg) {
  if (!msg) return false
  // 有 text 字段且有值
  if (msg.text && msg.text.trim()) return true
  if (Array.isArray(msg.images) && msg.images.length > 0) return true
  if (Array.isArray(msg.files) && msg.files.length > 0) return true
  // 有 content 数组且包含有效的 text/image/file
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

