<p align="center">
  <a href="https://www.mindcraft.com.cn">
    <img src="public/logos/v3/white-app-icon.svg" width="88" alt="MindCraft Agent 标志">
  </a>
</p>

<h1 align="center">MindCraft Agent</h1>

<p align="center">
  面向 <strong>Claude Code</strong>、<strong>Codex</strong>、<strong>Antigravity</strong> 与 <strong>WorkBuddy</strong> 的开源多智能体编排桌面工作台。
</p>

<p align="center">
  <sub>把复杂研发任务交给一个指挥会话：跨智能体拆解派单、按任务指定模型与思考强度、跨仓库并行推进、完成后自动攒批汇总汇报。</sub>
</p>

<p align="center">
  <a href="README.md"><strong>简体中文</strong></a> · <a href="README.en.md">English</a>
</p>

<p align="center">
  <a href="https://github.com/MindCraft-HX/mindcraft-agent/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-3b82f6.svg" alt="MIT License"></a>
  <img src="https://img.shields.io/github/package-json/v/MindCraft-HX/mindcraft-agent/main?color=10b981&label=version" alt="Version">
  <img src="https://img.shields.io/badge/agents-Claude%20Code%20%7C%20Codex%20%7C%20Antigravity%20%7C%20WorkBuddy-111827.svg" alt="四大编程智能体">
  <img src="https://img.shields.io/badge/orchestration-Native%20MCP-f97316.svg" alt="原生 MCP 会话编排">
  <img src="https://img.shields.io/badge/desktop-Windows%20%7C%20macOS-47848f.svg" alt="Windows 与 macOS 桌面应用">
</p>

<p align="center">
  <a href="https://www.mindcraft.com.cn"><strong>下载桌面客户端</strong></a> ·
  <a href="#为什么选择-mindcraft-agent">为什么选择它</a> ·
  <a href="#核心能力">核心能力</a> ·
  <a href="#原生会话编排原语">编排原语</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="docs/index.md">工程文档</a> ·
  <a href="CONTRIBUTING.md">参与贡献</a>
</p>

<p align="center">
  <img src="docs/images/orchestration-hero.png" width="100%" alt="MindCraft Agent 多智能体跨项目会话编排全景：主会话并行调度 Codex、Antigravity 与 WorkBuddy，左侧展示母子会话折叠树，下方展示跨项目自动汇报信封">
</p>

<p align="center">
  <em>一个主会话同时向 Codex（<code>acme-api</code>）、Antigravity（<code>acme-web</code>）与 WorkBuddy 跨仓库派发任务，侧栏自动归拢母子会话树，完成后合并汇报。</em>
</p>

---

## 为什么选择 MindCraft Agent？

当下的 AI 编程早已不止于和单个终端对话，但手动在多个 CLI 窗口、不同厂商客户端、代码 Diff 和架构文档之间来回复制粘贴，既慢又容易丢失上下文。**MindCraft Agent 为本机编程智能体提供统一的控制平面与原生编排底座**：

- **自带订阅与 API Key 双模混编，零中间商加价**：直接驱动你已登录的官方账号订阅（Claude / ChatGPT / Google / WorkBuddy），或接入自定义 API Key 与主流 AI Coding Plan（Kimi、百炼、火山方舟、DeepSeek、智谱 GLM 等），不劫持凭据、不污染官方配置与 Transcript 目录。
- **开箱即用的生产级 MCP 会话编排**：无需手写胶水脚本或开启实验性命令行。任意主会话用一句自然语言即可充当架构指挥官——跨智能体、跨项目自动建会话派单，按任务点将指定模型与思考强度，子会话完成后在 5 秒窗口内自动攒批合并汇报。
- **从拆活、编码、审阅到语音指挥的一体化闭环**：母子会话折叠树、思考与工具步骤双栏收拢、语法高亮双栏增量 Diff、Markdown / Mermaid / KaTeX 分屏文档、不打断主线任务的「单独问」（`/btw`）、每项目独立终端，以及纯本地离线流式语音输入（`Alt+V`）。

```text
                       ┌──▶ Codex (acme-api · gpt-5.2-codex · xhigh) ──┐
你 / 离线语音 (Alt+V)  │                                               ├──▶ 5s 攒批合并汇报信封
       │               ├──▶ Antigravity (acme-web · gemini-3.1-pro) ───┤         │
       ▼               │                                               │         ▼
  主指挥官会话 ─────────┴──▶ WorkBuddy (契约测试 · glm-5.4 · high) ─────┘    主会话通盘验收
 (Claude Opus)
```

