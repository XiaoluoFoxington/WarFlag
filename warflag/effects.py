"""Bounded, safe effect (hook) validation and execution for WarFlag v1.

This module owns the "design effects" half of the game: it validates the
low-code block programs stored in an entity's ``hooks`` array and executes them
when the engine emits an event.  It intentionally depends only on the standard
library (no engine / rules / server imports), so it can be imported standalone
without creating an import cycle.

Public surface (see docs/CONTRACT.md, server boundaries)::

    validate_hooks(hooks: list) -> None        # raises ValueError (Chinese)
    emit(game, pack, event, when, *, side, unit=None, source=None,
         chosen=None, line=None, card=None, remove, draw, extend=None) -> bool
    resume(game, pack, side, blocks, *, remove, draw, extend,
           chosen=None, unit=None, variables=None, source=None, actor=None) -> None
    action_scope(game)                          # contextmanager, bounds one action

``emit`` returns ``True`` when a ``before`` hook cancelled the default behaviour.
"""

from __future__ import annotations

import contextlib
import contextvars
import json
import math
from pathlib import Path

from .report import record as _log

COLS = 5
ROWS = 8

# --------------------------------------------------------------------------- #
# Enumerations (kept in lock-step with src/types.ts)
# --------------------------------------------------------------------------- #

BLOCK_SPEC = json.loads(Path(__file__).with_name("block-spec.json").read_text(encoding="utf-8"))
EVENT_NAMES = frozenset({
    *BLOCK_SPEC["events"],
    "deploy", "move", "auto", "attack", "ram", "kill", "remove", "destroy",
    "capture", "defeat", "play", "turnStart", "income", "draw", "turnEnd",
})
WHENS = frozenset({"before", "after"})
SCOPES = frozenset({"unit", "self", "enemy", "any", "line"})
TARGETS = frozenset({
    "self", "enemy", "owner", "actor", "unit", "source", "chosen", "all",
    "friends", "enemies", "line", "land", "sea", "each",
})
DEATHS = frozenset({"kill", "remove", "destroy"})
FIELDS = frozenset({
    *BLOCK_SPEC["fields"],
    "fee", "cards", "lost", "turn", "count", "uid", "cost", "moves", "x", "y",
    "side", "cid", "free", "zid",
})
CMPS = frozenset({"==", "!=", ">", "<", ">=", "<="})

# Required argument types. Defaults in the shared catalog are editor hints,
# not implicit values for incomplete programs.
_BLOCK_PARAMS = {
    "cancel": {},
    **{op: {"target": "target", "value": "value"}
       for op in ("fee", "free", "hide", "draw", "give")},
    **{op: {"target": "target"} for op in DEATHS},
    "set": {"name": "variableName", "value": "value"},
    "if": {"left": "value", "cmp": "cmp", "right": "value", "then": "body", "else": "body"},
    "repeat": {"value": "value", "body": "body"},
    "each": {"target": "target", "body": "body"},
    **{op: {key: param[1] for key, param in spec["params"].items()}
       for op, spec in BLOCK_SPEC["ops"].items()},
}
_RULE_OPS = frozenset(op for op, spec in BLOCK_SPEC["ops"].items() if spec["group"] == "规则")

# Hard limits.
MAX_DEPTH = 32            # static nesting depth of blocks
MAX_BLOCK_TOTAL = 4096    # total blocks per hooks array
MAX_STEPS = 2000          # executed blocks per action (shared across emits)
MAX_HOOK_FIRES = 256      # hook firings per action
MAX_EMIT_DEPTH = 16       # nested emit recursion
MAX_REPEAT = 100          # runtime clamp on repeat count
MAX_DRAW = 100            # runtime clamp on cards drawn by one draw block

# --------------------------------------------------------------------------- #
# Validation
# --------------------------------------------------------------------------- #


def _is_number(value) -> bool:
    if not isinstance(value, (int, float)) or isinstance(value, bool):
        return False
    try:
        return math.isfinite(value)
    except OverflowError:  # An integer outside the finite float range.
        return False


