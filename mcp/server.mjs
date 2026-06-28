import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import readline from "node:readline";
import net from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SERVER_NAME = "Timesaver MCP";
const SERVER_VERSION = "0.1.0";
const DEFAULT_URL = "http://127.0.0.1:43828";
const pluginRoot = fileURLToPath(new URL("..", import.meta.url));
const bundledServer = join(pluginRoot, "app", "server.mjs");
const defaultDataDir = process.env.CODEX_TIMESAVER_DATA_DIR ||
  process.env.CODEX_TIMESAVER_HOME ||
  join(homedir(), ".codex-timesaver");
const testMode = process.env.CODEX_TIMESAVER_TEST_MODE === "1";
let appProcess;

const JsonRpcError = {
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602
};

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function sendResult(id, result) {
  send({ jsonrpc: "2.0", id, result });
}

function sendError(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

function timesaverUrl(args = {}) {
  return String(args.timesaverUrl || process.env.CODEX_TIMESAVER_URL || DEFAULT_URL).replace(/\/+$/, "");
}

async function portAvailable(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.once("listening", () => {
      server.close(() => resolve(true));
    });
    server.listen(port, "127.0.0.1");
  });
}

async function findAvailablePort(startPort) {
  for (let port = startPort; port < startPort + 50; port += 1) {
    if (await portAvailable(port)) return port;
  }
  throw new Error(`No available local port near ${startPort}`);
}

async function health(url, timeoutMs = 800) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`${url}/api/health`);
      if (response.ok) return await response.json();
    } catch {
      // Service may still be booting.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timesaver service did not become healthy: ${url}`);
}

async function ensureTimesaver(args = {}) {
  const explicitUrl = args.timesaverUrl || process.env.CODEX_TIMESAVER_URL;
  if (explicitUrl) {
    const url = String(explicitUrl).replace(/\/+$/, "");
    const info = await health(url, 1500);
    return { url, alreadyRunning: true, dataDir: info.dataDir };
  }

  const requestedPort = Number(args.port || process.env.CODEX_TIMESAVER_PORT || 43828);
  const expectedUrl = `http://127.0.0.1:${requestedPort}`;
  try {
    const info = await health(expectedUrl);
    if (info.app === "0628-timesaver") {
      return { url: expectedUrl, alreadyRunning: true, dataDir: info.dataDir };
    }
  } catch {
    // Continue and start the bundled app.
  }

  await stat(bundledServer);
  const port = await findAvailablePort(requestedPort);
  const url = `http://127.0.0.1:${port}`;
  const dataDir = String(args.dataDir || defaultDataDir);

  appProcess = spawn(process.execPath, [
    bundledServer,
    "--port",
    String(port),
    "--data-dir",
    dataDir
  ], {
    cwd: join(pluginRoot, "app"),
    detached: !testMode,
    env: {
      ...process.env,
      CODEX_TIMESAVER_PORT: String(port),
      CODEX_TIMESAVER_DATA_DIR: dataDir,
      NODE_ENV: "production"
    },
    stdio: "ignore"
  });

  appProcess.once("exit", (code) => {
    if (code !== 0 && code !== null) {
      process.stderr.write(`[0628-timesaver] app service exited with code ${code}\n`);
    }
    appProcess = undefined;
  });
  appProcess.once("error", () => {
    appProcess = undefined;
  });
  if (!testMode) appProcess.unref();

  const info = await health(url, 15_000).catch((error) => {
    appProcess?.kill();
    throw error;
  });
  return { url, alreadyRunning: false, dataDir: info.dataDir };
}

