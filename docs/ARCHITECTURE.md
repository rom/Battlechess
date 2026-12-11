# Battlechess – architecture

Battlechess is a single static Go binary that serves an embedded browser
client and a tiny JSON API for the top-10 lists. All gameplay (rules, AI,
arena, music) runs in the browser; the server only validates and stores
scores.

```
 browser                                               battlechess (Go)
┌───────────────────────────────────────────┐        ┌──────────────────────────────┐
│ main.js  App: loop, modes, resize, exit   │  GET   │ static.go  embedded web/     │
│  ├ ui.js        menus, HUD, settings      │ ─────▶ │            (gzip, ETag)      │
│  ├ game.js      campaign flow, scoring    │        │                              │
│  │  ├ chess.js  rules engine              │  GET   │ /api/config  game defaults   │
│  │  ├ levels.js 40 levels, tide           │ ─────▶ │ /api/scores  top-10 lists    │
│  │  ├ fighters.js pieces → fighters, odds │  POST  │ /api/scores  submit a run    │
│  │  └ ai-worker.js ─ ai.js (Web Worker)   │ ─────▶ │   validate → scores.Store    │
│  ├ board.js     board scene (canvas 2D)   │        │              (data/scores.json)
│  ├ arena.js     fight scene (canvas 2D)   │        │ /healthz /readyz /api/version│
│  ├ fx.js pieces.js  particles, sprites    │        │                              │
│  ├ audio.js     procedural music, SFX     │        │ sandbox: Landlock, seccomp,  │
│  ├ input.js     keys, gamepad, touch      │        │   caps, no_new_privs, setuid │
│  └ store.js     settings, saved run       │        └──────────────────────────────┘
└───────────────────────────────────────────┘
```

## Repository layout

