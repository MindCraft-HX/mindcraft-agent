# Build & Deploy Guide

> 最后更新：2026-11-20
>
> 目标：让打包和部署流程可靠、可重复、不出错。Windows + macOS 双平台构建。

---

## 1. 项目打包架构

```
mindcraft-agent/
├── build/                  # electron-builder 配置
│   ├── builder.prod.json       # 生产 Windows 构建
│   ├── builder.prod.ios.json   # 生产 macOS 构建
│   ├── builder.beta.json       # 常规 Windows beta 构建（MindCraft-Agent）
│   ├── build.js                # 版本注入脚本（现状见 §2）
│   └── notarize.js             # macOS 公证
├── dist/                      # Vite 构建输出
├── electron/                  # Electron 主进程 + preload
├── packages/agent/            # 共享 Agent 核心
├── release/                   # Release Notes 存放（保留最近 5 个版本）
├── package.json               # 含 version 字段
└── vite.config.js             # Vite + vite-plugin-electron
```

### 构建链路

```
npm version → 手动更新 config.json & builder config → vite build → electron-builder → dist_electron/
  Windows 产物:
    ├── MindCraft-Agent Setup x.x.x.exe         (NSIS 安装包)
    ├── MindCraft-Agent Setup x.x.x.exe.blockmap (增量更新 map)
    └── latest.yml                               (auto-update 清单)
  macOS 产物:
    ├── MindCraft-Agent-x.x.x-arm64.dmg          (DMG 安装包)
    └── latest-mac.yml                            (auto-update 清单)
```

> **注意**：Windows 不再构建 zip 绿色免安装版（已移除，节约构建时间和存储空间）。

---

## 2. 构建类型与 build.js 现状（必读）

### 不要混用 beta 和正式版

| 场景 | 命令 / 配置 | 产品名 | appId | 更新清单 |
| --- | --- | --- | --- | --- |
| 常规 Windows beta | `npm run electron:build-beta-win` / `builder.beta.json` | `MindCraft-Agent` | `com.mindcraft.agent` | `beta.yml` |
| Windows 正式版 | `builder.prod.json` | `MindCraft-Agent` | `com.mindcraft.agent` | `latest.yml` |

日常所说的“打 beta 包”指 **常规 beta（`electron:build-beta-win`）**，不是去掉 beta 后缀的正式版。隔离的 Test 产品（`MindCraft-Agent-Test`）已于 2026-12-03 移除。

### build.js 现状

`build.js` 曾把 release notes 写成 `release-undefined.md`，该问题已于 2026-06-16 增加版本回退修复。当前 `--version` 参数本身不负责升版本；脚本优先读取 `npm_config_setv`，否则保留 `package.json` 中已有版本。因此：

1. 先按发布任务正确设置 `package.json` 与 `src/utils/config.json` 的版本。
2. 常规 beta 可直接使用 `npm run electron:build-beta-win`。
3. 正式版仍须提前创建对应的 `release/release-x.x.x.md` 并核对 `releaseNotesFile`；§3 的直接构建命令可用于显式执行正式版流程。
4. 构建后检查版本文件副作用，不得回滚任务前已存在的用户改动。

### 构建源与产物核验

- 如果交付内容仍在主工作区未提交，**主工作区当前源码就是构建源**。不得切换到只含已提交内容的 worktree 后直接打包。
- 如确需隔离构建目录，必须同步全部相关修改和未跟踪文件，并在构建前后核对源码哈希。
- 打包成功不等于交付成功。至少核验产品名、完整版本号、安装包哈希，以及本次修改的运行文件在 asar 内与交付源逐字节一致。
- 涉及运行链路的修复还须用本次打包应用执行真实验收；不得拿旧构建或其他配置的 E2E 结果替代。

### 打包 runbook（会话型打包，2026-12-21 起）

常规 beta 由专门的打包会话执行，规则如下（codeHub 分支同理）：