def _check_value(value, path: str) -> None:
    if _is_number(value):
        return
    if isinstance(value, dict):
        if set(value) == {"variable"}:
            name = value["variable"]
            if isinstance(name, str) and name.strip():
                return
            raise ValueError(f"{path} 的变量名必须是非空字符串。")
        if set(value) == {"target", "field"}:
            _check_target(value["target"], path)
            if not isinstance(value["field"], str) or value["field"] not in FIELDS:
                raise ValueError(f"{path} 的字段 {value['field']!r} 非法。")
            return
    raise ValueError(
        f"{path} 的取值必须是数字、{{variable:名称}} 或 {{target,field}}。"
    )


def _check_target(target, path: str) -> None:
    if not isinstance(target, str) or target not in TARGETS:
        raise ValueError(f"{path} 的目标 {target!r} 非法。")


def _check_text(value, path: str) -> None:
    if not isinstance(value, str) or not value.strip() or len(value) > 120:
        raise ValueError(f"{path} 必须是长度不超过 120 的非空字符串。")


def _check_param(kind, value, path: str, counter: list, depth: int) -> None:
    if kind == "value":
        _check_value(value, path)
    elif kind == "target":
        _check_target(value, path)
    elif kind in ("uid", "zid"):
        if not isinstance(value, int) or isinstance(value, bool) or value < 0:
            raise ValueError(f"{path} 必须是非负整数。")
    elif kind == "number":
        if not isinstance(value, int) or isinstance(value, bool) or not -9999 <= value <= 9999:
            raise ValueError(f"{path} 必须是 -9999 至 9999 之间的整数。")
    elif kind == "text":
        _check_text(value, path)
    elif kind == "variableName":  # Legacy set names have no length limit.
        if not isinstance(value, str) or not value.strip():
            raise ValueError(f"{path} 必须是非空字符串。")
    elif kind == "body":
        _check_blocks(value, path, counter, depth + 1)
    elif kind == "options":
        if not isinstance(value, list) or not 1 <= len(value) <= 8:
            raise ValueError(f"{path} 必须是含 1 至 8 个选项的数组。")
        for index, option in enumerate(value):
            item = f"{path}[{index}]"
            if not isinstance(option, dict) or set(option) != {"label", "body"}:
                raise ValueError(f"{item} 必须且只能包含 label/body 两个键。")
            _check_text(option["label"], f"{item}.label")
            _check_blocks(option["body"], f"{item}.body", counter, depth + 1)
    else:
        allowed = CMPS if kind == "cmp" else BLOCK_SPEC["enums"][kind]
        if not isinstance(value, str) or value not in allowed:
            raise ValueError(f"{path} 的取值 {value!r} 非法。")


def _check_blocks(blocks, path: str, counter: list, depth: int, *, rules=False) -> None:
    if not isinstance(blocks, list):
        raise ValueError(f"{path} 必须是数组。")
    if depth > MAX_DEPTH:
        raise ValueError(f"{path} 的嵌套深度超过上限 {MAX_DEPTH}。")
    for index, block in enumerate(blocks):
        counter[0] += 1
        if counter[0] > MAX_BLOCK_TOTAL:
            raise ValueError(f"效果积木总数超过上限 {MAX_BLOCK_TOTAL}。")
        item = f"{path}[{index}]"
        if not isinstance(block, dict):
            raise ValueError(f"{item} 必须是对象。")
        op = block.get("op")
        if not isinstance(op, str) or op not in _BLOCK_PARAMS:
            raise ValueError(f"{item} 的操作 {op!r} 非法。")
        if (op in _RULE_OPS) != rules:
            raise ValueError(f"{item} 常驻规则只能在 rules 事件顶层声明，且不能混用执行积木。")
        params = _BLOCK_PARAMS[op]
        expected = {"op", *params}
        if set(block) != expected:
            raise ValueError(f"{item} 的键集合不正确，应为 {sorted(expected)}。")
        for key, kind in params.items():
            _check_param(kind, block[key], f"{item}.{key}", counter, depth)


