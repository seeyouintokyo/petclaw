'use strict';

const {
  EVENTS,
  buildAgentPathMap,
  deriveSessionFile,
  detectEventFromEntry,
} = require('../bridge/index');

describe('bridge event mapping', () => {
  test('maps compaction entry to PreCompact', () => {
    const entry = {
      type: 'compaction',
      timestamp: '2026-03-28T00:00:00.000Z',
    };
    const detected = detectEventFromEntry(entry);
    expect(detected.event).toBe(EVENTS.PRE_COMPACT);
  });

  test('maps assistant stop to Stop', () => {
    const entry = {
      type: 'message',
      message: {
        role: 'assistant',
        stopReason: 'stop',
        timestamp: 1774679000123,
      },
    };
    const detected = detectEventFromEntry(entry);
    expect(detected.event).toBe(EVENTS.STOP);
  });

  test('maps assistant error to PostToolUseFailure', () => {
    const entry = {
      type: 'message',
      message: {
        role: 'assistant',
        stopReason: 'error',
        errorMessage: 'provider timeout',
        timestamp: 1774679000123,
      },
    };
    const detected = detectEventFromEntry(entry);
    expect(detected.event).toBe(EVENTS.POST_TOOL_USE_FAILURE);
  });

  test('maps failed tool result to PostToolUseFailure', () => {
    const entry = {
      type: 'message',
      message: {
        role: 'toolResult',
        details: { status: 'failed' },
        timestamp: 1774679000123,
      },
    };
    const detected = detectEventFromEntry(entry);
    expect(detected.event).toBe(EVENTS.POST_TOOL_USE_FAILURE);
  });

  test('maps permission-like user system text to PermissionRequest', () => {
    const entry = {
      type: 'message',
      message: {
        role: 'user',
        content: [
          { type: 'text', text: '[System: permission error. Permission grant URL: https://example.com]' },
        ],
      },
    };
    const detected = detectEventFromEntry(entry);
    expect(detected.event).toBe(EVENTS.PERMISSION_REQUEST);
  });

  test('maps assistant tool call activity to UserPromptSubmit', () => {
    const entry = {
      type: 'message',
      message: {
        role: 'assistant',
        content: [
          { type: 'toolCall', id: 'x1', name: 'exec', arguments: { command: 'echo 1' } },
        ],
      },
    };
    const detected = detectEventFromEntry(entry);
    expect(detected.event).toBe(EVENTS.USER_PROMPT_SUBMIT);
  });
});

describe('bridge session file mapping', () => {
  test('derives sessionFile from byAgent path', () => {
    const byAgent = [
      { agentId: 'main', path: '/Users/demo/.openclaw/agents/main/sessions/sessions.json' },
    ];
    const map = buildAgentPathMap(byAgent);
    const sessionFile = deriveSessionFile(
      { agentId: 'main', sessionId: '11111111-1111-1111-1111-111111111111' },
      map
    );

    expect(sessionFile).toBe('/Users/demo/.openclaw/agents/main/sessions/11111111-1111-1111-1111-111111111111.jsonl');
  });
});
