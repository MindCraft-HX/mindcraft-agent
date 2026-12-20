'use strict';

/** WorkBuddy CLI capability rules; parsing and probe lifecycle live in shared/. */

const {
  DEFAULT_INCOMPATIBLE_CACHE_TTL_MS,
  normalizeVersion,
  helpOptionClusters,
  clusterDefines,
  createCliCapabilityProbe,
} = require('../shared/cliHelpParser');

const REQUIRED_CAPABILITIES = [
  ['printMode', '-p/--print'],
  ['streamJson', '--output-format'],
  ['resume', '-r/--resume'],
];

function capabilitiesFromHelp(helpText = '') {
  const clusters = helpOptionClusters(helpText);
  return {
    printMode: clusterDefines(clusters, { long: '--print', short: '-p' }),
    streamJson: clusters.some(tokens => tokens.some(token => /^--output[-_]?format$/i.test(token))),
    resume: clusterDefines(clusters, { long: '--resume', short: '-r' }),
    skipPermissions: clusters.some(tokens => tokens.includes('--dangerously-skip-permissions')),
    model: clusters.some(tokens => tokens.includes('--model')),
    effort: clusters.some(tokens => tokens.includes('--effort')),
    additionalDirectories: clusters.some(tokens => tokens.includes('--add-dir')),
    contextWindow: clusters.some(tokens => tokens.includes('--context-window')),
  };
}

const probe = createCliCapabilityProbe({
  displayName: 'CodeBuddy CLI',
  parseCapabilities: capabilitiesFromHelp,
  requiredCapabilities: REQUIRED_CAPABILITIES,
});

module.exports = {
  capabilitiesFromHelp,
  clearCodebuddyCliCapabilitiesCache: probe.clearCache,
  getCodebuddyCliCapabilities: probe.getCapabilities,
  missingRequiredCapabilities: probe.missingRequiredCapabilities,
  normalizeCodebuddyVersion: normalizeVersion,
  probeCodebuddyCliCapabilities: probe.probeCapabilities,
  INCOMPATIBLE_CACHE_TTL_MS: DEFAULT_INCOMPATIBLE_CACHE_TTL_MS,
};
