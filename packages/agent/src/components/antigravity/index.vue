<template>
  <CliAgentPanelShell
    ref="panelRef"
    :profile="profile"
    :settings-component="APISetting"
  />
</template>

<script setup>
import { computed, ref } from 'vue'
import CliAgentPanelShell from '../agentCommon/components/CliAgentPanelShell.vue'
import APISetting from './components/APISetting.vue'
import profile from './panelProfile.mjs'

defineOptions({ name: 'antigravity' })

const panelRef = ref(null)
const projectTabData = computed(() => panelRef.value?.projectTabData || [])
const activeProjectId = computed(() => panelRef.value?.activeProjectId || null)
const ready = computed(() => Boolean(panelRef.value?.ready))

defineExpose({
  projectTabData,
  activeProjectId,
  ready,
  createProject: (...args) => panelRef.value?.createProject(...args),
  switchProject: (...args) => panelRef.value?.switchProject(...args),
  deleteProject: (...args) => panelRef.value?.deleteProject(...args),
  refreshSessions: (...args) => panelRef.value?.refreshSessions(...args),
  cancelScheduledRefresh: (...args) => panelRef.value?.cancelScheduledRefresh(...args),
})
</script>
