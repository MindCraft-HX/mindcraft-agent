import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { computed, ref } from 'vue'

import { useSessionIndex } from '../packages/agent/src/components/codeHub/useSessionIndex.mjs'
import { getCwdBasename } from '../packages/agent/src/components/agentCommon/utils/projectTabSummary.mjs'

const SHELL = 'packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue'
const source = fs.readFileSync(SHELL, 'utf8').replace(/\r\n/g, '\n')

function extract(name) {
  const start = source.indexOf(`function ${name}(`)
  const end = source.indexOf('\n}', start)
  assert.ok(start >= 0 && end > start, `${name} must remain inspectable`)
  return source.slice(start, end + 2)
}

function createProjectEnvironment() {
  const projects = ref([])
  const activeProjectId = ref(null)
  const activeChatId = ref(null)
  const inputText = ref('old draft')
  const pendingImages = ref([{ id: 'old-image' }])
  const activeProject = computed(() => projects.value.find(project => project.id === activeProjectId.value) || null)
  let counter = 0
  let saves = 0
  const deps = {
    projects,
    activeProject,
    activeProjectId,
    activeChatId,
    inputText,
    pendingImages,
    nextProjectId: () => `proj-${++counter}`,
    t: key => key,
    saveHistory: () => { saves++ },
    nextTick: callback => callback(),
    focusChatInput: () => {},
    getCwdBasename,
    setLastProjectCwd: () => {},
  }
  const factory = new Function(
    ...Object.keys(deps),
    `${extract('reusableEmptyActiveProject')}\n${extract('newProject')}\n${extract('createOrchestratedProject')}\nreturn { newProject, createOrchestratedProject };`,
  )
  return { projects, activeProjectId, activeChatId, inputText, pendingImages, saves: () => saves, ...factory(...Object.values(deps)) }
}

function summary(project) {
  return {
    id: project.id,
    name: getCwdBasename(project.cwd) || '未选择文件夹',
    cwd: project.cwd,
    cwdLocked: project.cwdLocked,
    runningCount: 0,
  }
}

function createIndex() {
  return useSessionIndex({
    agentKeys: ref(['antigravity', 'codeBuddy']),
    getAgentMeta: () => ({ iconClass: 'icon', iconStyle: {} }),
    tabOrder: ref([]),
  })
}

test('pending project creation reuses the initialization placeholder and keeps its tab ID', () => {
  const env = createProjectEnvironment()
  const index = createIndex()

  env.newProject() // panel initialization with no restored history
  env.newProject() // CodeHub pendingCreateAgent after the panel becomes ready

  assert.equal(env.projects.value.length, 1)
  assert.equal(env.activeProjectId.value, 'proj-1')
  assert.equal(env.inputText.value, '')
  assert.deepEqual(env.pendingImages.value, [])

  index.patchRuntimeProjects('antigravity', env.projects.value.map(summary))
  index.patchRuntimeProjects('codeBuddy', [{ id: 'wb-placeholder', name: '未选择文件夹', cwd: '', cwdLocked: false }])
  assert.deepEqual(index.tabs.value.map(tab => tab.id).sort(), ['antigravity:proj-1', 'codeBuddy:wb-placeholder'])

  // Selecting a folder upgrades that same project instead of leaving a second placeholder behind.
  env.projects.value[0].cwd = 'D:/work/real-project'
  env.projects.value[0].cwdLocked = true
  index.patchRuntimeProjects('antigravity', env.projects.value.map(summary))
  const antigravityTabs = index.tabs.value.filter(tab => tab.agentType === 'antigravity')
  assert.equal(antigravityTabs.length, 1)
  assert.equal(antigravityTabs[0].id, 'antigravity:proj-1')
  assert.equal(antigravityTabs[0].name, 'real-project')
  assert.equal(antigravityTabs[0].cwdLocked, true)
  assert.ok(index.tabs.value.some(tab => tab.id === 'codeBuddy:wb-placeholder'), 'other providers are untouched')

  // A later intentional new-project action still works once the current project is real.
  env.newProject()
  assert.equal(env.projects.value.length, 2)
  assert.equal(env.activeProjectId.value, 'proj-2')
})

test('non-empty placeholders and orchestrated materialization preserve user work and tab identity', () => {
  const env = createProjectEnvironment()
  env.newProject()
  env.projects.value[0].chats.push({ id: 'draft-chat' })
  env.newProject()
  assert.equal(env.projects.value.length, 2, 'a placeholder containing a chat is not reused or discarded')

  const orchestrated = createProjectEnvironment()
  orchestrated.newProject()
  const placeholderId = orchestrated.activeProjectId.value
  const project = orchestrated.createOrchestratedProject('D:/work/acp-project')
  assert.equal(project.id, placeholderId)
  assert.equal(orchestrated.projects.value.length, 1)
  assert.equal(project.cwd, 'D:/work/acp-project')
  assert.equal(project.cwdLocked, true)
  assert.equal(project.name, 'acp-project')
})
