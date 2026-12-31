"""WarFlag rule-pack validation, matrix parsing and the bundled demo pack.

Public API (see docs/CONTRACT.md):

* ``validate_pack(pack)`` -- strict structural validation; raises ``ValueError``
  with a Simplified-Chinese message on the first problem found.
* ``parse_matrix(text, attack=False)`` -- parse the brief's comma/newline matrix
  notation into an offset -> value mapping.
* ``demo_pack()`` -- load ``warflag/demo.json`` as a fresh ``dict``.
* ``validate_entity_file(obj)`` -- validate a standalone editor file
  ``{version:1, kind, data}``.

The module uses the standard library plus ``warflag.effects`` and ``warflag.svg``
for hook and image validation. It never touches the game engine.
"""

from __future__ import annotations

import base64
import binascii
import json
import math
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

from warflag.effects import validate_hooks
from warflag.svg import is_static_svg

__all__ = [
    "validate_pack",
    "validate_entity_file",
    "parse_matrix",
    "demo_pack",
    "MAX_PACK_BYTES",
    "MAX_IMAGE_BYTES",
]

# ---------------------------------------------------------------------------
# Limits and enumerations (mirror src/types.ts)
# ---------------------------------------------------------------------------

MAX_PACK_BYTES = 16 * 1024 * 1024     # 16 MiB serialised pack
MAX_IMAGE_BYTES = 1024 * 1024         # 1 MiB decoded per embedded image

_MAX_UNITS = 512
_MAX_CARDS = 512
_MAX_COUNTRIES = 64
_MAX_DECK_TOTAL = 2000                # total card copies across all cards

_MAX_NAME = 120
_MAX_DESC = 4000
_MAX_AUTHOR = 200
_MAX_COST = 9999
_MAX_MOVES = 99
_MAX_COPIES = 999
_MAX_CAPACITY = 99
_MAX_FEE = 999
_MAX_ID = 2_147_483_647

_TERRAINS = ("land", "sea")
_BRANCHES = ("land", "sea", "air")
_DEATHS = ("kill", "remove", "destroy")
_MODES = ("normal", "tower", "bomber", "transport")
_CARD_TARGETS = ("none", "friend", "enemy", "any")

_UNIT_KEYS = (
    "name", "description", "hooks", "uid", "branch", "cost", "moves",
    "movement", "attack", "damage", "targets", "cross", "machine",
    "capture", "mode", "cargo", "capacity", "icon",
)
_CARD_KEYS = (
    "name", "description", "hooks", "zid", "cost", "copies", "country",
    "art", "target", "counter",
)
_COUNTRY_KEYS = (
    "name", "description", "hooks", "cid", "fee", "cards", "lines",
    "icon", "back",
)
_PACK_KEYS = ("version", "name", "description", "author", "units", "cards", "countries")
_ENTITY_FILE_KEYS = ("version", "kind", "data")
_STATIC = {'unit': {'unitRule', 'upgradeOf'}, 'country': {'actions'},
           'card': {'price', 'exclude', 'excludeUnit', 'cardRule', 'blockIfMarked'}}


# ---------------------------------------------------------------------------
# Assertion helpers -- all raise ValueError with Chinese messages
# ---------------------------------------------------------------------------

def _fail(where: str, message: str) -> "ValueError":
    return ValueError(f"{where}：{message}")


def _require(cond: bool, where: str, message: str) -> None:
    if not cond:
        raise _fail(where, message)


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _exact_keys(obj: Any, keys: Sequence[str], where: str) -> None:
    _require(isinstance(obj, dict), where, "必须是 JSON 对象")
    missing = [k for k in keys if k not in obj]
    if missing:
        raise _fail(where, "缺少字段 " + ", ".join(repr(k) for k in missing))
    allowed = set(keys)
    unknown = sorted(k for k in obj if k not in allowed)
    if unknown:
        raise _fail(where, "包含未知字段 " + ", ".join(repr(k) for k in unknown))


def _string(value: Any, where: str, *, allow_empty: bool, max_len: int) -> str:
    _require(isinstance(value, str), where, "必须是字符串")
    _require(allow_empty or value.strip() != "", where, "不能为空")
    _require(len(value) <= max_len, where, f"长度不能超过 {max_len} 个字符")
    return value


