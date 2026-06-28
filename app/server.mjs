import { createServer } from "node:http";
import { homedir } from "node:os";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = fileURLToPath(new URL(".", import.meta.url));
const args = parseArgs(process.argv.slice(2));
const publicDir = resolve(args.publicDir || process.env.CODEX_TIMESAVER_PUBLIC_DIR || join(rootDir, "public"));
const dataDir = resolve(
  args.dataDir ||
  process.env.CODEX_TIMESAVER_DATA_DIR ||
  process.env.CODEX_TIMESAVER_HOME ||
  join(homedir(), ".codex-timesaver")
);
const sessionsFile = join(dataDir, "sessions.json");
const port = Number(args.port || process.env.PORT || process.env.CODEX_TIMESAVER_PORT || 43828);
const DEFAULT_SESSION_DURATION_SECONDS = 120;

const contentTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml"
};

function parseArgs(argv) {
  const parsed = {};
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === "--port") parsed.port = argv[++index];
    else if (value.startsWith("--port=")) parsed.port = value.slice("--port=".length);
    else if (value === "--data-dir") parsed.dataDir = argv[++index];
    else if (value.startsWith("--data-dir=")) parsed.dataDir = value.slice("--data-dir=".length);
    else if (value === "--public-dir") parsed.publicDir = argv[++index];
    else if (value.startsWith("--public-dir=")) parsed.publicDir = value.slice("--public-dir=".length);
  }
  return parsed;
}

await mkdir(dataDir, { recursive: true });
await ensureSessionsFile();

function sendJson(response, status, value) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store"
  });
  response.end(JSON.stringify(value));
  return true;
}

