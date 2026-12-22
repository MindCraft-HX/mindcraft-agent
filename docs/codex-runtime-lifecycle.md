# Codex Runtime Lifecycle

> Scope: CodeX runs, transcript consistency, and the external CLI runtime.
> This is the stable contract for work that touches `codexAgent.js`, session
> activation, transcript loading, timeouts, or the Codex executable.

## Runtime Boundary

MindCraft owns UI state, run ownership, diagnostics, and derived history. Codex
owns its thread and transcript. MindCraft must never write sidecar data into
`~/.codex/sessions` or rewrite a provider transcript.

```text
chatKey          MindCraft UI identity
cliSessionId     Codex thread identity
filePath         Codex transcript identity
runId            one in-memory execution attempt for a chatKey
```

The four identifiers are related but are not interchangeable.

## Completion Contract

`turn.completed` is a logical terminal event. It is not proof that the
transport or Codex process has stopped. A run has four distinct milestones:

```text
streaming -> terminal_seen -> transport_closed -> reconciled -> agent_done
```

- `terminal_seen` stops live answer rendering, but keeps the chat send-locked.
- `transport_closed` means the event iterator has ended in the SDK adapter; the
  CLI transport will additionally require stdout close and child-process exit.
- `reconciled` means the current transcript is stable enough for a bounded,
  read-only final history check.
- Only `agent_done` releases run ownership, clears `_awaitingDone`, and allows
  queued input to start.

No code may set `streamClosed` merely because it has sent a logical terminal
event or an `AGENT_DONE` IPC message.

In development, a renderer HMR reload may occur while the main-owned CLI run
continues. After restoring panel chats, the new renderer reads one lightweight
active-run snapshot from main and restores `thinking/_awaitingDone` only for
matching `chatKey` values. This snapshot never scans transcripts, writes
registry state, or substitutes for the authoritative completion events.

## Ownership, Cancellation, And Timeouts

- A `chatKey` has at most one owned active `runId`.
- Every delayed callback, catch, finally, poller, and preview task verifies
  `runId` before changing session state or sending terminal signals.
- Abort targets only the child process owned by the active MindCraft run. It
  must not kill processes by executable name.
- Before `terminal_seen`, the idle watchdog records provider event activity and,
  once available, transcript growth. After `terminal_seen`, that watchdog is
  replaced by a five-second transport-close grace window.
- If stdout or a descendant process still holds the transport after that grace,
  terminate only the active run's owned process tree. A completed turn remains
  `completed`; a failed turn remains `failed`. This cleanup is not a user abort
  and must not emit the ten-minute timeout message. If the root process already
  exited but a descendant inherited stdout, close only that run's transport read
  side so the iterator can finish.
- Renderer error output and `session_close_timeout` stop visible thinking but do
  not clear `_awaitingDone`. Queued input is retained without polling and starts
  only after the matching authoritative `agent_done` arrives.

## Transcript Authority

Live UI consumes normalized transport events. The Codex JSONL transcript is the
durable authority for history and final recovery, not a substitute for missing
live events while a run is active. After transport closure, a bounded,
read-only reconciliation may fill gaps using provider item/event identity. It
must not duplicate already-rendered messages and must not block completion
forever.

A MindCraft chat owns exactly one Codex thread. When resuming, `thread.started`
must equal the requested `cliSessionId`; a different id means resume failed and
must not be rebound or merged into the chat. Keep the original binding, stop the
replacement run, and leave any provider-created artifact unowned for scan and
repair.

Binding ownership is explicit: `scan` is readable but not resumable, while
`user` (explicit claim) and `runtime` (created by MindCraft) are owned. Renaming
a session changes title authority only and must preserve binding ownership.
The main process may cache `chatKey -> cliSessionId`, but a cache miss at send
time must resolve an owned binding from SQLite before starting a new thread.
The repository rejects attempts to write or claim a second distinct owned
thread for the same `chatKey`; this invariant must not depend only on stream
event ordering or an in-memory guard.
If historical corruption left several owned thread ids on one chat, scans show
only the canonical binding; they never concatenate transcript contents. When
the selected canonical thread is resumed or explicitly claimed, repository
repair may remove conflicting historical `runtime` bindings from that chat.
It must never remove a conflicting `user` binding or delete provider
transcripts; unbound fragments remain provider history and may be scanned as
separate sessions.

