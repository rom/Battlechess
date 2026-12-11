# Battlechess – usage

## Quick start

```bash
make build
```

```bash
./bin/battlechess -port 8080 -data-dir data -sandbox=false
```

Open <http://localhost:8080/>. (`-sandbox=false` only keeps a developer run
simple; the sandbox works unprivileged too, see [SECURITY.md](SECURITY.md).)

`make run PORT=9000` builds and runs with the example configuration.

## Playing

1. **New campaign** – choose a difficulty and a name (for the top 10).
2. **Map** – the 40 levels in four chapters; continue at the next level.
3. **Board** – click/tap a light piece, then a target square (or use the
   cursor keys and Space/Enter). Captures show the fight odds on the target.
4. **Arena** – on a capture, fight the duel: move, attack, use the special.
5. **Result** – score, XP, strength and stamina gains; then the map again.

**Practice** replays any level reached (all with `-unlock-all`) without
affecting the run. **Top 10** shows the lists per difficulty.

### Default controls

| Action | Keyboard | Gamepad | Touch / mouse |
|---|---|---|---|
| Move cursor / fighter | Arrows, WASD | D-pad, left stick | tap squares / virtual stick |
| Select, attack | Space, J | A | tap / right button |
| Special | Left Shift, K | X, B | special button |
| Confirm | Enter | A | tap |
| Back | Backspace, X | B, Y, Select | – |
| Pause | Esc, P | Start | pause button |
| Fullscreen | F | – | – |

All keys can be rebound in **Settings → Controls** (two keys per action).
In the arcade launcher, holding Esc returns to the launcher.

### Settings (stored in the browser)

| Tab | Options |
|---|---|
| Game | default difficulty, quick fights (resolve captures by the odds), aim assist, move hints, fight odds, animation speed |
| Audio | music and effects volume, mute |
| Video | theme (Aurora, Royal, Neon, Ember, Classic Wood, High Contrast), light and dark army colours, particles, screen shake, reduced motion, render resolution, FPS counter, touch controls, left-handed touch layout |
| Controls | key bindings, reset |

## Configuration

Every option can be given four ways, later ones winning:

1. built-in defaults,
2. a JSON file passed with `-config FILE` (or `BATTLECHESS_CONFIG`),
3. environment variables `BATTLECHESS_<FLAG>` (`-data-dir` →
   `BATTLECHESS_DATA_DIR`),
4. command line flags.

```bash
./bin/battlechess -config configs/battlechess.json -print-config
```

prints the effective configuration; `-check-config` validates it and exits.
Unknown keys in the file are errors, so typos do not go unnoticed.

### Reference