def _integer(value: Any, where: str, *, minimum: int, maximum: int) -> int:
    _require(_is_int(value), where, "必须是整数")
    _require(minimum <= value <= maximum, where, f"必须在 {minimum}..{maximum} 之间")
    return value


def _boolean(value: Any, where: str) -> bool:
    _require(isinstance(value, bool), where, "必须是布尔值")
    return value


def _id_list(value: Any, where: str, *, unique: bool = True) -> List[int]:
    _require(isinstance(value, list), where, "必须是数组")
    out: List[int] = []
    seen: set = set()
    for i, item in enumerate(value):
        _integer(item, f"{where}[{i}]", minimum=0, maximum=_MAX_ID)
        if unique and item in seen:
            raise _fail(where, f"包含重复的 ID {item}")
        seen.add(item)
        out.append(item)
    return out


# ---------------------------------------------------------------------------
# Embedded image validation
# ---------------------------------------------------------------------------

_DATA_URI_RE = re.compile(
    r"^data:image/(png|jpeg|webp|svg\+xml);base64,([A-Za-z0-9+/\r\n\t ]+(?:={1,2}[\r\n\t ]*)?)$"
)
_MAGIC = {
    "png": lambda b: b.startswith(b"\x89PNG\r\n\x1a\n"),
    "jpeg": lambda b: b.startswith(b"\xff\xd8\xff"),
    "webp": lambda b: len(b) >= 12 and b[0:4] == b"RIFF" and b[8:12] == b"WEBP",
}


def _image(value: Any, where: str) -> str:
    _require(isinstance(value, str), where, "必须是字符串")
    if value == "":
        return value
    match = _DATA_URI_RE.match(value)
    if not match:
        raise _fail(
            where,
            "只允许空字符串，或 base64 编码的 PNG/JPEG/WebP/静态 SVG data URI"
            "（形如 data:image/png;base64,...）",
        )
    kind = match.group(1)
    payload = re.sub(r"\s+", "", match.group(2))
    try:
        raw = base64.b64decode(payload, validate=True)
    except (binascii.Error, ValueError):
        raise _fail(where, "base64 数据无法解码")
    if not raw:
        raise _fail(where, "图片数据为空")
    if len(raw) > MAX_IMAGE_BYTES:
        raise _fail(where, f"图片解码后不能超过 {MAX_IMAGE_BYTES // 1024} KiB")
    if kind == 'svg+xml':
        _require(is_static_svg(raw), where, "请使用 UTF-8 静态 SVG，仅支持基本图形、文字和渐变，不含 XML 声明、脚本、样式或外部资源")
    elif not _MAGIC[kind](raw):
        raise _fail(where, f"图片内容与声明的 {kind} 格式不符")
    return value


# ---------------------------------------------------------------------------
# Matrix parsing (brief's comma / newline notation)
# ---------------------------------------------------------------------------

_TOKEN_SPLIT = re.compile(r"[,;\s]+")


def _matrix_grid(text: str, where: str) -> Tuple[List[List[str]], int, int]:
    stripped = text.strip()
    if stripped.endswith("."):
        stripped = stripped[:-1]
    if not stripped.strip():
        return [], 0, 0
    if "\n" in stripped or "\r" in stripped:
        rows = [r for r in (r.strip() for r in stripped.splitlines()) if r != ""]
        grid = [[t for t in _TOKEN_SPLIT.split(r) if t != ""] for r in rows]
    else:
        flat = [t for t in _TOKEN_SPLIT.split(stripped) if t != ""]
        if len(flat) == 1:
            grid = [flat]
        else:
            n = int(round(math.isqrt(len(flat))))
            if n * n == len(flat):
                grid = [flat[i * n:(i + 1) * n] for i in range(n)]
            else:
                grid = [flat]
    width = len(grid[0]) if grid else 0
    for i, row in enumerate(grid):
        if len(row) != width:
            raise _fail(where, f"矩阵第 {i + 1} 行的列数与其他行不一致（需要每行等长）")
    return grid, len(grid), width


