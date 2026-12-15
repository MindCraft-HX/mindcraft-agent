'use strict'

// 编排核心已上提为平台设施（P0.5c，清缺口 B1/B2：codex / codebuddy 不再反向引用 claude/）。
// 本文件只做兼容 re-export——既有调用方与测试按原路径取同一份模块实例；新代码请直接
// require('../shared/orchestrator')。
module.exports = require('../shared/orchestrator');
