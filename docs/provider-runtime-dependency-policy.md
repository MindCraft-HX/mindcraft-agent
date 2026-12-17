# Provider Runtime Dependency Policy

> Assessed: 2026-07-18; updated for open multi-agent integration on 2026-12-17.
> Tested baselines include Codex CLI 0.144.5, Claude Code CLI 2.1.214, Claude Agent SDK 0.3.214, CodeBuddy CLI 2.185.0, and Antigravity CLI 1.5.31.
> Current provider expansion contract: `docs/provider-onboarding-guide.md`.

This document records how MindCraft integrates and upgrades programming agents. Runtime executables and application protocol adapters have different owners and must not be treated as one update unit. Provider count is open-ended; the rows below are current built-ins, not a closed registry.

## Decision

| Provider | Production integration | Decision |
| --- | --- | --- |
| Codex | MindCraft `CodexCliTransport` -> configured external `codex exec --json` | Keep the direct external CLI transport |
| Claude Code | Bundled `@anthropic-ai/claude-agent-sdk` -> configured external `claude` executable | Keep the official Agent SDK and external CLI |
| WorkBuddy / CodeBuddy CLI | MindCraft `CodebuddyCliTransport` -> configured external `codebuddy -p --output-format stream-json` | Direct external CLI transport; baseline v2.185.0 |
| Antigravity | MindCraft ACP transport -> configured external `agy acp` | Keep ACP as the primary bidirectional transport; headless is an auxiliary path with different event and metrics semantics |

All CLI providers use user-installed external executables. Claude additionally keeps an application SDK because MindCraft consumes its typed bidirectional control surface: `query()`, `streamInput()`, `canUseTool`, hooks, permissions, and `supportedCommands()`. UI and manifest migration must not silently replace these stable transports.

## WorkBuddy / CodeBuddy: Direct CLI Transport (added 2026-11-19, P1)

CodeBuddy CLI (`@tencent-ai/codebuddy-code`, commands `codebuddy`/`cbc`) is a user-installed external executable; MindCraft does not bundle its runtime. The product brand is WorkBuddy, while the executable, protocol id and compatibility files retain CodeBuddy naming. The direct CLI path keeps run ownership, transcript recovery and lifecycle reconciliation in MindCraft instead of coupling them to a closed SDK release. Its `-p --output-format stream-json` surface is Claude-Code-homologous JSONL, with provider-specific differences locked by fixtures.

P0 protocol assessment (v2.185.0, `docs/archive/codebuddy-provider-plan.md` appendix A)
locked the contract with recorded fixtures:

- Auth: environment-variable injection (`CODEBUDDY_API_KEY` /
  `CODEBUDDY_BASE_URL`) or user-managed official login; keys are never written
  to plaintext files by MindCraft.
- Errors: the exit code is always 0; failures surface via `result.is_error`
  plus `errors[]`, so exit-code handling must not gate protocol errors.
- Abort: no graceful abort event; MindCraft terminates the owned process tree
  (`taskkill /t /f`) and synthesizes the terminal message itself.
- Permission model: two run modes only (`-y` auto vs read-only denial).
- Resume: `-r <sessionId>`; the session id is read back from `system/init`.

Capability gating follows the Codex pattern: probe `--help` for
`-p`/`--output-format stream-json`/`-r` before use, reject incompatible
executables explicitly, and never fall back to a bundled runtime.
Re-evaluate when Tencent documents a stable bidirectional surface
(app-server equivalent); until then the exec-style transport is the
production dependency.

## Codex: Direct CLI Instead Of SDK

The current `@openai/codex-sdk` is a small wrapper around the same exec JSONL
process. Version 0.144.5:

- depends on `@openai/codex` at exactly 0.144.5;
- locates the npm package and platform binary when no override is supplied;
- starts an exec subprocess and parses line-delimited JSON;
- exposes no bidirectional approval channel beyond exec mode;
- does not replace MindCraft run ownership, transcript recovery, or lifecycle
  reconciliation.

Using it would reintroduce an application-bundled Codex CLI and couple SDK and
CLI releases without removing the lifecycle code MindCraft already needs. The
current transport accepts any configured executable, probes its public help,
owns only the child process it starts, and supports non-npm installers.

`codex app-server` is the more relevant future desktop integration surface: it
can generate TypeScript bindings and JSON Schema and supports stdio, Unix
sockets, and WebSocket transports. It remains explicitly experimental in
0.144.5, so it is not a production dependency. Re-evaluate it only after the
protocol is documented as stable and approval, cancellation, resume, and
packaged Electron behavior have contract tests.

## Claude Code: SDK Plus External CLI

