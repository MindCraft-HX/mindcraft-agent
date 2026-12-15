<template>
  <SharedMessageItem v-bind="$attrs" :tool-message-component="ToolMessageCard" />
</template>

<script setup>
import SharedMessageItem from '../../../agentCommon/components/messages/MessageItem.vue'
import ToolMessageCard from './ToolMessageCard.vue'

defineOptions({ inheritAttrs: false })
</script>
