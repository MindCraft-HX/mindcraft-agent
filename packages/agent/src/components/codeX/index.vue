<template>
  <CliAgentPanelShell
    ref="panelRef"
    :profile="shellProfile"
    :settings-component="APISetting"
  >
    <template #dialogs>
      <!-- 供本地命令 /plugins /skills 打开的实例（壳自身的管理弹窗由加号菜单使用） -->
      <ManagePlugins :ref="setPluginsRef" api-prefix="codexPlugins" @plugin-toggled="onCommandsChanged" />
      <ManageSkills :ref="setSkillsRef" api-prefix="codexSkills" :cwd="activeCwd" @skills-changed="onCommandsChanged" />
    </template>
  </CliAgentPanelShell>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import CliAgentPanelShell from '../agentCommon/components/CliAgentPanelShell.vue'
import ManagePlugins from '../agentCommon/components/managers/ManagePlugins.vue'
import ManageSkills from '../agentCommon/components/managers/ManageSkills.vue'
import APISetting from './components/APISetting.vue'
import { codexPanelProfile } from './panelProfile.mjs'
import {
  buildCodexShellProfile,
  installCodexShellBridges,
  uninstallCodexShellBridges,
} from './shellAdapters.mjs'
import { bindCodexRuntime, codexRuntime, getActiveProject, getActiveTab } from './utils/codexPanelRuntime.mjs'
import { useCodexConfigStore } from '../../stores/codexConfig.js'

defineOptions({ name: 'codex' })

const { t } = useI18n()
const panelRef = ref(null)
const shellProfile = buildCodexShellProfile(codexPanelProfile)

let offPluginsOpen = null

async function loadSafeMode() {
  try {
    const mod = await import('electron-conf/renderer')
    const conf = new mod.Conf()
    const value = await conf.get('codexSafeModeEnabled')
    codexRuntime.safeModeEnabled = typeof value === 'boolean' ? value : false
  } catch (_) {
    codexRuntime.safeModeEnabled = false
  }
}

bindCodexRuntime({
  getShellExposed: () => panelRef.value,
  loadSafeMode,
  t,
})

// 与 Codex 配置 store 同步默认会话选项（设置页修改后立即反映到新会话 / 会话选项弹层）
try {
  const codexConfigStore = useCodexConfigStore()
  bindCodexRuntime({
    configDefaults: {
      defaultSandboxMode: codexConfigStore.sandboxMode || 'danger-full-access',
      defaultNetworkAccess: codexConfigStore.defaultNetworkAccess !== false,
      defaultWebSearch: codexConfigStore.defaultWebSearch || 'disabled',
    },
  })
} catch (_) {}

installCodexShellBridges()

const activeCwd = computed(() => {
  const project = getActiveProject()
  if (!project) return ''
  const tab = getActiveTab()
  return tab?.cwd || project.cwd || ''
})

function setPluginsRef(el) {
  codexRuntime.managerRefs.plugins = el
}

function setSkillsRef(el) {
  codexRuntime.managerRefs.skills = el
}

async function onCommandsChanged() {
  try {
    await codexPanelProfile.refreshSlashCommands({
      project: getActiveProject(),
      tab: getActiveTab(),
      t,
    })
  } catch (_) {}
}

onMounted(() => {
  offPluginsOpen = () => codexRuntime.managerRefs.plugins?.open?.()
  window.addEventListener('codex-open-plugins', offPluginsOpen)
})

onUnmounted(() => {
  if (offPluginsOpen) window.removeEventListener('codex-open-plugins', offPluginsOpen)
  offPluginsOpen = null
  uninstallCodexShellBridges()
})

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