For resumed turns with images, place the `resume <thread-id>` subcommand before
all `--image` arguments. The top-level CLI image option is variadic; putting it
first makes it consume the words `resume` and the thread id as image paths,
silently starting a new thread instead of resuming the existing one.

Codex transcripts can contain multiple assistant messages for one turn. History
restoration uses provider `turn_id` and `phase`: a completed turn keeps its
`final_answer` and hides `commentary`; an interrupted turn without a final answer
keeps only its last commentary message. Live rendering remains event-driven.

### File Change Diff Authority

`codex exec --json` stdout `file_change` events report only `{ path, kind }`
without patch text, while Codex `>= 0.162.0` writes the authoritative per-edit
patch record into the rollout JSONL as `event_msg` (`payload.type = "item_completed"`,
`payload.item.type = "FileChange"`, containing `unified_diff` / `move_path` for
updates/renames and `content` for adds/deletes) alongside the paired
`function_call` (`exec_command`).

- **Live enrichment priority (main process, strictly async & bounded)**:
  1. Incremental tail read of the active run's rollout JSONL (`item_completed/FileChange`
     or legacy `patch_apply_end`), anchored at pre-turn EOF on resumed sessions so
     prior-turn edits are never matched;
  2. In-memory per-run pre-edit snapshot captured on `item.started` (`in_progress`)
     diffed against the post-edit file (cleared on run exit; never persisted to
     `.codex` or the project directory);
  3. `git diff` / untracked text preview as last-resort fallback.
- **History restore**: `shouldSkipCodexHistory*` preserves bounded
  `item_completed(FileChange)` rows (`<= 4 MB`) while still skipping large
  non-`FileChange` `item_completed` rows. `historyToolCallCollector` fuses the
  paired `exec_command(apply_patch)` + `FileChange` into one canonical
  `file_change` card.
- **Size & binary protection**: Per-file diffs/contents exceeding `256 KB` or
  `4000` lines, or detected as binary, degrade cleanly to `_noDiffReason`
  (`file_too_large` / `binary_file`) with a click-to-open action in shared
  `ToolWrite.vue` / `DiffSplitView`. Renderer parsing and CRLF normalization
  are single-sourced in `packages/agent/src/components/agentCommon/utils/fileChangeDiff.mjs`.

## External CLI Direction

The external CLI migration is complete. `CodexCliTransport` accepts an
executable path and probes public CLI capabilities. It must not import
`@openai/codex-sdk`, locate npm package internals, or assume npm is the install
channel. npm remains one installer/update mechanism only.

The configured external CLI is the sole Codex runtime dependency. Version
governance and the SDK/app-server assessment live in
`docs/provider-runtime-dependency-policy.md`.

## Required Regression Cases

- logical terminal event arrives before transport closure;
- a descendant process keeps stdout open after logical completion;
- transcript continues growing after a logical terminal event;
- old run cleanup cannot mutate a replacement run;
- abort and timeout emit exactly one terminal completion;
- queued input starts only after the previous run closes;
- renderer errors cannot unlock a run before `agent_done`;
- an interrupted historical transcript remains readable and resumable.
- a resumed run that reports a different thread id fails without rebinding.
- scan bindings require claim; runtime bindings remain resumable after reload.
- renaming a scanned session does not claim its provider thread.
- runtime writes and claims reject a second distinct owned thread.
- a resumed turn with images does not create a replacement thread.
- live `file_change` enriches from rollout `item_completed(FileChange)` first, falls back to pre-edit in-memory snapshot, and anchors resumed turns at pre-turn EOF.
- history restore preserves bounded `>= 2KB` `item_completed(FileChange)` rows, fuses paired `exec_command(apply_patch)` calls without duplication, and degrades oversized/binary diffs cleanly.