1. **全量门禁只在最终源码状态跑一次**：`npm test`、`npm run test:contract`、`npm run build`、`npm run test:e2e`，记录 HEAD 与日志，作为本次唯一全量测试证据。如果打包等待期间有核心源码修复合入（如 `a453ef5` 这类主进程改动），必须在最终 HEAD 上重新跑全量；纯文档提交不影响该证据。
2. **打包阶段只应有版本文件差异**：全量通过后，确认打包时只有 `package.json` / `package-lock.json` / `src/utils/config.json` 的版本变化（以及构建脚本去掉末尾换行的副作用，构建后按原样补回）。不再重复跑完整测试/E2E。
3. **产物核验**：asar 与工作区逐字节一致（`verify-asar.cjs`）、版本资源与更新清单一致、安装包大小与 sha256；用本次打包应用做隔离冒烟（不安装、不碰真实用户数据）。
4. **截图对照按变更范围**：只覆盖本轮 UI 变更与必要关键回归，不做无差别全量对照；差异逐项解释（瞬时状态需交叉轮次确认）。
5. **记录只写结果**：报告与打包记录只记事实、数字、证据链接，不重复流程日志。

生产包流程见 §4。

---

## 3. 构建命令速查

### 开发环境

```powershell
npm run dev           # 启动 Vite dev server + Electron（端口 16288）
npm run electron      # 用已构建的 dist/ 启动 Electron（调试用）
```

### 常规 beta 包（Windows）

```powershell
# 先将 package.json 与 src/utils/config.json 设置为同一个完整 beta 版本
npm run electron:build-beta-win
# 产物：MindCraft-Agent Setup x.x.x-beta.N.exe + blockmap + beta.yml
```

`electron:build-beta`（隔离的 Test 产品 `MindCraft-Agent-Test`）已于 2026-12-03 移除；macOS 只保留 `electron:build-prod-ios`。

### 生产包（Windows）

```powershell
# 1. 升版本
npm version x.x.x --no-git-tag-version
# 手动更新 src/utils/config.json 中 version
# 手动更新 build/builder.prod.json 中 releaseNotesFile

# 2. 构建
npx cross-env NODE_ENV=production NODE_PLATFORM=WIN npx vite build --mode prod
npx electron-builder --config=./build/builder.prod.json
```

### 生产包（macOS）

```powershell
# 在 macOS 上执行：
# 1. 升版本（同 Windows 步骤 1，已通过 git 同步）
#    build/builder.prod.ios.json 的 releaseNotesFile 也需更新

# 2. 构建
npx cross-env NODE_ENV=production NODE_PLATFORM=IOS npx vite build --mode prod
npx electron-builder --config=./build/builder.prod.ios.json --mac
```

> macOS 构建需要 Xcode + Apple Developer 签名证书 + `build/notarize.js` 中的 Apple ID。

---

## 4. 版本发布流程（双平台）

### Step-by-step

```
1. 检查待发布 commit
   git log --oneline <上次打包的 commit>..HEAD
   按 §8 规则筛选用户可感知的变更

2. 写 release notes
   → 创建 release/release-x.x.x.md
   → 纯文本中文，格式见 §8

3. 升版本号
   npm version x.x.x --no-git-tag-version
   手动更新 src/utils/config.json → "version": "x.x.x"
   手动更新 build/builder.prod.json → releaseNotesFile
   手动更新 build/builder.prod.ios.json → releaseNotesFile

4. Windows 构建
   npx cross-env NODE_ENV=production NODE_PLATFORM=WIN npx vite build --mode prod
   npx electron-builder --config=./build/builder.prod.json

5. macOS 构建（在 Mac 上执行）
   npx cross-env NODE_ENV=production NODE_PLATFORM=IOS npx vite build --mode prod
   npx electron-builder --config=./build/builder.prod.ios.json --mac

6. 发布到 COS
   # Windows（3 个文件）
   coscmd upload "dist_electron/MindCraft-Agent Setup x.x.x.exe" "MindCraft-Agent/installer/win/"
   coscmd upload "dist_electron/MindCraft-Agent Setup x.x.x.exe.blockmap" "MindCraft-Agent/installer/win/"
   coscmd upload "dist_electron/latest.yml" "MindCraft-Agent/installer/win/"

   # macOS（2 个文件，在 Mac 上执行）
   coscmd upload "dist_electron/MindCraft-Agent-x.x.x-arm64.dmg" "MindCraft-Agent/installer/mac/"
   coscmd upload "dist_electron/latest-mac.yml" "MindCraft-Agent/installer/mac/"

7. 清理旧版本（保留最新 5 个）
   # 查看当前 COS 版本列表
   coscmd list "MindCraft-Agent/installer/win/"
   coscmd list "MindCraft-Agent/installer/mac/"

   # 删除最旧的版本文件（每个平台保留 5 个版本）
   coscmd delete -y "MindCraft-Agent/installer/win/<最旧版本文件>"
   coscmd delete -y "MindCraft-Agent/installer/mac/<最旧版本文件>"

   # 删除本地最旧 release notes（保留 5 个）
   rm release/release-x.x.x.md

8. 提交代码
   git add build/builder.prod.json build/builder.prod.ios.json package.json src/utils/config.json release/release-x.x.x.md release/<删除的旧版本>.md
   git commit -m "chore: bump version to x.x.x + release notes + clean old releases"

9. 清理工作区
   git restore package-lock.json
   git status  # 确认 clean

10. 推送到远程
    git push origin develop
```

