# 打包 Runbook（唯一权威）

> 范围：常规 Windows beta / codeHub 分支 beta 的会话型打包。正式版流程见 `docs/build-and-deploy.md` §4。
> 原则：**同源测试证据复用 + 打包增量验收**。本文只写规则，报告只写结果，不重复流程。

## 1. 测试证据

- **最终源码 HEAD 的完整测试只跑一次**：`npm test`、`npm run test:contract`、`npm run build`、`npm run test:e2e`，记录 commit / 命令 / 日志，作为本次唯一全量测试证据。
- **`test:e2e` 每轮只跑一次**：非失败排查不得无理由跑两遍；只有失败排查或 flaky 复现才允许单独重跑。
- **同源复用**：打包前若除版本文件外源码与已测 HEAD 完全一致（可用 `git diff` 核对），则复用 `npm test` / `test:contract` / `test:e2e` 结果，不机械重跑。
- **有源码改动按影响面补测**：公共底座 / 启动 / IPC / 布局等核心改动才重新全量；局部改动跑关联测试即可；纯文档提交不影响已测证据。
- **失败只重跑失败项及必要关联项**，不为“求绿”改测试或产品代码。

## 2. 打包必做（不因复用而省）

1. 升版本：`package.json` / `package-lock.json` / `src/utils/config.json` 三处一致（行尾保持原样）。
2. `npm run electron:build-beta-win` 构建安装包；构建去掉的末尾换行按原样补回。
3. 产物核验：asar 与工作区逐字节一致（`verify-asar.cjs`）、版本资源与 `wb.yml` 一致、安装包大小与 sha256。
4. 隔离环境打包版关键冒烟（不安装、不碰真实用户数据）：主窗口加载、应用版本正确。

## 3. 截图按需

- 无 UI 改动：不做 69 张全量对照。
- 有 UI 改动：只截涉及页面 + 必要关键回归（`capture-ui-baseline.cjs --providers` / `--themes` 限定范围）。
- 大型 UI 验收才全量。差异逐项解释；瞬时状态需交叉轮次确认。

## 4. 记录

- 报告与 `migration-plan` 附录只记录结果（提交号、门禁数字、产物路径/大小/sha256、asar、截图、增量验收），并链接本 runbook，不重复流程。
- 旧安装包按惯例归档 `dist_electron/archive/`；不上传 COS、不发布、不安装。

## 5. 派发模板（精简）

```
打包 {版本号}：分支 {branch}，HEAD {commit}。
变更范围：{一句话，或“沿用已测 HEAD”}。
特殊注意：{无 / 锁屏剪贴板 / 等待某修复合入等}。
按 docs/codehub/packaging.md 执行。
```

打包会话收到上述模板后按本文执行，不再每次复制整篇流程。