def validate_hooks(hooks) -> None:
    """Validate a hooks array (Hook[]), raising ValueError in Chinese.

    Pure schema validation: no pack context required, input is not mutated.
    """
    if not isinstance(hooks, list):
        raise ValueError("hooks 必须是数组。")
    counter = [0]
    for index, hook in enumerate(hooks):
        path = f"hooks[{index}]"
        if not isinstance(hook, dict):
            raise ValueError(f"{path} 必须是对象。")
        expected = {"event", "when", "scope", "blocks"}
        if set(hook) != expected:
            raise ValueError(f"{path} 必须且只能包含 event/when/scope/blocks 四个键。")
        event = hook["event"]
        if not isinstance(event, str) or event not in EVENT_NAMES:
            raise ValueError(f"{path}.event 的事件 {event!r} 非法。")
        when = hook["when"]
        if not isinstance(when, str) or when not in WHENS:
            raise ValueError(f"{path}.when 的时机 {when!r} 非法。")
        if event == "rules" and when != "after":
            raise ValueError(f"{path}.when 常驻规则只能使用 after。")
        scope = hook["scope"]
        if not isinstance(scope, str) or scope not in SCOPES:
            raise ValueError(f"{path}.scope 的范围 {scope!r} 非法。")
        _check_blocks(hook["blocks"], f"{path}.blocks", counter, 1, rules=event == "rules")


# --------------------------------------------------------------------------- #
# Runtime state
# --------------------------------------------------------------------------- #


class _BudgetError(Exception):
    """Raised internally when an action exceeds its execution budget."""


class _Ref:
    __slots__ = ("kind", "obj", "side")

    def __init__(self, kind: str, obj, side=None):
        self.kind = kind  # 'player' | 'piece'
        self.obj = obj
        self.side = side


class _Runtime:
    __slots__ = ("game", "pack", "steps", "fires", "depth", "stopped")

    def __init__(self, game, pack):
        self.game = game
        self.pack = pack or {}
        self.steps = 0
        self.fires = 0
        self.depth = 0
        self.stopped = False


class _Ctx:
    __slots__ = (
        "game", "pack", "event", "when", "side", "unit", "source", "chosen",
        "line", "card", "remove", "draw", "rt", "vars", "cancelled", "each",
        "owner", "extend",
    )

    def __init__(self, game, pack, event, when, side, *, remove, draw, extend,
                 unit=None, source=None, chosen=None, line=None, card=None):
        self.game = game
        self.pack = pack or {}
        self.event = event
        self.when = when
        self.side = side
        self.unit = unit
        self.source = source
        self.chosen = chosen
        self.line = line
        self.card = card
        self.remove = remove
        self.draw = draw
        self.extend = extend
        self.rt = _RUNTIME.get() or _Runtime(game, pack)
        self.vars = {}
        self.cancelled = False
        self.each = None
        self.owner = side

    @property
    def public_card(self):
        # Plays have already been revealed. A before-discard hook can still
        # cancel the action and leave the card in a private hand.
        if self.event == 'play' or (self.event == 'discard' and self.when == 'after'):
            return self.card
        return None


_RUNTIME: contextvars.ContextVar = contextvars.ContextVar(
    "warflag_effects_runtime", default=None
)


@contextlib.contextmanager
def action_scope(game):
    """Bound every effect emitted inside one player action.

    Wrap an entire ``apply_action`` in ``with action_scope(game):`` so nested
    emits and engine callbacks share a single step / recursion budget.  The
    context is ephemeral and is never written into ``game``.
    """
    runtime = _Runtime(game, {})
    token = _RUNTIME.set(runtime)
    try:
        yield runtime
    finally:
        _RUNTIME.reset(token)


# --------------------------------------------------------------------------- #
# Small helpers
# --------------------------------------------------------------------------- #


def _pieces(ctx) -> list:
    pieces = ctx.game.get("pieces") if isinstance(ctx.game, dict) else None
    return pieces if isinstance(pieces, list) else []


def _player(ctx, side):
    players = ctx.game.get("players") if isinstance(ctx.game, dict) else None
    if isinstance(players, list) and 0 <= side < len(players):
        return players[side]
    return None


def _col(piece) -> int:
    return int(piece.get("pos", 0)) % COLS


def _on_board(piece) -> bool:
    """True for units occupying an actual 5x8 board cell (not airfield/tower)."""
    pos = int(piece.get("pos", 0))
    return 0 <= pos < COLS * ROWS


def _resolve_col(ctx):
    if ctx.line is not None:
        return int(ctx.line)
    for candidate in (ctx.unit, ctx.chosen, ctx.source):
        if candidate is not None and "pos" in candidate and _on_board(candidate):
            return int(candidate["pos"]) % COLS
    return None


def _unit_def(pack, uid):
    for definition in pack.get("units") or []:
        if definition.get("uid") == uid:
            return definition
    return None


def _country_def(pack, cid):
    for definition in pack.get("countries") or []:
        if definition.get("cid") == cid:
            return definition
    return None