### COS 目录结构（各平台保留 5 个版本）

```
MindCraft-Agent/installer/
├── win/
│   ├── MindCraft-Agent Setup 1.2.7.exe
│   ├── MindCraft-Agent Setup 1.2.7.exe.blockmap
│   ├── MindCraft-Agent Setup 1.2.8.exe
│   ├── MindCraft-Agent Setup 1.2.8.exe.blockmap
│   ├── MindCraft-Agent Setup 1.2.9.exe
│   ├── MindCraft-Agent Setup 1.2.9.exe.blockmap
│   ├── MindCraft-Agent Setup 1.2.10.exe
│   ├── MindCraft-Agent Setup 1.2.10.exe.blockmap
│   ├── MindCraft-Agent Setup 1.2.11.exe
│   ├── MindCraft-Agent Setup 1.2.11.exe.blockmap
│   └── latest.yml
└── mac/
    ├── MindCraft-Agent-1.2.10-arm64.dmg
    ├── MindCraft-Agent-1.2.11-arm64.dmg
    ├── MindCraft-Agent-1.2.12-arm64.dmg
    ├── MindCraft-Agent-1.2.13-arm64.dmg
    ├── MindCraft-Agent-1.2.14-arm64.dmg
    └── latest-mac.yml
```

> **规则**：每个平台只保留最新 5 个版本的安装文件。每次发布新版本后，删除最旧的文件和 blockmap。本地 `release/` 目录也只保留最近 5 个版本的 release notes。

### latest.yml / latest-mac.yml 结构

```yaml
version: 1.2.11
files:
  - url: MindCraft-Agent Setup 1.2.11.exe
    sha512: qXsH8ktvhs+8PCPXSpwTIQkaYmxo...
    size: 208329408
path: MindCraft-Agent Setup 1.2.11.exe
sha512: qXsH8ktvhs+8PCPXSpwTIQkaYmxo...
releaseNotes: |
  修复会话标题持久化问题...
releaseDate: '2026-07-17T12:00:00.000Z'
```

---

## 5. 输出文件清单

构建完成后 `dist_electron/` 目录应包含：

**Windows：**
```
dist_electron/
├── MindCraft-Agent Setup x.x.x.exe             # NSIS 安装包
├── MindCraft-Agent Setup x.x.x.exe.blockmap     # 增量更新 map
├── latest.yml                                   # auto-update 清单
├── builder-debug.yml                            # electron-builder 调试日志
└── win-unpacked/                                # 解包目录（调试用，可删除）
```

**macOS：**
```
dist_electron/
├── MindCraft-Agent-x.x.x-arm64.dmg              # DMG 安装包
├── latest-mac.yml                                # auto-update 清单
├── builder-debug.yml                            # electron-builder 调试日志
└── mac-arm64/                                   # 解包目录（调试用）
```

### 文件大小参考

| 文件 | 大小 | 说明 |
|------|------|------|
| Win Setup exe | ~208MB | NSIS 压缩安装包 |
| Win blockmap | ~240KB | 增量更新数据 |
| Win latest.yml | ~1-2KB | 文本文件 |
| Mac DMG | ~155MB | DMG 安装包 |
| Mac latest-mac.yml | ~1-2KB | 文本文件 |

---

## 6. 图标要求

