# Battlechess – game design

Battlechess is chess in which a capture is not automatic. When one piece
attacks another, the two fight it out in a short real-time duel in an
arena, and only the winner keeps the square. On top of that the board is
alive: light and dark squares slowly ebb and flow like a tide, and whoever
stands on a square of their own colour fights harder.

You command the **light** army (white, you always move first) through a
campaign of 40 levels against ever stronger **dark** armies, with a boss
every ten levels and the Eclipse King waiting at level 40.

## 1. Rules

Standard chess rules apply (castling, en passant, promotion, check,
checkmate, stalemate, fifty-move rule, threefold repetition) with these
changes:

| Situation | Rule |
|---|---|
| A move captures | The capture is decided by an arena fight (or by the odds, see *Quick fights*). |
| The attacker wins the fight | The move is played normally. The attacker keeps the health it had left. |
| The attacker loses | The attacker is removed; the defender stays on its square with the health it had left. The move counts as played (it is the other side's turn). |
| Health | Each piece carries its health from fight to fight. A wounded piece is weaker in its next duel; health is shown as a ring under the piece. |
| The king is slain | If a king loses a fight – as attacker or defender – its side loses at once. A failed attack can also leave a king exposed: the other side may then simply capture it. |
| Checkmate / stalemate | As in chess. Checkmating the dark king wins the level. |
| Draws | Stalemate, 50-move rule and threefold repetition are draws: the level must be replayed, but no life is lost. |

### Fight odds

Every capture shows the estimated odds for the attacker before you commit.
The odds come from both fighters' power:

```
power = base power of the fighter
      × (0.2 + 0.8 × health)
      × sqrt(hp modifier × damage modifier)     (difficulty, XP stats)
      × side modifier from the tide (0.75 … 1.25)
defender power × 1.04                            (home square advantage)
p(attacker wins) = a⁴ / (a⁴ + d⁴), clamped to 2 % … 98 %
```

In a real arena fight the same numbers set the fighters' health and damage,
so the odds are a good guide, but skill decides.

### The tide

Each square has a luminance between 0 (black) and 1 (white):

```
lum = clamp(0.5 + 0.2 × checker + 0.3 × sin(phase + 0.42·file + 0.31·rank) + bias)
```

The phase advances every half-move; a full cycle takes `tide-turns` turns
(default 12). The light army gets `0.75 + 0.5 × lum` on a square, the dark
army `0.75 + 0.5 × (1 − lum)`. Each chapter shifts the bias towards the
dark side, and some bosses bend the tide further. The tide gauge in the left
panel shows which side the board currently favours, and the arena takes on
the colour of the square the fight is about.

## 2. The arena

A fight is a top-down duel of 60 seconds (configurable, `fight-time`). The
arena contains crystal pillars that block movement and projectiles and that
phase in and out. The player always controls the light piece, whether
attacking or defending.

| Piece | Fighter | Weapon | Special |
|---|---|---|---|
| Pawn | Squire | quick blade arc | **Dash** – burst of speed, invulnerable while dashing |
| Knight | Lancer | long lance thrust | **Charge** – runs through the foe, damaging it |
| Bishop | Mystic | homing orbs | **Mend** – heals 28 % of its health |
| Rook | Golem | heavy boulders | **Quake** – shockwave around it |
| Queen | Sorceress | rapid bolts | **Blink** – teleports, damaging nearby foes |
| King | Monarch | royal bolts | **Aegis** – briefly unbreakable shield |

When the clock runs out, the fighter with more health (relative to its
maximum) wins; on an exact tie the defender holds.

**Controls**: move with the arrows/WASD, a gamepad stick or the on-screen
stick; *fire* (Space/J, gamepad A, right touch button) attacks in the facing
direction (aim assist can snap toward the foe); *special* (Shift/K, gamepad
X or B) triggers the special when its bar is full.

### Bosses

On levels 10, 20, 30 and 40 a boss replaces the dark king. Bosses are far
stronger than a Monarch, have patterns on top of their weapon and change
phase as they lose health. Each also bends the rules on the board:

| Level | Boss | Arena patterns | On the board |
|---|---|---|---|
| 10 | The Thorn Warden | orb fans, then rings | Regrowth: after every dark move the Warden heals 10 % of its health |
| 20 | Pyre Colossus | burning pools, boulder fans, rings | Smoke: the squares around it are darkened |
| 30 | The Tide Matriarch | waves, whirlpool pull, rings | The tide runs twice as fast |
| 40 | **The Eclipse King** (megaboss) | three phases: spiral → +rings, homing → +waves, pull | The whole board is darker; the dark army fields three queens |

Defeating a boss earns a bonus 3000 points, double stat gains and an extra
life (up to two above the starting lives).

## 3. Campaign

Four chapters of ten levels, each with its own palette, arena look and music:

| Levels | Chapter | Mood |
|---|---|---|
| 1–10 | The Pale Gardens | bright, gentle, light-favoured tide |
| 11–20 | Ember Bastion | warm, martial |
| 21–30 | The Drowned Cathedral | cool, deep, unsettled tide |
| 31–40 | The Eclipse Throne | dark, the tide favours the enemy |

The first six levels thin out the dark army (a king with a few pawns at
level 1) to teach the rules. From level 7 the dark army is complete, and
from level 15 on it gains extra knights, bishops and finally queens in
place of pawns. Over the campaign the AI searches deeper with less noise,
its fighters get stronger and the arenas fill with more pillars.

Each run starts with 3 lives (`lives`). Losing a level costs a life and the
level is replayed; with no lives left the run is over. Progress is saved in
the browser after every level, so a run can be continued later.

### Experience, strength and stamina

Every level won grants:

- **XP**: 100 + 25 × level + 20 per fight won (+500 for a boss). XP sets
  your rank, from *Recruit* to *Legend*.
- **Strength +1** (+2 for a boss): your fighters deal 3 % more damage per
  point.
- **Stamina +1** (+2 for a boss): your fighters have 3 % more health per
  point and their special recharges 1.5 % faster per point.

The stats also improve the fight odds, so a strong run snowballs – which is
balanced by the AI and the dark armies growing faster.

### Score

| Part | Points |
|---|---|
| Level cleared | 2000 + 1000 × level |
| Pieces captured | 100 / 300 / 300 / 500 / 900 by piece |
| Fights won | 150 each |
| Flawless fights (no damage taken) | 100 each |
| Swift victory | 2000 − 40 per move made (≥ 0) |
| Boss defeated | 3000 |

The level total is capped at 6000 + 1500 × level (the server enforces the
same cap) and multiplied by the difficulty multiplier. The run's score is
the sum of its levels.

### Difficulties

| Difficulty | Multiplier | AI | Fights |
|---|---|---|---|
| Super Easy | × 0.5 | depth 1, very noisy | enemies have 60 % health, 45 % damage |
| Easy | × 0.75 | depth 2, noisy | 80 % / 65 % |
| Normal | × 1 | depth 3 | 100 % / 85 % |
| Hard | × 1.5 | depth 4 | 110 % / 100 % |
| Super Hard | × 2 | depth 5 | 125 % / 115 %, your fighters 95 % |
| Insane | × 3 | depth 6, no noise | 145 % / 130 %, your fighters 90 % |

The enemy fighters' reflexes (reaction time, aim, special usage) also grow
with the difficulty.

### Top 10

When a run ends (won, lost or abandoned with a score) the player may enter
a name. The server keeps a top-10 list per difficulty plus an *All* view;
the client shows them from the title screen.

### Practice

Any level reached by a run (all of them with `unlock-all`) can be practiced
on any difficulty. Practice does not change the run or the top 10.

## 4. The AI

The dark army is played by an alpha-beta searcher in a Web Worker:
iterative deepening, transposition table, quiescence search on captures,
killer and history move ordering, piece-square tables and an endgame
mop-up term. It understands that captures can fail: every capture is
scored as its expected value, using the same fight odds the player sees.
So it avoids attacking strong pieces on light squares, and it likes to
attack when the tide is dark. Weaker difficulties add random noise to its
evaluation and give it less time.

## 5. Presentation

- **Board**: rendered on a canvas with glowing tide squares, a frame in the
  chapter colours, move hints, odds badges, health rings, smooth piece
  movement, dust on landing and shattering pieces when they die. A capture
  zooms the camera into the square before the versus card.
- **Arena**: particles, glow, screen shake, damage numbers, hit flashes,
  telegraphed boss attacks, a slow-motion finishing blow.
- **Music**: a procedural composer (WebAudio) writes one song per level from
  the level's seed: the chapter's mode and tempo, chord progressions, pads,
  bass, arpeggios, a lead melody and drums. Intensity rises in fights and
  boss fights add layers. No audio files are needed.
- **Sound effects**: synthesized as well (moves, captures, hits, specials,
  tide shifts, fanfares).
- **Themes**: Aurora, Royal, Neon, Ember, Classic Wood and High Contrast;
  the piece colours of both armies can be changed.
- **Responsive**: side panels in landscape, top and bottom bars in
  portrait; the UI scales from phones to 4K TVs; touch, mouse, keyboard and
  gamepad all work everywhere. The render resolution adapts to keep the
  frame rate up (or is set by hand in the settings).
