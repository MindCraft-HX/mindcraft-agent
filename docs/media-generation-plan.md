# 多模态媒体生成（图片/视频）— 策划方案

> 状态：已确认决策，待开发
> 日期：2026-08-04
> 关联：docs/agent-architecture.md、docs/workbench-split-and-terminal.md（红线与工作协议沿用）

---

## 1. 已确认决策（用户拍板）

| # | 决策点 | 结论 |
|---|--------|------|
| D1 | 触发方式 | **双轨**：专用面板手动生成 + agent 经工具自动调用（带参数 clamp + 首次确认）。agent 不自动决定"要不要生成"，由任务上下文驱动但走审批 |
| D2 | 模型选择 | **配置制**，不做自动判断。与现有 provider 配置同一心智模型：设置页配渠道 + 选默认模型，生成面板从已配置渠道的模型清单中选 |
| D3 | 存储 | 固定 `{userData}/generated/` + index.json 元数据；消息/会话中只引用路径，字节永不进消息结构 |
| D4 | API 管理 | 设置里**新增"媒体生成"页面**；可选 API 类型；**mindcraft-api 是一等渠道**（它已统一兼容所有厂家），直连厂家渠道作为补充选项 |

## 2. mindcraft-api 渠道（关键架构简化）

调研结论（reference: ../mindcraft-api README + app/routers/videos.py + app/providers/handlers/image.py；调用方实践 ../mindcraft-drf/universal_obj/{tti,ttv}/）：

- 图片：`POST /v1/images/generations`（OpenAI 兼容），内部已分发 OpenAI/字节 Seedream/阿里云 wanx+qwen-image/Gemini/MiniMax/Grok/Flux
- 视频：`POST /v1/videos/generations`（submit）+ `GET /v1/videos/generations/{task_id}?model=`（poll）+ `DELETE 同路径`（cancel），统一异步任务模式，TTV/ITV 同端点
- 鉴权：`Authorization: Bearer MC-xxx`（兼容 `x-api-key`），网关统一 key——客户端只需配一个 key，厂家 key 在网关侧管理
- baseURL：预置生产地址 + 可手动输入自建网关（同 claude/codex 的 ApiBaseInput 下拉/输入双模式）
- **媒体模型清单不从网关拉**：`/v1/models` 只列 chat 模型；媒体模型清单由客户端注册表维护（DRF 同款做法：静态配置 + 激活开关）

**架构含义**：客户端的 provider 适配层可以极薄——

```
渠道类型 A：mindcraft-api（推荐默认）
  图片 = OpenAI images 协议
  视频 = submit/poll 两调用
  → 一套代码覆盖全部厂家

渠道类型 B：直连厂家（可选，后做）
  火山方舟 = OpenAI 兼容图片 + /contents/generations/tasks 视频
  OpenAI   = /images/generations + /videos
  Gemini   = generateContent/:predictLongRunning
  通义万相  = DashScope 异步任务
  可灵     = JWT 自签 + task 轮询
  → 每厂家一个适配函数（差异关在函数内）
```

M1 只做渠道类型 A + 火山直连（验证多渠道抽象）；其余注册表占位（`integrated:false`，open-design 模式）。

## 3. 总体架构

```
┌──────────────────────── Renderer ────────────────────────┐
│ 设置页"媒体生成"        媒体抽屉（产物库）      输入框快捷动作 │
│ MediaProviders.vue     MediaDrawer.vue        @图片 (M3)   │
└───────┼──────────────────────┼─────────────────────────────┘
        │ IPC                  │ IPC / 事件推送
┌───────▼──────────────────────▼─────────── Main ──────────┐
│ electron/media/                                          │
│  mediaRegistry.js   模型/渠道注册表 + caps + clamp        │
│  mediaService.js    generateImage / submitVideo / poll    │
│  mediaTasks.js      任务注册表（进度/取消/超时/落盘）      │
│  mediaStore.js      写 {userData}/generated/ + index.json │
│  mediaKeyVault.js   safeStorage 加密 ↔ providers 表       │
│  providers/         mindcraftApi.js / volcengine.js / …   │
└───────────────────────────────────────────────────────────┘
```

红线沿用与新增：

- key 明文**不出主进程**（比现有 chat provider 更严；renderer 只拿脱敏视图：末 4 位）
- 日志/落盘**不记录 prompt 全文以外的敏感信息**；key 绝不进日志/env/终端 allowlist
- 产物字节不进 SQLite/JSONL 消息；index.json 只存元数据（path/model/prompt/尺寸/耗时/状态）
- 引用项目内图片（i2v/图生图）：**拒绝逃逸工作区路径 + 16MB 上限 + 扩展名白名单**（png/jpg/jpeg/webp）
- electron/media/ 为纯逻辑模块（不 require electron，同 terminal 模块纪律），Node 依赖注入

