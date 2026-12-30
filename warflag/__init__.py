"""WarFlag server-side package: rules, effects, engine and LAN server.

Submodules are imported lazily by the engine and server so they can be
developed and tested independently.  Core design (see ``docs/CONTRACT.md``):
board, units, cards and effects all resolve to plain, JSON-serialisable data.
"""

__all__ = ["board", "engine", "rules", "effects"]