def parse_matrix(text: str, attack: bool = False) -> Dict[Optional[Tuple[int, int]], int]:
    """Parse a movement/attack matrix into ``{(dx, dy): value}``.

    * ``dx = column - origin_column``, ``dy = row - origin_row``; row 0 faces the
      enemy, so moving up is a negative ``dy``.  The engine rotates by 180
      degrees for side 1.
    * Move tokens: ``x`` (blocked), ``o`` (origin) or a non-negative cost.  A
      single bare number (e.g. ``"4."``) means "anywhere" -> ``{None: cost}``.
    * Attack tokens: ``x``, ``o`` or ``f`` (attackable, value 1).  No numbers.
    * ``o`` is optional; when absent the origin defaults to the centre cell so
      that centre-only ram matrices (``x,x,x / x,f,x / x,x,x``) work.
    * Empty or all-``x`` input yields ``{}`` (nothing legal).
    """
    _require(isinstance(text, str), "矩阵", "必须是字符串")
    where = "攻击矩阵" if attack else "移动矩阵"
    grid, height, width = _matrix_grid(text, where)
    if height == 0:
        return {}
    words = [t.strip() for row in grid for t in row]

    if len(words) == 1:
        token = words[0]
        if token in ("x", "X", "o", "O"):
            return {}
        if attack:
            if token in ("f", "F"):
                return {(0, 0): 1}
            raise _fail(where, f"无法识别的攻击矩阵标记 {token!r}")
        if re.fullmatch(r"\d+", token):
            cost = int(token)
            _require(cost <= _MAX_COST, where, f"移动费用 {cost} 超出上限 {_MAX_COST}")
            return {None: cost}
        raise _fail(where, f"无法识别的移动矩阵标记 {token!r}")

    origins = [(r, c) for r, row in enumerate(grid)
               for c, token in enumerate(row) if token in ("o", "O")]
    if len(origins) > 1:
        raise _fail(where, "原点 'o' 只能出现一次")
    if origins:
        origin_row, origin_col = origins[0]
    elif height % 2 == 1 and width % 2 == 1:
        origin_row, origin_col = height // 2, width // 2
    else:
        raise _fail(where, "缺少原点 'o'，且矩阵不是奇数×奇数，无法推断原点位置")

    result: Dict[Optional[Tuple[int, int]], int] = {}
    for r, row in enumerate(grid):
        for c, token in enumerate(row):
            if token in ("o", "O", "x", "X"):
                continue
            offset = (c - origin_col, r - origin_row)
            if attack:
                if token not in ("f", "F"):
                    raise _fail(where, f"攻击矩阵只能包含 x / o / f，发现 {token!r}")
                result[offset] = 1
            else:
                if not re.fullmatch(r"\d+", token):
                    raise _fail(where, f"移动矩阵只能包含 x / o / 非负整数，发现 {token!r}")
                cost = int(token)
                _require(cost <= _MAX_COST, where, f"移动费用 {cost} 超出上限 {_MAX_COST}")
                result[offset] = cost
    return result


# ---------------------------------------------------------------------------
# Entity validation
# ---------------------------------------------------------------------------

def _entity_head(obj: Any, keys: Sequence[str], where: str, kind: str) -> None:
    if kind == 'unit' and isinstance(obj, dict) and 'country' in obj:
        keys = (*keys, 'country')
    _exact_keys(obj, keys, where)
    _string(obj["name"], f"{where}.name", allow_empty=False, max_len=_MAX_NAME)
    _string(obj["description"], f"{where}.description", allow_empty=True, max_len=_MAX_DESC)
    try:
        validate_hooks(obj["hooks"])
    except ValueError as exc:
        raise _fail(f"{where}.hooks", str(exc))
    for i, hook in enumerate(obj['hooks']):
        if hook['event'] == 'rules':
            scope = 'unit' if kind == 'unit' else 'self'
            _require(hook['scope'] == scope and all(b['op'] in _STATIC[kind] for b in hook['blocks']),
                     f'{where}.hooks[{i}]', '常驻规则的作用域或积木与条目类型不符')


def _references(blocks, where, units, cards):
    for i, block in enumerate(blocks):
        path = f'{where}[{i}]'
        for key, table, label in [('uid', units, '单位'), ('zid', cards, '战术牌')]:
            if key in block:
                _require(block[key] in table, path, f'引用了不存在的{label} ID {block[key]}')
        for key in ('body', 'then', 'else'):
            if key in block:
                _references(block[key], f'{path}.{key}', units, cards)
        for j, option in enumerate(block.get('options', [])):
            _references(option['body'], f'{path}.options[{j}].body', units, cards)