def _terrain(ctx, piece):
    if not _on_board(piece):
        return None
    side = piece.get("side")
    player = _player(ctx, side)
    if not player:
        return None
    country = _country_def(ctx.pack, player.get("cid"))
    if not country:
        return None
    lines = country.get("lines") or []
    col = _col(piece)
    if 0 <= col < len(lines):
        return lines[col]
    return None


# --------------------------------------------------------------------------- #
# Targets and values
# --------------------------------------------------------------------------- #


def _targets(ctx, target: str):
    pieces = _pieces(ctx)
    # "self"/"enemy"/"friends"/"enemies" resolve relative to the listener's
    # owner (ctx.owner) so that a watcher reacting to an *enemy* event still acts
    # on itself.  "actor" is the event side; some non-player events (income,
    # turnStart, ...) additionally expose "self" as the acting player.
    if target == "actor":
        player = _player(ctx, ctx.side)
        return [_Ref("player", player, ctx.side)] if player else []
    if target == "self":
        # Relative to the listener's holder side (set per matched hook), so a
        # watcher reacting to an enemy event still acts on itself, not on the
        # event's actor.
        player = _player(ctx, ctx.owner)
        return [_Ref("player", player, ctx.owner)] if player else []
    if target == "enemy":
        side = 1 - ctx.owner
        player = _player(ctx, side)
        return [_Ref("player", player, side)] if player else []
    if target == "owner":
        subject = ctx.unit
        if subject is None:
            subject = ctx.chosen
        if subject is None:
            subject = ctx.source
        if subject is not None and "side" in subject:
            side = subject["side"]
            player = _player(ctx, side)
            return [_Ref("player", player, side)] if player else []
        return []
    if target == "unit":
        return [_Ref("piece", ctx.unit)] if ctx.unit is not None else []
    if target == "source":
        return [_Ref("piece", ctx.source)] if ctx.source is not None else []
    if target == "chosen":
        return [_Ref("piece", ctx.chosen)] if ctx.chosen is not None else []
    if target == "all":
        return [_Ref("piece", piece) for piece in pieces]
    if target == "friends":
        return [_Ref("piece", piece) for piece in pieces if piece.get("side") == ctx.owner]
    if target == "enemies":
        return [_Ref("piece", piece) for piece in pieces if piece.get("side") != ctx.owner]
    if target == "line":
        col = _resolve_col(ctx)
        if col is None:
            return []
        return [
            _Ref("piece", piece) for piece in pieces
            if _on_board(piece) and _col(piece) == col
        ]
    if target in ("land", "sea"):
        return [_Ref("piece", piece) for piece in pieces if _terrain(ctx, piece) == target]
    if target == "each":
        return [ctx.each] if ctx.each is not None else []
    return []


def _field(ctx, ref: _Ref, field: str):
    if ref.kind == "player":
        player = ref.obj
        if field == "fee":
            return int(player.get("fee", 0) or 0)
        if field == "cards":
            hand = player.get("hand")
            if isinstance(hand, list):
                return len(hand)
            return int(player.get("handCount", 0) or 0)
        if field == "lost":
            lost = player.get("lost")
            if isinstance(lost, list):
                return len(lost)
            return int(lost or 0)
        if field == "free":
            return int(player.get("free", 0) or 0)
        if field == "side":
            return int(ref.side if ref.side is not None else 0)
        if field == "cid":
            return int(player.get("cid") or 0)
        return 0
    # piece
    piece = ref.obj
    if field == "uid":
        return int(piece.get("uid", 0) or 0)
    if field == "cost":
        definition = _unit_def(ctx.pack, piece.get("uid"))
        return int(definition.get("cost", 0) or 0) if definition else 0
    if field == "moves":
        definition = _unit_def(ctx.pack, piece.get("uid"))
        return int(definition.get("moves", 0) or 0) if definition else 0
    if field == "x":
        return _col(piece)
    if field == "y":
        return int(piece.get("pos", 0)) // COLS
    if field == "side":
        return int(piece.get("side", 0) or 0)
    if field == "cid":
        player = _player(ctx, piece.get("side"))
        return int(player.get("cid") or 0) if player else 0
    return 0


