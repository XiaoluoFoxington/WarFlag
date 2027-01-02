"""SQLite persistence for WarFlag rooms.

Design goals, driven by the review of the first revision:

* Connections are always closed (``contextlib.closing``); a SQLite connection
  used as a context manager only commits, it does not close.
* ``journal_mode=WAL`` is set **once** when the database is created, never on
  every connection, so read traffic cannot cause lock churn.
* ``:memory:`` is rejected: every connection would get its own empty database.
* The immutable pack is stored once in its own table; long polling only reads
  the tiny ``rev``/``status`` columns and never re-deserialises a large pack
  (base64 art can push a pack towards 16 MiB).
* Presence (``last_seen``) lives in a separate small table so a poll can refresh
  it with a one-row UPDATE instead of rewriting the room document.

Layout::

    rooms(code PK, created, updated, rev, status)
    public_rooms(code PK, title)       -- opt-in; older rooms remain private
    packs(code PK, data)              -- immutable after creation
    games(code PK, data)              -- written when a game starts / changes
    seats(code, seat, name, cid, token_hash, joined, last_seen)

A transaction is opened with ``BEGIN IMMEDIATE`` so read-modify-write of a room
is atomic across threads while ``data/`` stays the single source of truth.
"""

from __future__ import annotations

import json
import os
import sqlite3
import threading
import time
from contextlib import closing, contextmanager
from pathlib import Path
from typing import Any, Iterator

DEFAULT_DB = Path(__file__).resolve().parent.parent / "data" / "warflag.sqlite3"

SEATS = 2

_SCHEMA = """
CREATE TABLE IF NOT EXISTS rooms(
    code    TEXT PRIMARY KEY,
    created REAL NOT NULL,
    updated REAL NOT NULL,
    rev     INTEGER NOT NULL DEFAULT 0,
    status  TEXT NOT NULL DEFAULT 'lobby'
);
CREATE TABLE IF NOT EXISTS packs(
    code TEXT PRIMARY KEY,
    data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS games(
    code TEXT PRIMARY KEY,
    data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS seats(
    code       TEXT NOT NULL,
    seat       INTEGER NOT NULL,
    name       TEXT,
    cid        INTEGER,
    token_hash TEXT,
    joined     INTEGER NOT NULL DEFAULT 0,
    last_seen  REAL NOT NULL DEFAULT 0,
    PRIMARY KEY(code, seat)
);
CREATE INDEX IF NOT EXISTS rooms_updated ON rooms(updated);
CREATE TABLE IF NOT EXISTS public_rooms(
    code TEXT PRIMARY KEY,
    title TEXT NOT NULL
);
"""