async function requestJson(path, options = {}, args = {}) {
  const base = args.timesaverUrl || process.env.CODEX_TIMESAVER_URL
    ? timesaverUrl(args)
    : (await ensureTimesaver(args)).url;
  const response = await fetch(`${base}${path}`, options);
  const text = await response.text();
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}: ${text.slice(0, 500)}`);
  return text ? JSON.parse(text) : {};
}

function jsonOptions(body, method = "POST") {
  return {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  };
}

function tools() {
  return [
    {
      name: "open_timesaver",
      title: "Open Timesaver",
      description: "Start or open the bundled local Timesaver waiting app and return its local URL.",
      inputSchema: {
        type: "object",
        properties: {
          port: { type: "number", description: "Preferred local port. Defaults to 43828." },
          dataDir: {
            type: "string",
            description: "Optional local data directory. Defaults to ~/.codex-timesaver."
          },
          timesaverUrl: {
            type: "string",
            description: "Optional existing Timesaver URL to check instead of starting the bundled app."
          }
        },
        additionalProperties: false
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false
      }
    },
    {
      name: "start_timesaver_session",
      title: "Start Timesaver Session",
      description: "Create an active Timesaver session for the current agent collaboration.",
      inputSchema: {
        type: "object",
        properties: {
          reason: { type: "string" },
          taskLabel: { type: "string" },
          taskModel: {
            type: "object",
            description: "Optional dynamic task model for the current collaboration. Supports taskMatrix, stages, returnChecks, nextPrompts, and rest.",
            additionalProperties: true
          },
          durationSeconds: {
            type: "number",
            description: "Optional session timer duration in seconds. Defaults to 120."
          },
          closeExistingActive: {
            type: "boolean",
            description: "Whether to complete older active sessions before creating this one. Defaults to true."
          },
          port: { type: "number" },
          dataDir: { type: "string" },
          timesaverUrl: { type: "string" }
        },
        additionalProperties: false
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false
      }
    },
    {
      name: "complete_timesaver_session",
      title: "Complete Timesaver Session",
      description: "Mark a Timesaver session complete when the agent is ready to return the result.",
      inputSchema: {
        type: "object",
        properties: {
          sessionId: { type: "string" },
          summary: { type: "string" },
          port: { type: "number" },
          dataDir: { type: "string" },
          timesaverUrl: { type: "string" }
        },
        additionalProperties: false
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false
      }
    },
    {
      name: "update_timesaver_session",
      title: "Update Timesaver Session",
      description: "Update the active Timesaver session with a refined dynamic task model after the agent has understood the current collaboration.",
      inputSchema: {
        type: "object",
        properties: {
          sessionId: {
            type: "string",
            description: "Session id to update. Use active when omitted."
          },
          reason: { type: "string" },
          taskLabel: { type: "string" },
          summary: { type: "string" },
          durationSeconds: {
            type: "number",
            description: "Optional session timer duration in seconds."
          },
          taskModel: {
            type: "object",
            description: "Dynamic task model generated from the current Codex conversation. Supports taskMatrix, returnChecks, stages, nextPrompts, and rest.",
            additionalProperties: true
          },
          port: { type: "number" },
          dataDir: { type: "string" },
          timesaverUrl: { type: "string" }
        },
        additionalProperties: false
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false
      }
    }
  ];
}

async function callTool(id, params) {
  const args = params?.arguments ?? {};

  if (params?.name === "open_timesaver") {
    const result = await ensureTimesaver(args);
    sendResult(id, {
      content: [{
        type: "text",
        text: `Timesaver is ready: ${result.url}\nData directory: ${result.dataDir}`
      }],
      structuredContent: result
    });
    return;
  }

  if (params?.name === "start_timesaver_session") {
    const service = await ensureTimesaver(args);
    const result = await requestJson(
      "/api/sessions",
      jsonOptions({
        reason: args.reason || "agent-collaboration",
        taskLabel: args.taskLabel || "Codex is working",
        taskModel: args.taskModel || {},
        durationSeconds: args.durationSeconds,
        closeExistingActive: args.closeExistingActive
      }),
      { ...args, timesaverUrl: service.url }
    );
    sendResult(id, {
      content: [{
        type: "text",
        text: `Started Timesaver session ${result.session.id}: ${service.url}`
      }],
      structuredContent: { ...result, url: service.url, dataDir: service.dataDir }
    });
    return;
  }

  if (params?.name === "update_timesaver_session") {
    const service = await ensureTimesaver(args);
    const sessionId = args.sessionId || "active";
    const result = await requestJson(
      `/api/sessions/${encodeURIComponent(sessionId)}/model`,
      jsonOptions({
        reason: args.reason,
        taskLabel: args.taskLabel,
        summary: args.summary,
        durationSeconds: args.durationSeconds,
        taskModel: args.taskModel || {}
      }, "PATCH"),
      { ...args, timesaverUrl: service.url }
    );
    sendResult(id, {
      content: [{
        type: "text",
        text: `Updated Timesaver session ${result.session.id}: ${service.url}`
      }],
      structuredContent: { ...result, url: service.url, dataDir: service.dataDir }
    });
    return;
  }

  if (params?.name === "complete_timesaver_session") {
    const sessionId = args.sessionId || "active";
    const result = await requestJson(
      `/api/sessions/${encodeURIComponent(sessionId)}/complete`,
      jsonOptions({ summary: args.summary || "" }),
      args
    );
    sendResult(id, {
      content: [{ type: "text", text: `Completed Timesaver session ${result.session.id}.` }],
      structuredContent: result
    });
    return;
  }

  sendError(id, JsonRpcError.INVALID_PARAMS, `Unknown tool: ${params?.name ?? ""}`);
}

async function handle(message) {
  const { id, method, params } = message;

  if (method === "initialize") {
    sendResult(id, {
      protocolVersion: params?.protocolVersion ?? "2025-11-25",
      capabilities: { tools: {} },
      serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      instructions:
        "Use Timesaver at the start of a Timesaver-assisted collaboration. Open the local app, create a session while working, and complete that session before returning the final result."
    });
    return;
  }

  if (method === "ping") return sendResult(id, {});
  if (method === "tools/list") return sendResult(id, { tools: tools() });

  if (method === "tools/call") {
    try {
      await callTool(id, params);
    } catch (error) {
      sendError(id, JsonRpcError.INVALID_PARAMS, error instanceof Error ? error.message : String(error));
    }
    return;
  }

  if (id !== undefined) sendError(id, JsonRpcError.METHOD_NOT_FOUND, `Method not found: ${method}`);
}

const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
function stopAppProcess() {
  if (appProcess && !appProcess.killed) appProcess.kill();
}
function stopAndExit() {
  stopAppProcess();
  process.exit(0);
}
if (testMode) {
  process.once("SIGTERM", stopAndExit);
  process.once("SIGINT", stopAndExit);
  process.once("exit", stopAppProcess);
}
lines.on("line", (line) => {
  if (!line.trim()) return;
  try {
    const message = JSON.parse(line);
    handle(message).catch((error) => {
      if (message.id !== undefined) sendError(message.id, JsonRpcError.INVALID_PARAMS, String(error));
    });
  } catch {
    // Ignore non-JSON stdout input.
  }
});