| JSON key | Flag | Default | Meaning |
|---|---|---|---|
| `listen` | `-listen` | `0.0.0.0` | listen address (`127.0.0.1`, `::`, …) |
| `port` | `-port` | `8080` | TCP port |
| `dataDir` | `-data-dir` | `data` | where `scores.json` is kept |
| `logLevel` | `-log-level` | `info` | `debug`, `info`, `warn`, `error` |
| `logFormat` | `-log-format` | `text` | `text` or `json` |
| `trustProxyHeaders` | `-trust-proxy-headers` | `false` | trust `X-Forwarded-For` from any peer |
| `trustedProxies` | `-trusted-proxies` | – | networks whose `X-Forwarded-For` is trusted, e.g. `127.0.0.1/32,::1/128` |
| `frameAncestors` | `-frame-ancestors` | `'self'` | who may embed the game in a frame (CSP) |
| `maxBodyBytes` | `-max-body-bytes` | `4096` | largest request body |
| `tls.enabled` | `-tls` | `false` | serve HTTPS |
| `tls.certFile` | `-tls-cert` | – | certificate chain (PEM) |
| `tls.keyFile` | `-tls-key` | – | private key (PEM) |
| `tls.redirectHttpPort` | `-http-redirect-port` | `0` | plain HTTP port that redirects to HTTPS |
| `tls.acmeWebroot` | `-acme-webroot` | – | served at `/.well-known/acme-challenge/` on the redirect port |
| `tls.hstsMaxAge` | `-hsts-max-age` | `0` | HSTS max-age in seconds |
| `tls.minVersion` | `-tls-min-version` | `1.2` | `1.2` or `1.3` |
| `scores.enabled` | `-scores` | `true` | top-10 lists |
| `scores.maxEntries` | `-max-scores` | `10` | entries per difficulty |
| `scores.submitPerMinute` | `-score-rate` | `6` | submissions per minute per client |
| `game.defaultDifficulty` | `-difficulty` | `normal` | `super-easy`, `easy`, `normal`, `hard`, `super-hard`, `insane` |
| `game.lives` | `-lives` | `3` | lives per run (1–9) |
| `game.theme` | `-theme` | `aurora` | default theme: `aurora`, `royal`, `neon`, `ember`, `classic`, `contrast` |
| `game.musicVolume` | `-music-volume` | `0.6` | default music volume 0–1 |
| `game.sfxVolume` | `-sfx-volume` | `0.8` | default effects volume 0–1 |
| `game.tideTurns` | `-tide-turns` | `12` | turns per light/dark cycle (4–40) |
| `game.fightTimeLimit` | `-fight-time` | `60` | arena time limit in seconds (20–300) |
| `game.unlockAll` | `-unlock-all` | `false` | allow practicing every level |
| `game.exitUrl` | `-exit-url` | – | page the Exit button opens outside the arcade |
| `sandbox.enabled` | `-sandbox` | `true` | self-confinement (Linux) |
| `sandbox.strict` | `-sandbox-strict` | `false` | fail if a mechanism is unavailable |
| `sandbox.user` / `group` | `-user` / `-group` | `battlechess` | user to switch to when started as root |
| `sandbox.landlock` | `-landlock` | `true` | Landlock file and network rules |
| `sandbox.seccomp` | `-seccomp` | `true` | seccomp system call filter |
| `sandbox.noNewPrivs` | – | `true` | `PR_SET_NO_NEW_PRIVS` |
| `sandbox.dropCapabilities` | – | `true` | drop all capabilities after binding |
| `timeouts.readHeader` | – | `5s` | HTTP read header timeout |
| `timeouts.read` | `-read-timeout` | `15s` | HTTP read timeout |
| `timeouts.write` | `-write-timeout` | `30s` | HTTP write timeout |
| `timeouts.idle` | `-idle-timeout` | `2m` | keep-alive idle timeout |
| `timeouts.shutdown` | – | `10s` | graceful shutdown grace period |

Gameplay defaults (`game.*`) only seed the player's settings; players can
change difficulty, theme and volumes in the game.

### Examples

Change the port:

```bash
./bin/battlechess -port 9090
```

```bash
BATTLECHESS_PORT=9090 ./bin/battlechess
```

HTTPS with a self-signed certificate:

```bash
scripts/gen-selfsigned.sh -o tls/battlechess
```

```bash
./bin/battlechess -tls -port 8443 -tls-cert tls/battlechess/fullchain.pem -tls-key tls/battlechess/privkey.pem
```

Import `tls/battlechess/ca.pem` into your browser or OS trust store to avoid
the warning. A running server re-reads its certificate on `SIGHUP`.

A tougher server for a LAN party:

```json
{
  "port": 8080,
  "game": { "defaultDifficulty": "hard", "lives": 2, "tideTurns": 8, "fightTimeLimit": 45 }
}
```

## Signals

| Signal | Effect |
|---|---|
| `SIGHUP` | reload the TLS certificate and key |
| `SIGINT`, `SIGTERM` | graceful shutdown (readiness goes to 503 first) |

## Development

```bash
make test
```

runs `go vet` (Linux and macOS), the Go tests and the Node tests of the
rules engine and AI (`node --test web/test/*.test.mjs`, Node 20+). The
client is embedded at build time: rebuild after changing files in `web/`.
