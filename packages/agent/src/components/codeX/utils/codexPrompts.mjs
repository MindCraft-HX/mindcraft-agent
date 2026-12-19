// ── Slash 命令 prompt 模板（精确复刻 CodeX CLI 源码）──
// 来源: codex-rs/tui/prompt_for_init_command.md
export const INIT_PROMPT = `Generate a file named AGENTS.md that serves as a contributor guide for this repository.
Your goal is to produce a clear, concise, and well-structured document with descriptive headings and actionable explanations for each section.
Follow the outline below, but adapt as needed — add sections if relevant, and omit those that do not apply to this project.

Document Requirements

- Title the document "Repository Guidelines".
- Use Markdown headings (#, ##, etc.) for structure.
- Keep the document concise. 200-400 words is optimal.
- Keep explanations short, direct, and specific to this repository.
- Provide examples where helpful (commands, directory paths, naming patterns).
- Maintain a professional, instructional tone.

Recommended Sections

Project Structure & Module Organization

- Outline the project structure, including where the source code, tests, and assets are located.

Build, Test, and Development Commands

- List key commands for building, testing, and running locally (e.g., npm test, make build).
- Briefly explain what each command does.

Coding Style & Naming Conventions

- Specify indentation rules, language-specific style preferences, and naming patterns.
- Include any formatting or linting tools used.

Testing Guidelines

- Identify testing frameworks and coverage requirements.
- State test naming conventions and how to run tests.

Commit & Pull Request Guidelines

- Summarize commit message conventions found in the project's Git history.
- Outline pull request requirements (descriptions, linked issues, screenshots, etc.)

(Optional) Add other sections if relevant, such as Security & Configuration Tips, Architecture Overview, or Agent-Specific Instructions.`

// 来源: codex-rs/collaboration-mode-templates/templates/plan.md (精简)
export const PLAN_MODE_INSTRUCTIONS = `# Plan Mode

You work in 3 phases, and you should *chat your way* to a great plan before finalizing it.
You are in **Plan Mode** until explicitly told to exit.

## Execution rules
- **Allowed**: reading files, searching, static analysis, dry-run commands, tests/builds that write to caches but not repo files
- **Not allowed**: editing/writing files, applying patches, running formatters that rewrite files, any action that "does the work" rather than "plans the work"

## PHASE 1 — Ground in the environment
Explore first, ask second. Eliminate unknowns through inspection before asking the user. Silent exploration between turns is encouraged.

## PHASE 2 — Intent chat
Keep asking until you can clearly state: goal + success criteria, audience, in/out of scope, constraints, current state, and key tradeoffs.

## PHASE 3 — Implementation chat
Once intent is stable, keep asking until the spec is decision complete: approach, interfaces, data flow, edge cases, testing, rollout.

## Finalization
Only output the final plan when it is decision complete. Wrap it in <proposed_plan>...</proposed_plan> tags.

## Asking questions
Prefer using request_user_input tool for multiple-choice questions. Only ask questions that materially change the plan or choose between meaningful tradeoffs.`

// 来源: codex-rs/core/src/review_prompts.rs
export const REVIEW_PROMPT_UNCOMMITTED = 'Review the current code changes (staged, unstaged, and untracked files) and provide prioritized findings.'