def _unit(obj: Any, where: str) -> Tuple[Dict[Optional[Tuple[int, int]], int],
                                          Dict[Optional[Tuple[int, int]], int]]:
    _entity_head(obj, _UNIT_KEYS, where, 'unit')
    if obj.get('country') is not None:
        _integer(obj['country'], f'{where}.country', minimum=0, maximum=_MAX_ID)
    _integer(obj["uid"], f"{where}.uid", minimum=0, maximum=_MAX_ID)
    _require(obj["branch"] in _BRANCHES, f"{where}.branch", "必须是 land / sea / air")
    _integer(obj["cost"], f"{where}.cost", minimum=0, maximum=_MAX_COST)
    _integer(obj["moves"], f"{where}.moves", minimum=0, maximum=_MAX_MOVES)
    _require(obj["damage"] in _DEATHS, f"{where}.damage", "必须是 kill / remove / destroy")
    _id_list(obj["targets"], f"{where}.targets")
    _boolean(obj["cross"], f"{where}.cross")
    _boolean(obj["machine"], f"{where}.machine")
    _boolean(obj["capture"], f"{where}.capture")
    _require(obj["mode"] in _MODES, f"{where}.mode",
             "必须是 normal / tower / bomber / transport")
    _id_list(obj["cargo"], f"{where}.cargo")
    _integer(obj["capacity"], f"{where}.capacity", minimum=0, maximum=_MAX_CAPACITY)
    _image(obj["icon"], f"{where}.icon")
    _string(obj["movement"], f"{where}.movement", allow_empty=True, max_len=4096)
    _string(obj["attack"], f"{where}.attack", allow_empty=True, max_len=4096)

    movement = parse_matrix(obj["movement"], attack=False)
    attack = parse_matrix(obj["attack"], attack=True)
    mode = obj["mode"]

    if mode == "tower":
        _require(obj["branch"] == "land", f"{where}.branch", "防空塔必须是陆军")
        _require(obj["moves"] == 0 and movement == {}, f"{where}.moves",
                 "防空塔不可移动，moves 必须为 0 且移动矩阵必须为空")
        _require(attack == {}, f"{where}.attack", "防空塔的锁定攻击范围必须为空或全 x")
        _require(obj["targets"] == [], f"{where}.targets", "防空塔的锁定攻击单位必须为空")
        _require(obj["capture"] is False, f"{where}.capture", "防空塔不可被攻陷")
        _require(obj["cargo"] == [] and obj["capacity"] == 0, f"{where}.capacity",
                 "防空塔不能运输单位，cargo 必须为空且 capacity 为 0")
    elif mode == "bomber":
        _require(obj["branch"] == "air", f"{where}.branch", "轰炸机必须是空军")
        _require(attack == {(0, 0): 1}, f"{where}.attack",
                 "轰炸机只能进行移动攻击，攻击矩阵必须是中心 f")
        _require(None in movement, f"{where}.movement",
                 "轰炸机可在全图任意位置移动，移动矩阵必须是单个数字（全图费用）")
        _require(obj["capture"] is False, f"{where}.capture", "轰炸机不可被攻陷")
        _require(obj["cargo"] == [] and obj["capacity"] == 0, f"{where}.capacity",
                 "轰炸机不能运输单位，cargo 必须为空且 capacity 为 0")
        _require(obj["moves"] >= 1, f"{where}.moves", "轰炸机每回合至少可移动 1 次")
    elif mode == "transport":
        _require(obj["branch"] == "sea", f"{where}.branch", "运输舰必须是海军")
        _require(attack == {}, f"{where}.attack", "运输舰无法攻击，攻击矩阵必须为空或全 x")
        _require(obj["targets"] == [], f"{where}.targets", "运输舰无法攻击，攻击单位必须为空")
        _require(obj["capture"] is False, f"{where}.capture", "运输舰不可被攻陷")
        _require(obj["capacity"] >= 1, f"{where}.capacity", "运输舰容积必须至少为 1")
        _require(obj["moves"] >= 1, f"{where}.moves", "运输舰每回合至少可移动 1 次")
    else:  # normal: may be immobile and/or unarmed, but cannot carry cargo
        _require(obj["cargo"] == [] and obj["capacity"] == 0, f"{where}.capacity",
                 "普通单位没有 cargo，cargo 必须为空且 capacity 为 0")
    return movement, attack


