# Battlechess

Simple game of chess, but with some surprising moves: **every capture is a
fight.** When a piece attacks, attacker and defender duel in a real-time
arena and only the winner keeps the square. Light and dark squares ebb and
flow like a tide, so the side standing on its own colour fights harder.

![Battlechess](deploy/arcade/battlechess.jpg)

- 40 levels in four chapters, a boss every 10 levels and the Eclipse King
  megaboss at level 40
- XP, strength and stamina grow with every level won
- six difficulties: Super Easy, Easy, Normal, Hard, Super Hard, Insane
- top 10 per difficulty
- procedural music for every level, synthesized sound effects
- English and Swedish: follows the browser, or pick a flag in the top right corner
- themes, army colours, rebindable keys, gamepad and touch controls
- responsive: phones, tablets, desktops and 4K TVs
- one static Go binary with the browser client embedded; hardened for
  Linux (Landlock, seccomp, capabilities, systemd, SELinux, AppArmor)
- runs standalone or inside the [arcade launcher](https://github.com/rom/arcadelauncher)

## Quick start

```bash
make build
```

```bash
./bin/battlechess -port 8080
```

Open <http://localhost:8080/>.

## Documentation

| Document | Contents |
|---|---|
| [docs/DESIGN.md](docs/DESIGN.md) | rules, fights, the tide, bosses, campaign, scoring |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | server, client, rules engine, AI, rendering, audio |
| [docs/USAGE.md](docs/USAGE.md) | playing, controls, configuration reference |
| [docs/INSTALL.md](docs/INSTALL.md) | building, systemd service, TLS (self-signed, Let's Encrypt), reverse proxy |
| [docs/SECURITY.md](docs/SECURITY.md) | hardening layers |
| [docs/ARCADE.md](docs/ARCADE.md) | arcade launcher integration |

## License

GPL-3.0, see [LICENSE](LICENSE).
