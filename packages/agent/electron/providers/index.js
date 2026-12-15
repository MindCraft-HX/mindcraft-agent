'use strict'

// Built-in composition root. Capability modules import this file, not individual
// provider implementations. A new provider adds one sibling declaration and one
// line here (or is discovered by an embedding host before using the registry).
require('./claude')
require('./codex')
require('./codebuddy')
require('./antigravity')

module.exports = require('./registry')