| 文件 | 用途 | 尺寸 |
|------|------|------|
| `dist/logo-white.png` | Windows 应用图标 + 安装包图标 | 256×256 或更高 |
| `dist/logo-white-64.png` | 系统托盘图标 | 64×64 |
| `public/logo-app-ios-white.icns` | macOS 应用图标 | 1024×1024 |

### Windows 图标缓存

Windows 对安装包图标有激进缓存。清除方法：

```powershell
ie4uinit.exe -show  # 推荐
# 或重启资源管理器
taskkill /f /im explorer.exe && start explorer.exe
```

---

## 7. 自测清单

每次打包后执行以下检查：

- [ ] `npm run dev` 正常启动
- [ ] 安装包图标是白色 logo
- [ ] 安装后 exe 图标是白色
- [ ] `latest.yml` / `latest-mac.yml` 版本号 = package.json 版本号
- [ ] `latest.yml` / `latest-mac.yml` releaseNotes 内容正确
- [ ] auto-update URL 指向正确地址
- [ ] 安装包文件名格式正确
- [ ] COS 各平台只保留最新 5 个版本
- [ ] 本地 `release/` 目录只保留 5 个 release notes
- [ ] 下载更新后"退出并安装更新"正常（非隐藏到托盘）

---

## 8. Release Notes 模板

> ⚠️ **写 release notes 之前必读这些规则：**
>
> **格式要求：**
> 1. 纯文本格式，不要用 Markdown（系统信息提示渲染不了 MD）。
> 2. 不要写内部任务编号，用用户能理解的语言描述变化。
>
> **内容过滤规则（以下内容一律不写入）：**
> 3. **不要写内部实现机制** — 重构、架构调整等。
> 4. **不要写测试/日志/诊断** — 单元测试、诊断日志等。
> 5. **不要写文档更新** — README、TODO、设计文档等。
> 6. **不要写构建/工程改动** — chore、build script 修改等。
>
> **筛选方法：逐条问自己——"用户用了新版本后，能感知到这个变化吗？" 不能感知的，删掉。**

```text
MindCraft-Agent v{版本号} 更新日志

功能新增
- {用户能感知的新功能}

功能改进
- {用户能感知的体验优化}

问题修复
- {用户能感知的 bug 修复}
```

### 示例（v1.2.11）

```text
MindCraft-Agent v1.2.11 更新日志

问题修复
- 修复会话标题持久化问题：用户重命名会话标题后，应用重启不再丢失自定义标题
- 优化应用退出流程：退出时确保数据库完整持久化，避免数据丢失
- 修复 CodeHub 标签页溢出布局问题，改进标签栏在大量标签时的显示和滚动体验
- 修复切换会话标签页时 Git 状态未及时刷新的问题，支持强制刷新 Git 分支和变更信息
```

---

## 9. 常见问题

### Q: 构建报 `releaseNotesFile 'release/release-undefined.md' not found`

**原因**：历史版本的 `build.js` 缺少版本回退，或当前版本 / releaseNotesFile 配置错误。

**修复**：先核对 `package.json`、`src/utils/config.json` 与 `releaseNotesFile` 的版本一致，并确保对应 release notes 文件存在。常规 beta 使用 `electron:build-beta-win`；正式版按 §3 显式构建。

### Q: 安装包图标是彩色的

**原因**：Windows 图标缓存。

**修复**：见 §6 图标缓存清除。

### Q: 下载完成后"退出并安装更新"失败

**原因**：旧版本主窗口 close 事件被拦截隐藏到托盘，安装器启动时旧应用仍占用安装目录。

**修复**：`install-update` IPC 调用前设置退出状态，确保 close handler 放行，销毁 tray 和快捷键。

### Q: 包体太大怎么办

**已知体积分析**：
- Electron 运行时 ~80MB（不可减少）
- Native addon 已打入包体
- 已移除 zip 目标，不再构建绿色免安装版

如需进一步优化，考虑 vendors 文件夹外挂按需下载。

### Q: macOS 构建失败

macOS 构建需要：
1. macOS 系统 + Xcode Command Line Tools
2. 有效的 Apple Developer 签名证书
3. `build/notarize.js` 中的 Apple ID + App-Specific Password

如果缺少签名证书，可以临时移除 `afterSign` 配置进行测试构建。
