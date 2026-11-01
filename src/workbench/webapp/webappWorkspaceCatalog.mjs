/**
 * webappWorkspaceCatalog —— 用户创建的受管应用 manifest 目录（W6）。
 *
 * 持久化走 settings KV（app-settings.json misc 段，api.getSetting/
 * setSetting），与 openPreviewTabs 同一契约模式（仓库纪律：禁散落
 * localStorage）。本文件是纯逻辑层：serialize/migrate/upsert/remove 与
 * 用户输入 → manifest 的构造；IPC 读写由调用方（useWebappWorkspace-
 * Controller / 创建对话框）完成。
 *
 * 数据形状：{ version: 1, manifests: WorkspaceManifest[] }
 * - 读取时逐条过 normalizeWorkspaceManifest，破损条目丢弃（存储被外因
 *   改坏不炸舞台）；
 * - 目录只存 manifest（导航白名单/起始地址等契约），不存任务/报告——
 *   运行态舞台数据不落盘。
 */

import { normalizeWorkspaceManifest } from './protocol/workspaceManifest.mjs'
import {
  suggestWorkspaceIdFromName,
  uniquifyWorkspaceId,
} from './protocol/workspaceIdentity.mjs'

/** settings KV 键（app-settings.json misc 段）。 */
export const WEBAPP_CATALOG_STORE_KEY = 'webappWorkspaces'

const MAX_CATALOG_MANIFESTS = 32

/** 目录 → 持久化 payload（manifest 已是归一化产物，浅拷贝封存）。 */
export function serializeWebappCatalog({ manifests } = {}) {
  const list = Array.isArray(manifests) ? manifests : []
  return {
    version: 1,
    manifests: list
      .slice(0, MAX_CATALOG_MANIFESTS)
      .map(manifest => ({ ...manifest })),
  }
}

/** 持久化 payload → 目录；破损 manifest 丢弃，形状坏返回 { manifests: [] }。 */
export function migrateWebappCatalogPayload(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.manifests)) {
    return { manifests: [] }
  }
  const manifests = []
  const seen = new Set()
  for (const item of raw.manifests) {
    const normalized = normalizeWorkspaceManifest(item)
    if (!normalized || seen.has(normalized.workspaceId)) continue
    seen.add(normalized.workspaceId)
    manifests.push(normalized)
    if (manifests.length >= MAX_CATALOG_MANIFESTS) break
  }
  return { manifests }
}

/** 新增/替换 manifest（按 workspaceId 幂等）。 */
export function upsertWebappManifest(manifests, manifest) {
  const list = Array.isArray(manifests) ? [...manifests] : []
  const index = list.findIndex(item => item.workspaceId === manifest.workspaceId)
  if (index >= 0) list[index] = manifest
  else list.push(manifest)
  return list.slice(0, MAX_CATALOG_MANIFESTS)
}

/** 移除 manifest（幂等；返回新数组）。 */
export function removeWebappManifest(manifests, workspaceId) {
  const list = Array.isArray(manifests) ? manifests : []
  return list.filter(item => item.workspaceId !== workspaceId)
}

/**
 * 由应用名称建议 workspaceId：slug 化后对照"已占用集合"（目录 + 虚拟
 * 数据集都必须避开——虚拟工作区由内置 dataset 提供，撞名会解析到假页）
 * 去重；名称不可 slug 化回退 base。
 */
export function suggestWebappWorkspaceId(displayName, existingIds = [], base = 'app') {
  const slug = suggestWorkspaceIdFromName(displayName) || base
  return uniquifyWorkspaceId(slug, [...existingIds])
}

/**
 * 创建对话框输入 → manifest（W6 最小契约，W7 扩展附加允许源）：
 * - displayName 必填有界；startUrl 必须是 http(s)；
 * - allowedOrigins = [startUrl origin]；
 * - extraOrigins（可选，字符串数组，每项为 origin 或完整 URL）→ 解析为
 *   http(s) origin、去重、排除 startUrl origin 后放入 ssoOrigins——登录/
 *   SSO 跨 origin 跳转链（302 redirect）必须落在导航白名单内，否则被
 *   will-redirect 拦截表现为"登录后空白"；
 * - deepLinks/anchors/connectors 留空（接入 Phase 4 连接器时补）。
 * 非法输入返回 null（不部分构造）；extraOrigins 中的非法项静默丢弃
 * （与 normalizeWorkspaceManifest 的降级口径一致）。
 */
