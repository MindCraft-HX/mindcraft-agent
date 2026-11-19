'use strict';

/**
 * CodeBuddy 模块出口（参照 codex/index.js 聚合叶模块）。
 *
 * P1 范围：environment / cliCapabilities / cliTransport / streamTransform /
 * environmentIpc / loginStreamParser（P0 落地，P2 In-App Login 消费）。
 */

module.exports = {
  ...require('./environment'),
  ...require('./cliCapabilities'),
  ...require('./cliTransport'),
  ...require('./streamTransform'),
  ...require('./sessionScan'),
  ...require('./loginStreamParser'),
  registerCodebuddyEnvironmentIpc: require('./environmentIpc').registerCodebuddyEnvironmentIpc,
};
