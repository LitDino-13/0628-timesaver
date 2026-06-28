---
name: agent-timesaver
description: Use when the user wants Timesaver to open while an agent is collaborating, thinking, running commands, or doing work before returning an answer.
---

# Agent Timesaver

Use the Timesaver MCP tools to make the waiting period visible to the user through the local Inloop interface.

## Start of collaboration

When this skill applies, do this before long analysis, file exploration, or command execution:

1. Call `open_timesaver`.
2. Call `start_timesaver_session` with a short `reason`, `taskLabel`, and an initial `taskModel` when the current task structure is known. Let the default `closeExistingActive` behavior close older active sessions so the timer starts from this collaboration, not a previous turn.
3. Continue the requested work normally.

Return the local Timesaver URL only when the user explicitly asks for it, or when opening Timesaver is the main requested action.

## Dynamic task model

`taskModel` should summarize the current collaboration, not a generic example. Generate it from the current user request, recent conversation, project context, files read so far, and explicit constraints. If the first model is incomplete, call `update_timesaver_session` after you understand the task better.

- `taskType`: short task category such as `UI 设计`, `代码实现`, or `资料整理`.
- `agentState`: current user-facing Agent state.
- `goal`, `boundary`, `currentStage`, `mainRisk`, `returnFocus`: compact task boundary fields.
- `taskMatrix`: 3-4 rows of `{ task, risk, acceptance }` for the light-task screen.
- `returnChecks`: 2-3 rows of `{ dimension, question, standard }` for completion review.
- `rest`: `{ title, instruction, promise, reminders }` for the light-rest screen.

The model generation logic has four parts:

1. Current task: compress the user's active objective into `taskLabel`, `goal`, `boundary`, and `currentStage`.
2. Task steps: convert the work into 3-4 concrete sub-tasks. Each row should be specific to this turn, such as `改 Inloop 主屏布局`, not generic labels like `修改结构` unless the user is actually editing a structure.
3. Risk points: for each sub-task, name the most likely failure mode. Prefer risks tied to current constraints, user feedback, files, data, or execution state.
4. Acceptance standards: for each sub-task, state the observable condition that lets the user or agent verify completion.

Do not invent external facts, file names, or user goals. If an item is uncertain, make the acceptance standard about verifying that uncertainty rather than pretending it is known.

If there is not enough information to build a precise `taskModel`, pass only `reason` and `taskLabel`; the app will use a task-type template until a richer model is provided.

## Refinement while working

Call `update_timesaver_session` when:

- New repository context changes the task breakdown.
- The user sends a correction while the session is active.
- A command result changes the current risk or acceptance criteria.
- The initial session was started before enough context was available.

## End of collaboration

Before the final response, call `complete_timesaver_session` with the active `sessionId` and a concise `summary`.

If the work fails or is blocked, still complete the session and put the blocking reason in `summary`.

## Boundaries

- Do not claim that Timesaver is a Codex host-level lifecycle hook.
- The trigger is agent-controlled through this skill and MCP.
- Do not use browser automation to open the page.
- Do not edit Timesaver data files directly.