def _card(obj: Any, where: str) -> None:
    _entity_head(obj, _CARD_KEYS, where, 'card')
    _integer(obj["zid"], f"{where}.zid", minimum=0, maximum=_MAX_ID)
    _integer(obj["cost"], f"{where}.cost", minimum=0, maximum=_MAX_COST)
    _integer(obj["copies"], f"{where}.copies", minimum=1 if obj['country'] is None else 0, maximum=_MAX_COPIES)
    _require(obj["country"] is None or _is_int(obj["country"]), f"{where}.country",
             "必须是 null 或国家 ID")
    if obj["country"] is not None:
        _integer(obj["country"], f"{where}.country", minimum=0, maximum=_MAX_ID)
    _require(obj["target"] in _CARD_TARGETS, f"{where}.target",
             "必须是 none / friend / enemy / any")
    counter = _boolean(obj["counter"], f"{where}.counter")
    _image(obj["art"], f"{where}.art")
    if counter:
        _require(obj["target"] == "none", f"{where}.target", "反制牌不能指定目标")
        _require(obj["hooks"] == [], f"{where}.hooks", "反制牌不携带效果，hooks 必须为空")


def _country(obj: Any, where: str) -> None:
    _entity_head(obj, _COUNTRY_KEYS, where, 'country')
    _integer(obj["cid"], f"{where}.cid", minimum=0, maximum=_MAX_ID)
    _integer(obj["fee"], f"{where}.fee", minimum=0, maximum=_MAX_FEE)
    _id_list(obj["cards"], f"{where}.cards", unique=False)
    _require(isinstance(obj["lines"], list) and len(obj["lines"]) == 5, f"{where}.lines",
             "必须恰好包含 5 条战线")
    for i, line in enumerate(obj["lines"]):
        _require(line in _TERRAINS, f"{where}.lines[{i}]", "必须是 land 或 sea")
    _image(obj["icon"], f"{where}.icon")
    _image(obj["back"], f"{where}.back")


# ---------------------------------------------------------------------------
# Public entry points
# ---------------------------------------------------------------------------