def _value(ctx, value):
    if isinstance(value, bool):
        return 0
    if isinstance(value, (int, float)):
        return value
    if isinstance(value, dict):
        if "variable" in value:
            return ctx.vars.get(value["variable"], 0)
        target = value["target"]
        field = value["field"]
        if field == "turn":
            return int(ctx.game.get("turn", 1) or 1)
        if field == "zid":
            return int(ctx.card.get("zid", 0) or 0) if ctx.card else 0
        if field == "count":
            return len(_targets(ctx, target))
        if field in BLOCK_SPEC["fields"]:
            if ctx.extend is None:
                return 0
            return ctx.extend(ctx, {"op": "readField", "field": field, "target": target})
        return sum(_field(ctx, ref, field) for ref in _targets(ctx, target))
    return 0


def _as_int(value) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return 0


def _compare(left, cmp: str, right) -> bool:
    if cmp == "==":
        return left == right
    if cmp == "!=":
        return left != right
    if cmp == ">":
        return left > right
    if cmp == "<":
        return left < right
    if cmp == ">=":
        return left >= right
    if cmp == "<=":
        return left <= right
    return False


# --------------------------------------------------------------------------- #
# Block execution
# --------------------------------------------------------------------------- #


def _run_blocks(blocks, ctx) -> None:
    for block in blocks:
        if ctx.rt.stopped:
            return
        ctx.rt.steps += 1
        if ctx.rt.steps > MAX_STEPS:
            raise _BudgetError()
        op = block["op"]

        if op == "cancel":
            if ctx.when == "before":
                ctx.cancelled = True
        elif op == "set":
            ctx.vars[block["name"]] = _value(ctx, block["value"])
        elif op == "if":
            left = _value(ctx, block["left"])
            right = _value(ctx, block["right"])
            branch = block["then"] if _compare(left, block["cmp"], right) else block["else"]
            _run_blocks(branch, ctx)
        elif op == "repeat":
            count = _as_int(_value(ctx, block["value"]))
            if count < 0:
                count = 0
            elif count > MAX_REPEAT:
                count = MAX_REPEAT
            for _ in range(count):
                if ctx.rt.stopped:
                    break
                _run_blocks(block["body"], ctx)
        elif op == "each":
            items = _targets(ctx, block["target"])
            previous = ctx.each
            for item in items:
                if ctx.rt.stopped:
                    break
                ctx.each = item
                _run_blocks(block["body"], ctx)
            ctx.each = previous
        elif op in DEATHS:
            _run_death(ctx, block)
        elif op in BLOCK_SPEC["ops"]:
            if ctx.extend is not None and op not in _RULE_OPS:
                ctx.extend(ctx, block)
        else:
            _run_simple(ctx, block)


def _run_death(ctx, block) -> None:
    op = block["op"]
    for ref in _targets(ctx, block["target"]):
        if ctx.rt.stopped:
            break
        if ref.kind != "piece":
            continue
        piece = ref.obj
        if not any(existing is piece for existing in _pieces(ctx)):
            continue
        source = None
        if ctx.unit is not None and ctx.unit is not piece:
            source = ctx.unit
        elif ctx.source is not None and ctx.source is not piece:
            source = ctx.source
        ctx.remove(piece, op, source)