| Path | Contents |
|---|---|
| `cmd/battlechess/` | `main.go`: configuration loading, listeners, TLS, sandbox, signals |
| `internal/config/` | the `Config` struct, defaults, JSON file, `BATTLECHESS_*` environment, flags, validation |
| `internal/server/` | HTTP handlers, security headers, static files, rate limiter, certificate reloader |
| `internal/scores/` | top-10 store, submission validation, score plausibility caps |
| `internal/sandbox/` | Linux self-confinement (shared with the arcade launcher) |
| `web/` | the client, embedded into the binary with `go:embed` |
| `web/test/` | Node tests for the rules engine and the AI |
| `configs/` | example configuration |
| `deploy/` | systemd units, SELinux module, AppArmor profile, arcade catalog entry and cover |
| `scripts/` | certificates (self-signed, Let's Encrypt) and installer |
| `docs/` | this documentation |

## Server

### Start-up sequence

1. Defaults → `-config` JSON file (unknown keys are errors) →
   `BATTLECHESS_*` environment → command line flags. The flags are parsed
   first and replayed last, so they always win.
2. `Validate()` checks every value; `-check-config` stops here.
3. The score store is opened (a corrupt file is renamed aside, never lost).
4. The handler is built: the embedded client is read once into memory, each
   file with a strong ETag and, when it helps, a precomputed gzip variant.
5. Listeners are opened (main port, optional HTTP→HTTPS redirect port);
   certificates are loaded.
6. **Then** the sandbox is applied: from here on the process can no longer
   open new ports, read files outside its certificate directories, or write
   outside the data directory.
7. Serve. `SIGHUP` reloads the certificate, `SIGINT`/`SIGTERM` mark the
   server not ready and shut down gracefully.

### HTTP API

| Method & path | Purpose |
|---|---|
| `GET /healthz` | liveness (`ok`) – used by the arcade launcher |
| `GET /readyz` | readiness; 503 while shutting down |
| `GET /api/version` | `{"name":"battlechess","version":…}` |
| `GET /api/config` | gameplay defaults for the client (difficulty, lives, theme, volumes, tide turns, fight time, unlock-all, exit URL, scores enabled) |
| `GET /api/scores?difficulty=<id\|all>` | `{"enabled":true,"difficulty":…,"entries":[…]}`; `&tables=1` adds every difficulty's table |
| `POST /api/scores` | submit a finished run, returns `{"ok":true,"rank":n,"entry":…,"entries":[…]}` (rank 0 = did not place) |

An entry is
`{"name","score","level","difficulty","won","xp","seconds","date"}`.

### Score validation

Scores are computed in the browser, so the server cannot prove them. It
rejects what is impossible and limits abuse:

- name: 1–16 letters, digits, spaces, `-`, `_`, `.`;
- difficulty known, level 1–40, a *won* run must end at level 40;
- score ≤ the sum of the per-level caps (6000 + 1500 × level) of the cleared
  levels × the difficulty multiplier – the client applies the same cap;
- at least 10 seconds per cleared level;
- JSON content type, same-origin (`Origin` and `Sec-Fetch-Site`), body ≤
  `maxBodyBytes`, unknown fields rejected;
- per-client rate limit (`score-rate` per minute); behind a proxy the client
  address comes from `X-Forwarded-For` only for `trusted-proxies`.

The store writes `data/scores.json` atomically (temp file + rename).

### Security headers

Every response carries a strict CSP (`default-src 'self'`, no inline
scripts or styles, `frame-ancestors` from the configuration),
`X-Content-Type-Options`, `Referrer-Policy`, `Cross-Origin-Resource-Policy`,
`Permissions-Policy` and, with TLS, HSTS. See [SECURITY.md](SECURITY.md).

## Client

Plain ES modules, no build step, no dependencies, no third-party requests.

### Main loop and modes

`main.js` owns one `requestAnimationFrame` loop and a mode: `title`,
`board` or `arena`. The active scene gets `update(dt)` and `render()`;
menus are DOM overlays managed by `ui.js` (a screen stack with spatial
focus navigation so everything works with keys and gamepads). The canvas
is sized to the device pixel ratio times a render scale that adapts to the
frame rate (or a fixed scale chosen in the settings).

### Game flow (`game.js`)

`Game` is written as `async` code: `startLevel` → `playerTurn` (waits for a
move from the board) → `executeMove` → `fight` → `afterPly` → `aiTurn` …
A capture awaits `board.animateMove`, then either the quick odds roll or
`zoomTo` → versus card → `app.enterArena()` which resolves with the fight
result, then applies it with `Position.make` or `Position.makeFailedCapture`.

### Rules engine (`chess.js`)

- Mailbox board: `Int8Array(64)`, positive = light, negative = dark,
  1–6 = pawn … king.
- Moves are integers: `from | to << 6 | promo << 12 | flags << 15`.
- Incremental Zobrist hash (two 32-bit halves), make/unmake with an undo
  stack, pseudo-legal generation plus a legality filter.
- `hp: Float32Array(64)` travels with the pieces.
- `makeFailedCapture` removes the attacker instead of the defender; kings
  can therefore be captured, which `legal()` accounts for.
- Tested with perft against the standard reference positions.

### AI (`ai.js`, `ai-worker.js`)

Negamax alpha-beta with iterative deepening inside a time budget, a 2¹⁸
entry transposition table, quiescence search, killer moves and history
heuristic, MVV-LVA ordering, piece-square tables (with an endgame king
table), a tide term and a mop-up term. Captures are searched as expected values: the
child score is shifted by the expected loss `(1 − p) × (Va + Vd) × 0.75`,
where `p` is the fight odds from `fighters.js`, by shifting the search
window. The worker gets the position, the tide luminance and the fighter
modifiers. If module workers are unavailable the same code runs on the
main thread.

### Arena (`arena.js`)

A simulation stepped once per frame (dt capped at 50 ms; world 1600 × 1000,
or 1000 × 1500 in portrait)
with circle collision against pillars and walls, projectiles, melee arcs,
specials, an enemy controller whose reaction time, aim error and special
use scale with the difficulty, and boss pattern scripts (`fan`, `ring`,
`spiral`, `wave`, `homing`, `pool`, `pull`) that switch with the boss
phase. Hits feed particles, damage numbers, screen shake and hit-stop.

### Rendering

Canvas 2D only. Pieces are drawn from `Path2D` silhouettes with gradients
and cached as sprites per colour and size (`pieces.js`); glows are cached
radial gradients (`fx.js`). The board recomputes its static layers only on
resize or theme change.

### Audio (`audio.js`)

A WebAudio graph: master → music / SFX buses → compressor. `playSong`
builds a song from a seed and the chapter's mode, tempo and instruments
and schedules it ahead with a look-ahead timer. Intensity 0/1/2 fades
layers in and out (board, fight, boss). SFX are short synthesized voices.
Audio starts on the first user gesture, as browsers require.

### Persistence

`localStorage` holds the settings (keys, colours, theme, volumes, video and
game options) and the current run, saved after every level. Nothing
personal is sent to the server except the name typed into the top-10 form.

### Arcade launcher integration

See [ARCADE.md](ARCADE.md): the server accepts the launcher's `-listen`,
`-port` and `-data-dir` arguments, answers `/healthz`, exposes the top-10
lists in the launcher's format, and the client's *Exit* sends the
launcher's `exit` message to its parent frame.
