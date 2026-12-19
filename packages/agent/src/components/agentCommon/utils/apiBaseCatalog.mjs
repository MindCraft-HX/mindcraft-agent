// API 地址预设：四家“添加 / 编辑渠道”表单里，地址输入框（ApiBaseInput.vue）下拉可选的厂家端点。
//
// 字段
//   id          同一 agentType 内唯一。
//   agentType   claude | codex | antigravity | codebuddy。
//   label       下拉里显示的名字（中文字面量，暂不做本地化）。
//   url         选中后填进表单的地址。协议路径由各家 CLI 自己拼，这里不写：
//                 claude       → ANTHROPIC_BASE_URL，Claude Code 拼 /v1/messages
//                 codex        → config.toml 的 base_url，Codex 拼 /responses 或 /chat/completions
//                 antigravity  → GOOGLE_GEMINI_BASE_URL 基址，CLI 拼 /v1beta/…
//                 codebuddy    → CODEBUDDY_BASE_URL 基址，CLI 拼 /chat/completions 或 /responses
//   apiFormat   codex：responses（OpenAI Responses）或 chat（OpenAI Chat Completions）。Codex 0.94 起只认 Responses，
//               chat 由应用内的协议转换代理转；每条都显式写，选中预设时表单照此设置。
//               codebuddy：chat（OpenAI Chat Completions）或 responses（OpenAI Responses），与渠道的“API 格式”对应；
//               下拉按当前格式筛选（getApiBasePresets / searchApiBasePresets 的 apiFormat 参数）。
//               claude 只有 Anthropic Messages、antigravity 只有 Gemini 原生，不写。
//   verified    核实等级，只用于数据和测试，界面不显示：
//                 live       2026-12-18 用真实 Key 请求模型列表通过（智谱 GLM、MindCraft API 的 Antigravity 预设）
//                 reachable  2026-12-18 不带 Key 请求，拿到正常的 HTTP 状态（401 / 403），不是域名解析或连接失败
//                 docs       只有官方文档，本机网络连不上（OpenAI、Google）
//   keywords    搜索别名。
//
// 地址依据是厂家官方文档，查阅日期均为 2026-12-18。每条上方注明的页面接在对应文档根后面：
//   Anthropic       https://code.claude.com/docs/en
//   OpenAI          https://github.com/openai/openai-openapi （openapi.yaml 的 servers）
//   DeepSeek        https://api-docs.deepseek.com
//   智谱            https://docs.bigmodel.cn/cn
//   Kimi 开放平台   https://platform.kimi.com/docs
//   Kimi Code       https://www.kimi.com/code/docs
//   MiniMax         https://platform.minimaxi.com/docs
//   火山方舟        https://docs.volcengine.com/docs/zh/ark
//   阿里云百炼      https://help.aliyun.com/zh/model-studio
//   硅基流动        https://docs.siliconflow.cn/docs/api
//   OpenRouter      https://openrouter.ai/docs
//   TheRouter       https://therouter.ai/docs
//   阶跃星辰        https://platform.stepfun.com/docs/zh/guides/developer/integrations
//   腾讯云          https://cloud.tencent.com/document/product/1823
//   百度千帆        https://cloud.baidu.com/doc/qianfan-docs/s
//   Google          https://antigravity.google/docs
//
// 查过、没收录的：
//   - Antigravity 的 Coding Plan：智谱、Kimi、MiniMax、火山、百炼、阶跃、腾讯、百度、OpenRouter、TheRouter 的官方文档
//     只有 Anthropic / OpenAI 协议端点，没有一家写 Gemini 原生端点。
//   - 海外站点（Z.ai、api.moonshot.ai、api.minimax.io、dashscope-intl）和其他国际厂家：没有查到对应协议的官方说明，
//     或文档在本机网络打不开。
const API_BASE_PRESETS = Object.freeze([
  // ───── Claude Code：Anthropic Messages，Claude Code 拼 /v1/messages ─────
  // MindCraft 网关：自有服务，没有公开文档；/v1/messages 不带 Key 返回 401。
  { id: 'mindcraft-api-anthropic', agentType: 'claude', label: 'MindCraft API', url: 'https://api.mindcraft.com.cn', verified: 'reachable', keywords: ['mindcraft', 'mc'] },
  // Anthropic  env-vars（ANTHROPIC_BASE_URL 默认指向 api.anthropic.com）、llm-gateway-connect。本机不带 Key 返回 403 Request not allowed（地区限制）。
  { id: 'anthropic', agentType: 'claude', label: 'Anthropic', url: 'https://api.anthropic.com', verified: 'reachable', keywords: ['claude', 'official'] },
  // 火山方舟  coding-plan-personal-ai-claude-code（原条目标成 AgentPlan，但 /api/coding 是 Coding Plan 的地址）
  { id: 'volcengine-coding-plan', agentType: 'claude', label: '火山 CodingPlan', url: 'https://ark.cn-beijing.volces.com/api/coding', verified: 'reachable', keywords: ['volcengine', 'ark', '火山', 'coding', 'plan'] },
  // 火山方舟  agent-plan-personal-claude-code（Agent Plan 有专属的 Base URL 和 API Key，见 agent-plan-personal-faq）
  { id: 'volcengine-agent-plan', agentType: 'claude', label: '火山 AgentPlan', url: 'https://ark.cn-beijing.volces.com/api/plan', verified: 'reachable', keywords: ['volcengine', 'ark', '火山', 'agent', 'plan'] },
  // 火山方舟按量计费  ai-tools-claude-code
  { id: 'doubao-seed', agentType: 'claude', label: '豆包 Seed', url: 'https://ark.cn-beijing.volces.com/api/compatible', verified: 'reachable', keywords: ['doubao', 'volcengine', '豆包', 'seed', '按量计费'] },
  // DeepSeek  guides/anthropic_api
  { id: 'deepseek-anthropic', agentType: 'claude', label: 'DeepSeek', url: 'https://api.deepseek.com/anthropic', verified: 'reachable', keywords: ['deepseek', '深度求索'] },
  // 智谱  guide/develop/claude/introduction、coding-plan/tool/claude
  { id: 'zhipu-anthropic', agentType: 'claude', label: '智谱 GLM', url: 'https://open.bigmodel.cn/api/anthropic', verified: 'live', keywords: ['zhipu', 'glm', 'bigmodel', '智谱'] },
  // 阿里云百炼按量计费  claude-code、more-tools
  { id: 'bailian-anthropic', agentType: 'claude', label: '阿里云百炼', url: 'https://dashscope.aliyuncs.com/apps/anthropic', verified: 'reachable', keywords: ['bailian', 'dashscope', 'qwen', '百炼', '通义'] },
  // 阿里云百炼 Coding Plan  coding-plan、more-tools
  { id: 'bailian-coding-anthropic', agentType: 'claude', label: '阿里云百炼 Coding', url: 'https://coding.dashscope.aliyuncs.com/apps/anthropic', verified: 'reachable', keywords: ['bailian', 'dashscope', 'qwen', '百炼', '通义', 'coding', 'plan'] },
  // 阿里云百炼 Token Plan  claude-code、more-tools
  { id: 'bailian-token-plan-anthropic', agentType: 'claude', label: '阿里云百炼 Token Plan', url: 'https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic', verified: 'reachable', keywords: ['bailian', 'dashscope', 'qwen', '百炼', '通义', 'token', 'plan'] },
  // Kimi 开放平台  guide/claude-code-kimi、api/messages
  { id: 'kimi-api-anthropic', agentType: 'claude', label: 'Kimi API', url: 'https://api.moonshot.cn/anthropic', verified: 'reachable', keywords: ['kimi', 'moonshot', '月之暗面'] },
  // Kimi Code  third-party-tools/claude-code（文档原文带末尾斜杠）
  { id: 'kimi-coding-plan-anthropic', agentType: 'claude', label: 'Kimi Coding Plan', url: 'https://api.kimi.com/coding/', verified: 'reachable', keywords: ['kimi', 'coding', 'plan', '月之暗面'] },
  // MiniMax  guides/quickstart-preparation、m-plan/claude-code。现行文档（quickstart-preparation、m-plan/*、API 参考）写的都是 api.minimax.cn，没有再提 api.minimaxi.com。
  { id: 'minimax-anthropic', agentType: 'claude', label: 'MiniMax', url: 'https://api.minimax.cn/anthropic', verified: 'reachable', keywords: ['minimax'] },
  // 硅基流动  messages-post（POST https://api.siliconflow.cn/v1/messages，基址不带 /v1）
  { id: 'siliconflow-anthropic', agentType: 'claude', label: '硅基流动', url: 'https://api.siliconflow.cn', verified: 'reachable', keywords: ['siliconflow', '硅基流动', '硅基'] },
  // OpenRouter  cookbook/coding-agents/claude-code-integration（必须用 /api，不能带 /v1）
  { id: 'openrouter-anthropic', agentType: 'claude', label: 'OpenRouter', url: 'https://openrouter.ai/api', verified: 'reachable', keywords: ['openrouter', 'router'] },
  // TheRouter  guides/guides/claude-code-integration（用根域名，不能带 /v1）
  { id: 'therouter-anthropic', agentType: 'claude', label: 'TheRouter', url: 'https://api.therouter.ai', verified: 'reachable', keywords: ['therouter', 'router'] },
  // 百度千帆  6mh3e6gjp（Anthropic Claude API 兼容）
  { id: 'qianfan-anthropic', agentType: 'claude', label: '百度千帆', url: 'https://qianfan.baidubce.com/anthropic', verified: 'reachable', keywords: ['qianfan', 'baidu', 'bce', '千帆', '百度'] },
  // 腾讯云  130097（Coding Plan）
  { id: 'tencent-coding-plan-anthropic', agentType: 'claude', label: '腾讯云 CodingPlan', url: 'https://api.lkeap.cloud.tencent.com/coding/anthropic', verified: 'reachable', keywords: ['tencent', 'lkeap', '腾讯', 'coding', 'plan'] },
  // 阶跃星辰  claude-code（Claude Code 拼 /v1/messages）
  { id: 'stepfun-step-plan-anthropic', agentType: 'claude', label: '阶跃星辰 Step Plan', url: 'https://api.stepfun.com/step_plan', verified: 'reachable', keywords: ['stepfun', 'step', '阶跃', '星辰', 'plan'] },

  // ───── Codex：base_url；apiFormat 是 config.toml 的 wire_api ─────
  // MindCraft 网关：自有服务，没有公开文档；/v1/responses 不带 Key 返回 401。
  { id: 'mindcraft-api', agentType: 'codex', label: 'MindCraft API', url: 'https://api.mindcraft.com.cn/v1', apiFormat: 'responses', verified: 'reachable', keywords: ['mindcraft', 'mc'] },
  // OpenAI  openapi.yaml（servers: https://api.openai.com/v1）。developers.openai.com 的 Codex 配置页在本机打不开。
  { id: 'openai', agentType: 'codex', label: 'OpenAI', url: 'https://api.openai.com/v1', apiFormat: 'responses', verified: 'docs', keywords: ['openai', 'official', 'gpt'] },
  // 火山方舟 Coding Plan  coding-plan-personal-ai-codex（“Coding Plan 支持 Responses API”；原条目标成 AgentPlan）
  { id: 'volcengine-coding-plan-codex', agentType: 'codex', label: '火山 CodingPlan', url: 'https://ark.cn-beijing.volces.com/api/coding/v3', apiFormat: 'responses', verified: 'reachable', keywords: ['volcengine', 'ark', '火山', 'coding', 'plan'] },
  // 火山方舟 Agent Plan  agent-plan-personal-codex（“Agent Plan 支持 Responses API”）
  { id: 'volcengine-agent-plan-codex', agentType: 'codex', label: '火山 AgentPlan', url: 'https://ark.cn-beijing.volces.com/api/plan/v3', apiFormat: 'responses', verified: 'reachable', keywords: ['volcengine', 'ark', '火山', 'agent', 'plan'] },
  // 火山方舟按量计费  ai-tools-codex（“按量计费模型服务支持 Responses API”）
  { id: 'doubao-seed-codex', agentType: 'codex', label: '豆包 Seed', url: 'https://ark.cn-beijing.volces.com/api/v3', apiFormat: 'responses', verified: 'reachable', keywords: ['doubao', 'volcengine', '豆包', 'seed', '按量计费'] },
  // DeepSeek  guides/responses_api、quick_start/agent_integrations/codex（原生 Responses）
  { id: 'deepseek', agentType: 'codex', label: 'DeepSeek', url: 'https://api.deepseek.com', apiFormat: 'responses', verified: 'reachable', keywords: ['deepseek', '深度求索'] },
  // 智谱  guide/develop/responses/introduction、coding-plan/tool/codex（Responses 专用端点 /api/v1）
  { id: 'zhipu', agentType: 'codex', label: '智谱 GLM', url: 'https://open.bigmodel.cn/api/v1', apiFormat: 'responses', verified: 'live', keywords: ['zhipu', 'glm', 'bigmodel', '智谱'] },
  // 阿里云百炼按量计费  codex（wire_api = "responses"）、compatibility-of-openai-with-dashscope（旧域名 dashscope 仍可用）
  { id: 'bailian', agentType: 'codex', label: '阿里云百炼', url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', apiFormat: 'responses', verified: 'reachable', keywords: ['bailian', 'dashscope', 'qwen', '百炼', '通义'] },
  // 阿里云百炼 Coding Plan  codex（“Coding Plan 使用 Chat Completions API”，wire_api = "chat"）
  { id: 'bailian-coding-plan', agentType: 'codex', label: '阿里云百炼 Coding', url: 'https://coding.dashscope.aliyuncs.com/v1', apiFormat: 'chat', verified: 'reachable', keywords: ['bailian', 'dashscope', 'qwen', '百炼', '通义', 'coding', 'plan'] },
  // 阿里云百炼 Token Plan  codex（wire_api = "responses"）
  { id: 'bailian-token-plan', agentType: 'codex', label: '阿里云百炼 Token Plan', url: 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', apiFormat: 'responses', verified: 'reachable', keywords: ['bailian', 'dashscope', 'qwen', '百炼', '通义', 'token', 'plan'] },
  // Kimi 开放平台  guide/codex-kimi、api/responses（原生 Responses）
  { id: 'kimi-api', agentType: 'codex', label: 'Kimi API', url: 'https://api.moonshot.cn/v1', apiFormat: 'responses', verified: 'reachable', keywords: ['kimi', 'moonshot', '月之暗面'] },
  // Kimi Code  third-party-tools/codex（wire_api = "responses"）
  { id: 'kimi-coding-plan', agentType: 'codex', label: 'Kimi Coding Plan', url: 'https://api.kimi.com/coding/v1', apiFormat: 'responses', verified: 'reachable', keywords: ['kimi', 'coding', 'plan', '月之暗面'] },
  // MiniMax  m-plan/codex（wire_api = "responses"）。域名同上，现行文档写的是 api.minimax.cn。
  { id: 'minimax', agentType: 'codex', label: 'MiniMax', url: 'https://api.minimax.cn/v1', apiFormat: 'responses', verified: 'reachable', keywords: ['minimax'] },
  // 硅基流动  chat-completions-post（API 手册里没有 Responses 接口）
  { id: 'siliconflow', agentType: 'codex', label: '硅基流动', url: 'https://api.siliconflow.cn/v1', apiFormat: 'chat', verified: 'reachable', keywords: ['siliconflow', '硅基流动', '硅基'] },
  // OpenRouter  cookbook/coding-agents/codex-cli、api_reference/responses/overview
  { id: 'openrouter', agentType: 'codex', label: 'OpenRouter', url: 'https://openrouter.ai/api/v1', apiFormat: 'responses', verified: 'reachable', keywords: ['openrouter', 'router'] },
  // TheRouter  quickstart（API Reference 列有 Responses）
  { id: 'therouter', agentType: 'codex', label: 'TheRouter', url: 'https://api.therouter.ai/v1', apiFormat: 'responses', verified: 'reachable', keywords: ['therouter', 'router'] },
  // 百度千帆  1m9l6eex1（base_url https://qianfan.baidubce.com/v2）、4mi400l1m（Responses API）
  { id: 'qianfan', agentType: 'codex', label: '百度千帆', url: 'https://qianfan.baidubce.com/v2', apiFormat: 'responses', verified: 'reachable', keywords: ['qianfan', 'baidu', 'bce', '千帆', '百度'] },
  // 腾讯云 Coding Plan  130098（文档写明只用 Chat Completions，wire_api = "chat"）
  { id: 'tencent-coding-plan', agentType: 'codex', label: '腾讯云 CodingPlan', url: 'https://api.lkeap.cloud.tencent.com/coding/v3', apiFormat: 'chat', verified: 'reachable', keywords: ['tencent', 'lkeap', '腾讯', 'coding', 'plan'] },
  // 阶跃星辰  codex（wire_api = "responses"）
  { id: 'stepfun-step-plan', agentType: 'codex', label: '阶跃星辰 Step Plan', url: 'https://api.stepfun.com/step_plan/v1', apiFormat: 'responses', verified: 'reachable', keywords: ['stepfun', 'step', '阶跃', '星辰', 'plan'] },

  // ───── Antigravity：Gemini 原生协议。地址存基址，CLI 自己拼 /v1beta（2026-12-18 用真实 Key 实测）─────
  // MindCraft 网关：自有服务（Gemini 原生协议，路径 /antigravity）；/v1beta/models 用真实 Key 返回模型列表。
  // 显示名与另外三家一致（MindCraft API）；对用户统一叫“MindCraft API”，不出现内部部署的叫法。
  { id: 'mindcraft-antigravity', agentType: 'antigravity', label: 'MindCraft API', url: 'https://api.mindcraft.com.cn/antigravity', verified: 'live', keywords: ['mindcraft', 'mc'] },
  // Google  install（CLI 的自定义端点 GOOGLE_GEMINI_BASE_URL）、models（App 直连公共 Gemini Developer API）；
  // 主机取自官方 SDK 的默认值（github.com/googleapis/python-genai，google/genai/_api_client.py）。本机连不上 googleapis.com。
  { id: 'gemini', agentType: 'antigravity', label: 'Gemini 官方', url: 'https://generativelanguage.googleapis.com', verified: 'docs', keywords: ['google', 'gemini', 'official', '官方'] },

  // ───── WorkBuddy：OpenAI Chat Completions 协议。地址存基址，CLI 自己拼 /chat/completions（2026-12-18 用真实 Key 实测）─────
  // 阿里云、火山、阶跃的 WorkBuddy 接入文档都写明：自定义模型走 OpenAI 兼容的 Chat Completions，接口地址填到基址，
  // /chat/completions 由 WorkBuddy 自己拼；智谱的 WorkBuddy 文档给的也是 Chat 端点。
  // 智谱 Coding Plan  coding-plan/tool/workbuddy（WorkBuddy 内置的“智谱 Coding Plan”预设就是这个端点）
  { id: 'glm-coding-plan-codebuddy', agentType: 'codebuddy', label: 'GLM CodingPlan', url: 'https://open.bigmodel.cn/api/coding/paas/v4', apiFormat: 'chat', verified: 'live', keywords: ['zhipu', 'glm', 'bigmodel', '智谱', 'coding', 'plan'] },
  // 智谱  guide/develop/openai/introduction
  { id: 'glm-codebuddy', agentType: 'codebuddy', label: '智谱 GLM', url: 'https://open.bigmodel.cn/api/paas/v4', apiFormat: 'chat', verified: 'live', keywords: ['zhipu', 'glm', 'bigmodel', '智谱'] },
  // DeepSeek  quick_start/pricing（BASE URL (OpenAI Format)）
  { id: 'deepseek-codebuddy', agentType: 'codebuddy', label: 'DeepSeek', url: 'https://api.deepseek.com', apiFormat: 'chat', verified: 'reachable', keywords: ['deepseek', '深度求索'] },
  // Kimi 开放平台  api/chat
  { id: 'kimi-codebuddy', agentType: 'codebuddy', label: 'Kimi API', url: 'https://api.moonshot.cn/v1', apiFormat: 'chat', verified: 'reachable', keywords: ['kimi', 'moonshot', '月之暗面'] },
  // Kimi Code  kimi-code/models（OpenAI（Responses / Chat Completions）国内 https://api.kimi.com/coding/v1）
  { id: 'kimi-coding-plan-codebuddy', agentType: 'codebuddy', label: 'Kimi Coding Plan', url: 'https://api.kimi.com/coding/v1', apiFormat: 'chat', verified: 'reachable', keywords: ['kimi', 'coding', 'plan', '月之暗面'] },
  // MiniMax  m-plan/other-tools（OpenAI 兼容协议）
  { id: 'minimax-codebuddy', agentType: 'codebuddy', label: 'MiniMax', url: 'https://api.minimax.cn/v1', apiFormat: 'chat', verified: 'reachable', keywords: ['minimax'] },
  // 硅基流动  chat-completions-post
  { id: 'siliconflow-codebuddy', agentType: 'codebuddy', label: '硅基流动', url: 'https://api.siliconflow.cn/v1', apiFormat: 'chat', verified: 'reachable', keywords: ['siliconflow', '硅基流动', '硅基'] },
  // 阿里云百炼按量计费  workbuddy（文档给的是带业务空间 ID 的域名；旧域名见 compatibility-of-openai-with-dashscope）
  { id: 'bailian-codebuddy', agentType: 'codebuddy', label: '阿里云百炼', url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', apiFormat: 'chat', verified: 'reachable', keywords: ['bailian', 'dashscope', 'qwen', '百炼', '通义'] },
  // 阿里云百炼 Coding Plan  workbuddy
  { id: 'bailian-coding-plan-codebuddy', agentType: 'codebuddy', label: '阿里云百炼 Coding', url: 'https://coding.dashscope.aliyuncs.com/v1', apiFormat: 'chat', verified: 'reachable', keywords: ['bailian', 'dashscope', 'qwen', '百炼', '通义', 'coding', 'plan'] },
  // 阿里云百炼 Token Plan  workbuddy
  { id: 'bailian-token-plan-codebuddy', agentType: 'codebuddy', label: '阿里云百炼 Token Plan', url: 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', apiFormat: 'chat', verified: 'reachable', keywords: ['bailian', 'dashscope', 'qwen', '百炼', '通义', 'token', 'plan'] },
  // 火山方舟按量计费  ai-tools-workbuddy
  { id: 'volcengine-codebuddy', agentType: 'codebuddy', label: '豆包 Seed', url: 'https://ark.cn-beijing.volces.com/api/v3', apiFormat: 'chat', verified: 'reachable', keywords: ['doubao', 'volcengine', '豆包', 'seed', '按量计费'] },
  // 火山方舟 Coding Plan  coding-plan-personal-ai-workbuddy
  { id: 'volcengine-coding-plan-codebuddy', agentType: 'codebuddy', label: '火山 CodingPlan', url: 'https://ark.cn-beijing.volces.com/api/coding/v3', apiFormat: 'chat', verified: 'reachable', keywords: ['volcengine', 'ark', '火山', 'coding', 'plan'] },
  // 火山方舟 Agent Plan  agent-plan-personal-workbuddy
  { id: 'volcengine-agent-plan-codebuddy', agentType: 'codebuddy', label: '火山 AgentPlan', url: 'https://ark.cn-beijing.volces.com/api/plan/v3', apiFormat: 'chat', verified: 'reachable', keywords: ['volcengine', 'ark', '火山', 'agent', 'plan'] },
  // 百度千帆  1m9l6eex1（base_url https://qianfan.baidubce.com/v2）
  { id: 'qianfan-codebuddy', agentType: 'codebuddy', label: '百度千帆', url: 'https://qianfan.baidubce.com/v2', apiFormat: 'chat', verified: 'reachable', keywords: ['qianfan', 'baidu', 'bce', '千帆', '百度'] },
  // 腾讯云 Coding Plan  130092（OpenAI 兼容协议的 Base URL）
  { id: 'tencent-coding-plan-codebuddy', agentType: 'codebuddy', label: '腾讯云 CodingPlan', url: 'https://api.lkeap.cloud.tencent.com/coding/v3', apiFormat: 'chat', verified: 'reachable', keywords: ['tencent', 'lkeap', '腾讯', 'coding', 'plan'] },
  // 阶跃星辰  workbuddy
  { id: 'stepfun-step-plan-codebuddy', agentType: 'codebuddy', label: '阶跃星辰 Step Plan', url: 'https://api.stepfun.com/step_plan/v1', apiFormat: 'chat', verified: 'reachable', keywords: ['stepfun', 'step', '阶跃', '星辰', 'plan'] },
  // OpenAI  openapi.yaml（servers: https://api.openai.com/v1）
  { id: 'openai-codebuddy', agentType: 'codebuddy', label: 'OpenAI', url: 'https://api.openai.com/v1', apiFormat: 'chat', verified: 'docs', keywords: ['openai', 'official', 'gpt'] },
  // OpenRouter  api/api-reference/chat/create-a-chat-completion（servers: https://openrouter.ai/api/v1）
  { id: 'openrouter-codebuddy', agentType: 'codebuddy', label: 'OpenRouter', url: 'https://openrouter.ai/api/v1', apiFormat: 'chat', verified: 'reachable', keywords: ['openrouter', 'router'] },
  // TheRouter  quickstart（Base URL: https://api.therouter.ai/v1）
  { id: 'therouter-codebuddy', agentType: 'codebuddy', label: 'TheRouter', url: 'https://api.therouter.ai/v1', apiFormat: 'chat', verified: 'reachable', keywords: ['therouter', 'router'] },
  // MindCraft 网关：自有服务，没有公开文档；/v1/chat/completions、/v1/models 不带 Key 返回 401。
  { id: 'mindcraft-api-codebuddy', agentType: 'codebuddy', label: 'MindCraft API', url: 'https://api.mindcraft.com.cn/v1', apiFormat: 'chat', verified: 'reachable', keywords: ['mindcraft', 'mc'] },

  // ───── WorkBuddy：OpenAI Responses 格式。地址存基址，CLI 自己拼 /responses（渠道的 API 格式选 OpenAI Responses 时可选）─────
  // 只收官方文档写明支持 Responses 的基址：依据与上面 Codex 的 responses 条目相同（厂家文档里 Codex 的 wire_api = "responses"，
  // 或专门的 Responses 接口页）。核实等级沿用同一地址的 Codex 条目（2026-12-18 的探测结果）。
  // 不收的：硅基流动（API 手册没有 Responses）、阿里云百炼 Coding、腾讯云 Coding Plan（文档写 wire_api = "chat"）、
  // GLM Coding Plan（只有 Chat 端点）；MindCraft 网关不做成 WorkBuddy 预设（docs/codehub/migration-plan.md 附录 I.3）。
  // 智谱  guide/develop/responses/introduction、coding-plan/tool/codex（Responses 专用端点 /api/v1，与 Chat 的 /api/paas/v4 不同）
  { id: 'glm-responses-codebuddy', agentType: 'codebuddy', label: '智谱 GLM', url: 'https://open.bigmodel.cn/api/v1', apiFormat: 'responses', verified: 'live', keywords: ['zhipu', 'glm', 'bigmodel', '智谱', 'responses'] },
  // DeepSeek  guides/responses_api、quick_start/agent_integrations/codex
  { id: 'deepseek-responses-codebuddy', agentType: 'codebuddy', label: 'DeepSeek', url: 'https://api.deepseek.com', apiFormat: 'responses', verified: 'reachable', keywords: ['deepseek', '深度求索', 'responses'] },
  // Kimi 开放平台  guide/codex-kimi、api/responses
  { id: 'kimi-responses-codebuddy', agentType: 'codebuddy', label: 'Kimi API', url: 'https://api.moonshot.cn/v1', apiFormat: 'responses', verified: 'reachable', keywords: ['kimi', 'moonshot', '月之暗面', 'responses'] },
  // Kimi Code  third-party-tools/codex（wire_api = "responses"）
  { id: 'kimi-coding-plan-responses-codebuddy', agentType: 'codebuddy', label: 'Kimi Coding Plan', url: 'https://api.kimi.com/coding/v1', apiFormat: 'responses', verified: 'reachable', keywords: ['kimi', 'coding', 'plan', '月之暗面', 'responses'] },
  // MiniMax  m-plan/codex、api-reference/responses-create
  { id: 'minimax-responses-codebuddy', agentType: 'codebuddy', label: 'MiniMax', url: 'https://api.minimax.cn/v1', apiFormat: 'responses', verified: 'reachable', keywords: ['minimax', 'responses'] },
  // 阿里云百炼按量计费  codex（wire_api = "responses"）
  { id: 'bailian-responses-codebuddy', agentType: 'codebuddy', label: '阿里云百炼', url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', apiFormat: 'responses', verified: 'reachable', keywords: ['bailian', 'dashscope', 'qwen', '百炼', '通义', 'responses'] },
  // 阿里云百炼 Token Plan  codex（wire_api = "responses"）
  { id: 'bailian-token-plan-responses-codebuddy', agentType: 'codebuddy', label: '阿里云百炼 Token Plan', url: 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', apiFormat: 'responses', verified: 'reachable', keywords: ['bailian', 'dashscope', 'qwen', '百炼', '通义', 'token', 'plan', 'responses'] },
  // 火山方舟按量计费  ai-tools-codex（“按量计费模型服务支持 Responses API”）
  { id: 'volcengine-responses-codebuddy', agentType: 'codebuddy', label: '豆包 Seed', url: 'https://ark.cn-beijing.volces.com/api/v3', apiFormat: 'responses', verified: 'reachable', keywords: ['doubao', 'volcengine', '豆包', 'seed', '按量计费', 'responses'] },
  // 火山方舟 Coding Plan  coding-plan-personal-ai-codex（“Coding Plan 支持 Responses API”）
  { id: 'volcengine-coding-plan-responses-codebuddy', agentType: 'codebuddy', label: '火山 CodingPlan', url: 'https://ark.cn-beijing.volces.com/api/coding/v3', apiFormat: 'responses', verified: 'reachable', keywords: ['volcengine', 'ark', '火山', 'coding', 'plan', 'responses'] },
  // 火山方舟 Agent Plan  agent-plan-personal-codex
  { id: 'volcengine-agent-plan-responses-codebuddy', agentType: 'codebuddy', label: '火山 AgentPlan', url: 'https://ark.cn-beijing.volces.com/api/plan/v3', apiFormat: 'responses', verified: 'reachable', keywords: ['volcengine', 'ark', '火山', 'agent', 'plan', 'responses'] },
  // 百度千帆  1m9l6eex1（/v2 同时有 chat/completions 与 responses）、4mi400l1m
  { id: 'qianfan-responses-codebuddy', agentType: 'codebuddy', label: '百度千帆', url: 'https://qianfan.baidubce.com/v2', apiFormat: 'responses', verified: 'reachable', keywords: ['qianfan', 'baidu', 'bce', '千帆', '百度', 'responses'] },
  // 阶跃星辰  integrations/codex（wire_api = "responses"）
  { id: 'stepfun-step-plan-responses-codebuddy', agentType: 'codebuddy', label: '阶跃星辰 Step Plan', url: 'https://api.stepfun.com/step_plan/v1', apiFormat: 'responses', verified: 'reachable', keywords: ['stepfun', 'step', '阶跃', '星辰', 'plan', 'responses'] },
  // OpenAI  openapi.yaml（servers: https://api.openai.com/v1）
  { id: 'openai-responses-codebuddy', agentType: 'codebuddy', label: 'OpenAI', url: 'https://api.openai.com/v1', apiFormat: 'responses', verified: 'docs', keywords: ['openai', 'official', 'gpt', 'responses'] },
  // OpenRouter  api_reference/responses/overview
  { id: 'openrouter-responses-codebuddy', agentType: 'codebuddy', label: 'OpenRouter', url: 'https://openrouter.ai/api/v1', apiFormat: 'responses', verified: 'reachable', keywords: ['openrouter', 'router', 'responses'] },
  // TheRouter  api/reference/overview
  { id: 'therouter-responses-codebuddy', agentType: 'codebuddy', label: 'TheRouter', url: 'https://api.therouter.ai/v1', apiFormat: 'responses', verified: 'reachable', keywords: ['therouter', 'router', 'responses'] },
])

function normalizedSearchText(value) {
  return String(value || '').trim().toLocaleLowerCase().replace(/[\s._:/-]+/g, '')
}

/**
 * 某一家的预设。apiFormat（'chat' | 'responses'）非空时只返回这一种协议的条目——WorkBuddy 的表单按渠道
 * 当前的“API 格式”筛选；不传时返回全部（Claude Code、Codex、Antigravity 的用法不变）。
 * 只认字符串：这个函数常被直接当作 map / flatMap 的回调，数组方法多传进来的下标不能被当成协议。
 */
export function getApiBasePresets(agentType, apiFormat = '') {
  const format = typeof apiFormat === 'string' ? apiFormat.trim() : ''
  return API_BASE_PRESETS.filter(item => item.agentType === agentType && (!format || item.apiFormat === format))
}

export function searchApiBasePresets(agentType, query = '', apiFormat = '') {
  const needle = normalizedSearchText(query)
  const presets = getApiBasePresets(agentType, apiFormat)
  if (!needle) return presets
  return presets.filter((preset) => {
    const haystack = normalizedSearchText([preset.label, preset.url, ...(preset.keywords || [])].join(' '))
    return haystack.includes(needle)
  })
}
