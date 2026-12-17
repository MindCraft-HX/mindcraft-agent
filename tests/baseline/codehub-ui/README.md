# codeHub 界面基线（迁移阶段 0）

> 建立日期：2026-12-17。记录见 `docs/codehub/migration-plan.md` 附录 E.4。
> 这里保存的是**迁移前**四家 Agent 的真实窗口截图清单与对照报告。截图本身在 `docs/local/baseline/phase0-ui/<名字>/`（本地证据目录，不进 git），清单里的 `file` 是相对该子目录的路径。

## 目录

| 路径 | 内容 |
| --- | --- |
| `wt-before/` | 工作区开发态（阶段 0 起点的工作区 + `npm run build` 产物）：`manifest.json`（暗色 + 亮色共 94 张）、`capture-summary.json` |
| `wb3/` | 打包产物 `dist_electron/win-unpacked/MindCraft-Agent.exe`（1.4.9-wb.3，sha256 `c5e6498f16f9524cdff11463cecbe832f44d8e9c422b17574ecd85ec9237a8c7`）：同上 |
| `wt-after/` | 同一工作区在“设置页 + 输入框”界面改造**之后**的采集（迁移方案 E.8）：`manifest.json`、`capture-summary.json` |
| `wb4/` | 打包产物 `1.4.9-wb.4`（`dist_electron/win-unpacked/MindCraft-Agent.exe`，sha256 记在清单的 `environments.dark.packed`）的采集，迁移方案 E.11：同上 |
| `compare-wt-repeat.json` | 开发态两次独立采集的逐张对照（可重复性） |
| `compare-wb3-repeat.json` | 打包产物两次独立采集的逐张对照（只有暗色可比，原因见迁移方案 E.4） |
| `compare-wt-vs-wb3.json` | 开发态对打包产物的逐张对照 |
| `compare-wt-before-vs-after.json` | 界面改造前（`wt-before`）对改造后（`wt-after`）的逐张对照 |
| `compare-wt-after-vs-wb4.json` | 改造后的工作区（`wt-after`）对打包 wb.4 的逐张对照 |

`manifest.json` 每张截图记录：`id`（`主题/Agent/序号-状态`）、`file`、`sha256`、`bytes`、`facts`（截图时刻从 DOM 读取的结构事实，已把沙箱 / 用户目录 / 临时目录替换成 `<SANDBOX>` `<HOME>` `<TMP>`）、`volatileTextMasked`（截图前改写的时间文本节点数）、`staleSuspect`（可疑陈旧帧）。另有 `environment`、`normalizations`、`observations`、`providerSeeds`（占位渠道，`.invalid` 域名）、`errors`。`environment` 里的沙箱位置、二进制路径和 `scan` 里的会话文件路径也只用占位符（`<SANDBOX_PROJECT_DIR>`、`<HOME_DIR>` 是 Claude CLI 编码后的目录名）或相对仓库的路径，清单里不出现本机用户名。

## 状态清单（每个主题 47 张）

- 共享 3：`home`、`agent-picker`、`settings-layout`
- Claude Code 13、Codex 13：`project-placeholder`、`history-session`、`composer-unconfigured`、`slash-popup`、`model-picker`、`composer-draft`、`settings-unconfigured`、`settings-configured`、`settings-edit-dialog`、`settings-add-dialog`、`settings-delete-confirm`、`composer-configured`、`model-picker-configured`
- Antigravity 9、WorkBuddy 9：同上去掉 `history-session`、`slash-popup`、`model-picker`、`model-picker-configured`

## 采集条件

- Electron 36.9.2 / Chrome 136.0.7103.177，视口 1220×916（CSS 像素），DPR 2，界面语言 zh-CN，主题 dark 与 light（blue / brown 未采）。
- 每个主题独立启动一次应用；用户数据目录、HOME / USERPROFILE 都指向 `%TEMP%\mindcraft-ui-baseline` 下每次重建的沙箱；渠道凭据全部是占位字符串。
- 种子：一条合成的 Claude Code transcript（`tests/fixtures/claude/transcript-baseline.jsonl` 的构造函数生成，日期改为采集当天）和一条合成的 Codex rollout（同 `tests/fixtures/codex/`）。Claude Code / Codex 的项目面板状态直接写 `userData/*-panel-state.json`，因为两家的“选择目录” IPC 会弹真实的系统对话框。
- 为了让截图可重复，采集时做了四项只影响显示的处理（都写在 manifest 的 `normalizations` 里）：删除 E2E 钩子写入沙箱的 `~/.claude/settings.json`；注入样式隐藏文本光标；每张截图前把指针合成移动到右下角（消除真实鼠标造成的悬停）；把侧栏条目里的时间文本改写成 `00:00`（它取自文件修改时间 / 草稿创建时刻）。
- 每张截图都有“画面新鲜”的正向证明：截图前在视口左上角放一个带随机颜色的 4×4 标记，拍到标记出现、再移除标记拍到它消失，才采用。被遮挡窗口的 `capturePage()` 会返回旧画面，“连拍到稳定”兜不住。

## 重新采集与对照

```bash
npm run build                                   # 开发态采集读取 dist/
node tests/e2e/capture-ui-baseline.cjs capture --out test-results/ui-baseline/<名字> --label <名字>
node tests/e2e/capture-ui-baseline.cjs capture --out <目录> --bin dist_electron/win-unpacked/MindCraft-Agent.exe
node tests/e2e/capture-ui-baseline.cjs compare docs/local/baseline/phase0-ui/wt-before <目录> --report <报告.json>
```

`compare` 的判定：`identical`（逐字节相同）、`same-pixels`（字节不同但没有像素超出容差）、`clock-noise`（只有时钟类文本不同且像素变化 ≤ 0.02%）、`differs`、`missing-*`；只有 `differs` 与 `missing` 让退出码非 0。截图目录需要与 `manifest.json` 放在一起（`docs/local/baseline/phase0-ui/<名字>/` 已经是这样）。

## 怎么读对照结果

- 同一产物两次采集：Claude Code / Codex / 共享界面逐字节一致；差异只应出现在已知有异步状态的地方（manifest 的 `observations` 会记录）。
- 开发态对打包 wb.3：Claude Code 26 张、Codex 26 张、共享 6 张全部一致；Antigravity、WorkBuddy 各 18 张全部不同，因为工作区里这两个面板的源码在 wb.3 打包之后又改过（迁移方案附录 A.3）。
- 迁移某一家之后重新采集，与这里的 `wt-before` 做 `compare`：`differs` 的每一行都要能解释，`structuralDiffs` 给出变化的事实路径。
- 界面改造（迁移方案 E.8）之后，同一工作区的对照基准改为 `wt-after`：改造前后的 94 张里 86 张不同、8 张逐字节一致。一致的 8 张是两种主题下的首页和 Claude Code 的项目占位页 / 历史会话页 / 未配置设置页——Claude Code 自己的输入框没有改，这几张画面里没有被改动的部分。
- 打包 wb.4 对改造后的工作区：94 张里 92 张逐字节一致，Antigravity、WorkBuddy 也是（第一次在打包形态下与开发态一致）。不同的是两种主题的首页，只差版本号（`v1.4.9-wb.3` → `v1.4.9-wb.4`）。

修改 `tests/e2e/capture-ui-baseline.cjs` 的采集流程、状态清单或截图处理方式后，这份基线需要整体重采，不能新旧混比。
