# Workbench Phase 3 真机验收清单（VITE_WORKBENCH_UI=1）

> 对应设计 docs/workbench-split-and-terminal.md 第 905/908 行完成条件中唯一的用户项。
> 自动化基线（已通过）：npm test 435+179 / test:contract 715 / build / e2e 19。
> 验收对象：feature/workbench 分支最新提交。
> 每项通过打 `[x]`；失败在项下记录现象 + 复现步骤，反馈后按边界修复。

## 启动方式

```bash
# 推荐（跨 shell，等价于 VITE_WORKBENCH_UI=1 npm run dev）
npm run dev:workbench

# 或手动设 flag —— Git Bash
VITE_WORKBENCH_UI=1 npm run dev
:: CMD
set VITE_WORKBENCH_UI=1 && npm run dev
```

注意：flag 是**构建期常量**（`VITE_WORKBENCH_UI === "1"` 才生效），改 flag 必须重启 vite，热更新不生效。不带 flag 启动（裸 `npm run dev`）即为旧 UI（用于 flag 关闭回归与迁移准备）。

## A. Agent 域（P3-5b）

- [ ] A1 CodeHub external 渲染正常，全窗口只有一条组合 tab strip（无双层 tab 条）
- [ ] A2 项目 tab 激活 / 关闭 / "+" 打开 Agent picker
- [ ] A3 切首页 / 其他路由往返：CodeHub 实例保持（composer 草稿不丢、运行中任务不断）

## B. 文档域（P3-5d）

- [ ] B1 打开文档（picker / 拖入 / 聊天链接 / 首页卡片）→ tab 标题、脏点投影正确
- [ ] B2 dirty 关闭确认：确认 = 丢弃 / 取消 = 中止
- [ ] B3 外部变更：干净文档静默重载；脏文档弹冲突提示
- [ ] B4 document:home 工具栏作用于最近 active 的文档 surface
- [ ] B5 分屏时 Ctrl+S 只保存聚焦侧 surface（hidden 不抢快捷键）

## C. 导航 typed intent（P3-6a）

- [ ] C1 侧栏点击文档 / 简易对话 → 整区切换，不自动分屏
- [ ] C2 外部链接 / 文档链接打开 → 正确 item 激活

## D. openDocTabs 迁移（P3-6b + R3/R4，重点）

- [ ] D1 迁移准备：不带 flag 启动旧 UI，开 2–3 个 md 文档，关 app
- [ ] D2 带 flag 启动 → 旧 tab 迁移为 workbench 文档 item
- [ ] D3 重启不重复迁移；关掉全部文档再重启不"复活"
- [ ] D4 不带 flag 回滚 → mdViewer 空启动，不报错、不恢复旧 tab
- [ ] D5（R4 屏障）回滚后在旧 UI 开 / 关文档（legacy 覆写 openDocTabs）→ 再带 flag 启动 → 不重新迁移

## E. 分屏与跨栏移动（P3-7a/6d + R8）

- [ ] E1 拖 tab 到空 secondary drop target → 分屏
- [ ] E2 跨栏移动编辑中的文档 / 正在输出的 agent → 不重挂载、不丢 dirty、不打断流式输出
- [ ] E3 腾空 group 自动合并回单栏
- [ ] E4（R8）primary 仅剩一个 tab 时不亮 secondary drop target；强制触发移动则 ElMessage 提示"主面板至少需要保留一个标签页"
- [ ] E5 agent cluster 拖拽排序生效，重启后顺序保持

## F. 窄屏 parked（P3-7b + R6）

- [ ] F1 窗口拖窄（< 2×320px）→ secondary 折叠，primary 占满
- [ ] F2 恢复宽度 → secondary 原位恢复，归属不改写
- [ ] F3 折叠状态下导航命中 parked item → 提升到 primary 显示
- [ ] F4（R6）拖动 splitter 的同时把窗口拖窄 → 拖拽正确取消，分栏不冻结

## G. 上限提示（P3-7c + R3）

- [ ] G1 开满 16 个文档再开 → 明确提示；开满 20 个 item → 明确提示（不静默拒绝）

## H. 快捷键（P3-7d + R7）

- [ ] H1 Ctrl+W：agent tab 关当前 CodeHub 项目；dirty 文档弹确认；chat / document-home hide
- [ ] H2（R7）长按 Ctrl+W 只关一个 tab（不随自动重复连关）
- [ ] H3 hidden / parked surface 不响应 Ctrl+W / Ctrl+S

## I. 持久化与退出

- [ ] I1 重启后布局恢复：分屏比例、激活 tab、文档懒开
- [ ] I2 dirty 文档存在时退出 app → 逐个确认，取消任一则中止退出

## J. flag 关闭回归（旧 UI 不受影响）

- [ ] J1 不带 flag 启动（默认）→ 旧路由整页 UI 行为完全不变

## 建议执行顺序

1. 先 J1：确认默认路径（flag 关）完全不受影响
2. D 组迁移五连：需要新旧 UI 交替启动，一次跑完（D1→D5 顺序即操作顺序）
3. 带 flag 启动，按 A → B → C → E → F → G → H → I 顺序过

## 验收通过后

1. openDocTabs legacy 写路径删除 + flag 移除（独立边界，禁止长期双实现）
2. 设计文档 docs/workbench-split-and-terminal.md 状态回写