## 4. 数据模型

### 4.1 渠道配置（providers 表扩展）

`VALID_AGENT_TYPES` 增加 `'media'`（schema migration v6）。media 类型 provider 的 config_json：

```json
{
  "channelType": "mindcraft-api" | "volcengine" | "openai" | "gemini" | "dashscope" | "kling",
  "key": "<safeStorage 加密后的密文>",
  "url": "https://...",
  "imageModel": "doubao-seedream-4-0-250828",
  "videoModel": "doubao-seedance-1-0-pro-250528"
}
```

- 多条 media provider，一条激活（沿用 setActiveProvider 事务）
- 读路径：主进程解密 → 仅注入 Authorization 头；GET 返回 `{configured, source, apiKeyTail}` 脱敏视图

### 4.2 生成任务

```js
{
  taskId, surface: 'image'|'video',
  providerId, model, prompt,
  params: { width, height, durationSec, ratio, firstFrame? },
  status: 'submitting'|'polling'|'downloading'|'done'|'failed'|'cancelled'|'interrupted',
  progressNote,          // 心跳文案（推进度卡片）
  remote: { taskId, model },  // 视频：厂家侧任务句柄（恢复轮询用）
  result: { path, mime, sizeBytes, ext },   // 仅 done
  error: { code, message },                  // 仅 failed/interrupted
  createdAt, finishedAt
}
```

**重启恢复（视频）**：mindcraft-api 的视频任务是**无状态透传**（网关本地无任务表，poll 实时打厂家）——因此客户端只要把任务（含 `remote.taskId + model`）持久化到 SQLite，**应用重启后可断点续轮询**，无需厂家或网关额外支持。启动时扫描 `polling` 状态任务逐个恢复；厂家侧任务已过期（保留期约 24h，按厂家而定）则标记 `interrupted` 并给出明确原因。此方案优于 open-design（其 daemon 重启只能一律标记 interrupted，因为它是进程内同步等待模式）。

**取消**：mindcraft-api 的 cancel 仅字节系（Seedance）真正实现，其余厂家返回"暂不支持"——注册表按模型维护 `cancellable` cap，UI 对不可取消的模型置灰取消按钮。

### 4.3 产物索引 index.json

```json
{ "items": [{ "path": "2026-08-04/img-seedream-a3f2.png", "taskId": "...", "model": "...", "prompt": "...", "surface": "image", "createdAt": 1 }] }
```

- 按日落子目录；文件名 `{img|vid}-<model-slug>-<id36>.<ext>`
- index.json 损坏时按目录扫描自愈重建

## 5. IPC 设计

三镜像 lockstep（CORE_CHANNELS ↔ electron 常量 ↔ preload inline），parity test 锁定：

| Channel | 方向 | 说明 |
|---|---|---|
| MEDIA_PROVIDERS_GET / SET | invoke | 渠道 CRUD + 激活（GET 脱敏） |
| MEDIA_KEY_TEST | invoke | 最小请求验证 key（图片渠道列模型 / 视频渠道 dry-submit 或查余额，按渠道能力） |
| MEDIA_MODELS_LIST | invoke | 当前渠道的可用模型清单（注册表 + caps） |
| MEDIA_GENERATE | invoke | 图片同步生成（内部含下载落盘），返回 task 终态 |
| MEDIA_VIDEO_SUBMIT / CANCEL | invoke | 视频提交/取消 |
| MEDIA_TASK_LIST | invoke | 任务历史（含进度） |
| MEDIA_ASSETS_LIST / DELETE | invoke | 产物库查询/删除 |
| MEDIA_TASK_EVENT | main→renderer | 任务状态推送（进度心跳/终态） |

## 6. 设置页（决策 4 落地）

- 位置：SharedSettings.vue 增加"媒体生成"分组（与 claude/codex provider 配置同风格）；另增"存储管理"分组（见 §9）
- 内容：渠道类型下拉（mindcraft-api 置顶推荐）→ 动态表单：接口地址**下拉预置 + 可手动输入**（复用 ApiBaseInput 模式）、key（password 输入，保存后只显示 `已配置 ···3f2a`）、默认图片/视频模型（选项来自客户端注册表，不从网关拉）→ [测试连接] [设为默认]
- 未接入渠道按注册表 `integrated:false` 灰显占位，目录先行

