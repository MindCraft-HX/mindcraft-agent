'use strict';

/**
 * T196 E2E smoke hook — injected conditionally when MINDCRAFT_E2E_TEST is set.
 *
 * This module does NOT affect production behavior. It is only activated
 * by the E2E test harness via env vars and writes a readiness signal file
 * once the main window has loaded and the preload bridge is confirmed.
 *
 * Related: tests/e2e/smoke-boot.cjs
 */

const fs = require('fs');
const path = require('path');
const http = require('http');

function installE2EHook(win, deps = {}) {
  const mode = process.env.MINDCRAFT_E2E_TEST;
  const readyFile = process.env.MINDCRAFT_E2E_READY_FILE;

  if (!mode || !readyFile) {
    return; // Not in E2E mode — no-op
  }

  console.log('[e2e] E2E mode active:', mode);

  // Disable tray in E2E mode to avoid dangling tray icons
  // (handled by MINDCRAFT_E2E_NO_TRAY check in main.js)

  // ── Phase 0: Boot readiness signal ──

  async function emitReady() {
    try {
      const route = await win.webContents.executeJavaScript(
        'location.hash || "#/main/home"'
      );

      const preloadKeys = await win.webContents.executeJavaScript(
        'window.electronAPI ? Object.keys(window.electronAPI).sort() : []'
      );

      const hasPreloadBridge = await win.webContents.executeJavaScript(
        'typeof window.electronAPI !== "undefined"'
      );

      // ── Phase 1: IPC contract smoke ──
      let pingOk = hasPreloadBridge, providerCount = -1;
      try {
        const pcResult = await win.webContents.executeJavaScript(`
          (async () => {
            try {
              const api = window.electronAPI;
              if (!api) return { count: -1 };
              const fn = api.claudeGetProviders || api.codexGetProviders;
              if (!fn) return { count: -1 };
              const data = await fn();
              return { count: data?.providers?.length ?? 0 };
            } catch (e) { return { count: -1, error: e.message }; }
          })()`);
        providerCount = pcResult.count;
      } catch (e) { console.error('[e2e] Phase 1 error:', e.message); }

      // ── Phase 2: Settings boundary ──
      let settingsLoaded = false, settingsKeys = [];
      let appVersion = null, diagnosticsEnabled = null;
      try {
        const allSettings = await win.webContents.executeJavaScript(`
          (async () => {
            try { return await window.electronAPI?.getSetting?.(null); }
            catch (e) { return null; }
          })()`);
        settingsLoaded = allSettings !== null && typeof allSettings === 'object';
        settingsKeys = settingsLoaded ? Object.keys(allSettings) : [];

        appVersion = await win.webContents.executeJavaScript(`
          (async () => {
            try { return await window.electronAPI?.getAppVersion?.(); }
            catch (e) { return null; }
          })()`);

        const diag = await win.webContents.executeJavaScript(`
          (async () => {
            try { return await window.electronAPI?.getDiagnosticsEnabled?.(); }
            catch (e) { return null; }
          })()`);
        diagnosticsEnabled = diag?.enabled ?? null;
      } catch (e) { console.error('[e2e] Phase 2 error:', e.message); }

      // ── Phase 3: Session restore ──
      // Scan seeded data (see smoke-boot.cjs seed step).
      // Since HOME/USERPROFILE are overridden, os.homedir() points to the
      // temp home dir where we seeded .claude/projects/ and .codex/sessions/.
      let claudeSessionsCount = -1, codexSessionsCount = -1;
      let claudeSeededCount = -1, codexSeededCount = -1;
      const seedCwd = process.env.MINDCRAFT_E2E_SEED_CWD || '';
      const seedCodexCwd = process.env.MINDCRAFT_E2E_SEED_CODEX_CWD || '';

      try {
        // Scan empty directory inside isolated home dir for fresh-userData check.
        // Do NOT use os.tmpdir() — it's the system-wide temp dir and may
        // contain sessions from other E2E runs or apps, making the assertion fragile.
        const homeDir = process.env.HOME || process.env.USERPROFILE || require('os').homedir();
        const emptyScanDir = path.join(homeDir, '.mindcraft-e2e-empty-scan');
        claudeSessionsCount = await win.webContents.executeJavaScript(`
          (async () => {
            try {
              const api = window.electronAPI;
              if (!api?.claudeScanProjectsSessions) return -1;
              const sessions = await api.claudeScanProjectsSessions(${JSON.stringify(emptyScanDir)});
              return Array.isArray(sessions) ? sessions.length : -1;
            } catch (e) { return -1; }
          })()`);

        codexSessionsCount = await win.webContents.executeJavaScript(`
          (async () => {
            try {
              const api = window.electronAPI;
              if (!api?.codexListSessionsByCwd) return -1;
              const sessions = await api.codexListSessionsByCwd(${JSON.stringify(emptyScanDir)});
              return Array.isArray(sessions) ? sessions.length : -1;
            } catch (e) { return -1; }
          })()`);

        // Scan seeded project dir
        if (seedCwd) {
          claudeSeededCount = await win.webContents.executeJavaScript(`
            (async () => {
              try {
                const api = window.electronAPI;
                if (!api?.claudeScanProjectsSessions) return -1;
                const sessions = await api.claudeScanProjectsSessions(${JSON.stringify(seedCwd)});
                return Array.isArray(sessions) ? sessions.length : -1;
              } catch (e) { return -1; }
            })()`);
        }

        if (seedCodexCwd) {
          codexSeededCount = await win.webContents.executeJavaScript(`
            (async () => {
              try {
                const api = window.electronAPI;
                if (!api?.codexListSessionsByCwd) return -1;
                const sessions = await api.codexListSessionsByCwd(${JSON.stringify(seedCodexCwd)});
                return Array.isArray(sessions) ? sessions.length : -1;
              } catch (e) { return -1; }
            })()`);
        }
      } catch (e) { console.error('[e2e] Phase 3 error:', e.message); }

      // ── Phase 4: Provider CRUD smoke ──
      let providerRoundtripOk = false;
      let providerCrudDetail = { initialCount: -1, afterWriteCount: -1, afterDeleteCount: -1 };
      try {
        const crud = await win.webContents.executeJavaScript(`
          (async () => {
            const detail = { initialCount: -1, afterWriteCount: -1, afterDeleteCount: -1 };
            try {
              const api = window.electronAPI;
              const mockProviders = [{ name: 'e2e_smoke', key: 'sk-mock', url: 'https://mock.example.com' }];

              // Use CodeX provider CRUD only.
              // Claude provider persistence can sync official ~/.claude/settings.json
              // and would pollute the developer's real runtime during E2E.
              const getFn = api?.codexGetProviders;
              const setFn = api?.codexSetProviders;
              if (!getFn || !setFn) return { ok: false, detail, error: 'No codex provider API available' };

              const initial = await getFn();
              detail.initialCount = initial?.providers?.length ?? 0;

              let writeResult = await setFn({ providers: mockProviders, activeIdx: 0 });
              if (!writeResult?.ok) return { ok: false, detail, error: 'write failed' };

              const afterWrite = await getFn();
              detail.afterWriteCount = afterWrite?.providers?.length ?? 0;

              const delResult = await setFn({ providers: [], activeIdx: -1 });
              const afterDelete = await getFn();
              detail.afterDeleteCount = afterDelete?.providers?.length ?? 0;

              return { ok: detail.afterWriteCount === 1 && detail.afterDeleteCount === 0, detail };
            } catch (e) { return { ok: false, detail, error: e.message }; }
          })()`);
        providerRoundtripOk = crud?.ok === true;
        if (crud?.detail) providerCrudDetail = crud.detail;
      } catch (e) { console.error('[e2e] Phase 4 error:', e.message); }

      // ── Phase 2b: Settings sanitizer ──
      // Verify that MindCraft-owned fields are stripped from
      // ~/.claude/settings.json during write (sanitizeClaudeSettingsForWrite).
      //
      // Flow: deliberately pollute settings.json → trigger sanitizer write →
      // verify pollution is removed and SDK fields are preserved.
      let sanitizerOk = false;
      let sanitizerDetail = {};

      try {
        const homeDir = process.env.HOME || process.env.USERPROFILE || require('os').homedir();
        const claudeDir = path.join(homeDir, '.claude');
        if (!fs.existsSync(claudeDir)) fs.mkdirSync(claudeDir, { recursive: true });
        const settingsPath = path.join(claudeDir, 'settings.json');

        // 1. Simulate pollution: write MindCraft-owned fields into settings.json
        const polluted = {
          model: 'sonnet',
          skipWebFetchPreflight: true,
          gitMirrorUrl: 'https://e2e-pollution.example.com',
          memoryInjectMode: 'none',
          permissionPolicy: 'ask',
        };
        const polluteTmp = settingsPath + '.pollute.tmp';
        fs.writeFileSync(polluteTmp, JSON.stringify(polluted, null, 2), 'utf8');
        fs.renameSync(polluteTmp, settingsPath);

        // 2. Trigger sanitizer via claudePatchSettingsJson (harmless patch)
        const patchResult = await win.webContents.executeJavaScript(`
          (async () => {
            try {
              const api = window.electronAPI;
              if (!api?.claudePatchSettingsJson) return 'no-api';
              const r = await api.claudePatchSettingsJson({ model: 'sonnet' });
              return r?.ok ? 'ok' : 'fail';
            } catch (e) { return 'error:' + e.message; }
          })()`);

        // 3. Read settings.json after sanitizer write
        let settingsAfter = {};
        try {
          if (fs.existsSync(settingsPath)) {
            settingsAfter = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
          }
        } catch (_) {}

        const hasGitMirror = 'gitMirrorUrl' in settingsAfter;
        const hasMemoryInject = 'memoryInjectMode' in settingsAfter;
        const hasPermissionPolicy = 'permissionPolicy' in settingsAfter;
        const modelPreserved = settingsAfter.model === 'sonnet';
        const skipWebFetchPreserved = settingsAfter.skipWebFetchPreflight === true;

        sanitizerDetail = {
          hasGitMirrorUrl: hasGitMirror,
          hasMemoryInjectMode: hasMemoryInject,
          hasPermissionPolicy: hasPermissionPolicy,
          modelPreserved,
          skipWebFetchPreserved,
          patchResult,
        };
        sanitizerOk = !hasGitMirror && !hasMemoryInject && !hasPermissionPolicy
          && modelPreserved && skipWebFetchPreserved;
      } catch (e) {
        sanitizerDetail = { error: e.message };
      }

      // ── Phase 5: Terminal roundtrip（设计 6.x 真机链路）──
      // 沙箱视图加载 → grant/token → utility 宿主 spawn 真 PTY →
      // 字节级 echo 往返（view↔main↔host↔PTY）→ kill 回收。
      let terminalOk = false;
      let terminalDetail = {};
      try {
        const homeDir = process.env.HOME || process.env.USERPROFILE || require('os').homedir();
        const { registerOpenedWorkspace } = require('./workbench/workspaceAccess');
        const broker = deps.terminalBroker;
        const entry = registerOpenedWorkspace({ cwd: homeDir, label: 'e2e-home', source: 'e2e-terminal' });
        const workspaceKey = entry && entry.workspaceKey;
        const viewId = `terminal-view-win-${win.webContents.id}`;
        const readState = () => {
          try { return broker.getViewState(viewId); } catch (_) { return { terminals: [] }; }
        };
        const sleep = ms => new Promise(r => setTimeout(r, ms));

        // 1. ensure view（渲染端真实控制面 → 沙箱 WebContentsView 加载）
        let viewReady = false;
        let viewEpoch = 0;
        for (let i = 0; i < 20 && !viewReady; i += 1) {
          const st = await win.webContents.executeJavaScript(
            '(async () => window.electronAPI.terminalEnsureView())()');
          if (st && st.status === 'ready') { viewReady = true; viewEpoch = st.viewEpoch; }
          else await sleep(500);
        }
        terminalDetail.viewReady = viewReady;

        if (viewReady && workspaceKey && broker) {
          // 1b. 视图可见化：隐藏视图 rAF 节流，xterm 不渲染——可见化同时
          // 覆盖 visibility/bounds 控制面链路。
          await win.webContents.executeJavaScript(`(async () => {
            const api = window.electronAPI;
            await api.terminalSetBounds({ viewEpoch: ${viewEpoch}, visibilityRevision: 1, bounds: { x: 0, y: 500, width: 900, height: 300 } });
            return api.terminalSetVisibility({ viewEpoch: ${viewEpoch}, visibilityRevision: 2, factors: { dockOpen: true } });
          })()`);
          // 2. 新建终端（grant → view 内 create → host spawn）
          const grant = await win.webContents.executeJavaScript(
            `(async () => window.electronAPI.terminalNew({ requestId: 'e2e-t1', workspaceKey: ${JSON.stringify(workspaceKey)} }))()`);
          terminalDetail.grantStatus = grant && grant.status;

          // 3. 等 spawned（broker 投影 running）
          let running = null;
          for (let i = 0; i < 20 && !running; i += 1) {
            const term = readState().terminals.find(t => t.status === 'running');
            if (term) running = term;
            else await sleep(500);
          }
          terminalDetail.runningTitle = running && running.title;

          if (running) {
            const { webContents: electronWebContents } = require('electron');
            const viewWc = electronWebContents.getAllWebContents().find(wc => {
              try { return wc.getURL().includes('terminal-renderer'); } catch (_) { return false; }
            });
            terminalDetail.viewFound = Boolean(viewWc);
            if (viewWc) {
              // 4. 字节级 roundtrip：写 echo 命令，读 xterm 渲染屏文本。
              // 注意不能匹配原始字节流——PowerShell PSReadLine 会把按键回显
              // 与 ANSI 光标序列交错，标记串在字节流中不连续；xterm 渲染后
              // 的 .xterm-rows 是干净的行文本。
              const readScreen = () => viewWc.executeJavaScript(
                "(document.querySelector('.terminal-pane.is-active .xterm-rows') || {}).textContent || ''");
              // 4a. 等 shell 完成 profile 加载、提示符就绪（期间输入会被吞）。
              // T5d：窗口 10s→15s——T5b env 放宽后 profile 全量加载，机器
              // 负载高时 10s 窗口偶发不够（T5c/T5d 各观察到一次 flake）
              let promptReady = false;
              for (let i = 0; i < 30 && !promptReady; i += 1) {
                if (/PS [^\n]*>\s*$/.test(String(await readScreen()))) promptReady = true;
                else await sleep(500);
              }
              terminalDetail.promptReady = promptReady;
              // 4b. echo，最多 3 次尝试（吞输入防护）
              const marker = `E2E_TERMINAL_OK_${Date.now().toString(36)}`;
              const echoCmd = `echo ${marker}\r`;
              let echoed = false;
              for (let attempt = 0; attempt < 3 && !echoed; attempt += 1) {
                await viewWc.executeJavaScript(
                  `window.terminalBridge.write(${JSON.stringify({ terminalId: running.terminalId, data: echoCmd })})`);
                for (let i = 0; i < 6 && !echoed; i += 1) {
                  if (String(await readScreen()).includes(marker)) echoed = true;
                  else await sleep(500);
                }
              }
              terminalDetail.echoed = echoed;
              if (!echoed) {
                terminalDetail.screenSample = String(await readScreen()).slice(-200);
                // 失败诊断：区分"数据面未送达"（recentOutput 空）vs
                // "xterm 渲染/可见性"（recentOutput 有内容但屏空/pane 缺失）
                terminalDetail.recentOutput = String(
                  await viewWc.executeJavaScript("window.__terminalRecentOutput || ''")
                ).slice(-2000);
                terminalDetail.paneCount = await viewWc.executeJavaScript(
                  "document.querySelectorAll('.terminal-pane').length");
                terminalDetail.activePaneCount = await viewWc.executeJavaScript(
                  "document.querySelectorAll('.terminal-pane.is-active').length");
                terminalDetail.viewBanner = String(await viewWc.executeJavaScript(
                  "(document.getElementById('terminal-banner') || {}).textContent || ''"));
              }

              // 5. kill active → 投影清空
              await win.webContents.executeJavaScript(
                '(async () => window.electronAPI.terminalKillActive())()');
              let cleared = false;
              for (let i = 0; i < 10 && !cleared; i += 1) {
                if (readState().terminals.length === 0) cleared = true;
                else await sleep(500);
              }
              terminalDetail.killed = cleared;
              terminalOk = Boolean(echoed && cleared);
            }
          }
        }
      } catch (e) {
        terminalDetail = { ...terminalDetail, error: e.message };
      }

      // ── Phase 9: E 线每项目独立终端（E1 真机链路）──
      // 两个 workspace → activateWorkspace 各自自动建首个 → 切回恢复同一
      // 会话；VIEW_STATE 投影每终端带 workspaceKey。全链路经真实 preload
      // 桥：renderer 控制面 → terminalIpc → viewManager → broker → host
      // spawn PTY（每项目独立 shell）。
      let terminalElineDetail = {};
      // E 线 cleanup 变量提升到 try 外：finally 无条件回收（即使断言中途
      // throw 也清 PTY/授权/临时目录，不留 e2e 残迹——review #11）
      let elineWsA = null;
      let elineWsB = null;
      let elineApiCall = null;
      try {
        const fs9 = require('fs');
        const path9 = require('path');
        const homeDir9 = process.env.HOME || process.env.USERPROFILE || require('os').homedir();
        const projA = path9.join(homeDir9, 'e2e-proj-a');
        const projB = path9.join(homeDir9, 'e2e-proj-b');
        fs9.mkdirSync(projA, { recursive: true });
        fs9.mkdirSync(projB, { recursive: true });
        const { registerOpenedWorkspace } = require('./workbench/workspaceAccess');
        const broker = deps.terminalBroker;
        const entryA = registerOpenedWorkspace({ cwd: projA, label: 'proj-a', source: 'e2e-eline' });
        const entryB = registerOpenedWorkspace({ cwd: projB, label: 'proj-b', source: 'e2e-eline' });
        const wsA = entryA && entryA.workspaceKey;
        const wsB = entryB && entryB.workspaceKey;
        elineWsA = wsA || null;
        elineWsB = wsB || null;
        const viewId = `terminal-view-win-${win.webContents.id}`;
        const readState = () => {
          try { return broker.getViewState(viewId); } catch (_) { return { terminals: [] }; }
        };
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const apiCall = expr => win.webContents.executeJavaScript(`(async () => ${expr})()`);
        elineApiCall = apiCall;
        const waitRunning = async (wsKey) => {
          for (let i = 0; i < 20; i += 1) {
            const term = readState().terminals.find(t => t.workspaceKey === wsKey && t.status === 'running');
            if (term) return term;
            await sleep(500);
          }
          return null;
        };

        if (wsA && wsB && broker) {
          // 视图已由 Phase 5 ensure（同一 boot 内复用）；幂等重确认一次
          let viewReady = false;
          for (let i = 0; i < 10 && !viewReady; i += 1) {
            const st = await apiCall('window.electronAPI.terminalEnsureView()');
            if (st && st.status === 'ready') viewReady = true;
            else await sleep(500);
          }
          terminalElineDetail.viewReady = viewReady;

          // A：首次激活 → 自动建首个（TA，workspaceKey=wsA）
          const a0 = await apiCall(`window.electronAPI.terminalActivateWorkspace({ workspaceKey: ${JSON.stringify(wsA)}, autoCreate: true })`);
          const ta = await waitRunning(wsA);

          // B：切到另一项目 → 自动建 B 的首个（TB，workspaceKey=wsB，不同会话）
          const b0 = await apiCall(`window.electronAPI.terminalActivateWorkspace({ workspaceKey: ${JSON.stringify(wsB)}, autoCreate: true })`);
          const tb = await waitRunning(wsB);

          // 切回 A：恢复同一会话（active 回到 TA，终端数不变，不重复建）
          const backToA = await apiCall(`window.electronAPI.terminalActivateWorkspace({ workspaceKey: ${JSON.stringify(wsA)}, autoCreate: true })`);
          const stateBack = readState();

          terminalElineDetail.wsA = wsA;
          terminalElineDetail.wsB = wsB;
          terminalElineDetail.activateAStatus = a0 && a0.status;
          terminalElineDetail.activateBStatus = b0 && b0.status;
          terminalElineDetail.taId = ta && ta.terminalId;
          terminalElineDetail.tbId = tb && tb.terminalId;
          terminalElineDetail.taWorkspaceKey = ta && ta.workspaceKey;
          terminalElineDetail.tbWorkspaceKey = tb && tb.workspaceKey;
          terminalElineDetail.backToAStatus = backToA && backToA.status;
          terminalElineDetail.activeBack = stateBack.activeTerminalId;
          terminalElineDetail.terminalCountBack = stateBack.terminals.length;

          const aTabs = stateBack.terminals.filter(t => t.workspaceKey === wsA);
          const bTabs = stateBack.terminals.filter(t => t.workspaceKey === wsB);
          terminalElineDetail.taActiveOnBack = stateBack.activeTerminalId === (ta && ta.terminalId);
          terminalElineDetail.tabsAreDistinct = Boolean(ta && tb && ta.terminalId !== tb.terminalId);
          terminalElineDetail.projectionHasWorkspaceKey = stateBack.terminals.every(
            t => typeof t.workspaceKey === 'string' && t.workspaceKey.length > 0);
          terminalElineDetail.ok = Boolean(
            viewReady &&
            terminalElineDetail.tabsAreDistinct &&
            terminalElineDetail.taActiveOnBack &&
            terminalElineDetail.projectionHasWorkspaceKey &&
            stateBack.terminals.length === 2 &&
            aTabs.length === 1 &&
            bTabs.length === 1);

        } else {
          terminalElineDetail = { ok: false, error: 'workspace registration or broker missing' };
        }
      } catch (e) {
        terminalElineDetail = { ...terminalElineDetail, ok: false, error: e.message };
      } finally {
        // 清理（任何结果都执行）：回收两个 workspace 释放 PTY/额度 + 撤销
        // e2e-eline 授权 + 删除临时目录——不留 e2e 残迹（review #11）
        try {
          if (elineWsA && elineApiCall) {
            await elineApiCall(`window.electronAPI.terminalReapWorkspace({ workspaceKey: ${JSON.stringify(elineWsA)} })`);
          }
          if (elineWsB && elineApiCall) {
            await elineApiCall(`window.electronAPI.terminalReapWorkspace({ workspaceKey: ${JSON.stringify(elineWsB)} })`);
          }
        } catch (_) {
          // 回收尽力而为——不掩盖主流程结果
        }
        try {
          const registry = require('./workbench/workspaceAccess').getWorkspaceRegistry();
          if (registry && typeof registry.revokeWorkspace === 'function') {
            if (elineWsA) registry.revokeWorkspace(elineWsA);
            if (elineWsB) registry.revokeWorkspace(elineWsB);
          }
        } catch (_) {}
        try {
          const path9 = require('path');
          const homeDir9 = process.env.HOME || process.env.USERPROFILE || require('os').homedir();
          const fs9 = require('fs');
          for (const dir of ['e2e-proj-a', 'e2e-proj-b']) {
            try { fs9.rmSync(path9.join(homeDir9, dir), { recursive: true, force: true }); } catch (_) {}
          }
        } catch (_) {}
      }

      // ── Phase 6: 浏览器预览模块（P8/B4：消息链接"在浏览器中打开"）──
      // dispatch mindcraft-open-preview（模拟 render.js hover 菜单点击）→
      // 断言 .browser-preview 模块挂载 + .bp-address 回显 URL。事件级集成
      // 测试（不依赖 agent bubble 渲染路径，见 B4 ledger 决策）。
      let previewOk = false;
      let previewDetail = {};
      try {
        const previewUrl = 'https://e2e-preview.example.com/page';
        const dispatched = await win.webContents.executeJavaScript(`(() => {
          try {
            window.dispatchEvent(new CustomEvent('mindcraft-open-preview', { detail: { url: ${JSON.stringify(previewUrl)} } }));
            return true;
          } catch (e) { return String(e && e.message || e); }
        })()`);
        previewDetail.dispatched = dispatched === true;

        const sleep = ms => new Promise(r => setTimeout(r, ms));
        let mounted = false;
        let address = '';
        for (let i = 0; i < 20 && !previewOk; i += 1) {
          if (!mounted) {
            mounted = await win.webContents.executeJavaScript(
              "Boolean(document.querySelector('.browser-preview'))"
            );
          }
          if (mounted) {
            address = String(await win.webContents.executeJavaScript(
              "(document.querySelector('.bp-address') || {}).value || ''"
            ));
            previewOk = address === previewUrl;
          }
          if (!previewOk) await sleep(500);
        }
        previewDetail.mounted = mounted;
        previewDetail.address = address;
      } catch (e) {
        previewDetail = { ...previewDetail, error: e.message };
      }

      // ── Phases errored tracker ──
      const phasesErrored = [];
      if (!pingOk) phasesErrored.push('phase1:ping');
      if (providerCount === -1) phasesErrored.push('phase1:providerCount');
      if (!settingsLoaded) phasesErrored.push('phase2:settingsLoaded');
      if (appVersion === null) phasesErrored.push('phase2:appVersion');
      if (claudeSessionsCount === -1) phasesErrored.push('phase3:claudeSessions');
      if (codexSessionsCount === -1) phasesErrored.push('phase3:codexSessions');
      if (claudeSeededCount !== 1) phasesErrored.push('phase3:claudeSeeded');
      if (codexSeededCount !== 1) phasesErrored.push('phase3:codexSeeded');
      if (!providerRoundtripOk && providerCrudDetail.initialCount === -1) phasesErrored.push('phase4:providerCRUD');
      if (!sanitizerOk) phasesErrored.push('phase2b:sanitizer');
      if (!terminalOk) phasesErrored.push('phase5:terminal');
      if (!terminalElineDetail.ok) phasesErrored.push('phase9:terminal-eline');
      if (!previewOk) phasesErrored.push('phase6:preview-link');

      const signal = {
        mode,
        driverPort,
        route,
        preloadKeys,
        hasPreloadBridge,
        timestamp: new Date().toISOString(),
        // Phase 1
        pingOk,
        providerCount,
        // Phase 2
        settingsKeys,
        settingsLoaded,
        appVersion,
        diagnosticsEnabled,
        // Phase 2b
        sanitizerOk,
        sanitizerDetail,
        // Phase 3
        claudeSessionsCount,
        codexSessionsCount,
        claudeSeededCount,
        codexSeededCount,
        // Phase 4
        providerRoundtripOk,
        providerCrudDetail,
        // Phase 5
        terminalOk,
        terminalDetail,
        // Phase 9 (E 线每项目独立终端)
        terminalElineDetail,
        // Phase 6
        previewOk,
        previewDetail,
        // meta
        phasesErrored,
      };

      // Atomic write: write to temp then rename
      const tmpFile = readyFile + '.tmp';
      fs.writeFileSync(tmpFile, JSON.stringify(signal, null, 2), 'utf8');
      fs.renameSync(tmpFile, readyFile);

      console.log('[e2e] readiness signal written:', readyFile);
      console.log('[e2e] route:', route);
      console.log('[e2e] preload keys count:', preloadKeys.length);
      console.log('[e2e] preload bridge:', hasPreloadBridge ? 'OK' : 'MISSING');
    } catch (e) {
      console.error('[e2e] failed to emit ready signal:', e.message);
      // Write error signal so the test harness knows something went wrong
      try {
        fs.writeFileSync(readyFile, JSON.stringify({
          mode,
          error: e.message,
          timestamp: new Date().toISOString(),
        }, null, 2), 'utf8');
      } catch (_) { /* best-effort */ }
    }
  }

  // ── Driver port（线 B E2）──
  // 暴露 HTTP 驱动端口（127.0.0.1 随机端口）：测试侧经
  // tests/e2e/e2e-hook-client.cjs 封装为 webContents-like 代理，由
  // tests/e2e/e2e-driver.cjs 驱动。零依赖（node:http），仅 E2E 模式激活。
  // 原语：eval（executeJavaScript）/ capture（capturePage→base64）/ input
  // （sendInputEvent）。target：'win'（主 renderer）| 'preview-active'
  // （浏览器模块 active tab 的沙箱 webContents）。
  let driverPort = null;

  function startDriverServer() {
    return new Promise((resolve, reject) => {
      const { previewViewManager } = deps;
      const mainWc = win.webContents;
      function resolveDriverTarget(target) {
        if (target === 'preview-active') {
          const windowId = `win-${mainWc.id}`;
          try {
            const state = previewViewManager && typeof previewViewManager.getState === 'function'
              ? previewViewManager.getState(windowId)
              : null;
            if (!state || !Array.isArray(state.tabs) || state.tabs.length === 0) return null;
            const activeId = state.activeTabId || state.tabs[state.tabs.length - 1].tabId;
            const wc = typeof previewViewManager.getTabWebContents === 'function'
              ? previewViewManager.getTabWebContents(windowId, activeId)
              : null;
            return wc && !wc.isDestroyed() ? wc : null;
          } catch (_) {
            return null;
          }
        }
        // #6：终端视图（沙箱 terminal-renderer）——测试侧经它调用与
        // WebLinksAddon 相同的 terminalBridge.openInApp，验证终端 web-link
        // → main → OPEN_PREVIEW → app 内浏览器 全链路。
        if (target === 'terminal') {
          const { webContents } = require('electron');
          try {
            const wc = webContents.getAllWebContents().find(w => {
              try { return w.getURL().includes('terminal-renderer'); } catch (_) { return false; }
            });
            return wc && !wc.isDestroyed() ? wc : null;
          } catch (_) {
            return null;
          }
        }
        return mainWc;
      }
      async function handleRpc(rpc) {
        const wc = resolveDriverTarget(rpc.target || 'win');
        if (!wc) return { ok: false, error: `target-unavailable:${rpc.target || 'win'}` };
        if (rpc.op === 'eval') {
          return { ok: true, result: await wc.executeJavaScript(rpc.code) };
        }
        if (rpc.op === 'capture') {
          const image = await wc.capturePage(rpc.rect);
          if (image == null) return { ok: false, error: 'capture-null' };
          if (typeof image.isEmpty === 'function' && image.isEmpty()) return { ok: false, error: 'capture-empty' };
          const png = typeof image.toPNG === 'function' ? image.toPNG() : image;
          if (!Buffer.isBuffer(png)) return { ok: false, error: 'capture-not-png' };
          return { ok: true, pngBase64: png.toString('base64'), bytes: png.length };
        }
        if (rpc.op === 'input') {
          const events = Array.isArray(rpc.events) ? rpc.events : [rpc.events];
          for (const event of events) wc.sendInputEvent(event);
          return { ok: true, count: events.length };
        }
        return { ok: false, error: `unknown-op:${rpc.op}` };
      }
      const server = http.createServer((req, res) => {
        if (req.method !== 'POST') {
          res.writeHead(405, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'method-not-allowed' }));
          return;
        }
        let body = '';
        req.on('data', chunk => {
          body += chunk;
          if (body.length > 1e6) req.destroy();
        });
        req.on('end', () => {
          let rpc;
          try {
            rpc = JSON.parse(body || '{}');
          } catch {
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'bad-json' }));
            return;
          }
          handleRpc(rpc).then(result => {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify(result));
          }).catch(err => {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: String(err && err.message || err) }));
          });
        });
      });
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve(server.address().port));
    });
  }

  function scheduleReady() {
    // Wait for the window to finish loading, then signal readiness
    if (win.webContents.isLoading()) {
      win.webContents.once('did-finish-load', () => {
        // Small delay to let the renderer bootstrap
        setTimeout(emitReady, 2000);
      });
    } else {
      setTimeout(emitReady, 2000);
    }
  }

  // 驱动端口就绪后再调度 ready 信号，保证 readyData.driverPort 可用
  startDriverServer().then(port => {
    driverPort = port;
    console.log('[e2e] driver port:', port);
    scheduleReady();
  }).catch(err => {
    console.error('[e2e] failed to start driver port:', err.message);
    scheduleReady();
  });

  // ── Phase 1: Read-only IPC contract smoke ──
  // Register a test IPC handler that the test harness can call
  const { ipcMain } = require('electron');
  const { CORE_CHANNELS } = require('../packages/agent/shared/ipcChannels');

  ipcMain.handle(CORE_CHANNELS.E2E_GET_PROVIDER_COUNT, async () => {
    try {
      // This calls the real provider read path but in the isolated userData
      // (no real provider keys are touched)
      const result = await win.webContents.executeJavaScript(`
        (async () => {
          try {
            if (window.electronAPI && (window.electronAPI.claudeGetProviders || window.electronAPI.codexGetProviders)) {
              const getProvidersFn = window.electronAPI.claudeGetProviders || window.electronAPI.codexGetProviders;
              const data = await getProvidersFn();
              return { ok: true, count: data?.providers?.length || 0 };
            }
            return { ok: false, error: 'getProviders not available' };
          } catch (e) {
            return { ok: false, error: e.message };
          }
        })()
      `);
      return result;
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle(CORE_CHANNELS.E2E_PING, () => {
    return { ok: true, mode, timestamp: Date.now() };
  });
}

module.exports = { installE2EHook };
