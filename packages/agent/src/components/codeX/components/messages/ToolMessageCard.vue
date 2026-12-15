<template>
  <SharedToolMessageCard v-bind="$attrs" :tool-agent-component="ToolAgent" />
</template>

<script setup>
import SharedToolMessageCard from '../../../agentCommon/components/messages/ToolMessageCard.vue'
import ToolAgent from '../../../claudeCode/components/messages/tools/ToolAgent.vue'

defineOptions({ inheritAttrs: false })
</script>