def _run_simple(ctx, block) -> None:
    op = block["op"]
    value = _value(ctx, block["value"])
    targets = _targets(ctx, block["target"])

    if op in ("fee", "free"):
        label = "费用" if op == "fee" else "免费部署次数"
        delta = max(-MAX_STEPS, min(MAX_STEPS, _as_int(value)))
        for ref in targets:
            if ref.kind != "player":
                continue
            before = int(ref.obj.get(op, 0) or 0)
            ref.obj[op] = max(0, before + delta)
            if before != ref.obj[op]:
                _log(ctx.game, f"效果 · {ref.obj.get('name', '玩家')} {label} {before} → {ref.obj[op]}",
                     'effect', ref.side, ctx.public_card, ctx.unit)
    elif op == "draw":
        count = max(0, min(MAX_DRAW, _as_int(value)))
        for ref in targets:
            if ref.kind != "player":
                continue
            side = ref.side if ref.side is not None else ctx.side
            for _ in range(count):
                if ctx.rt.stopped:
                    break
                ctx.rt.steps += 1
                if ctx.rt.steps > MAX_STEPS:
                    raise _BudgetError()
                ctx.draw(side)
    elif op == "give":
        zid = _as_int(value)
        definition = next(
            (card for card in (ctx.pack.get("cards") or []) if card.get("zid") == zid),
            None,
        )
        if definition is None:
            _log(ctx.game, f"效果：要加入手牌的战术牌 zid={zid} 不存在，已忽略。")
            return
        for ref in targets:
            if ref.kind != "player":
                continue
            owner_cid = _player(ctx, ref.side).get("cid") if _player(ctx, ref.side) else None
            exclusive = definition.get("country")
            if exclusive is not None and exclusive != owner_cid:
                _log(ctx.game, f"效果：战术牌 zid={zid} 为专属牌，不能加入其他玩家手牌。")
                continue
            hand = ref.obj.get("hand")
            if isinstance(hand, list):
                hand.append(zid)
                _log(ctx.game, f"效果 · {ref.obj.get('name', '玩家')} 获得手牌 1 张 · 共 {len(hand)} 张",
                     'draw', ref.side)
    elif op == "hide":
        count = max(0, min(MAX_STEPS, _as_int(value)))
        turn = int(ctx.game.get("turn", 1) or 1)
        hidden_until = turn + count - 1
        for ref in targets:
            if ref.kind != "piece":
                continue
            ref.obj["hiddenUntil"] = hidden_until
        pieces = [ref.obj for ref in targets if ref.kind == 'piece']
        if pieces:
            state = f"隐匿至第 {hidden_until} 回合" if count else "解除隐匿"
            _log(ctx.game, f"效果 · {len(pieces)} 个单位{state}", 'effect', ctx.side, ctx.public_card, *pieces)


# --------------------------------------------------------------------------- #
# Hook selection
# --------------------------------------------------------------------------- #


def _unit_owners(scope: str, uid, ctx):
    """Sides whose in-play unit with ``uid`` triggers this hook."""
    pieces = _pieces(ctx)
    subject = ctx.unit
    if scope == "unit":
        return [subject["side"]] if subject is not None and subject.get("uid") == uid else []
    if scope in ("any", "line"):
        col = _resolve_col(ctx) if scope == "line" else None
        if scope == "line" and col is None:
            return []
        owners = []
        for piece in pieces:
            if piece.get("uid") != uid:
                continue
            if col is not None and (not _on_board(piece) or _col(piece) != col):
                continue
            side = piece.get("side")
            if side not in owners:
                owners.append(side)
        return owners
    # self / enemy: the holder's unit is present on the field for that side.
    if subject is not None and subject.get("uid") == uid:
        side = subject.get("side")
        if scope == "self" or side != ctx.side:
            return [side]
        return []
    want = ctx.side if scope == "self" else 1 - ctx.side
    return [want] if any(p.get("uid") == uid and p.get("side") == want for p in pieces) else []


def _country_owners(scope: str, cid, ctx):
    """Sides whose player belongs to country ``cid`` for this scope."""
    if scope == "any":
        return [
            side for side in (0, 1)
            if (lambda p: p and p.get("cid") == cid)(_player(ctx, side))
        ]
    if scope == "self":
        owner = ctx.side
    elif scope == "enemy":
        owner = 1 - ctx.side
    else:
        return []
    player = _player(ctx, owner)
    return [owner] if player and player.get("cid") == cid else []


def _select_hooks(ctx):
    """Return (blocks, owner_side) pairs in listener order."""
    selected = []
    units = () if ctx.event == "discard" else ctx.pack.get("units") or ()
    for definition in units:
        uid = definition.get("uid")
        for hook in definition.get("hooks") or []:
            if hook.get("event") != ctx.event or hook.get("when") != ctx.when:
                continue
            for owner in _unit_owners(hook.get("scope"), uid, ctx):
                selected.append((hook["blocks"], owner))
    for definition in ctx.pack.get("countries") or []:
        cid = definition.get("cid")
        for hook in definition.get("hooks") or []:
            if hook.get("event") != ctx.event or hook.get("when") != ctx.when:
                continue
            for owner in _country_owners(hook.get("scope"), cid, ctx):
                selected.append((hook["blocks"], owner))
    if ctx.event in ("play", "discard") and ctx.card is not None:
        for hook in ctx.card.get("hooks") or []:
            if hook.get("event") == ctx.event and hook.get("when") == ctx.when:
                selected.append((hook["blocks"], ctx.side))
    return selected


