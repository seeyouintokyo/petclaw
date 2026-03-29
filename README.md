# petclaw

A macOS desktop pet for OpenClaw workflows — an orc that reacts to Claude Code/OpenClaw events with sprite animations. Built on Electron + Three.js.

Based on the original project: `PeonPing/peon-pet` (`https://github.com/PeonPing/peon-pet`).

Sits in the bottom-left corner of your screen, floats over all windows, and ignores mouse clicks (hover for tooltips).

## Asset notice

This repository intentionally does **not** include `.png` assets.
Please provide your own PNG assets (for example under `renderer/assets` and any other expected sprite folders) before running asset-dependent flows.

## Requirements

- macOS (Linux/Windows untested)
- Node.js 18+
- OpenClaw status service available

## Quick start

```bash
git clone https://github.com/seeyouintokyo/petclaw.git
cd petclaw
npm install
npm start
```

Check your dock for the Petclaw icon — right-click it for controls.

## Install permanently (auto-start at login)

```bash
./install.sh
```

Installs a macOS LaunchAgent that starts petclaw at login and restarts it if it quits.

To remove:

```bash
./uninstall.sh
```

## Dock controls

Right-click the dock icon:

- **Hide Pet** / **Show Pet** — toggle visibility without quitting
- **Quit** — exit completely

## Animations

| Claude Code event | Animation |
|---|---|
| Session start / resume | Waking up (plays once) |
| Prompt submit | Typing |
| Task complete (Stop) | Celebrate |
| Permission request / context compact | Alarmed |
| Tool failure | Annoyed |

The orc stays in typing mode while any session is actively working (event within last 30 s). Returns to sleeping after 30 s of inactivity.

## Session dots

Up to 10 glowing orbs appear above the orc — one per tracked Claude Code session:

- **Bright pulsing green** — active (event within last 30 s)
- **Dim green** — idle (last event 30 s–2 min ago)

Sessions are removed when Claude Code fires `SessionEnd`, or automatically after 10 min of inactivity.

Hover over a dot to see the project folder and status. Hover anywhere on the widget to see all active project names.

## Dependencies

- **boolean**: Replaced with a local shim (`patches/boolean-shim`) via `overrides` so the deprecated `boolean` package is not installed. The shim matches the same API (`boolean`, `isBooleanable`).
- **glob / inflight**: These come from **Jest** (and related packages). Jest 29 still uses `glob@7`, which depends on deprecated `inflight`. You may see npm deprecation warnings; they are harmless. Upgrading to `glob@10` would require Jest to use the new API (see [jestjs/jest#15173](https://github.com/jestjs/jest/issues/15173), [#15910](https://github.com/jestjs/jest/issues/15910)). Until Jest updates, the warnings can be ignored or suppressed.

## Development

```bash
npm run dev    # starts with DevTools detached
npm test       # runs Jest test suite (63 tests)
```

## OpenClaw Remote State Mode

`petclaw` can poll a remote OpenClaw state endpoint at `remoteUrl/state`.

- Use `--remote-only` to disable local `~/.claude/projects` JSONL watching
- Use `--remote-url` to point at your OpenClaw status service

```bash
npm run dev -- --remote-only --remote-url http://127.0.0.1:19998 --character openclaw-demo
```

Expected `/state` payload shape (timestamp in Unix seconds):

```json
{
  "sessions": {
    "11111111-1111-1111-1111-111111111111": {
      "timestamp": 1767225600,
      "cwd": "/Users/demo/project",
      "event": "UserPromptSubmit"
    }
  }
}
```

Remote events should use these names: `SessionStart`, `Stop`, `UserPromptSubmit`, `PermissionRequest`, `PostToolUseFailure`, `PreCompact`.

For local demo/testing, run the bundled relay that serves `/state` from `~/.claude/hooks/peon-ping/.state.json`:

```bash
npm run state-relay
```

Simulate an event by writing to the peon-ping state file:

```bash
python3 -c "
import json, time, os, uuid
f = os.path.expanduser('~/.claude/hooks/peon-ping/.state.json')
try: state = json.load(open(f))
except: state = {}
state['last_active'] = {
  'session_id': str(uuid.uuid4()),
  'timestamp': time.time(),
  'event': 'PermissionRequest'
}
json.dump(state, open(f, 'w'))
"
```

Valid events: `SessionStart`, `SessionEnd`, `Stop`, `UserPromptSubmit`, `PermissionRequest`, `PostToolUseFailure`, `PreCompact`

## Sprite atlas

The orc sprite sheet is a 6×6 pixel art atlas (`renderer/assets/orc-sprite-atlas.png`, 3072×3072). Row layout:

| Row | Animation |
|---|---|
| 0 | Sleeping |
| 1 | Waking |
| 2 | Typing |
| 3 | Alarmed |
| 4 | Celebrate |
| 5 | Annoyed |

See `docs/sprite-atlas-prompt.md` for the generation prompt used with image models.