`@anthropic-ai/claude-code` and `@anthropic-ai/claude-agent-sdk` are separate
npm packages. Updating the CLI does not update the SDK. MindCraft explicitly
passes `pathToClaudeCodeExecutable`, so the user-installed CLI performs the
work; the bundled SDK is the typed protocol and process-control adapter.

The Agent SDK must be upgraded with MindCraft, not hot-updated from the app.
SDK 0.3.214 declares `claudeCodeVersion: 2.1.214`, but also changes dependency
requirements to peers:

- `@anthropic-ai/sdk >= 0.93.0`;
- `@modelcontextprotocol/sdk ^1.29.0`;
- `zod ^4.0.0`.

MindCraft pins the Agent SDK and its tested peer set at the application root:
`@anthropic-ai/sdk 0.93.0`, `@modelcontextprotocol/sdk 1.29.0`, and `zod 4.4.3`.
This prevents duplicate protocol libraries and accidental drift during a clean
install. Future changes to any member of this set require the same upgrade
gates as an Agent SDK change.

## Upgrade Workflow

### External CLIs

Users may update Codex and Claude Code independently. MindCraft checks the
configured executable rather than an npm package location.

For every supported CLI release candidate:

1. Record `--version` and the relevant command help.
2. Run lifecycle, resume, image, permission, abort, transcript, and Electron
   smoke tests.
3. Update the adapter only when a required capability or event contract
   changes. Do not modify adapters merely because a new version exists.
4. Reject or clearly explain an incompatible executable instead of silently
   falling back to a bundled provider runtime.

### Application SDKs

Dependency automation may propose Agent SDK upgrades, but they merge only after
review. The SDK and peer dependencies ship with a new MindCraft release and are
never loaded from the user's global npm directory.

Required gates are `npm test`, `npm run test:contract`, `npm run build`, and
`npm run test:e2e`, plus a real Claude permission prompt, hook, resume, streamed
input, slash-command, abort, and packaged executable check.

## 2026-07-18 Upgrade Assessment

### Codex 0.144.5

The installed executable is already the registry latest. Required production
capabilities remain present: `exec --json`, `exec resume`, images, additional
directories, and non-Git workspace support. Current rendering already handles
the canonical SDK item set (`agent_message`, `reasoning`, `command_execution`,
`file_change`, `mcp_tool_call`, `web_search`, and `todo_list`).

Decision: no transport migration or feature change is required. Keep
app-server and exec-server experimental features out of production. Consider
`doctor` as a future diagnostics action and `output-schema` only when MindCraft
has a product use case for structured agent output.

### Chat-Completions Kimi On Windows

The Chat-Completions adapter appends narrow compatibility instructions for
models whose name contains `kimi`. Kimi has intermittently returned a progress
promise followed by `finish_reason: "stop"` even when the request contained
valid tools with `tool_choice: "auto"`. It is instructed to issue the first
tool call in the same response instead of ending after the promise. The adapter
also merges an assistant progress item immediately followed by an assistant
tool-call item into one native Chat message with both `content` and
`tool_calls`. Responses represents these as separate items, while forwarding
them as consecutive Chat assistant messages teaches Kimi that progress text can
stand alone as a completed response. On Windows, Kimi is also instructed to use
ASCII quotes and backticks in PowerShell commands because multiline patches
have contained full-width punctuation.

Codex records a full `<model_switch>` developer block whenever a thread changes
models. Native Responses treats that block as turn-scoped control context, but
the Chat adapter otherwise promotes every accumulated block into the global
system message. Kimi Chat requests strip only these stale model-switch blocks
through the shared system-context tag pattern; current instructions,
permissions, skills, user messages, and tool history remain unchanged.

These are request-transform guards, not session lifecycle, transcript
ownership, or provider-storage behavior. Do not force every Kimi response to
`tool_choice: "required"` and do not retry completed text automatically: both
can cause unwanted or duplicate tool side effects. Keep the guards covered by
the transform regression test. The structural merge is Kimi-only, preserves the
progress text, and never changes a standalone final assistant message.

### Claude Code 2.1.214 / Agent SDK 0.3.214

The installed CLI is already the registry latest. The latest Agent SDK matches
that CLI release and retains all APIs MindCraft currently uses. It also adds or
expands typed user dialogs, message-display hooks, permission-denial events,
prompt suggestions, command-change events, session mutation APIs, and richer
runtime/status messages.

Decision: the SDK 0.3.214 compatibility upgrade is complete. The peer set is
explicit and deduplicated, and no new SDK behavior is enabled by the migration.
Product features remain separate changes with their own contracts. The
highest-value candidates are typed user dialogs/permission denial, dynamic
command updates, and official session list/get/delete APIs. Prompt suggestions
and progress summaries are optional UX experiments, not upgrade blockers.
