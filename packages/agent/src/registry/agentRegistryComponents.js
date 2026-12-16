/**
 * Agent 组件注册表 — 集中管理所有 Agent 的 Vue 组件引用
 *
 * Panel 组件使用 defineAsyncComponent 按需加载（体积大，避免拖入 SharedSettings chunk）。
 * Settings 组件使用静态 import（体积小，SharedSettings 打开时需立即可用，async 会导致 openSettings() 竞态）。
 *
 * 仅由 useAgentRegistry.js composable 消费。
 * 与 agentRegistry.js（纯数据）分离，使 router / test 可安全引用数据层；
 * 只能在渲染端生效的东西（图片型品牌图标的样式）也归这里引入。
 */

import { defineAsyncComponent } from 'vue'
import ClaudeAPISetting from '../components/claudeCode/components/APISetting.vue'
import CodexAPISetting from '../components/codeX/components/APISetting.vue'
import CodeBuddyAPISetting from '../components/codeBuddy/components/APISetting.vue'
import AntigravityAPISetting from '../components/antigravity/components/APISetting.vue'
// 图片型品牌图标的样式（agentRegistry.js 里 iconClass 指向的 .agent-icon-* 类）。放在这里而不是
// agentRegistry.js：那个文件是纯数据，Node 下的测试会直接 import。本文件在包的公共入口
//（packages/agent/src/index.js）的静态依赖里，所以图标样式随应用启动全局生效，消费方不用各自引入。
import './agentIcons.css'

export const AGENT_COMPONENTS = {
  claudeCode: {
    panel: defineAsyncComponent(() => import('../components/claudeCode/index.vue')),
    settings: ClaudeAPISetting,
  },
  codex: {
    panel: defineAsyncComponent(() => import('../components/codeX/index.vue')),
    settings: CodexAPISetting,
  },
  codeBuddy: {
    panel: defineAsyncComponent(() => import('../components/codeBuddy/index.vue')),
    settings: CodeBuddyAPISetting,
  },
  antigravity: {
    panel: defineAsyncComponent(() => import('../components/antigravity/index.vue')),
    settings: AntigravityAPISetting,
  },
}