function sendError(response, status, message) {
  return sendJson(response, status, { error: message });
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new Error("Request body cannot exceed 1MB");
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

function createId() {
  return `session-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function textValue(value, fallback = "") {
  if (value === undefined || value === null) return fallback;
  return String(value);
}

function numberValue(value, fallback = null) {
  if (value === undefined || value === null || value === "") return fallback;
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function clamp(number, min, max) {
  return Math.min(max, Math.max(min, number));
}

function timestampMs(value, fallback) {
  if (!value) return fallback;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function normalizeTaskMatrix(value = []) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 8).map((item) => ({
    task: textValue(item?.task),
    risk: textValue(item?.risk),
    acceptance: textValue(item?.acceptance)
  })).filter((item) => item.task || item.risk || item.acceptance);
}

function normalizeStages(value = []) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 8).map((item) => ({
    stage: textValue(item?.stage),
    status: textValue(item?.status),
    returnFocus: textValue(item?.returnFocus),
    risk: textValue(item?.risk),
    acceptance: textValue(item?.acceptance)
  })).filter((item) => item.stage || item.status || item.returnFocus);
}

function normalizeChecks(value = []) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 6).map((item) => ({
    dimension: textValue(item?.dimension),
    question: textValue(item?.question),
    standard: textValue(item?.standard)
  })).filter((item) => item.dimension || item.question || item.standard);
}

function normalizeTextList(value = []) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 6).map((item) => textValue(item).trim()).filter(Boolean);
}

function normalizeTaskModel(model = {}) {
  return {
    taskType: textValue(model.taskType),
    agentState: textValue(model.agentState),
    progress: numberValue(model.progress),
    durationSeconds: numberValue(model.durationSeconds),
    goal: textValue(model.goal),
    boundary: textValue(model.boundary),
    currentStage: textValue(model.currentStage),
    mainRisk: textValue(model.mainRisk),
    returnFocus: textValue(model.returnFocus),
    inputMaterial: textValue(model.inputMaterial),
    outputForm: textValue(model.outputForm),
    outOfScope: textValue(model.outOfScope),
    constraints: textValue(model.constraints),
    userFocus: textValue(model.userFocus),
    taskMatrix: normalizeTaskMatrix(model.taskMatrix),
    stages: normalizeStages(model.stages),
    returnChecks: normalizeChecks(model.returnChecks),
    nextPrompts: normalizeTextList(model.nextPrompts),
    rest: {
      title: textValue(model.rest?.title),
      instruction: textValue(model.rest?.instruction),
      promise: textValue(model.rest?.promise),
      reminders: normalizeTextList(model.rest?.reminders)
    }
  };
}

function mergeTaskModel(existing = {}, next = {}) {
  const merged = { ...existing };
  const scalarFields = [
    "taskType",
    "agentState",
    "goal",
    "boundary",
    "currentStage",
    "mainRisk",
    "returnFocus",
    "inputMaterial",
    "outputForm",
    "outOfScope",
    "constraints",
    "userFocus"
  ];

  for (const field of scalarFields) {
    if (Object.hasOwn(next, field)) merged[field] = next[field];
  }

  for (const field of ["taskMatrix", "stages", "returnChecks", "nextPrompts"]) {
    if (Object.hasOwn(next, field)) merged[field] = next[field];
  }

  if (Object.hasOwn(next, "rest")) {
    merged.rest = {
      ...(existing.rest || {}),
      ...(next.rest || {})
    };
  }

  return normalizeTaskModel(merged);
}

function normalizeSession(session = {}) {
  const now = new Date().toISOString();
  const rawModel = session.taskModel || session.model || {};
  const status = session.status === "complete" ? "complete" : "active";
  const durationSeconds = Math.round(clamp(
    numberValue(session.durationSeconds, numberValue(rawModel.durationSeconds, DEFAULT_SESSION_DURATION_SECONDS)),
    15,
    24 * 60 * 60
  ));
  return {
    id: String(session.id || createId()),
    status,
    reason: textValue(session.reason, "agent-collaboration"),
    taskLabel: textValue(session.taskLabel, "Codex is working"),
    summary: textValue(session.summary),
    taskModel: normalizeTaskModel(rawModel),
    durationSeconds,
    startedAt: session.startedAt || now,
    completedAt: status === "complete" ? session.completedAt || now : null
  };
}

function stageProgress(session) {
  const stages = session.taskModel?.stages || [];
  if (stages.length === 0) return null;

  const score = stages.reduce((total, stage) => {
    const status = String(stage.status || "").toLowerCase();
    if (/(complete|completed|done|pass|passed|完成|通过|已完成)/.test(status)) return total + 1;
    if (/(running|active|processing|in[- ]?progress|进行|处理中|执行中)/.test(status)) return total + 0.5;
    return total;
  }, 0);

  return clamp(Math.round((score / stages.length) * 100), 0, 100);
}

function durationProgress(elapsedMs, durationSeconds) {
  const durationMs = Math.max(1, durationSeconds * 1000);
  return clamp(Math.round((elapsedMs / durationMs) * 99), 0, 99);
}

function sessionProgress(session, elapsedMs) {
  if (session.status === "complete") return 100;

  const explicitProgress = numberValue(session.taskModel?.progress);
  if (explicitProgress !== null) return clamp(Math.round(explicitProgress), 0, 99);

  const progressFromStages = stageProgress(session);
  if (progressFromStages !== null) return clamp(progressFromStages, 0, 99);

  return durationProgress(elapsedMs, session.durationSeconds || DEFAULT_SESSION_DURATION_SECONDS);
}

function sessionTiming(session, nowMs = Date.now()) {
  const durationSeconds = session.durationSeconds || DEFAULT_SESSION_DURATION_SECONDS;
  const durationMs = durationSeconds * 1000;
  const startedMs = timestampMs(session.startedAt, nowMs);
  const completedMs = session.status === "complete"
    ? timestampMs(session.completedAt, nowMs)
    : null;
  const endedMs = completedMs ?? nowMs;
  const elapsedMs = Math.max(0, endedMs - startedMs);
  const elapsedSeconds = Math.floor(elapsedMs / 1000);
  const remainingMs = session.status === "complete"
    ? 0
    : Math.max(0, durationMs - elapsedMs);
  const remainingSeconds = Math.ceil(remainingMs / 1000);

  return {
    startedAt: new Date(startedMs).toISOString(),
    completedAt: completedMs ? new Date(completedMs).toISOString() : null,
    serverNow: new Date(nowMs).toISOString(),
    isRunning: session.status !== "complete",
    durationMs,
    durationSeconds,
    elapsedMs,
    elapsedSeconds,
    remainingMs,
    remainingSeconds,
    processedMs: elapsedMs,
    processedSeconds: elapsedSeconds,
    progress: sessionProgress(session, elapsedMs)
  };
}

function publicSession(session, nowMs = Date.now()) {
  const timing = sessionTiming(session, nowMs);
  return {
    ...session,
    startedAt: timing.startedAt,
    completedAt: timing.completedAt,
    durationSeconds: timing.durationSeconds,
    timing,
    durationMs: timing.durationMs,
    remainingMs: timing.remainingMs,
    remainingSeconds: timing.remainingSeconds,
    elapsedMs: timing.elapsedMs,
    elapsedSeconds: timing.elapsedSeconds,
    processedMs: timing.processedMs,
    processedSeconds: timing.processedSeconds,
    progress: timing.progress
  };
}

function publicSessions(value) {
  const nowMs = Date.now();
  return {
    serverNow: new Date(nowMs).toISOString(),
    sessions: value.sessions.map((session) => publicSession(session, nowMs))
  };
}

async function ensureSessionsFile() {
  if (await exists(sessionsFile)) return;
  await writeFile(sessionsFile, `${JSON.stringify({ sessions: [] }, null, 2)}\n`, "utf8");
}

async function readSessions() {
  const value = JSON.parse(await readFile(sessionsFile, "utf8"));
  return {
    sessions: Array.isArray(value.sessions) ? value.sessions.map(normalizeSession) : []
  };
}

async function saveSessions(value) {
  const next = {
    sessions: Array.isArray(value.sessions) ? value.sessions.map(normalizeSession) : []
  };
  await writeFile(sessionsFile, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  return next;
}

async function activeSession() {
  const value = await readSessions();
  const session = value.sessions.find((item) => item.status === "active") || null;
  return session ? publicSession(session) : null;
}

function completeExistingActiveSessions(value, summary, completedAt = new Date().toISOString()) {
  for (const session of value.sessions) {
    if (session.status !== "active") continue;
    session.status = "complete";
    session.completedAt = completedAt;
    if (!session.summary) session.summary = summary;
  }
}

async function serveFile(response, filePath, allowedRoots = [publicDir]) {
  const normalized = resolve(filePath);
  const allowed = allowedRoots.some((base) => {
    const normalizedBase = resolve(base);
    const relativePath = relative(normalizedBase, normalized);
    return relativePath === "" ||
      (!isAbsolute(relativePath) && relativePath !== ".." && !relativePath.startsWith(`..${sep}`));
  });
  if (!allowed) return sendError(response, 403, "Forbidden");

  try {
    const file = await readFile(normalized);
    response.writeHead(200, {
      "content-type": contentTypes[extname(normalized).toLowerCase()] || "application/octet-stream",
      "cache-control": "no-store"
    });
    response.end(file);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return sendError(response, 404, "Not found");
    throw error;
  }
}

async function handleApi(request, response, url) {
  if (request.method === "GET" && url.pathname === "/api/health") {
    return sendJson(response, 200, {
      ok: true,
      app: "0628-timesaver",
      version: "0.1.0",
      dataDir,
      publicDir,
      activeSession: await activeSession()
    });
  }

  if (request.method === "GET" && url.pathname === "/api/sessions") {
    return sendJson(response, 200, publicSessions(await readSessions()));
  }

  if (request.method === "POST" && url.pathname === "/api/sessions") {
    const body = await readBody(request);
    const value = await readSessions();
    if (body.closeExistingActive !== false) {
      completeExistingActiveSessions(value, "Closed because a newer Timesaver session started.");
    }
    const session = normalizeSession({
      reason: body.reason,
      taskLabel: body.taskLabel,
      taskModel: body.taskModel,
      durationSeconds: body.durationSeconds,
      status: "active"
    });
    value.sessions.unshift(session);
    const saved = await saveSessions(value);
    const savedSession = saved.sessions.find((item) => item.id === session.id);
    return sendJson(response, 201, { session: publicSession(savedSession || session) });
  }

  const modelMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/model$/);
  if ((request.method === "POST" || request.method === "PATCH") && modelMatch) {
    const sessionId = decodeURIComponent(modelMatch[1]);
    const body = await readBody(request);
    const value = await readSessions();
    const session = sessionId === "active"
      ? value.sessions.find((item) => item.status === "active")
      : value.sessions.find((item) => item.id === sessionId);
    if (!session) return sendError(response, 404, "Session not found");
    if (Object.hasOwn(body, "taskLabel")) session.taskLabel = textValue(body.taskLabel, session.taskLabel);
    if (Object.hasOwn(body, "reason")) session.reason = textValue(body.reason, session.reason);
    if (Object.hasOwn(body, "summary")) session.summary = textValue(body.summary, session.summary);
    if (Object.hasOwn(body, "durationSeconds")) {
      session.durationSeconds = Math.round(clamp(numberValue(body.durationSeconds, session.durationSeconds), 15, 24 * 60 * 60));
    }
    session.taskModel = mergeTaskModel(session.taskModel, body.taskModel || {});
    const saved = await saveSessions(value);
    const savedSession = saved.sessions.find((item) => item.id === session.id);
    return sendJson(response, 200, { session: publicSession(savedSession || session) });
  }

  const completeMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/complete$/);
  if (request.method === "POST" && completeMatch) {
    const sessionId = decodeURIComponent(completeMatch[1]);
    const body = await readBody(request);
    const value = await readSessions();
    const session = sessionId === "active"
      ? value.sessions.find((item) => item.status === "active")
      : value.sessions.find((item) => item.id === sessionId);
    if (!session) return sendError(response, 404, "Session not found");
    const completedAt = new Date().toISOString();
    session.status = "complete";
    session.summary = String(body.summary || "");
    session.completedAt = completedAt;
    const saved = await saveSessions(value);
    const savedSession = saved.sessions.find((item) => item.id === session.id);
    return sendJson(response, 200, { session: publicSession(savedSession || session, Date.parse(completedAt)) });
  }

  return sendError(response, 404, "API not found");
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
    if (url.pathname.startsWith("/api/")) return await handleApi(request, response, url);
    if (url.pathname === "/") return await serveFile(response, join(publicDir, "index.html"));
    return await serveFile(response, join(publicDir, decodeURIComponent(url.pathname.slice(1))));
  } catch (error) {
    const status = error.status || 500;
    if (status >= 500) console.error(error);
    return sendError(response, status, error.message || "Internal server error");
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Timesaver started: http://127.0.0.1:${port}`);
  console.log(`Data directory: ${dataDir}`);
});
