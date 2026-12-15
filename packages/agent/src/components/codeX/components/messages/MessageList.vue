<template>
  <SharedMessageList v-bind="$attrs" :message-item-component="MessageItem" />
</template>

<script setup>
import SharedMessageList from '../../../agentCommon/components/messages/MessageList.vue'
import MessageItem from './MessageItem.vue'

defineOptions({ inheritAttrs: false })
</script>