def validate_pack(pack: Dict[str, Any]) -> None:
    """Validate a complete rule pack; raise ``ValueError`` (Chinese) on error."""
    _exact_keys(pack, _PACK_KEYS, "规则包")
    _require(_is_int(pack["version"]) and pack["version"] == 1, "规则包.version",
             "版本号必须为 1")
    _string(pack["name"], "规则包.name", allow_empty=True, max_len=_MAX_NAME)
    _string(pack["description"], "规则包.description", allow_empty=True, max_len=_MAX_DESC)
    _string(pack["author"], "规则包.author", allow_empty=True, max_len=_MAX_AUTHOR)
    for key in ("units", "cards", "countries"):
        _require(isinstance(pack[key], list), f"规则包.{key}", "必须是数组")
    _require(len(pack["units"]) <= _MAX_UNITS, "规则包.units", f"单位数量不能超过 {_MAX_UNITS}")
    _require(len(pack["cards"]) <= _MAX_CARDS, "规则包.cards", f"战术牌数量不能超过 {_MAX_CARDS}")
    _require(len(pack["countries"]) <= _MAX_COUNTRIES, "规则包.countries",
             f"国家数量不能超过 {_MAX_COUNTRIES}")

    try:
        raw = json.dumps(pack, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    except (TypeError, ValueError) as exc:
        raise _fail("规则包", f"无法序列化为 JSON：{exc}")
    _require(len(raw.encode("utf-8")) <= MAX_PACK_BYTES, "规则包",
             f"序列化后超过 {MAX_PACK_BYTES // (1024 * 1024)} MiB 上限")

    # Countries.
    cids: set = set()
    for i, country in enumerate(pack["countries"]):
        where = f"规则包.countries[{i}]"
        _country(country, where)
        _require(country["cid"] not in cids, f"{where}.cid", f"国家 ID {country['cid']} 重复")
        cids.add(country["cid"])

    # Units (+ derived matrices for the global invariant below).
    units: Dict[int, Dict[str, Any]] = {}
    capturers = set()
    for i, unit in enumerate(pack["units"]):
        where = f"规则包.units[{i}]"
        movement, _attack = _unit(unit, where)
        _require(unit["uid"] not in units, f"{where}.uid", f"单位 ID {unit['uid']} 重复")
        units[unit["uid"]] = unit
        owner = unit.get('country')
        _require(owner is None or owner in cids, f'{where}.country', f'引用了不存在的国家 ID {owner}')
        if unit["mode"] == "normal" and unit["capture"] and movement and unit['moves']:
            capturers.add(owner)

    # Cards.
    zids: Dict[int, Dict[str, Any]] = {}
    deck_total = 0
    for i, card in enumerate(pack["cards"]):
        where = f"规则包.cards[{i}]"
        _card(card, where)
        _require(card["zid"] not in zids, f"{where}.zid", f"战术牌 ID {card['zid']} 重复")
        zids[card["zid"]] = card
        deck_total += card["copies"]
    _require(deck_total <= _MAX_DECK_TOTAL, "规则包.cards",
             f"牌堆总数（所有战术牌数量之和）不能超过 {_MAX_DECK_TOTAL}")

    # Cross references.
    for kind in ('units', 'cards', 'countries'):
        for item in pack[kind]:
            for i, hook in enumerate(item['hooks']):
                _references(hook['blocks'], f"{item['name']}.hooks[{i}].blocks", units, zids)
    for i, unit in enumerate(pack["units"]):
        where = f"规则包.units[{i}]"
        for j, target in enumerate(unit["targets"]):
            _require(target in units, f"{where}.targets[{j}]",
                     f"引用了不存在的单位 ID {target}")
        for j, cargo_uid in enumerate(unit["cargo"]):
            _require(cargo_uid in units, f"{where}.cargo[{j}]",
                     f"引用了不存在的单位 ID {cargo_uid}")
            carried = units[cargo_uid]
            _require(carried["branch"] == "land" and carried["mode"] == "normal",
                     f"{where}.cargo[{j}]", f"单位 {cargo_uid} 不是普通陆军，不能被运输")

    for i, card in enumerate(pack["cards"]):
        if card["country"] is not None:
            _require(card["country"] in cids, f"规则包.cards[{i}].country",
                     f"引用了不存在的国家 ID {card['country']}")

    for i, country in enumerate(pack["countries"]):
        for j, zid in enumerate(country["cards"]):
            _require(zid in zids, f"规则包.countries[{i}].cards[{j}]",
                     f"引用了不存在的战术牌 ID {zid}")
            owner = zids[zid]["country"]
            _require(owner is None or owner == country["cid"],
                     f"规则包.countries[{i}].cards[{j}]",
                     f"战术牌 {zid} 是其他国家 {owner} 的专属牌，不能作为起始牌")

    # Global invariants.
    _require(bool(pack["countries"]), "规则包.countries", "至少需要一个国家")
    for cid in cids:
        _require(None in capturers or cid in capturers, '规则包.units',
                 f'国家 {cid} 至少需要一个可移动且可攻陷的通用或本国单位')


def validate_entity_file(obj: Dict[str, Any]) -> None:
    """Validate a standalone editor file ``{version, kind, data}``.

    Cross-entity references cannot be checked without the surrounding pack, so
    ID arrays are validated for shape/range only.
    """
    _exact_keys(obj, _ENTITY_FILE_KEYS, "实体文件")
    _require(_is_int(obj["version"]) and obj["version"] == 1, "实体文件.version",
             "版本号必须为 1")
    kind = obj["kind"]
    _require(kind in ("unit", "country", "card", "hooks"), "实体文件.kind",
             "必须是 unit / country / card / hooks")
    data = obj["data"]
    if kind == "hooks":
        try:
            validate_hooks(data)
        except ValueError as exc:
            raise _fail("实体文件.data", str(exc))
    elif kind == "unit":
        _unit(data, "实体文件.data")
    elif kind == "card":
        _card(data, "实体文件.data")
    else:
        _country(data, "实体文件.data")


def demo_pack() -> Dict[str, Any]:
    """Return a fresh copy of the bundled demo pack (``warflag/demo.json``)."""
    path = Path(__file__).with_name("demo.json")
    if not path.is_file():
        raise ValueError(f"内置演示包缺失：{path}")
    with path.open("r", encoding="utf-8") as handle:
        data = json.load(handle)
    if not isinstance(data, dict):
        raise ValueError("内置演示包格式错误：顶层必须是 JSON 对象")
    return data
