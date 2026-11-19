'use strict';

/**
 * CodeBuddy 模块出口（参照 codex/index.js 聚合叶模块）。
 *
 * P1 范围：environment / cliCapabilities / cliTransport / streamTransform /
 * environmentIpc / loginStreamParser（P0 落地，P2 In-App Login 消费）。
 * P2 批次 A 追加：historyReader（transcript 读取）/ channelPort（渠道移植）/
 * loginHost（In-App Login 进程托管）。
 */

module.exports = {
  ...require('./environment'),
  ...require('./cliCapabilities'),
  ...require('./cliTransport'),
  ...require('./streamTransform'),
  ...require('./sessionScan'),
  ...require('./loginStreamParser'),
  ...require('./historyReader'),
  ...require('./channelPort'),
  ...require('./loginHost'),
  registerCodebuddyEnvironmentIpc: require('./environmentIpc').registerCodebuddyEnvironmentIpc,
};
