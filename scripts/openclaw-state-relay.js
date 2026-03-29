#!/usr/bin/env node
'use strict';

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const HOST = process.env.OPENCLAW_STATE_HOST || '127.0.0.1';
const PORT = Number(process.env.OPENCLAW_STATE_PORT || 19998);
const STATE_FILE = process.env.OPENCLAW_STATE_FILE
  || path.join(os.homedir(), '.claude', 'hooks', 'peon-ping', '.state.json');

const VALID_EVENTS = new Set([
  'SessionStart',
  'Stop',
  'UserPromptSubmit',
  'PermissionRequest',
  'PostToolUseFailure',
  'PreCompact',
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return {};
  }
}

function toUnixSeconds(timestamp) {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) return null;
  if (timestamp > 1e12) return Math.floor(timestamp / 1000);
  return Math.floor(timestamp);
}

function normalizeEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (typeof entry.event !== 'string' || !VALID_EVENTS.has(entry.event)) return null;
  const ts = toUnixSeconds(entry.timestamp);
  if (ts === null) return null;

  return {
    timestamp: ts,
    cwd: typeof entry.cwd === 'string' ? entry.cwd : null,
    event: entry.event,
  };
}

function normalizeState(rawState) {
  const sessions = {};
  if (!rawState || typeof rawState !== 'object') return { sessions };

  if (rawState.sessions && typeof rawState.sessions === 'object' && !Array.isArray(rawState.sessions)) {
    for (const [sid, entry] of Object.entries(rawState.sessions)) {
      if (!UUID_RE.test(sid)) continue;
      const normalized = normalizeEntry(entry);
      if (normalized) sessions[sid] = normalized;
    }
    return { sessions };
  }

  const last = rawState.last_active;
  if (!last || typeof last !== 'object') return { sessions };
  if (typeof last.session_id !== 'string' || !UUID_RE.test(last.session_id)) return { sessions };
  const normalized = normalizeEntry(last);
  if (normalized) sessions[last.session_id] = normalized;
  return { sessions };
}

function writeJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);

  if (req.method === 'GET' && url.pathname === '/state') {
    const rawState = readJsonSafe(STATE_FILE);
    return writeJson(res, 200, normalizeState(rawState));
  }

  if (req.method === 'GET' && url.pathname === '/health') {
    return writeJson(res, 200, { ok: true });
  }

  return writeJson(res, 404, { error: 'Not Found' });
});

server.listen(PORT, HOST, () => {
  console.log(`[openclaw-state-relay] http://${HOST}:${PORT}/state -> ${STATE_FILE}`);
});