## 7. 媒体抽屉（产物库）

- Workbench 右侧抽屉（不占 tab、不抢焦点），侧栏"媒体"入口 toggle
- 三段：**生成表单**（surface 切换 → 模型下拉按 caps 过滤 → prompt + 参数）/ **进行中的任务**（进度卡片 + 取消）/ **产物库网格**（缩略图，点击预览大图/播放、重新生成、复制路径、复制到项目 cwd、删除）
- 预览加载：自定义 `media://` 协议（main 注册，映射 generated/ 目录，避免 file:// 与打包路径问题）
- agent 触发的生成也实时出现在任务区与产物库（同一事件流）

## 8. agent 工具入口（M1.5）

- 形态：skill 文档（教 claude/codex 何时/如何请求生成）+ 主进程 CLI/IPC 桥
- 两道闸：
  1. **参数 clamp**：调度器把参数钳到注册表允许的桶；未注册模型直接拒绝
  2. **确认策略**：接入现有权限体系（claude canUseTool / codex approvalPolicy），弹"预计消耗 + 允许/本次会话都允许"
- agent 拿到返回的 path 后自行复制进项目 assets 并引用（无需用户搬运）
- 生成产物同样进产物库，用户可事后审查/重生成

## 9. 容量治理（存储管理页）

微信/企业微信式资源管理，设置页新增"存储管理"分组（原型场景 4）：

- **总量可视**：分类彩条（图片/视频/其他缓存）+ 已用/上限
- **批量策略**：仅清 30 天前 / 仅清视频 / 全部清理（均二次确认）
- **单文件清单**：按大小倒序（大头优先），逐项删除
- **上限可调**：默认 5 GB；超限行为可选「先提醒 / 自动清理最旧」
- 删除只动媒体库；已"复制到项目"的副本属于用户项目文件，绝不动
- open-design 无此机制（生成文件永久滞留项目目录），这是我们相对它的体验增量

## 10. 里程碑

| 里程碑 | 内容 | 预估 |
|---|---|---|
| **M1 图片 MVP** | media 注册表 + mindcraft-api/火山两渠道图片生成 + keyVault + 设置页 + 抽屉（表单/任务/产物库）+ media:// 协议 + index.json | 3–4 天 |
| **M1.5 agent 入口** | skill 文档 + 审批接线 + clamp + agent 产物进库 | 1–2 天 |
| **M2 视频** | submit/poll/cancel 任务化 + 心跳/超时（12min 上限可调）+ **重启断点续轮询**（持久化 remote 句柄）+ 24h 临时 URL 立即下载 + i2v 首帧（路径白名单校验） | 3–4 天 |
| **M3 体验** | **存储管理页（容量治理）**、任务历史持久化、输入框 @图片 快捷生成、simple-chat 消息 media-ref block | 2–3 天 |
| **M4 生态（可选）** | 直连渠道补全（Gemini/万相/可灵/OpenAI）、MCP server 暴露 | 视需要 |

## 11. 测试与 gate

- 纯逻辑单测：registry clamp、渠道适配（mock fetch，各家响应 fixture）、index.json 自愈、路径逃逸防护、**重启恢复扫描（polling → 续轮询 / interrupted）**
- parity test：通道三镜像 + media 注册表（如做 renderer 镜像则双侧同步）
- contract：providers 表 v6 migration + media 形状锁定
- e2e：设置页配渠道（mock 渠道）→ 抽屉生成 → 产物库出现 → 预览可加载
- gate 沿用：npm test / contract / build /（涉及 IPC+DOM）test:e2e
- 工作协议沿用：每边界一个 commit + 台账 docs/local/workbench-phase2a-todo.md 续记

## 12. 已关闭的开放问题

1. ~~mindcraft-api 部署形态~~ → **下拉预置 + 手动输入**（同 claude/codex ApiBaseInput）；鉴权 `Bearer MC-xxx`；媒体模型清单由客户端注册表维护（网关 /v1/models 只有 chat 模型）
2. ~~视频轮询中途退出~~ → **断点续轮询**：任务持久化含 remote 句柄，启动扫描恢复；厂家任务过期则 interrupted（见 §4.2）
3. ~~产物库容量治理~~ → **存储管理设置页**（见 §9）

## 13. 原型

`docs/prototypes/media-generation-prototype.html`——4 场景：① 主窗口+媒体抽屉（生成表单/任务卡片）② 产物库网格 ③ 设置页渠道配置 ④ agent 审批弹窗 ⑤ 存储管理。界面与交互以原型为准验收。
