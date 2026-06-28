# InLoop Codex Plugin

InLoop is a Codex plugin that opens a bundled local waiting companion while an agent works. It tracks the active collaboration session, shows task review and light rest views, and lets the agent or user mark the session complete.

## Install

```bash
codex plugin marketplace add LitDino-13/0628-timesaver
codex plugin add 0628-timesaver@0628-timesaver
```

## Use

Ask Codex:

```text
Start an InLoop session while you work on this task.
```

The plugin exposes a Timesaver MCP server with tools to:

- open the bundled localhost app
- start an active wait session
- update the task model shown in the UI
- complete the active session when the agent returns

## Structure

```text
.codex-plugin/plugin.json   Codex plugin manifest
.mcp.json                   MCP server registration
app/server.mjs              Local HTTP app server
app/public/                 Built frontend UI
mcp/server.mjs              Timesaver MCP implementation
scripts/start-mcp.sh        Plugin MCP entrypoint
skills/agent-timesaver/     Agent usage instructions
```

## Verify

From this plugin root:

```bash
node --check app/server.mjs
node --check mcp/server.mjs
```