export function buildWebappManifestFromUserInput(input) {
  const { displayName, startUrl, workspaceId, existingIds = [], extraOrigins = [] } =
    input && typeof input === 'object' ? input : {}
  const name = typeof displayName === 'string' ? displayName.trim() : ''
  if (!name) return null
  let url
  try {
    url = new URL(String(startUrl || '').trim())
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  if (url.username || url.password) return null
  const ssoOrigins = []
  for (const value of Array.isArray(extraOrigins) ? extraOrigins : []) {
    let origin = ''
    try {
      const parsed = new URL(String(value || '').trim())
      if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && !parsed.username && !parsed.password) {
        origin = parsed.origin
      }
    } catch {
      continue
    }
    if (!origin || origin === url.origin || ssoOrigins.includes(origin)) continue
    ssoOrigins.push(origin)
  }
  const id = workspaceId || suggestWebappWorkspaceId(name, existingIds)
  const manifest = normalizeWorkspaceManifest({
    schemaVersion: 1,
    workspaceId: id,
    displayName: name,
    startUrl: url.toString(),
    allowedOrigins: [url.origin],
    ssoOrigins,
    deepLinks: [],
    anchors: [],
    connectors: [],
    capabilities: [],
  })
  return manifest
}

/**
 * 把附加允许源合并进既有 manifest（W7：已创建应用补 SSO 白名单的通路）。
 * 同一 workspaceId → persist 分区与登录态不变；ssoOrigins 取并集去重。
 * 注意：重建 allowedOrigins=[startUrl origin]，适用于用户创建的单源
 * 条目；未来声明导入的多源条目需走专门编辑通路。
 */
export function mergeWebappExtraOrigins(manifest, extraOrigins) {
  if (!manifest) return null
  return buildWebappManifestFromUserInput({
    displayName: manifest.displayName,
    startUrl: manifest.startUrl,
    workspaceId: manifest.workspaceId,
    extraOrigins: [
      ...(Array.isArray(manifest.ssoOrigins) ? manifest.ssoOrigins : []),
      ...(Array.isArray(extraOrigins) ? extraOrigins : []),
    ],
  })
}

/**
 * 按起始地址查找目录条目（W7 防重复创建）：同一 startUrl 重复"创建"
 * 会经 uniquifyWorkspaceId 生成新 workspaceId → 新持久分区 → 登录态
 * "丢失"。创建前先查重，命中应直接打开既有工作区（同一 workspaceId，
 * persist:webapp-<id> 分区与登录态才留得住）。
 */
export function findWebappManifestByStartUrl(manifests, startUrl) {
  let normalized = ''
  try {
    const url = new URL(String(startUrl || '').trim())
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    normalized = url.toString()
  } catch {
    return null
  }
  const list = Array.isArray(manifests) ? manifests : []
  return list.find(item => item?.startUrl === normalized) || null
}

/**
 * 工作区条目解析（虚拟数据集 ∪ 用户目录）：虚拟优先（内置演示数据
 * 不可被用户目录遮蔽）；用户目录命中时给空舞台（任务/报告运行态）。
 */
export function resolveWebappWorkspaceEntry({ dataset, catalogManifests, workspaceId }) {
  const fictionalList = dataset?.workspaces || []
  const fictional = fictionalList.find(entry => entry.manifest.workspaceId === workspaceId)
  if (fictional) return { ...fictional, fictional: true }
  const manifest = (catalogManifests || []).find(item => item.workspaceId === workspaceId)
  if (!manifest) return null
  return {
    manifest,
    fictional: false,
    stage: { tasks: [], reports: {} },
  }
}