def _dumps(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def _loads(text: str | None) -> Any:
    if text is None:
        return None
    try:
        return json.loads(text)
    except (TypeError, ValueError):
        return None


def _empty_seat() -> dict:
    return {"name": None, "cid": None, "token_hash": None, "joined": False, "last_seen": 0.0}


class _Tx:
    """A read-modify-write view of one room inside a transaction."""

    __slots__ = ("conn", "code")

    def __init__(self, conn: sqlite3.Connection, code: str) -> None:
        self.conn = conn
        self.code = code

    def snapshot(self) -> dict | None:
        row = self.conn.execute(
            "SELECT created, updated, rev, status, code IN (SELECT code FROM public_rooms) AS public "
            "FROM rooms WHERE code=?", (self.code,)
        ).fetchone()
        if row is None:
            return None
        pack_row = self.conn.execute(
            "SELECT data FROM packs WHERE code=?", (self.code,)
        ).fetchone()
        game_row = self.conn.execute(
            "SELECT data FROM games WHERE code=?", (self.code,)
        ).fetchone()
        return {
            "code": self.code,
            "created": row["created"],
            "updated": row["updated"],
            "rev": int(row["rev"]),
            "status": row["status"],
            "public": bool(row["public"]),
            "pack": _loads(pack_row["data"]) if pack_row else None,
            "game": _loads(game_row["data"]) if game_row else None,
            "seats": self._seats(),
        }

    def _seats(self) -> list[dict]:
        rows = self.conn.execute(
            "SELECT seat, name, cid, token_hash, joined, last_seen "
            "FROM seats WHERE code=? ORDER BY seat",
            (self.code,),
        ).fetchall()
        by_seat = {int(r["seat"]): r for r in rows}
        out: list[dict] = []
        for idx in range(SEATS):
            r = by_seat.get(idx)
            if r is None:
                out.append(_empty_seat())
            else:
                out.append(
                    {
                        "name": r["name"],
                        "cid": r["cid"],
                        "token_hash": r["token_hash"],
                        "joined": bool(r["joined"]),
                        "last_seen": float(r["last_seen"]),
                    }
                )
        return out

    def commit(self, room: dict) -> None:
        self.conn.execute(
            "UPDATE rooms SET rev=?, status=?, updated=? WHERE code=?",
            (int(room["rev"]), room["status"], float(room["updated"]), self.code),
        )
        if room.get('public') and room['status'] != 'closed':
            self.conn.execute('INSERT OR IGNORE INTO public_rooms VALUES (?,?)',
                              (self.code, room['pack'].get('name', '')))
        else:
            self.conn.execute('DELETE FROM public_rooms WHERE code=?', (self.code,))
        game = room.get("game")
        if game is not None:
            self.conn.execute(
                "INSERT INTO games(code, data) VALUES(?, ?) "
                "ON CONFLICT(code) DO UPDATE SET data=excluded.data",
                (self.code, _dumps(game)),
            )
        else:
            # Returning to the lobby must not resurrect the old match on read.
            self.conn.execute("DELETE FROM games WHERE code=?", (self.code,))
        for idx, seat in enumerate(room.get("seats", [])[:SEATS]):
            self.conn.execute(
                "UPDATE seats SET name=?, cid=?, token_hash=?, joined=?, last_seen=? "
                "WHERE code=? AND seat=?",
                (
                    seat.get("name"),
                    seat.get("cid"),
                    seat.get("token_hash"),
                    1 if seat.get("joined") else 0,
                    float(seat.get("last_seen") or 0.0),
                    self.code,
                    idx,
                ),
            )


class Storage:
    """Atomic JSON-document store for rooms, split into small tables."""

    def __init__(self, path: str | os.PathLike[str] | None = None) -> None:
        if path is not None and str(path) == ":memory:":
            raise ValueError("不支持 :memory:，请传入临时文件路径")
        self.path = Path(path) if path is not None else DEFAULT_DB
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._write_lock = threading.RLock()
        with closing(self._connect()) as conn:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("PRAGMA synchronous=NORMAL")
            conn.executescript(_SCHEMA)

    # -- connection helpers -------------------------------------------------
    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(
            str(self.path),
            timeout=30.0,
            isolation_level=None,  # autocommit; transactions opened explicitly
            check_same_thread=False,
        )
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA busy_timeout=30000")
        return conn

    @contextmanager
    def transaction(self, code: str) -> Iterator[_Tx]:
        with self._write_lock:
            conn = self._connect()
            try:
                conn.execute("BEGIN IMMEDIATE")
                tx = _Tx(conn, code)
                yield tx
                conn.execute("COMMIT")
            except BaseException:
                try:
                    conn.execute("ROLLBACK")
                except sqlite3.Error:
                    pass
                raise
            finally:
                conn.close()

    # -- creation -----------------------------------------------------------
    def create_room(self, room: dict) -> None:
        """Insert a complete room; raises sqlite3.IntegrityError on duplicate."""
        code = room["code"]
        now = float(room.get("created") or time.time())
        with self._write_lock:
            conn = self._connect()
            try:
                conn.execute("BEGIN IMMEDIATE")
                conn.execute(
                    "INSERT INTO rooms(code, created, updated, rev, status) VALUES(?,?,?,?,?)",
                    (code, now, float(room.get("updated") or now), int(room.get("rev", 0)),
                     room.get("status", "lobby")),
                )
                conn.execute(
                    "INSERT INTO packs(code, data) VALUES(?,?)", (code, _dumps(room["pack"]))
                )
                if room.get('public'):
                    conn.execute('INSERT INTO public_rooms VALUES (?,?)', (code, room['pack'].get('name', '')))
                for idx, seat in enumerate(room.get("seats", [])[:SEATS]):
                    conn.execute(
                        "INSERT INTO seats(code, seat, name, cid, token_hash, joined, last_seen) "
                        "VALUES(?,?,?,?,?,?,?)",
                        (
                            code, idx, seat.get("name"), seat.get("cid"), seat.get("token_hash"),
                            1 if seat.get("joined") else 0, float(seat.get("last_seen") or 0.0),
                        ),
                    )
                if room.get("game") is not None:
                    conn.execute(
                        "INSERT INTO games(code, data) VALUES(?,?)", (code, _dumps(room["game"]))
                    )
                conn.execute("COMMIT")
            except BaseException:
                try:
                    conn.execute("ROLLBACK")
                except sqlite3.Error:
                    pass
                raise
            finally:
                conn.close()

    # -- lightweight reads --------------------------------------------------
    def public_lobbies(self, watch: bool = False) -> list[dict]:
        """Spectators can also enter full rooms and ongoing matches."""
        with closing(self._connect()) as conn:
            rows = conn.execute('''
                SELECT r.code, h.name AS host, p.title
                FROM public_rooms p JOIN rooms r ON r.code=p.code
                JOIN seats h ON h.code=r.code AND h.seat=0 AND h.joined=1
                JOIN seats g ON g.code=r.code AND g.seat=1
                WHERE r.status!='closed' AND (? OR (r.status='lobby' AND g.joined=0))
                ORDER BY r.updated DESC, r.code
            ''', (watch,)).fetchall()
        return [dict(row) for row in rows]

    def revision(self, code: str) -> tuple[int, str] | None:
        """Cheap poll probe: current revision and status only."""
        with closing(self._connect()) as conn:
            row = conn.execute(
                "SELECT rev, status FROM rooms WHERE code=?", (code,)
            ).fetchone()
        return (int(row["rev"]), row["status"]) if row is not None else None

    def auth_info(self, code: str) -> dict | None:
        """Cheap authentication probe: seat token digests, no pack/game read."""
        with closing(self._connect()) as conn:
            row = conn.execute(
                "SELECT rev, status FROM rooms WHERE code=?", (code,)
            ).fetchone()
            if row is None:
                return None
            seats = conn.execute(
                "SELECT seat, token_hash, joined FROM seats WHERE code=? ORDER BY seat", (code,)
            ).fetchall()
        tokens: list[str | None] = [None] * SEATS
        joined = [False] * SEATS
        for s in seats:
            idx = int(s["seat"])
            if 0 <= idx < SEATS:
                tokens[idx] = s["token_hash"]
                joined[idx] = bool(s["joined"])
        return {"rev": int(row["rev"]), "status": row["status"], "tokens": tokens, "joined": joined}

    def seats(self, code: str) -> list[dict]:
        with closing(self._connect()) as conn:
            return _Tx(conn, code)._seats()

    def game(self, code: str) -> Any:
        with closing(self._connect()) as conn:
            row = conn.execute("SELECT data FROM games WHERE code=?", (code,)).fetchone()
        return _loads(row["data"]) if row else None

    def pack(self, code: str) -> Any:
        with closing(self._connect()) as conn:
            row = conn.execute("SELECT data FROM packs WHERE code=?", (code,)).fetchone()
        return _loads(row["data"]) if row else None

    # -- full reads ---------------------------------------------------------
    def get_room(self, code: str) -> dict | None:
        with closing(self._connect()) as conn:
            tx = _Tx(conn, code)
            return tx.snapshot()

    def room_meta(self, code: str) -> dict | None:
        """Room document without the (large) immutable pack.

        Used on the hot state path; callers fetch the pack from a cache.
        """
        with closing(self._connect()) as conn:
            # Revision, seats and game must reflect a single committed move.
            conn.execute('BEGIN')
            row = conn.execute(
                "SELECT created, updated, rev, status, code IN (SELECT code FROM public_rooms) AS public "
                "FROM rooms WHERE code=?", (code,)
            ).fetchone()
            if row is None:
                return None
            game_row = conn.execute(
                "SELECT data FROM games WHERE code=?", (code,)
            ).fetchone()
            return {
                "code": code,
                "created": row["created"],
                "updated": row["updated"],
                "rev": int(row["rev"]),
                "status": row["status"],
                "public": bool(row["public"]),
                "pack": None,
                "game": _loads(game_row["data"]) if game_row else None,
                "seats": _Tx(conn, code)._seats(),
            }
    # -- presence -----------------------------------------------------------
    def touch(self, code: str, seat: int, now: float | None = None) -> None:
        with self._write_lock, closing(self._connect()) as conn:
            conn.execute(
                "UPDATE seats SET last_seen=? WHERE code=? AND seat=? AND joined=1",
                (float(now or time.time()), code, int(seat)),
            )

    # -- maintenance --------------------------------------------------------
    def delete_room(self, code: str) -> None:
        with self._write_lock, closing(self._connect()) as conn:
            for table in ("seats", "games", "packs", "public_rooms", "rooms"):
                conn.execute(f"DELETE FROM {table} WHERE code=?", (code,))

    def list_codes(self) -> list[dict]:
        with closing(self._connect()) as conn:
            rows = conn.execute(
                "SELECT code, created, updated, rev, status FROM rooms ORDER BY updated ASC"
            ).fetchall()
        return [dict(r) for r in rows]

    def count(self) -> int:
        with closing(self._connect()) as conn:
            row = conn.execute("SELECT COUNT(*) AS n FROM rooms").fetchone()
        return int(row["n"])

    def close(self) -> None:
        """No persistent connection is held; provided for symmetry/tests."""
        return None
