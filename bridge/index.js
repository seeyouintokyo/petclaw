#!/usr/bin/env node
/**
 * OpenClaw Bridge Service for peon-pet
 * Runs on 127.0.0.1:19998
 * Provides GET /state endpoint compatible with peon-pet expectations
 */

const fs = require('fs');
const http = require('http');
const path = require('path');
const { exec } = require('child_process');
const { promisify } = require('util');

const execAsync = promisify(exec);

const PORT = 19998;
const HOST = '127.0.0.1';
const POLL_INTERVAL_MS = 2000; // Poll OpenClaw every 2 seconds
const SESSION_TIMEOUT_MS = 10 * 60 * 1000; // 10 minutes timeout
const MAX_TRANSCRIPT_READ_BYTES = 256 * 1024;

// In-memory session state
const sessions = new Map(); // sessionId -> SessionState

// Event types supported by peon-pet
const EVENTS = {
  SESSION_START: 'SessionStart',
  SESSION_END: 'SessionEnd',
  USER_PROMPT_SUBMIT: 'UserPromptSubmit',
  STOP: 'Stop',
  PERMISSION_REQUEST: 'PermissionRequest',
  POST_TOOL_USE_FAILURE: 'PostToolUseFailure',
  PRE_COMPACT: 'PreCompact'
};

const PERMISSION_SIGNAL_RE = /(permission request|requires approval|approval required|permission error|permission grant url|authorize)/i;

function toUnixSeconds(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return Math.floor(Date.now() / 1000);
  return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
}