---

## 核心能力

<table>
<tr>
<td width="46%" valign="middle">

### 跨智能体 · 跨项目会话编排

把大需求交给一个主会话。它通过内置 `mindcraft-orchestrator` MCP 自动新建目标子会话或项目目录，跨 **Claude Code、Codex、Antigravity、WorkBuddy** 并行派活。

- **母子会话折叠树**：同项目子会话自动归入母会话下方，支持一键折叠与拖拽编组。
- **跨项目信封与控制台**：汇报与派发气泡自带品牌标识与目标文件夹徽章，点击即可跨项目直达现场；顶部信息坞集中监控全局运行态与后台任务。
- **防死循环断环保护**：被编排驱动的子会话自动切换为只读编排权限，从架构底层杜绝 `A → B → A` 递归烧干 Token。

[阅读会话编排架构契约 →](docs/session-orchestration.md)

</td>
<td width="54%">
  <img src="docs/images/orchestration-hero.png" width="100%" alt="跨智能体跨项目会话编排与母子会话折叠树">
</td>
</tr>
<tr>
<td width="46%" valign="middle">

### 按任务点将与全渠道额度透视

不同难度的任务值得匹配不同档位的算力。指挥会话在派单时可为每个子会话单独指定 `model` 与 `effort` 思考强度（架构攻坚派旗舰高推理，批量实现与单测派高性价比模型）。

- **实时额度浮层（`/quota`）**：输入栏一键查看官方订阅与各大 Coding Plan 的 5 小时窗口额度、周度余量、重置倒计时与账户余额，看准余量充裕的渠道聪明派单。
- **丝滑模型与强度调色盘**：支持渠道模型星标置顶、拖拽排序与多档思考强度实时切换。

[了解开放式多 Agent 架构 →](docs/codehub/architecture.md)

</td>
<td width="54%">
  <img src="docs/images/multi-agent-workspace.png" width="100%" alt="按任务指定模型与思考强度及多智能体汇报汇总">
</td>
</tr>
<tr>
<td width="46%" valign="middle">

### 思考与工具同轴收拢 + 双栏增量 Diff

告别满屏刷屏的工具日志。连续的思考过程、读文件、改代码与终端命令会自动收拢为**双栏步骤工作台**：

- **运行中自动跟拍，完成后精简收拢**：点击展开即可按分类（思考 / 读搜 / 改文件 / 命令）逐项回溯。
- **上下文内双栏增量 Diff**：四大智能体统一支持语法高亮的分栏增删对照与完整文件审阅，Claude 提问与计划审查采用**非阻塞内联卡片**，审阅时不锁死界面。
- **结构化渲染**：原生支持无噪音可折叠 JSON 层级树、Mermaid 交互图表与 KaTeX 数学公式。

</td>
<td width="54%">
  <img src="docs/images/code-change-review.png" width="100%" alt="双栏工具步骤收拢工作台与分栏增量代码 Diff 审阅">
</td>
</tr>
<tr>
<td width="46%" valign="middle">

### 专注分屏、「单独问」与本地离线语音

主工作区支持单屏专注与左右分屏无缝切换（进入分屏时左侧历史会话栏自动收起为窄轨）：

- **代码与文档 / 图表并排**：右侧直接编辑或预览项目 Markdown、Mermaid 架构图与代码文件。
- **「单独问」（`/btw`）无损旁路问答**：主会话正在跑长任务时，切换底部「单独问」或划词追问，即可携带当前项目上下文独立问答——不污染主线上下文、不阻塞运行，结论支持一键填回项目输入框。
- **内嵌项目终端 & 本地离线语音（`Alt+V`）**：输入框原位切换每项目独立终端；内置本地神经网络离线流式语音引擎（零云端上传），支持中英混输自动标点与**静音停顿自动发送**。

[阅读主工作区分屏与终端方案 →](docs/workbench-split-and-terminal.md)

</td>
<td width="54%">
  <img src="docs/images/document-workspace.png" width="100%" alt="左侧智能体编排与右侧 Mermaid 架构文档专注分屏">
</td>
</tr>
<tr>
<td width="46%" valign="middle">

### 四大智能体全局门户与真实用量洞察