# --------------------------------------------------------------------------- #
# Public entry point
# --------------------------------------------------------------------------- #


def emit(game, pack, event: str, when: str, *, side, unit=None, source=None,
         chosen=None, line=None, card=None, remove, draw, extend=None) -> bool:
    """Emit one lifecycle event and run every matching hook.

    Returns ``True`` only when a ``before`` hook cancelled the default behaviour.
    ``remove(piece, death, source=None)`` and ``draw(side)`` are engine closures.
    ``extend(ctx, block)`` handles engine-specific operations and field reads.
    """
    if not isinstance(event, str) or event not in EVENT_NAMES:
        _log(game, f"效果：未知事件 {event!r}，已忽略。")
        return False
    if when not in WHENS:
        _log(game, f"效果：未知时机 {when!r}，已忽略。")
        return False
    if event == "rules":  # Static declarations are read by the engine, never fired.
        return False
    ctx = _Ctx(game, pack, event, when, side, unit=unit, source=source,
               chosen=chosen, line=line, card=card, remove=remove, draw=draw, extend=extend)
    return _dispatch(ctx)


def resume(game, pack, side, blocks, *, remove, draw, extend, chosen=None,
           unit=None, variables=None, source=None, actor=None) -> None:
    """Run one previously validated delay/choice body in the current action."""
    ctx = _Ctx(game, pack, "resume", "after", side, unit=unit, source=source, chosen=chosen,
               remove=remove, draw=draw, extend=extend)
    if actor is not None:
        ctx.side = actor
    if variables is not None:
        ctx.vars.update(variables)
    _dispatch(ctx, blocks)


def _dispatch(ctx, blocks=None) -> bool:
    """Charge resumed bodies and emitted hooks against the same action budget."""
    game, runtime = ctx.game, ctx.rt
    for side in (ctx.side, ctx.owner):
        if not isinstance(side, int) or isinstance(side, bool) or side not in (0, 1):
            _log(game, f"效果：事件方 {side!r} 非法，已忽略。")
            return False
    if runtime.stopped:
        return False
    if runtime.depth >= MAX_EMIT_DEPTH:
        _log(game, f"效果：事件 {ctx.event} 的嵌套超过 {MAX_EMIT_DEPTH} 层，已忽略。")
        return False
    runtime.game = game
    runtime.pack = ctx.pack
    token = _RUNTIME.set(runtime)
    runtime.depth += 1
    try:
        listeners = _select_hooks(ctx) if blocks is None else [(blocks, ctx.owner)]
        for body, owner in listeners:
            if runtime.stopped:
                break
            if runtime.fires >= MAX_HOOK_FIRES:
                _log(game, f"效果：单次行动触发的钩子超过 {MAX_HOOK_FIRES} 次，已停止剩余效果。")
                runtime.stopped = True
                break
            runtime.fires += 1
            ctx.owner = owner
            try:
                _run_blocks(body, ctx)
            except _BudgetError:
                _log(game, f"效果：单次行动执行的效果步数超过 {MAX_STEPS}，已停止剩余效果。")
                runtime.stopped = True
                break
            if ctx.when == "before" and ctx.cancelled:
                break
        return bool(ctx.when == "before" and ctx.cancelled)
    finally:
        runtime.depth -= 1
        _RUNTIME.reset(token)


# --------------------------------------------------------------------------- #
# Static Chinese help text (mirrored by the front-end block editor)
# --------------------------------------------------------------------------- #

EVENT_HELP = {
    **BLOCK_SPEC["events"],
    "deploy": "部署：单位放入战线（before 主体为尚未入场的候选单位）。",
    "move": "移动：单位位置发生变化。",
    "auto": "自动攻击：进入敌方攻击范围时被消灭。",
    "attack": "主动攻击：攻击范围内的一个单位。",
    "ram": "移动攻击：机械单位移动中撞毁陆军。",
    "kill": "被击杀（死亡，before 主体仍在场，after 已移除）。",
    "remove": "被消灭（死亡，不视为击杀）。",
    "destroy": "被毁灭（特殊死亡，不视为击杀或消灭）。",
    "capture": "被攻陷：可攻陷单位推进到战线底。",
    "defeat": "被战败：四条战线被攻陷。",
    "play": "打出战术牌：仅该牌自身的钩子生效。",
    "turnStart": "回合开始。",
    "income": "获取费用阶段。",
    "draw": "抽牌。",
    "turnEnd": "回合结束。",
}