function toMillis(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 1e12 ? value : value * 1000;
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

function extractTextContent(content) {
  if (!Array.isArray(content)) return '';
  return content
    .filter(item => item && item.type === 'text' && typeof item.text === 'string')
    .map(item => item.text)
    .join('\n');
}

function hasPermissionSignal(text, strictSystemOnly = false) {
  if (!text || typeof text !== 'string') return false;
  if (!strictSystemOnly) return PERMISSION_SIGNAL_RE.test(text);
  const lower = text.toLowerCase();
  return lower.includes('[system:') && (
    lower.includes('permission grant url')
    || lower.includes('permission error')
    || lower.includes('approval required')
  );
}

/**
 * Extract workspace directory from session data
 */
function extractCwd(sessionData) {
  // Try to get from sessionFile path
  const sessionFile = sessionData.sessionFile || '';
  if (sessionFile) {
    // Path format: ~/.openclaw/agents/main/sessions/xxx.jsonl
    const match = sessionFile.match(/(.+)\/agents\/[^/]+\/sessions\//);
    if (match) {
      return match[1];
    }
  }

  // Fallback: use workspaceDir from systemPromptReport
  const workspaceDir = sessionData.systemPromptReport?.workspaceDir;
  if (workspaceDir) {
    return workspaceDir;
  }

  // Final fallback
  return process.env.HOME || '/tmp';
}

function buildAgentPathMap(byAgent) {
  const map = new Map();
  if (!Array.isArray(byAgent)) return map;
  for (const row of byAgent) {
    if (!row || typeof row !== 'object') continue;
    if (typeof row.agentId === 'string' && typeof row.path === 'string') {
      map.set(row.agentId, row.path);
    }
  }
  return map;
}

function deriveSessionFile(sessionData, agentPathMap) {
  if (sessionData && typeof sessionData.sessionFile === 'string') return sessionData.sessionFile;
  if (!sessionData || typeof sessionData !== 'object') return null;
  if (typeof sessionData.agentId !== 'string') return null;
  if (typeof sessionData.sessionId !== 'string') return null;
  const sessionsIndex = agentPathMap.get(sessionData.agentId);
  if (!sessionsIndex) return null;
  return path.join(path.dirname(sessionsIndex), `${sessionData.sessionId}.jsonl`);
}

function initTranscriptCursor(state, sessionFile) {
  state.sessionFile = sessionFile || null;
  state.offset = 0;
  state.lineBuffer = '';
  if (!state.sessionFile) return;
  try {
    state.offset = fs.statSync(state.sessionFile).size;
  } catch {}
}

function switchTranscriptFile(state, sessionFile) {
  if (!sessionFile || sessionFile === state.sessionFile) return;
  initTranscriptCursor(state, sessionFile);
}

function inferEventFromQueuedEvents(sessionId, queuedEvents) {
  if (!Array.isArray(queuedEvents) || queuedEvents.length === 0) return null;
  const sid = (sessionId || '').toLowerCase();
  for (const item of queuedEvents) {
    const raw = typeof item === 'string' ? item : JSON.stringify(item);
    if (!raw) continue;
    const lower = raw.toLowerCase();
    if (sid && !lower.includes(sid)) continue;
    if (lower.includes('precompact') || lower.includes('pre-compact') || lower.includes('compaction')) {
      return EVENTS.PRE_COMPACT;
    }
    if (lower.includes('permission') || lower.includes('approval') || lower.includes('authorize')) {
      return EVENTS.PERMISSION_REQUEST;
    }
    if (lower.includes('tool failure') || lower.includes('failed') || lower.includes('error')) {
      return EVENTS.POST_TOOL_USE_FAILURE;
    }
  }
  return null;
}

function detectEventFromEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;

  const eventTsMs = toMillis(entry.timestamp);

  if (entry.type === 'compaction') {
    return { event: EVENTS.PRE_COMPACT, eventTsMs };
  }

  if (entry.type !== 'message' || !entry.message || typeof entry.message !== 'object') {
    return null;
  }

  const message = entry.message;
  const messageTsMs = toMillis(message.timestamp || entry.timestamp);

  if (message.role === 'assistant') {
    if (message.stopReason === 'error' || message.errorMessage) {
      return { event: EVENTS.POST_TOOL_USE_FAILURE, eventTsMs: messageTsMs };
    }
    if (message.stopReason === 'stop') {
      return { event: EVENTS.STOP, eventTsMs: messageTsMs };
    }
    const text = extractTextContent(message.content);
    if (hasPermissionSignal(text)) {
      return { event: EVENTS.PERMISSION_REQUEST, eventTsMs: messageTsMs };
    }
    const hasToolCall = Array.isArray(message.content)
      && message.content.some(item => item && (item.type === 'toolCall' || item.type === 'tool_use'));
    if (hasToolCall || text.trim()) {
      return { event: EVENTS.USER_PROMPT_SUBMIT, eventTsMs: messageTsMs };
    }
  }

  if (message.role === 'toolResult') {
    const details = (message.details && typeof message.details === 'object') ? message.details : {};
    const status = String(details.status || '').toLowerCase();
    if (message.isError === true || status === 'error' || status === 'failed') {
      return { event: EVENTS.POST_TOOL_USE_FAILURE, eventTsMs: messageTsMs };
    }

    const text = extractTextContent(message.content);
    if (hasPermissionSignal(text) || hasPermissionSignal(JSON.stringify(details))) {
      return { event: EVENTS.PERMISSION_REQUEST, eventTsMs: messageTsMs };
    }
  }

  if (message.role === 'user') {
    const text = extractTextContent(message.content);
    if (hasPermissionSignal(text, true)) {
      return { event: EVENTS.PERMISSION_REQUEST, eventTsMs: messageTsMs };
    }
  }

  return null;
}

function readNewTranscriptEvent(state) {
  if (!state || !state.sessionFile) return null;

  let fileSize;
  try {
    fileSize = fs.statSync(state.sessionFile).size;
  } catch {
    return null;
  }

  if (fileSize < state.offset) {
    state.offset = 0;
    state.lineBuffer = '';
  }
  if (fileSize === state.offset) return null;

  let readStart = state.offset;
  if ((fileSize - readStart) > MAX_TRANSCRIPT_READ_BYTES) {
    readStart = fileSize - MAX_TRANSCRIPT_READ_BYTES;
    state.lineBuffer = '';
  }

  let chunk;
  try {
    const fd = fs.openSync(state.sessionFile, 'r');
    const len = fileSize - readStart;
    chunk = Buffer.alloc(len);
    fs.readSync(fd, chunk, 0, len, readStart);
    fs.closeSync(fd);
  } catch {
    return null;
  }

  state.offset = fileSize;
  const text = state.lineBuffer + chunk.toString('utf8');
  const lines = text.split('\n');
  state.lineBuffer = lines.pop() || '';

  let latest = null;
  for (const line of lines) {
    if (!line.trim()) continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    const event = detectEventFromEntry(parsed);
    if (!event) continue;
    if ((state.lastEventTsMs || 0) >= event.eventTsMs) continue;
    if (!latest || event.eventTsMs >= latest.eventTsMs) latest = event;
  }

  if (latest) state.lastEventTsMs = latest.eventTsMs;
  return latest;
}

function createSessionState(sessionData, now, event) {
  const updatedAtMs = Number(sessionData.updatedAt) || now;
  const cwd = extractCwd(sessionData);
  const state = {
    timestamp: toUnixSeconds(updatedAtMs),
    cwd,
    event,
    lastSeen: now,
    lastUpdatedAtMs: updatedAtMs,
    lastEventTsMs: updatedAtMs,
    abortedLastRun: !!sessionData.abortedLastRun,
    sessionFile: null,
    offset: 0,
    lineBuffer: '',
  };
  initTranscriptCursor(state, sessionData.sessionFile || null);
  return state;
}

/**
 * Fetch current sessions from OpenClaw
 */
async function fetchOpenClawSessions() {
  try {
    // Use awk to extract JSON starting from first '{' (skip plugin logs)
    // Works on both macOS and Linux
    const cmd = "openclaw status --json 2>/dev/null | awk '/^\\{/{found=1} found{print}'";
    const { stdout } = await execAsync(cmd, {
      timeout: 5000,
      env: { ...process.env },
      shell: true
    });
    const data = JSON.parse(stdout);
    const agentPathMap = buildAgentPathMap(data.sessions?.byAgent);
    const recent = Array.isArray(data.sessions?.recent)
      ? data.sessions.recent.map(session => ({
        ...session,
        sessionFile: deriveSessionFile(session, agentPathMap),
      }))
      : [];
    return {
      recent,
      queuedSystemEvents: Array.isArray(data.queuedSystemEvents) ? data.queuedSystemEvents : [],
    };
  } catch (err) {
    console.error('[Bridge] Failed to fetch OpenClaw status:', err.message);
    return null;
  }
}

/**
 * Update session state based on OpenClaw data
 */
function updateSessions(openClawSessions) {
  const now = Date.now();
  const recentSessions = Array.isArray(openClawSessions?.recent) ? openClawSessions.recent : [];
  const queuedEvents = Array.isArray(openClawSessions?.queuedSystemEvents) ? openClawSessions.queuedSystemEvents : [];
  const currentIds = new Set();

  // Process current sessions from OpenClaw (array format)
  for (const sessionData of recentSessions) {
    const sessionId = sessionData.sessionId;
    if (!sessionId) continue;
    const updatedAtMs = Number(sessionData.updatedAt) || now;

    // Ignore stale historical sessions in status.recent
    if ((now - updatedAtMs) > SESSION_TIMEOUT_MS) {
      continue;
    }

    currentIds.add(sessionId);

    const existing = sessions.get(sessionId);

    if (!existing) {
      // New session
      const state = createSessionState(sessionData, now, EVENTS.SESSION_START);
      sessions.set(sessionId, state);
      console.log(`[Bridge] New session: ${sessionId} (${state.cwd})`);
    } else {
      switchTranscriptFile(existing, sessionData.sessionFile || null);
      existing.lastSeen = now;
      existing.cwd = extractCwd(sessionData);

      let nextEvent = null;
      let nextEventTsMs = updatedAtMs;

      const queuedEvent = inferEventFromQueuedEvents(sessionId, queuedEvents);
      if (queuedEvent) {
        nextEvent = queuedEvent;
        nextEventTsMs = now;
      }

      const transcriptEvent = readNewTranscriptEvent(existing);
      if (transcriptEvent) {
        nextEvent = transcriptEvent.event;
        nextEventTsMs = transcriptEvent.eventTsMs;
      }

      if (!nextEvent && sessionData.abortedLastRun && !existing.abortedLastRun) {
        nextEvent = EVENTS.POST_TOOL_USE_FAILURE;
        nextEventTsMs = updatedAtMs;
      }

      if (!nextEvent && existing.lastUpdatedAtMs !== updatedAtMs) {
        nextEvent = EVENTS.USER_PROMPT_SUBMIT;
        nextEventTsMs = updatedAtMs;
      }

      if (nextEvent) {
        existing.event = nextEvent;
        existing.timestamp = toUnixSeconds(nextEventTsMs);
      } else {
        existing.timestamp = toUnixSeconds(updatedAtMs);
      }

      existing.lastUpdatedAtMs = updatedAtMs;
      existing.abortedLastRun = !!sessionData.abortedLastRun;
    }
  }

  // Remove missing/timed-out sessions
  for (const [sessionId, data] of sessions.entries()) {
    if (!currentIds.has(sessionId) || (now - data.lastSeen) > SESSION_TIMEOUT_MS) {
      sessions.delete(sessionId);
      console.log(`[Bridge] Removed session: ${sessionId}`);
    }
  }
}

/**
 * Build response in peon-pet expected format
 */
function buildResponse() {
  const result = { sessions: {} };

  for (const [sessionId, data] of sessions.entries()) {
    result.sessions[sessionId] = {
      timestamp: data.timestamp,
      cwd: data.cwd,
      event: data.event
    };
  }

  return result;
}

/**
 * HTTP request handler
 */
function handleRequest(req, res) {
  // Enable CORS for local development
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET');
  res.setHeader('Content-Type', 'application/json');

  if (req.method === 'OPTIONS') {
    res.writeHead(200);
    res.end();
    return;
  }

  if (req.method !== 'GET' || req.url !== '/state') {
    res.writeHead(404);
    res.end(JSON.stringify({ error: 'Not found' }));
    return;
  }

  const response = buildResponse();
  res.writeHead(200);
  res.end(JSON.stringify(response));
}

/**
 * Main polling loop
 */
async function poll() {
  const data = await fetchOpenClawSessions();
  if (data) {
    updateSessions(data);
  }
}

/**
 * Start the bridge service
 */
function start() {
  // Create HTTP server
  const server = http.createServer(handleRequest);
  let pollTimer = null;

  server.on('error', (err) => {
    console.error('[Bridge] HTTP server error:', err.message);
    process.exit(1);
  });

  server.listen(PORT, HOST, () => {
    console.log(`[Bridge] OpenClaw bridge running at http://${HOST}:${PORT}`);
    console.log(`[Bridge] Endpoint: GET http://${HOST}:${PORT}/state`);
  });

  // Initial poll
  poll();

  // Start polling loop
  pollTimer = setInterval(poll, POLL_INTERVAL_MS);

  // Graceful shutdown
  process.on('SIGTERM', () => {
    console.log('[Bridge] Shutting down...');
    if (pollTimer) clearInterval(pollTimer);
    server.close(() => {
      process.exit(0);
    });
  });

  process.on('SIGINT', () => {
    console.log('[Bridge] Shutting down...');
    if (pollTimer) clearInterval(pollTimer);
    server.close(() => {
      process.exit(0);
    });
  });
}

if (require.main === module) {
  start();
}

module.exports = {
  EVENTS,
  buildAgentPathMap,
  deriveSessionFile,
  detectEventFromEntry,
  toUnixSeconds,
  extractCwd,
};
