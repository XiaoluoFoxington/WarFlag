"""Board geometry helpers for WarFlag.

The battlefield is a 5x8 grid (pos = y * 5 + x) plus two special zones:

* Airfields -- two per side, addressed as ``40 + 2 * side + slot`` (slot 0/1).
* Towers    -- one per land column per side, ``44 + 5 * side + x``.  A tower
  does not occupy a grid cell; it is stored at its own position so the engine
  can look it up without ever placing it on the board.

Rows ``y = 0..1`` are side 1's home zone, ``y = 2..5`` is the free front
(terrain-less), ``y = 6..7`` is side 0's home zone.  Side 0 sits at the bottom
and moves toward decreasing ``y``; side 1 sits on top and moves toward
increasing ``y``.
"""
from __future__ import annotations

W = 5
H = 8
CELLS = W * H

FRONT_Y0 = 2
FRONT_Y1 = 5

AIRFIELD_BASE = 40
TOWER_BASE = 44

DEFAULT_LINES = ["land", "sea", "land", "sea", "land"]


def pos_of(x: int, y: int) -> int:
    return y * W + x


def xy_of(pos: int) -> tuple[int, int]:
    return pos % W, pos // W


def x_of(pos: int) -> int:
    return pos % W


def y_of(pos: int) -> int:
    return pos // W


def on_grid(pos) -> bool:
    return isinstance(pos, int) and not isinstance(pos, bool) and 0 <= pos < CELLS


def is_front(pos) -> bool:
    return on_grid(pos) and FRONT_Y0 <= y_of(pos) <= FRONT_Y1


def zone_side(pos):
    """0/1 for a home-zone cell, None for the front or an off-grid cell."""
    if not on_grid(pos):
        return None
    y = y_of(pos)
    if y >= 6:
        return 0
    if y <= 1:
        return 1
    return None


def back_y(side: int) -> int:
    return 7 if side == 0 else 0


def forward(side: int) -> int:
    """Row delta that advances a piece toward the enemy."""
    return -1 if side == 0 else 1


def back_row_positions(side: int) -> list[int]:
    y = back_y(side)
    return [pos_of(x, y) for x in range(W)]


def airfield_pos(side: int, slot: int) -> int:
    return AIRFIELD_BASE + 2 * side + slot


def airfield_positions(side: int) -> list[int]:
    return [airfield_pos(side, 0), airfield_pos(side, 1)]


def is_airfield(pos) -> bool:
    return isinstance(pos, int) and not isinstance(pos, bool) and AIRFIELD_BASE <= pos < AIRFIELD_BASE + 4


def airfield_owner(pos):
    if not is_airfield(pos):
        return None
    return (pos - AIRFIELD_BASE) // 2


def tower_pos(side: int, x: int) -> int:
    return TOWER_BASE + W * side + x


def tower_positions(side: int) -> list[int]:
    return [tower_pos(side, x) for x in range(W)]


def is_tower(pos) -> bool:
    return isinstance(pos, int) and not isinstance(pos, bool) and TOWER_BASE <= pos < TOWER_BASE + 2 * W


def tower_column(pos: int) -> int:
    return (pos - TOWER_BASE) % W


def tower_side(pos: int) -> int:
    return (pos - TOWER_BASE) // W


def cell_terrain(lines, pos):
    """Terrain of a cell for the given per-column country ``lines``."""
    zone = zone_side(pos)
    if zone is None:
        return None  # the front is free terrain
    x = x_of(pos)
    if 0 <= x < len(lines):
        return lines[x]
    return None


def norm_lines(lines) -> list[str]:
    if isinstance(lines, list) and len(lines) == W:
        return lines
    result = list(DEFAULT_LINES)
    if isinstance(lines, list):
        for i in range(min(W, len(lines))):
            if lines[i] in ("land", "sea"):
                result[i] = lines[i]
    return result