同一个桌面入口，汇聚四大编程智能体的最近活跃项目、常看工程文档、支持多话题后台并发生成的轻量「对话」，以及严谨的 Token 用量面板。

- **统一指标语义**：主进程翻译层严格对齐四家智能体的 `输入 (in)`、`输出 (out)`、`缓存命中 (cache)` 与 `上下文水位环 (context)`，绝不伪造增长或混用历史口径。

[阅读 Token 指标契约 →](docs/token-metrics-contract.md)

</td>
<td width="54%">
  <img src="docs/images/overview.png" width="100%" alt="MindCraft Agent 首页四大智能体最近项目与 7 日 Token 用量统计">
</td>
</tr>
</table>

---

## 原生会话编排原语

开启会话编排（默认开启）后，任一主会话均可通过内置 `mindcraft-orchestrator` MCP 调用完整的调度原语：

| 编排能力 | 核心机制 | 解决的真实痛点 |
| --- | --- | --- |
| **按需自动建会话与建项** | `orchestrate_send(create: true, cwd, provider)` | 无需预先手动建窗；跨仓库指定目录即可自动纳管并拉起对应智能体。 |
| **模型与思考强度点将** | `model` + `effort`（`minimal` ～ `ultra` 自动夹紧） | 按子任务复杂度精准分配旗舰推理模型与高性价比执行模型。 |
| **繁忙 FIFO 排队** | `when_busy: "queue"`（主进程内存队列） | 目标会话正在忙碌时有序入队，前序回合结束自动无缝续跑。 |
| **运行中无损插队** | `when_busy: "interrupt"`（Claude 流式并入） | 不中止正在执行的回合，将补充约束实时注入当前推理上下文。 |
| **跨会话多图传递** | `image_paths`（本地截图 / 设计稿直传） | 直接把 UI 设计稿或报错截图连同指令一起派发给子智能体。 |
| **5 秒窗口攒批自动汇报** | `notify: true` + 完整尾部回复提取 | 多路子会话相继完成时合并为单条结构化信封唤醒主会话，避免碎片化打断。 |

---

## 快速开始

### 1. 下载桌面客户端

前往 **[MindCraft 官网 (mindcraft.com.cn)](https://www.mindcraft.com.cn)** 下载最新安装包，安装后即可直接使用本机已认证的编程智能体或配置 API Key 渠道。

### 2. 从源码运行

**环境要求**：Node.js 20+、npm，以及本机已安装/配置的任一受支持智能体（Claude Code / Codex / Antigravity / WorkBuddy）或兼容 API Key。

```powershell
git clone https://github.com/MindCraft-HX/mindcraft-agent.git
cd mindcraft-agent
npm install
npm run dev
```

> **清晰的数据边界承诺**：MindCraft 自有状态（会话注册表、布局、加密渠道配置）仅保存在 Electron `userData` 目录中，**绝不**向你的代码仓库或 `~/.claude`、`~/.codex` 等官方 Transcript 目录写入私有旁车文件或污染官方配置。

---

## 工程文档与贡献指南

| 你想了解 | 推荐入口 |
| --- | --- |
| 全部工程文档导航 | [文档总索引](docs/index.md) |
| 系统架构、所有权与数据边界 | [架构指南](docs/agent-architecture.md) |
| 多智能体跨项目会话编排契约 | [会话编排指南](docs/session-orchestration.md) |
| 开放式多 Agent 底座与新 Provider 接入 | [多 Agent 总体架构](docs/codehub/architecture.md) · [Provider 接入指南](docs/provider-onboarding-guide.md) |
| 会话身份一致性与异常恢复排障 | [会话陷阱与恢复](docs/session-pitfalls.md) |
| 本地构建与打包说明 | [构建与发布指南](docs/build-and-deploy.md) |
| 参与代码贡献与提交 PR | [贡献指南](CONTRIBUTING.md) |
| 安全漏洞披露 | [安全策略](SECURITY.md) |

## 仓库结构

```text
packages/agent/  面向 renderer、Electron 主进程与 preload 的共享多 Agent 核心与编排引擎
src/             宿主工作台壳层（Workbench 分屏、文档控制器、导航与首页视图）
electron/        桌面运行时、原生视图协调、项目独立终端与安装包构建配置
tests/           单元、架构边界契约、Golden 指标基线与 Electron 端到端冒烟测试
docs/            版本化工程架构文档与领域契约
```

## 许可证

本项目基于 [MIT License](LICENSE) 开源发布。