SCOPE_HELP = {
    "unit": "仅事件主体单位自身。",
    "self": "监听者所属方（该单位/国家的持有方，未必是事件方）。",
    "enemy": "监听者的对方。",
    "any": "任意一方该单位在场时（双方都有则各自触发一次）。",
    "line": "与事件同一列（战线）的该单位在场时；机场/防空塔不占战线列。",
}

TARGET_HELP = {
    "self": "监听者所属方玩家（单位/卡牌钩子即其所属方）。",
    "actor": "事件方玩家。",
    "enemy": "监听者的对方玩家。",
    "owner": "事件主体（单位，否则卡牌目标/来源）所属玩家。",
    "unit": "事件主体单位。",
    "source": "事件来源单位（产生该事件的对方单位）。",
    "chosen": "卡牌选中的单位。",
    "all": "场上所有单位。",
    "friends": "监听者所属方的所有单位。",
    "enemies": "监听者对方的所有单位。",
    "line": "与事件同一列（战线）的所有单位。",
    "land": "位于陆战线上的单位。",
    "sea": "位于海战线上的单位。",
    "each": "当前 each 循环项。",
}

FIELD_HELP = {
    **BLOCK_SPEC["fields"],
    "fee": "玩家费用。",
    "cards": "玩家手牌张数。",
    "lost": "玩家已战败战线数。",
    "free": "玩家免费部署次数。",
    "turn": "当前回合数。",
    "count": "目标数量。",
    "uid": "单位定义编号。",
    "cost": "单位部署费用。",
    "moves": "单位每回合可移动次数。",
    "x": "单位所在列（0..4）。",
    "y": "单位所在行（0..7）。",
    "side": "所属方（0/1）。",
    "cid": "所属国家编号。",
    "zid": "当前事件战术牌编号。",
}

OP_HELP = {
    **{op: spec["desc"] for op, spec in BLOCK_SPEC["ops"].items()},
    "cancel": "阻止默认行为（仅 before 有效）。",
    "fee": "目标玩家获得/失去费用。",
    "free": "目标玩家免费部署次数增减。",
    "hide": "目标单位隐藏若干回合（含当前回合）。",
    "draw": "目标玩家抽若干张牌。",
    "give": "把指定编号的战术牌加入目标玩家手牌。",
    "kill": "击杀目标单位。",
    "remove": "消灭目标单位。",
    "destroy": "毁灭目标单位。",
    "set": "定义或覆盖变量（作用域为本条钩子）。",
    "if": "条件分支。",
    "repeat": "循环若干次。",
    "each": "遍历目标集合。",
}

VALUE_HELP = "取值可以是数字、{variable:变量名}（未定义为 0）或 {target,field}（空目标为 0）。"

CANCEL_HELP = "cancel 仅在 before 钩子中生效：取消默认行为，但已执行的积木不会回滚，且同一钩子中 cancel 之后的积木仍会执行。"

LIMITS_HELP = (
    f"单次校验：嵌套深度≤{MAX_DEPTH}、积木总数≤{MAX_BLOCK_TOTAL}。"
    f"单次行动：执行步数≤{MAX_STEPS}、钩子触发≤{MAX_HOOK_FIRES}、事件嵌套≤{MAX_EMIT_DEPTH}，"
    f"repeat 次数按 0..{MAX_REPEAT} 截断、单次 draw 张数≤{MAX_DRAW}；"
    f"超出预算会中止剩余效果并写入日志，不会抛出异常。"
)

HOOK_HELP = "钩子由 event（事件）、when（before/after）、scope（作用范围）与 blocks（积木列表）组成；单位按 scope 触发，卡牌只监听自身 play 和 discard，主动弃置也触发国家监听。rules 仅用于 after 顶层声明常驻规则。"

__all__ = [
    "BLOCK_SPEC",
    "EVENT_NAMES",
    "TARGETS",
    "FIELDS",
    "validate_hooks",
    "emit",
    "resume",
    "action_scope",
    "EVENT_HELP",
    "SCOPE_HELP",
    "TARGET_HELP",
    "FIELD_HELP",
    "OP_HELP",
    "VALUE_HELP",
    "CANCEL_HELP",
    "LIMITS_HELP",
    "HOOK_HELP",
]
