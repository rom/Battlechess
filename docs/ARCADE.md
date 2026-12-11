# Battlechess in the arcade launcher

Battlechess runs on its own, but it is also built to be one of the games of
the [arcade launcher](https://github.com/rom/arcadelauncher): the launcher
starts it as a child process, frames it, shows its top 10 in the shared
hall of fame and takes the player back to the menu when they leave.

## Catalog entry

Add the entry from [`deploy/arcade/battlechess.catalog.json`](../deploy/arcade/battlechess.catalog.json)
to the `games` array of the launcher's configuration, and copy the cover
[`deploy/arcade/battlechess.jpg`](../deploy/arcade/battlechess.jpg)
(960 × 600) to the launcher's `web/img/covers/`.

```json
{
  "id": "battlechess",
  "title": "Battlechess",
  "command": "battlechess",
  "args": ["-listen", "{address}", "-port", "{port}", "-data-dir", "{data}",
           "-trusted-proxies", "127.0.0.1/32,::1/128"],
  "healthPath": "/healthz",
  "nativeGamepad": true,
  "highScores": {
    "paths": ["/api/scores?difficulty=all"],
    "list": "entries", "name": "name", "score": "score", "date": "date", "detail": "difficulty",
    "submitPath": "/api/scores"
  },
  "source": { "repo": "https://github.com/rom/battlechess", "build": "make build",
              "install": ["bin/battlechess:battlechess"] }
}
```

(abridged – the file also has the description, tags, controls and key map.)

## How the pieces fit

| Launcher expects | Battlechess provides |
|---|---|
| `{address}`, `{port}`, `{data}` arguments | `-listen`, `-port`, `-data-dir` flags |
| a health check | `GET /healthz` → `ok` |
| start-up and shutdown under its supervision | listens immediately; `SIGTERM` shuts down gracefully within `timeouts.shutdown` (10 s) |
| the client IP behind its gateway | `-trusted-proxies 127.0.0.1/32,::1/128` takes it from `X-Forwarded-For` |
| a high-score list | `GET /api/scores?difficulty=all` → `{"entries":[{"name","score","date","difficulty",…}]}` |
| "a round is over" | the client `POST`s `/api/scores` when a run ends; the launcher's bridge sees the `submitPath` |
| framing | the gateway rewrites the game's `frame-ancestors` to the launcher origin; nothing to configure |
| gamepads | `nativeGamepad: true` – the game reads the Gamepad API itself (standard mapping) |
| leaving the game | holding Esc is handled by the launcher's bridge; the game's own *Exit* menu entry posts `{source: 'arcade-bridge', type: 'exit'}` to the parent frame |

### Exit

When Battlechess detects that it runs in a frame (`window.parent !==
window`), it:

- shows **Exit to arcade** on the title screen and in the pause menu;
- posts `{ source: 'arcade-bridge', type: 'exit', game: 'battlechess' }` to
  the parent (targeted at the launcher's origin from
  `location.ancestorOrigins` or the referrer), which the launcher accepts
  from the game's own frame and origin;
- stops its music first, so nothing keeps playing while the launcher takes
  over;
- hides the fullscreen toggle (the launcher manages fullscreen) and shows
  "Hold Esc to leave the arcade" on the title screen.

Standalone, *Exit* opens `exitUrl` when one is configured and is hidden
otherwise.

### Pausing

The game pauses itself when the page is hidden (for example when the
player switches tabs or the launcher is minimized). A saved run survives the launcher stopping the game process: the
run is stored in the browser after every level.

### Sandboxing

Inside the launcher, the game process is confined twice: by the launcher
(its own Landlock/seccomp rules for every game, and the SELinux domain
`arcade_game_t` or the AppArmor child profile `arcade//game`) and by
Battlechess's own sandbox, which stacks on top. Both allow writing only the
game's data directory.

## Manual test

In the launcher's checkout, after adding the entry to `configs/arcade.json`:

```bash
make games
```

clones this repository, runs `make build` and installs `bin/battlechess`
as described by the `source` block. Start the launcher and open it: the
Battlechess tile appears with its cover; its top 10 shows in the hall of
fame after the first finished run.
