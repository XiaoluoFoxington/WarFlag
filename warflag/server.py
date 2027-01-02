"""WarFlag LAN HTTP server.

Room layer on top of ``warflag.engine`` (game rules) and ``warflag.rules``
(pack validation).  Responsibilities kept here, deliberately outside the game
engine:

* room lifecycle (create / join / lobby / start / rematch / leave / closed),
* per-seat recovery tokens and their private storage (only a SHA-256 digest is
  persisted, the plaintext token is returned exactly once inside a Session),
* revision-based optimistic concurrency (stale writes get HTTP 409),
* long polling for state changes and derived presence,
* atomic SQLite persistence so a restart loses nothing,
* serving the built ``dist/`` client,
* LAN address discovery for the lobby screen.

``warflag.storage`` splits the room into small tables, so a long poll only reads
the tiny revision/status row: it never re-deserialises a multi-megabyte pack.
"""

from __future__ import annotations

import hmac
import hashlib
import json
import os
import secrets
import socket
import sqlite3
import threading
import time
from functools import lru_cache
from pathlib import Path
from typing import Any, Callable

from fastapi import Body, FastAPI, Header, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, StrictBool
from starlette.exceptions import HTTPException as StarletteHTTPException

from .storage import Storage

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

MAX_PACK_BYTES = 16 * 1024 * 1024  # integration contract: pack JSON <= 16 MiB
MAX_BODY_BYTES = MAX_PACK_BYTES + 1024 * 1024  # envelope + slack

_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # no I/O/0/1
_CODE_LEN = 6
_NAME_MIN, _NAME_MAX = 1, 20
_DEFAULT_PORT = 8000
_DEFAULT_POLL = 12.0  # seconds; contract "up to ~12s"
_DEFAULT_PRESENCE = 15.0
_ENTITY_KINDS = {"unit", "country", "card", "hooks"}

_LOOPBACK = {"127.0.0.1", "::1", "localhost", "0.0.0.0", ""}


# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------


def _sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _new_token() -> str:
    # 32 random bytes -> 43 URL-safe characters, ~256 bits of entropy.
    return secrets.token_urlsafe(32)


def _new_code() -> str:
    return "".join(secrets.choice(_CODE_ALPHABET) for _ in range(_CODE_LEN))


def _clean_name(raw: Any) -> str:
    if not isinstance(raw, str):
        raise HTTPException(status_code=400, detail="玩家名必须是文本")
    name = raw.strip()
    if not (_NAME_MIN <= len(name) <= _NAME_MAX):
        raise HTTPException(status_code=400, detail="玩家名需为 1–20 个字符")
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in name):
        raise HTTPException(status_code=400, detail="玩家名包含非法字符")
    return name


def _pack_bytes(pack: Any) -> int:
    try:
        return len(
            json.dumps(pack, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        )
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="规则包不是合法 JSON")


def _is_loopback(host: str | None) -> bool:
    host = (host or "").strip().lower()
    return host in _LOOPBACK or host.startswith("127.")


def _is_ipv4_literal(host: str | None) -> bool:
    host = (host or "").strip()
    if not host:
        return False
    parts = host.split(".")
    if len(parts) != 4:
        return False
    return all(p.isdigit() and 0 <= int(p) <= 255 for p in parts)


def _lan_ips() -> list[str]:
    """Best-effort list of usable LAN IPv4 addresses (loopback excluded)."""
    found: set[str] = set()
    try:
        hostname = socket.gethostname()
        for info in socket.getaddrinfo(hostname, None, socket.AF_INET):
            ip = info[4][0]
            if ip and not _is_loopback(ip) and not ip.startswith("169.254."):
                found.add(ip)
    except OSError:
        pass
    # UDP "connect" reveals the primary outbound interface without traffic.
    try:
        probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            probe.connect(("8.8.8.8", 80))
            ip = probe.getsockname()[0]
            if ip and not _is_loopback(ip):
                found.add(ip)
        finally:
            probe.close()
    except OSError:
        pass
    return sorted(found)


# ---------------------------------------------------------------------------
# Request models
# ---------------------------------------------------------------------------


class RoomCreate(BaseModel):
    name: str
    pack: dict
    public: StrictBool = False


class JoinBody(BaseModel):
    name: str
    fromList: StrictBool = False


class ActionBody(BaseModel):
    rev: int
    action: dict


# ---------------------------------------------------------------------------
# App factory
# ---------------------------------------------------------------------------


def create_app(
    db_path: str | os.PathLike[str] | None = None,
    *,
    port: int | None = None,
    long_poll_timeout: float = _DEFAULT_POLL,
    presence_timeout: float = _DEFAULT_PRESENCE,
    dist_dir: str | os.PathLike[str] | None = None,
    engine: Any = None,
    rules: Any = None,
    max_pack_bytes: int = MAX_PACK_BYTES,
    max_body_bytes: int = MAX_BODY_BYTES,
) -> FastAPI:
    """Build the FastAPI application.

    ``engine`` and ``rules`` may be injected (used by tests) and otherwise are
    imported lazily from ``warflag.engine`` / ``warflag.rules``.  Extra keyword
    arguments keep the public contract ``create_app(db_path=None)`` intact while
    letting tests shrink timeouts and payload limits.
    """

    store = Storage(db_path)
    project_root = Path(__file__).resolve().parent.parent
    dist = Path(dist_dir) if dist_dir is not None else project_root / "dist"

    # Presence is derived, ephemeral state: keeping it in memory means a
    # heartbeat never rewrites the room document (which can hold a 16 MiB pack)
    # and it simply starts empty after a restart until clients poll again.
    presence: dict[tuple[str, int], float] = {}
    presence_cond = threading.Condition()

    # Mutable timing config so tests (and ops) can retune without rebuilding
    # the app; values are read through this dict on every call.
    runtime = {"presence": float(presence_timeout), "poll": float(long_poll_timeout)}

    # A bounded set of locks avoids keeping one lock per historical room.
    room_locks = [threading.Lock() for _ in range(64)]

    # Immutable pack cache keyed by room code. Packs never change after room
    # creation, so state polling can avoid re-reading/re-parsing a large pack.
    @lru_cache(maxsize=8)
    def pack_of(code: str) -> Any:
        return store.pack(code)

    def room_lock(code: str) -> threading.Lock:
        return room_locks[hash(code) % len(room_locks)]

    # -- module resolution --------------------------------------------------
    def _engine() -> Any:
        if engine is not None:
            return engine
        try:
            import warflag.engine as mod
            return mod
        except Exception as exc:  # pragma: no cover - defensive
            raise HTTPException(status_code=503, detail=f"引擎未就绪：{exc}")

    def _rules() -> Any:
        if rules is not None:
            return rules
        try:
            import warflag.rules as mod
            return mod
        except Exception as exc:  # pragma: no cover - defensive
            raise HTTPException(status_code=503, detail=f"规则模块未就绪：{exc}")

    # -- persistence helpers ------------------------------------------------
    def _mutate(code: str, fn: Callable[[dict], None]) -> dict:
        """Read-modify-write a room atomically under the per-room lock."""
        with room_lock(code):
            with store.transaction(code) as tx:
                room = tx.snapshot()
                if room is None:
                    raise HTTPException(status_code=404, detail="房间不存在")
                fn(room)
                room["updated"] = time.time()
                tx.commit(room)
        with presence_cond:
            presence_cond.notify_all()
        return room

    def _mark(code: str, seat: int) -> None:
        with presence_cond:
            presence[(code, seat)] = time.time()

    def _authenticate(code: str, authorization: str | None) -> tuple[str, int, str]:
        """Return (code, seat, presented_token). Only the cheap hash table is read."""
        info = store.auth_info(code)
        if info is None:
            raise HTTPException(status_code=404, detail="房间不存在")
        if not authorization or not authorization.lower().startswith("bearer "):
            raise HTTPException(status_code=401, detail="缺少恢复码")
        token = authorization[7:].strip()
        if not token:
            raise HTTPException(status_code=401, detail="缺少恢复码")
        digest = _sha256(token)
        for idx, stored in enumerate(info["tokens"]):
            if stored and hmac.compare_digest(stored, digest):
                return code, idx, token
        raise HTTPException(status_code=401, detail="恢复码无效")

    # -- view building ------------------------------------------------------
    def _seat_online(room: dict, idx: int) -> bool:
        seats = room.get("seats", [])
        if idx >= len(seats):
            return False
        seat = seats[idx]
        if not seat.get("joined") or room.get("status") == "closed":
            return False
        last = presence.get((room["code"], idx), 0.0)
        return (time.time() - last) <= runtime["presence"]

    def _lobby_view(room: dict, seat: int | None) -> dict:
        players: list[Any] = [None, None]
        for idx, s in enumerate(room.get("seats", [])):
            if s.get("joined"):
                players[idx] = {
                    "name": s.get("name"),
                    "cid": s.get("cid"),
                    "fee": 0,
                    "lost": [],
                    "free": 0,
                    "handCount": 0,
                }
        return {
            "code": room["code"],
            "rev": room.get("rev", 0),
            "you": seat,
            "online": [_seat_online(room, 0), _seat_online(room, 1)],
            "phase": "lobby",
            "players": players,
            "turn": 1,
            "active": 0,
            "winner": None,
            "pieces": [],
            "hand": [],
            "deckCount": 0,
            "discard": [],
            "logs": [],
            "legal": [],
            "pending": None,
        }

    def _view(room: dict, seat: int | None) -> dict:
        game = room.get("game")
        if game is None:
            view = _lobby_view(room, seat)
        else:
            raw = _engine().view_game(game, room["pack"], seat)
            view = dict(raw)
            view.setdefault("pending", None)
            view.setdefault("legal", [])
            view.setdefault("discard", [])
            view.setdefault("logs", [])
            view.setdefault("pieces", [])
            view.setdefault("hand", [])
            view.setdefault("deckCount", 0)
            view.setdefault("winner", None)
        view["code"] = room["code"]
        view["public"] = room["public"]
        view["rev"] = room.get("rev", 0)
        # A slow client may skip both the result and the next lobby in a poll.
        view["matchRev"] = game.get("matchRev", 0) if game else 0
        # Spectators face the board from the host's side, not a third seat.
        view["you"] = 0 if seat is None else seat
        if seat is None:
            view["spectator"] = True
        view["online"] = [_seat_online(room, 0), _seat_online(room, 1)]
        if room.get("status") == "closed":
            view["phase"] = "closed"
        return view

    def _session(room: dict, seat: int | None, token: str) -> dict:
        return {
            "code": room["code"],
            "token": token,
            "pack": room["pack"],
            "view": _view(room, seat),
        }

    def _check_seat(room: dict, seat: int, token: str) -> None:
        stored = room['seats'][seat].get('token_hash')
        if not stored or not hmac.compare_digest(stored, _sha256(token)):
            raise HTTPException(status_code=401, detail='席位已失效')

    def _state_for(code: str, seat: int, token: str) -> dict:
        room = store.room_meta(code)  # skips the immutable pack on the hot path
        if room is None:
            raise HTTPException(status_code=404, detail="房间不存在")
        _check_seat(room, seat, token)
        room["pack"] = pack_of(code)
        return _view(room, seat)

    # -- room actions -------------------------------------------------------
    def _apply_action(room: dict, seat: int, rev: int, action: dict) -> None:
        if not isinstance(action, dict) or not isinstance(action.get("type"), str):
            raise HTTPException(status_code=400, detail="操作格式错误")
        seats = room["seats"]

        status = room.get("status", "lobby")
        if status == "closed":
            raise HTTPException(status_code=409, detail="房间已关闭")
        kind = action["type"]
        # Lobby "choose" only writes the acting seat's own cid and is therefore
        # commutative: two players choosing at once must not knock each other
        # out with a stale revision. Every real state write stays rev-strict.
        if kind != "choose" and rev != room.get("rev", 0):
            raise HTTPException(status_code=409, detail="状态已更新，请刷新后重试")

        if kind == "visibility":
            if seat != 0:
                raise HTTPException(status_code=403, detail="只有房主可以更改公开状态")
            if status != "lobby":
                raise HTTPException(status_code=409, detail="只能在准备室更改公开状态")
            if not isinstance(action.get('public'), bool):
                raise HTTPException(status_code=400, detail="公开状态无效")
            room['public'] = action['public']
            room['rev'] += 1
            return

        if kind == "choose":
            if status != "lobby":
                raise HTTPException(status_code=409, detail="对局已开始")
            cid = action.get("cid")
            if not isinstance(cid, int) or isinstance(cid, bool):
                raise HTTPException(status_code=400, detail="国家编号无效")
            valid = {c.get("cid") for c in room["pack"].get("countries", [])}
            if cid not in valid:
                raise HTTPException(status_code=400, detail="无效的国家")
            seats[seat]["cid"] = cid
            room["rev"] = room.get("rev", 0) + 1
            return

        if kind == "start":
            if status != "lobby":
                raise HTTPException(status_code=409, detail="对局已开始")
            if seat != 0:
                raise HTTPException(status_code=403, detail="只有房主可以开始")
            if not (seats[0].get("joined") and seats[1].get("joined")):
                raise HTTPException(status_code=400, detail="等待双方就座")
            if seats[0].get("cid") is None or seats[1].get("cid") is None:
                raise HTTPException(status_code=400, detail="等待双方选择国家")
            opener = action.get("opener", "random")
            if opener != "random" and (type(opener) is not int or opener not in (0, 1)):
                raise HTTPException(status_code=400, detail="请选择随机先手、房主先手或客方先手")
            players = [
                {"name": seats[0]["name"], "cid": seats[0]["cid"]},
                {"name": seats[1]["name"], "cid": seats[1]["cid"]},
            ]
            try:
                room["game"] = _engine().new_game(
                    room["pack"], players, opener=None if opener == "random" else opener
                )
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc) or "无法开始对局")
            room["status"] = "playing"
            room["rev"] = room.get("rev", 0) + 1
            room["game"]["matchRev"] = room["rev"]
            _sync_finished(room)
            return

        if kind == "rematch":
            if status != "finished":
                raise HTTPException(status_code=409, detail="对局结束后才能再来一局")
            if seat != 0:
                raise HTTPException(status_code=403, detail="只有房主可以开启下一局")
            room["game"] = None
            room["status"] = "lobby"
            room["rev"] += 1
            return

        if kind == "leave":
            if status != "lobby":
                raise HTTPException(status_code=409, detail="对局中请使用认输")
            if seat == 0:
                room["status"] = "closed"
            else:
                seats[1] = {
                    "name": None,
                    "cid": None,
                    "token_hash": None,
                    "joined": False,
                    "last_seen": 0.0,
                }
            room["rev"] = room.get("rev", 0) + 1
            return

        if kind == "resign":
            if status != "playing":
                raise HTTPException(status_code=409, detail="当前无法认输")
            try:
                _engine().apply_action(room["game"], room["pack"], seat, {"type": "resign"})
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc) or "无法认输")
            _sync_finished(room)
            room["rev"] = room.get("rev", 0) + 1
            return

        if status != "playing":
            raise HTTPException(status_code=409, detail="对局未在进行中")
        try:
            _engine().apply_action(room["game"], room["pack"], seat, action)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc) or "非法操作")
        _sync_finished(room)
        room["rev"] = room.get("rev", 0) + 1

    def _sync_finished(room: dict) -> None:
        game = room.get("game")
        if game and (game.get("winner") is not None or game.get("phase") == "finished"):
            room["status"] = "finished"

    # -- pack validation ----------------------------------------------------
    def _check_pack(pack: Any) -> None:
        if not isinstance(pack, dict):
            raise HTTPException(status_code=400, detail="规则包必须是 JSON 对象")
        if _pack_bytes(pack) > max_pack_bytes:
            raise HTTPException(status_code=413, detail="规则包超过大小限制")
        try:
            _rules().validate_pack(pack)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc) or "规则包无效")

    # ------------------------------------------------------------------
    # Application
    # ------------------------------------------------------------------
    app = FastAPI(title="WarFlag", docs_url=None, redoc_url=None, openapi_url=None)
    app.state.store = store
    app.state.port = port
    app.state.long_poll_timeout = long_poll_timeout
    app.state.presence_timeout = presence_timeout
    app.state.runtime = runtime
    app.state.dist = dist

    @app.middleware("http")
    async def _limit_body(request: Request, call_next):
        origin = request.headers.get('origin')
        if request.method == 'POST' and origin and origin != str(request.base_url).rstrip('/'):
            return JSONResponse(status_code=403, content={'detail': '请从本游戏页面提交操作'})
        length = request.headers.get("content-length")
        if length is not None:
            try:
                if int(length) > max_body_bytes:
                    return JSONResponse(status_code=413, content={"detail": "请求体过大"})
            except ValueError:
                return JSONResponse(status_code=400, content={"detail": "请求头无效"})
        if request.method == 'POST' and length is None:
            return JSONResponse(status_code=411, content={'detail': '请提供请求体长度'})
        response = await call_next(request)
        response.headers['X-Content-Type-Options'] = 'nosniff'
        response.headers['Referrer-Policy'] = 'no-referrer'
        if request.url.path.startswith('/api/'):
            response.headers['Cache-Control'] = 'no-store'
        return response

    @app.exception_handler(StarletteHTTPException)
    async def _http_error(_request: Request, exc: StarletteHTTPException):
        return JSONResponse(status_code=exc.status_code, content={"detail": str(exc.detail)})

    @app.exception_handler(RequestValidationError)
    async def _validation_error(_request: Request, exc: RequestValidationError):
        return JSONResponse(status_code=400, content={"detail": "请求格式错误"})

    @app.exception_handler(Exception)
    async def _unexpected(_request: Request, exc: Exception):  # pragma: no cover
        return JSONResponse(status_code=500, content={"detail": "服务器内部错误"})

    # -- API: info / validate ----------------------------------------------
    @app.get("/api/info")
    def api_info(request: Request) -> dict:
        try:
            req_port = request.url.port
        except Exception:
            req_port = None
        actual_port = req_port or port or _DEFAULT_PORT
        ips = _lan_ips()
        try:
            host = request.url.hostname
        except Exception:
            host = None
        if host and _is_ipv4_literal(host) and not _is_loopback(host):
            if host not in ips:
                ips = sorted(set(ips) | {host})
        urls = [f"http://{ip}:{actual_port}" for ip in ips]
        if not urls:
            urls = [f"http://127.0.0.1:{actual_port}"]
        return {"urls": urls}

    @app.post("/api/validate")
    def api_validate(pack: dict = Body(...)) -> dict:
        _check_pack(pack)
        return {"ok": True}

    @app.post("/api/validate-entity")
    def api_validate_entity(body: dict = Body(...)) -> dict:
        if not isinstance(body, dict):
            raise HTTPException(status_code=400, detail="实体文件必须是 JSON 对象")
        if body.get("version") != 1:
            raise HTTPException(status_code=400, detail="实体文件版本必须为 1")
        kind = body.get("kind")
        if not isinstance(kind, str) or kind not in _ENTITY_KINDS:
            raise HTTPException(status_code=400, detail="实体类型无效")
        if "data" not in body:
            raise HTTPException(status_code=400, detail="实体文件缺少 data")
        if _pack_bytes(body) > max_pack_bytes:
            raise HTTPException(status_code=413, detail="实体文件超过大小限制")
        validate = getattr(_rules(), "validate_entity_file", None)
        if validate is None:  # pragma: no cover - defensive
            raise HTTPException(status_code=503, detail="规则模块尚未支持单条校验")
        try:
            validate(body)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc) or "实体文件无效")
        return {"ok": True}

    # -- API: rooms --------------------------------------------------------
    @app.get('/api/rooms')
    def api_list_rooms(watch: bool = False) -> JSONResponse:
        now = time.time()
        rooms = [r for r in store.public_lobbies(watch)
                 if now - presence.get((r['code'], 0), 0) <= runtime['presence']]
        return JSONResponse({'rooms': rooms}, headers={'Cache-Control': 'no-store'})

    @app.post("/api/rooms")
    def api_create(body: RoomCreate) -> dict:
        name = _clean_name(body.name)
        _check_pack(body.pack)
        token = _new_token()
        now = time.time()
        room = {
            "code": "",
            "created": now,
            "updated": now,
            "pack": body.pack,
            "public": body.public,
            "status": "lobby",
            "rev": 0,
            "seats": [
                {
                    "name": name,
                    "cid": None,
                    "token_hash": _sha256(token),
                    "last_seen": now,
                    "joined": True,
                },
                {
                    "name": None,
                    "cid": None,
                    "token_hash": None,
                    "last_seen": 0.0,
                    "joined": False,
                },
            ],
            "game": None,
        }
        for _ in range(20):
            code = _new_code()
            room["code"] = code
            try:
                store.create_room(room)
                break
            except sqlite3.IntegrityError:
                continue  # code collision: try a fresh code
        else:  # pragma: no cover - astronomically unlikely
            raise HTTPException(status_code=503, detail="无法分配房间号")
        _mark(room["code"], 0)
        return _session(room, 0, token)

    @app.post("/api/rooms/{code}/join")
    def api_join(code: str, body: JoinBody) -> dict:
        code = code.strip().upper()
        name = _clean_name(body.name)
        token = _new_token()

        def fn(room: dict) -> None:
            if room.get("status") != "lobby":
                raise HTTPException(status_code=410, detail="房间已开始或已关闭")
            if body.fromList and (not room['public'] or not _seat_online(room, 0)):
                raise HTTPException(status_code=409, detail="房间已不再公开或房主已离线")
            seats = room["seats"]
            if seats[1].get("joined"):
                raise HTTPException(status_code=409, detail="房间已满")
            now = time.time()
            seats[1] = {
                "name": name,
                "cid": None,
                "token_hash": _sha256(token),
                "last_seen": now,
                "joined": True,
            }
            room["rev"] = room.get("rev", 0) + 1

        room = _mutate(code, fn)
        _mark(code, 1)
        return _session(room, 1, token)

    # A shared room code grants only this public projection. No seat token is
    # minted; watching never writes a room revision or refreshes seat presence.
    @app.get("/api/rooms/{code}/watch")
    def api_watch(code: str, after: int | None = Query(default=None), fromList: bool = False) -> dict:
        code = code.strip().upper()
        deadline = time.monotonic() + runtime['poll']
        while after is not None:
            revision = store.revision(code)
            remaining = deadline - time.monotonic()
            if not revision or revision[0] != after or revision[1] == 'closed' or remaining <= 0:
                break
            with presence_cond:
                presence_cond.wait(timeout=min(0.5, remaining))
        room = store.room_meta(code)
        if room is None:
            raise HTTPException(status_code=404, detail="房间不存在")
        if after is None:
            if room['status'] == 'closed':
                raise HTTPException(status_code=410, detail="房间已关闭")
            if fromList and (not room['public'] or not _seat_online(room, 0)):
                raise HTTPException(status_code=409, detail="房间已不再公开或房主已离线")
        room['pack'] = pack_of(code)
        return _session(room, None, '') if after is None else _view(room, None)

    @app.get("/api/rooms/{code}/session")
    def api_session(code: str, authorization: str | None = Header(default=None)) -> dict:
        code = code.strip().upper()
        _code, seat, token = _authenticate(code, authorization)
        _mark(code, seat)
        room = store.room_meta(code)  # skip the immutable pack on this path
        if room is None:
            raise HTTPException(status_code=404, detail="房间不存在")
        _check_seat(room, seat, token)
        room["pack"] = pack_of(code)
        return _session(room, seat, token)

    @app.get("/api/rooms/{code}/state")
    def api_state(
        code: str,
        after: int | None = Query(default=None),
        authorization: str | None = Header(default=None),
    ) -> dict:
        code = code.strip().upper()
        _code, seat, _token = _authenticate(code, authorization)
        _mark(code, seat)
        deadline = time.monotonic() + runtime["poll"]
        next_presence = time.monotonic() + max(1.0, runtime["poll"] / 3.0)
        while True:
            # Re-validate on every wake: the seat must still exist and belong to
            # this token, otherwise a released/closed seat leaks a live view.
            fresh = store.auth_info(code)
            if fresh is None:
                raise HTTPException(status_code=404, detail="房间不存在")
            if not hmac.compare_digest(fresh['tokens'][seat] or '', _sha256(_token)):
                # Seat was freed or closed under us (guest left / host closed):
                # answer at once instead of idling the poll until the deadline.
                raise HTTPException(status_code=401, detail="席位已失效")
            # A finished game can still return to the lobby for a rematch.
            if fresh["status"] == "closed" or after is None or after != fresh["rev"]:
                return _state_for(code, seat, _token)
            now = time.monotonic()
            if now >= next_presence:
                _mark(code, seat)
                next_presence = now + max(1.0, runtime["poll"] / 3.0)
            if now >= deadline:
                return _state_for(code, seat, _token)
            with presence_cond:
                presence_cond.wait(timeout=min(0.5, max(0.0, deadline - now)))

    @app.post("/api/rooms/{code}/action")
    def api_action(
        code: str,
        body: ActionBody,
        authorization: str | None = Header(default=None),
    ) -> dict:
        code = code.strip().upper()
        _code, seat, _token = _authenticate(code, authorization)
        leave_guest = body.action.get("type") == "leave" and seat == 1
        def perform(room: dict) -> None:
            _check_seat(room, seat, _token)
            _apply_action(room, seat, body.rev, body.action)

        room = _mutate(code, perform)
        _mark(code, seat)
        view = _view(room, seat)
        if leave_guest:
            # The leaver is told the room is closed to them even though the
            # host's room stays open (contract: guest leave frees the seat).
            view["phase"] = "closed"
        return view

    # -- static client -----------------------------------------------------
    dist_root = dist.resolve()

    def _safe_file(rel: str) -> Path | None:
        rel = rel.replace("\\", "/").lstrip("/")
        if not rel:
            return None
        try:
            target = (dist / rel).resolve()
            target.relative_to(dist_root)
        except (OSError, ValueError):
            return None
        return target if target.is_file() else None

    @app.get("/{full_path:path}")
    def spa(full_path: str):
        if full_path == "api" or full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="接口不存在")
        file = _safe_file(full_path)
        if file is not None:
            return FileResponse(file)
        index = dist / "index.html"
        if index.is_file():
            return FileResponse(index)
        raise HTTPException(status_code=404, detail="前端资源未构建")

    return app


# Module-level ASGI application (matches the integration contract).
app = create_app()


def main(argv: list[str] | None = None) -> None:  # pragma: no cover - manual entry
    import argparse

    import uvicorn

    parser = argparse.ArgumentParser(description="WarFlag LAN server")
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=_DEFAULT_PORT)
    parser.add_argument("--db", default=None, help="SQLite file path (default data/)")
    args = parser.parse_args(argv)

    application = create_app(args.db, port=args.port)
    uvicorn.run(application, host=args.host, port=args.port, log_level="info")


if __name__ == "__main__":  # pragma: no cover
    main()
