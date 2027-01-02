"""Authoritative WarFlag game engine.

Public entry points (see ``docs/CONTRACT.md``)::

    new_game(pack, players, opener=None) -> dict
    apply_action(game, pack, side, action) -> None   # raises ValueError(zh)
    view_game(game, pack, side) -> dict

The engine owns all legality, payment, intermediate terrain, automatic fire,
ram / movement attack, active attack, towers, bombers, transport cargo, capture
/ defeat, turn flow, the deck and the reaction (counter) window.  Death removal
and drawing are exposed to ``warflag.effects.emit`` as closures so effect blocks
can trigger the nested event hooks.

All mutation stays JSON serialisable: no integer dict keys, no tuples stored in
``game`` and no ephemeral recursion stacks in the save format.
"""
from __future__ import annotations

import random
from functools import lru_cache

from . import board, powers
from .effects import action_scope, emit
from .report import WINDOW, begin_action, record
from .rules import parse_matrix

__all__ = ["new_game", "apply_action", "view_game"]

DEATHS = ("kill", "remove", "destroy")
_ACTION_TYPES = {"deploy", "move", "attack", "play", "counter", "pass", "end", "resign", "decide", "skill", "discard"}


# ---------------------------------------------------------------------------
# definition / board lookups
# ---------------------------------------------------------------------------
def _unit(pack, uid):
    for u in pack.get("units", []):
        if u.get("uid") == uid:
            return u
    return None


def _card(pack, zid):
    for c in pack.get("cards", []):
        if c.get("zid") == zid:
            return c
    return None


def _country(pack, cid):
    for c in pack.get("countries", []):
        if c.get("cid") == cid:
            return c
    return None


def _unit_name(pack, piece):
    u = _unit(pack, piece.get("uid"))
    return u.get("name") if u else f"单位#{piece.get('uid')}"


def _lines(pack, game, side):
    if powers.frozen(game, game['players'][side]):
        return ['land'] * board.W
    c = _country(pack, game["players"][side].get("cid"))
    return board.norm_lines(c.get("lines") if c else None)


def _byid(game, pid):
    for p in game.get("pieces", []):
        if p.get("id") == pid:
            return p
    return None


def _top(game, pos):
    """Top-level (non-cargo) piece occupying a grid cell, or None."""
    for p in game.get("pieces", []):
        if p.get("carrier") is None and p.get("pos") == pos:
            return p
    return None


def _occupied(game, pos):
    for p in game.get("pieces", []):
        if p.get("pos") == pos:
            return True
    return False


def _alive(game, piece):
    return any(p is piece for p in game.get("pieces", []))


# ---------------------------------------------------------------------------
# matrix parsing (single source of truth: warflag.rules.parse_matrix)
# ---------------------------------------------------------------------------
@lru_cache(maxsize=512)
def _parsed(text, attack):
    # These values are read-only; do not attach them to a saved game.
    return parse_matrix(text, attack=attack)


def _move_dict(unit):
    return _parsed(unit.get("movement", ""), False)


def _atk_set(unit):
    raw = _parsed(unit.get("attack", ""), True)
    return {k for k, v in raw.items() if isinstance(k, tuple) and v == 1}


def _rotate(offsets, side):
    """Rotate host-view offsets 180 degrees for side 1 (which faces down)."""
    if side == 0:
        return dict(offsets)
    return {k if k is None else (-k[0], -k[1]): v for k, v in offsets.items()}


def _rot_set(keys, side):
    if side == 0:
        return set(keys)
    return {(-k[0], -k[1]) for k in keys}


def _attackable(unit, piece):
    targets = unit.get("targets") or []
    return (not targets) or (piece.get("uid") in targets)


# ---------------------------------------------------------------------------
# terrain model
# ---------------------------------------------------------------------------
def _terrain_at(pack, game, pos):
    """Terrain of ``pos`` for every unit standing there (front -> free)."""
    if not board.on_grid(pos):
        return None
    if board.is_front(pos):
        return None
    return board.cell_terrain(_lines(pack, game, board.zone_side(pos)), pos)


def _allowed_terrain(unit, terrain):
    if terrain is None:  # the front is free terrain
        return True
    if unit.get("branch") == "air" or unit.get("cross"):
        return True
    return unit.get("branch") == terrain


def _passable(pack, game, unit, pos):
    """Can ``unit`` occupy/pass through ``pos`` (terrain + non-air occupancy)?"""
    if not board.on_grid(pos):
        return False
    if not _allowed_terrain(unit, _terrain_at(pack, game, pos)):
        return False
    if unit.get("branch") != "air" and _top(game, pos) is not None:
        return False
    return True


def _can_load(game, pack, carrier_piece, unit):
    cu = _unit(pack, carrier_piece.get("uid"))
    if not cu or cu.get("mode") != "transport":
        return False
    if unit.get("mode") in ("transport", "tower"):
        return False
    cap = int(cu.get("capacity", 0) or 0)
    if cap <= 0:
        return False
    cargo = [c for c in game["pieces"] if c.get("carrier") == carrier_piece["id"]]
    if len(cargo) >= cap:
        return False
    allowed = cu.get("cargo") or []
    if allowed:
        return unit.get("uid") in allowed
    return unit.get("branch") == "land" and unit.get("mode") == "normal"


def _path_cells(ox, oy, dx, dy):
    steps = max(abs(dx), abs(dy))
    if steps == 0:
        return []
    if dx != 0 and dy != 0 and abs(dx) != abs(dy):
        return None  # non-collinear jump: no intermediate cells
    sx = 0 if dx == 0 else (1 if dx > 0 else -1)
    sy = 0 if dy == 0 else (1 if dy > 0 else -1)
    return [(ox + sx * i, oy + sy * i) for i in range(1, steps + 1)]


# ---------------------------------------------------------------------------
# effects bridge
# ---------------------------------------------------------------------------
class _Ctx:
    def __init__(self, game, pack):
        self.game = game
        self.pack = pack

    def log(self, msg, kind='effect', side=None, *objects, route=None, cost=None):
        record(self.game, msg, kind, side, *objects, route=route, cost=cost)

    def play(self, side, card, target=None, cost=None):
        # A discard can be recycled in this very action. Broadcast only confirmed
        # plays (never draws), with a cursor so polling won't replay animations.
        plays = self.game.setdefault('plays', [])
        seq = plays[-1]['seq'] + 1 if plays else 1
        plays.append(dict(seq=seq, turn=self.game['turn'], side=side, zid=card['zid']))
        del plays[:-16]
        player = self.game['players'][side]
        kind = '反制牌' if card['counter'] else '战术牌'
        chosen = _byid(self.game, target) if target is not None else None
        aim = f" → {_unit_name(self.pack, chosen)} {_position_name(chosen['pos'])}" if chosen else ''
        price = card['cost'] if cost is None else cost
        self.log(f"{player['name']} 打出{kind} {card['name']}{aim}（{price} 费，余 {player['fee']}）",
                 'counter' if card['counter'] else 'play', side, card, chosen,
                 route=['手牌', _position_name(chosen['pos']) if chosen else '发动'], cost=price)

    def draw(self, side):
        if side not in (0, 1):
            return None
        if _emit(self, "draw", "before", side=side):
            return None
        zid = _draw_one(self.game, self.pack, side)
        player = self.game['players'][side]
        result = '抽牌 1 张' if zid is not None else '无可抽取的牌'
        self.log(f"{player['name']} {result} · 手牌 {len(player['hand'])} 张", 'draw', side,
                 route=['牌堆', '手牌'] if zid is not None else ['无可抽取的牌'])
        _emit(self, "draw", "after", side=side)
        return zid

    def remove(self, piece, death, source=None):
        return _remove_piece(self, piece, death, source)

    def extend(self, ctx, block):
        return powers.execute(self, ctx, block)


def _emit(cb, event, when, **kw):
    return bool(emit(cb.game, cb.pack, event, when, remove=cb.remove, draw=cb.draw, extend=cb.extend, **kw))


def _remove_piece(cb, piece, death, source=None):
    game = cb.game
    d = death if death in DEATHS else "kill"
    if not _alive(game, piece):
        return False
    if _emit(cb, d, "before", side=piece["side"], unit=piece, source=source):
        # A replacement can cancel a kill but remove the subject anyway.
        return not _alive(game, piece)
    if _emit(cb, 'loss', 'before', side=piece['side'], unit=piece, source=source):
        return not _alive(game, piece)
    # a removed carrier takes its cargo with it (cargo is never orphaned)
    for cargo in [c for c in list(game["pieces"]) if c.get("carrier") == piece.get("id")]:
        _remove_piece(cb, cargo, d, source)
        if _alive(game, cargo):
            # A protected passenger cannot be attached to a missing ship.
            return False
    if not _alive(game, piece):
        return False
    game["pieces"].remove(piece)
    word = {"kill": "被击杀", "remove": "被消灭", "destroy": "被毁灭"}[d]
    cb.log(f"{game['players'][piece['side']]['name']} 的{_unit_name(cb.pack, piece)} {_position_name(piece['pos'])} {word}",
           d, piece['side'], piece, source)
    if 'choices' in game:
        game['players'][piece['side']]['dead'] += 1
        if d == 'kill' and source and source['side'] != piece['side']:
            game['players'][source['side']]['kills'] += 1
    _emit(cb, d, "after", side=piece["side"], unit=piece, source=source)
    _emit(cb, 'loss', 'after', side=piece['side'], unit=piece, source=source)
    return True


# ---------------------------------------------------------------------------
# deck / turn flow
# ---------------------------------------------------------------------------
def _eligible(pack, game, zid, side=None):
    """A card is usable by ``side`` when general or owned by that side's country.

    ``side=None`` means "belongs to any seated country" (used for deck build).
    """
    card = _card(pack, zid)
    if not card:
        return False
    owner = card.get("country")
    if owner is None:
        return True
    if side in (0, 1):
        return owner == game["players"][side]["cid"]
    return owner in {p["cid"] for p in game["players"]}


def _reserved_for_other(pack, game, zid, side):
    """True if the card is exclusive to the other seat (keep it in the deck)."""
    card = _card(pack, zid)
    if not card or card.get("country") is None:
        return False
    return card["country"] == game["players"][1 - side]["cid"]


def _build_deck(game, pack):
    deck = []
    for card in pack.get("cards", []):
        if not _eligible(pack, game, card.get("zid")):
            continue
        if card.get("copies", 0):
            for _ in range(int(card.get("copies", 0) or 0)):
                deck.append(card["zid"])
    random.shuffle(deck)
    game["deck"] = deck
    game["discard"] = []


def _draw_one(game, pack, side):
    # Other countries' cards must not prevent recycling an eligible discard.
    held = []
    try:
        for attempt in range(2):
            if attempt:
                if not game['discard']:
                    break
                game['deck'] = [z for z in game['discard'] if _card(pack, z)['copies']]
                game['discard'] = []
                random.shuffle(game['deck'])
            while game['deck']:
                zid = game['deck'].pop()
                if _eligible(pack, game, zid, side):
                    game['players'][side]['hand'].append(zid)
                    return zid
                if _reserved_for_other(pack, game, zid, side):
                    held.append(zid)
                else:
                    game['discard'].append(zid)
        return None
    finally:
        game['deck'].extend(reversed(held))


def _begin_turn(game, pack, cb, side):
    begin_action(game)
    game["active"] = side
    game["phase"] = "command"
    game["pending"] = None
    game["pendingPlay"] = None
    for pc in game["pieces"]:
        if pc["side"] == side:
            pc["moved"] = 0
            pc["attacked"] = False
            pc.pop('strikes', None)
    player = game['players'][side]
    powers.begin(cb, side)
    cb.log(f"第 {game['turn']} 回合开始 · {player['name']} 指挥", 'turnStart', side)
    _emit(cb, "turnStart", "before", side=side)
    previous = player['fee']
    if not _emit(cb, "income", "before", side=side):
        income = max(0, 8 + player.get('income', 0))
        player['fee'] += income
        cb.log(f"{player['name']} 获得 {income} 费用 · 现有 {player['fee']}", 'income', side,
               route=[f"费用 +{income}"])
    _emit(cb, "income", "after", side=side)
    if 'choices' in game:
        player['lastIncome'] = player['fee'] - previous
    cb.draw(side)
    _emit(cb, "turnStart", "after", side=side)
    if not game.get('choices'):
        _check_win(game, pack, cb)


def _check_win(game, pack, cb):
    if game.get("winner") is not None:
        return
    for s in (0, 1):
        if len(set(game["players"][s]["lost"])) >= 4:
            if _emit(cb, "defeat", "before", side=s, unit=None):
                continue
            game["winner"] = 1 - s
            game["phase"] = "finished"
            game["pending"] = None
            game["pendingPlay"] = None
            cb.log(f"{game['players'][s]['name']} 战败，{game['players'][1 - s]['name']} 获胜", 'win', 1-s, 1-s, s)
            _emit(cb, "defeat", "after", side=s, unit=None)
            return


# ---------------------------------------------------------------------------
# new game / views
# ---------------------------------------------------------------------------
def _req_int(value, label):
    if not isinstance(value, int) or isinstance(value, bool):
        raise ValueError(f"{label}不合法")
    if value < 0:
        raise ValueError(f"{label}不合法")
    return value


def new_game(pack, players, opener=None):
    if not isinstance(players, list) or len(players) != 2:
        raise ValueError("需要两名玩家")
    ps = []
    for p in players:
        if not isinstance(p, dict):
            raise ValueError("玩家信息不合法")
        cid = _req_int(p.get("cid"), "国家编号")
        country = _country(pack, cid)
        if country is None:
            raise ValueError("选择的国家不存在")
        ps.append(
            {
                "name": str(p.get("name", "") or ""),
                "cid": cid,
                "fee": int(country.get("fee", 0) or 0),
                "free": 0,
                "lost": [],
                "hand": [],
            }
        )
    random_opener = opener is None
    if random_opener:
        opener = random.randrange(2)
    elif type(opener) is not int or opener not in (0, 1):
        raise ValueError("先手座位无效")
    game = {
        "players": ps,
        "pieces": [],
        "turn": 1,
        "active": opener,
        "phase": "lobby",
        "winner": None,
        "deck": [],
        "discard": [],
        "logs": [],
        "pending": None,
        "pendingPlay": None,
        "nextId": 1,
        "opener": opener,
    }
    powers.init(game, pack)
    _build_deck(game, pack)
    for p in ps:
        country = _country(pack, p["cid"])
        for zid in country.get("cards", []) or []:
            if _card(pack, zid) is not None:
                p["hand"].append(zid)
    record(game, f"{ps[0]['name']} 对 {ps[1]['name']}", 'start', None, 0, 1, opening=True)
    initiative = "随机先手" if random_opener else "房主指定先手"
    record(game, f"{initiative}：{ps[opener]['name']}", 'opener', opener, opening=True)
    with action_scope(game):
        _begin_turn(game, pack, _Ctx(game, pack), opener)
    return game


def view_game(game, pack, side):
    """None is a spectator: never project a player's private orders or hand."""
    if side not in (0, 1, None):
        raise ValueError("无效座位")
    players = [
        {
            "name": p["name"],
            "cid": p.get("cid"),
            "fee": p["fee"],
            "lost": list(p["lost"]),
            "free": p["free"],
            "handCount": len(p["hand"]),
        }
        for p in game["players"]
    ]
    pending = None
    if game.get("pending"):
        pending = {"side": game["pending"]["side"], "zid": game["pending"]["zid"]}
        if game["pending"].get("target") is not None:
            pending["target"] = game["pending"]["target"]
        play = game.get('pendingPlay')
        if play and play.get('counters'):
            pending.update(original=play['zid'], depth=len(play['counters']))
    result = {
        "players": players,
        "pieces": [dict(pc) for pc in game["pieces"]],
        "turn": game["turn"],
        "active": game["active"],
        "winner": game["winner"],
        "phase": game["phase"],
        "hand": list(game["players"][side]["hand"]) if side is not None else [],
        "deckCount": len(game["deck"]),
        "discard": list(game["discard"]),
        "logs": game["logs"][-WINDOW:],
        "logMeta": game.get('logMeta', [])[-WINDOW:],
        "opener": game.get('opener', (game['active'] + game['turn'] - 1) % 2),
        "plays": [dict(play) for play in game.get('plays', [])],
        "lastMove": dict(game['lastMove']) if 'lastMove' in game else None,
        "legal": _legal_actions(game, pack, side) if side is not None else [],
        "pending": pending,
    }
    if 'choices' in game:
        for s, player in enumerate(players):
            player.update(lines=list(_lines(pack, game, s)), status=powers.status(pack, game['players'][s]))
        for piece in result['pieces']:
            piece.update(moveLimit=powers.move_limit(game, piece, _unit(pack, piece['uid'])),
                         resting=piece.get('restTurn') == game['turn'])
        if side is not None:
            p = game['players'][side]
            result['prices'] = {str(z): powers.card_cost(game, p, _card(pack, z)) for z in set(p['hand'])}
        if game['choices'] and game['phase'] == 'command':
            q = game['choices'][0]
            result['decision'] = dict(side=q['side'], title=q['title'] if side is not None else '等待选择',
                                      options=list(q['labels']) if q['side'] == side else [])
            if q['kind'] == 'drop' and q['side'] == side:
                result['decision']['dropCells'] = list(q['values'])
    return result


# ---------------------------------------------------------------------------
# legality
# ---------------------------------------------------------------------------
def _push_plan(game, pack, side, x):
    """Plan the forward push when a new piece deploys onto an occupied back cell."""
    fy = board.forward(side)
    cy = board.back_y(side)
    chain = []
    while True:
        p = _top(game, board.pos_of(x, cy))
        if p is None:
            break
        if p["side"] != side:
            return None
        chain.append(p)
        cy += fy
        # A deployment may fill our half, never push across the dashed midline.
        if abs(cy - board.back_y(side)) >= board.H // 2:
            return None
    plan = {}
    for p in chain:
        newpos = board.pos_of(x, board.y_of(p["pos"]) + fy)
        if not board.on_grid(newpos):
            return None
        u = _unit(pack, p["uid"])
        if powers.protected(game, side, newpos) or (u and not _allowed_terrain(u, _terrain_at(pack, game, newpos))):
            return None
        plan[p["id"]] = newpos
    return plan


def _deploy_options(game, pack, side, uid, special=False):
    unit = _unit(pack, uid)
    if not unit:
        return []
    p = game["players"][side]
    if unit.get('country') not in (None, p['cid']) or (not special and not powers.eligible(p, unit)):
        return []
    base_cost = 0 if special else powers.deploy_price(p, unit)[0]
    if p['fee'] < base_cost:
        return []
    opts = []
    lines = _lines(pack, game, side)
    for pc in game["pieces"]:
        if pc["side"] == side and pc.get("carrier") is None and _can_load(game, pack, pc, unit):
            opts.append({"pos": pc["pos"], "carrier": pc["id"], "cost": base_cost})
    mode = unit.get("mode")
    branch = unit.get("branch")
    if mode == "tower":
        for x in range(board.W):
            if lines[x] != "land" or x in p["lost"]:
                continue
            tpos = board.tower_pos(side, x)
            if not _occupied(game, tpos):
                opts.append({"pos": tpos, "carrier": None, "cost": base_cost})
    elif branch == "air":
        for apos in board.airfield_positions(side):
            if not _occupied(game, apos):
                opts.append({"pos": apos, "carrier": None, "cost": base_cost})
    else:
        for x in range(board.W):
            if not (unit.get("cross") or branch == lines[x]) or x in p["lost"]:
                continue
            if _push_plan(game, pack, side, x) is None:
                continue
            opts.append({"pos": board.pos_of(x, board.back_y(side)), "carrier": None, "cost": base_cost})
    return opts


def _enemy_entry(game, pack, unit, victim, cost):
    if unit.get('mode') == 'transport':
        return None
    can_ram = unit.get("mode") == "bomber" or bool(unit.get("machine")) or ((0, 0) in _atk_set(unit))
    if not can_ram or not _attackable(unit, victim):
        return None
    if unit.get("mode") != "bomber":
        vu = _unit(pack, victim["uid"])
        if not vu or (vu.get('branch') != 'land' and not (vu['branch'] == 'sea' and powers.rule(unit, 'ramSea'))):
            return None  # a ground unit can only ram land units
    return {"cost": cost, "kind": "ram", "victim": victim}


def _bomber_plan(game, pack, side, pc, unit, target):
    if not board.on_grid(target):
        return None
    t = _top(game, target)
    if not powers.rule(unit, 'blast') and (t is None or t['side'] == side or not _attackable(unit, t)
                                          or t.get('hiddenUntil', 0) >= game['turn']):
        return None
    cost = int(_rotate(_move_dict(unit), side).get(None, unit.get("cost", 0) or 0))
    return {"cost": cost, "kind": "bomber", "victim": t, "return": pc["pos"], "landing": target}


def _dest_plan(game, pack, side, pc, unit, target):
    if not isinstance(target, int) or isinstance(target, bool):
        return None
    if unit.get("mode") == "bomber":
        return _bomber_plan(game, pack, side, pc, unit, target)
    if powers.protected(game, side, target):
        return None
    origin = pc["pos"]
    is_cargo = pc.get("carrier") is not None
    at_air = board.is_airfield(origin)
    if at_air:
        if unit.get("branch") != "air":
            return None
        if board.is_airfield(target):
            if board.airfield_owner(target) == side and not _occupied(game, target):
                return {"cost": 0, "kind": "move"}
            return None
        if not board.on_grid(target):
            return None
        # airfield launch lands in own territory / front only ("起飞降落", not free teleport)
        if board.zone_side(target) not in (None, side):
            return None
        if _top(game, target) is not None:
            return None
        return {"cost": 0, "kind": "move"}
    if board.is_airfield(target):
        if (unit.get("branch") == "air" and None in _move_dict(unit)
                and board.airfield_owner(target) == side and not _occupied(game, target)):
            return {"cost": _move_dict(unit)[None], "kind": "move"}
        return None
    if not board.on_grid(target) or target == origin:
        return None
    ox, oy = board.xy_of(origin)
    tx, ty = board.xy_of(target)
    dx, dy = tx - ox, ty - oy
    md = _rotate(_move_dict(unit), side)
    if None in md:  # global move: a jump, no intermediate cells
        if not _allowed_terrain(unit, _terrain_at(pack, game, target)):
            return None
        t = _top(game, target)
        if t is None:
            return {"cost": int(md[None]), "kind": "disembark" if is_cargo else "move"}
        if t["side"] == side:
            if not is_cargo and _can_load(game, pack, t, unit):
                return {"cost": int(md[None]), "kind": "load", "carrier": t}
            return None
        if is_cargo:
            return None
        return _enemy_entry(game, pack, unit, t, int(md[None]))
    if (dx, dy) not in md:
        return None
    cost = int(md[(dx, dy)])
    for cx, cy in (_path_cells(ox, oy, dx, dy) or [])[:-1]:
        if powers.protected(game, side, board.pos_of(cx, cy)) or not _passable(pack, game, unit, board.pos_of(cx, cy)):
            return None
    if not _allowed_terrain(unit, _terrain_at(pack, game, target)):
        return None
    t = _top(game, target)
    if t is None:
        return {"cost": cost, "kind": "disembark" if is_cargo else "move"}
    if t["side"] == side:
        if not is_cargo and _can_load(game, pack, t, unit):
            return {"cost": cost, "kind": "load", "carrier": t}
        return None
    if is_cargo:
        return None
    return _enemy_entry(game, pack, unit, t, cost)


def _move_options(game, pack, side, pc, unit):
    opts = []
    if unit.get('mode') == 'tower' or pc['moved'] >= powers.move_limit(game, pc, unit):
        return opts
    md = _rotate(_move_dict(unit), side)
    cands = []
    if unit.get("mode") == "bomber" or board.is_airfield(pc["pos"]):
        cands.extend(range(board.CELLS))
        cands.extend(board.airfield_positions(side))
    elif None in md:
        cands.extend(range(board.CELLS))
        cands.extend(board.airfield_positions(side))
    else:
        ox, oy = board.xy_of(pc["pos"])
        for dx, dy in md.keys():
            tx, ty = ox + dx, oy + dy
            if 0 <= tx < board.W and 0 <= ty < board.H:
                cands.append(board.pos_of(tx, ty))
    fee = game["players"][side]["fee"]
    seen = set()
    for t in cands:
        if t in seen:
            continue
        seen.add(t)
        plan = _dest_plan(game, pack, side, pc, unit, t)
        if plan:
            cost = powers.move_cost(game['players'][side], pc, plan['cost'])
            if fee >= cost:
                opts.append({'pos': t, 'cost': cost})
    return opts


def _terrain_align_ok(game, pack, unit, pcpos, tpos):
    if not _allowed_terrain(unit, _terrain_at(pack, game, pcpos)):
        return False
    if not _allowed_terrain(unit, _terrain_at(pack, game, tpos)):
        return False
    ox, oy = board.xy_of(pcpos)
    ex, _ = board.xy_of(tpos)
    if ox == ex:
        return True
    for c in range(min(ox, ex), max(ox, ex) + 1):
        if not _allowed_terrain(unit, _terrain_at(pack, game, board.pos_of(c, oy))):
            return False
    return True


def _attack_relation(game, pack, unit, pc, target):
    if board.is_tower(target['pos']) and powers.rule(unit, 'attackTower'):
        return (_attackable(unit, target) and board.zone_side(pc['pos']) == target['side']
                and board.x_of(pc['pos']) == board.tower_column(target['pos'])
                and board.y_of(pc['pos']) != board.back_y(target['side']))
    if not board.on_grid(pc["pos"]) or not board.on_grid(target["pos"]):
        return False
    if target.get("carrier") is not None or not _attackable(unit, target):
        return False
    aset = _rot_set(_atk_set(unit), pc["side"])
    ox, oy = board.xy_of(pc["pos"])
    ex, ey = board.xy_of(target["pos"])
    if (ex - ox, ey - oy) not in aset:
        return False
    # a line piece cannot attack a front piece
    if board.zone_side(pc["pos"]) is not None and board.is_front(target["pos"]):
        return False
    # Adjacent lines of the same terrain are connected, unlike separated ones.
    if unit.get("branch") != "air" and not unit.get("cross"):
        if not _terrain_align_ok(game, pack, unit, pc["pos"], target["pos"]):
            return False
    return True


def _attack_options(game, pack, side, pc, unit):
    opts = []
    if not powers.may_attack(game, pc, unit) or pc.get('carrier') is not None:
        return opts
    for e in game["pieces"]:
        if e["side"] != side and _attack_relation(game, pack, unit, pc, e):
            opts.append({"id": e["id"], "pos": e["pos"]})
    return opts


def _valid_card_target(card, chosen, side):
    if chosen is None or chosen.get("carrier") is not None:
        return False
    tgt = card.get("target", "none")
    return {
        "friend": chosen["side"] == side,
        "enemy": chosen["side"] != side,
        "any": True,
    }.get(tgt, False)


def _card_targets(game, side, card):
    return [pc for pc in game["pieces"] if pc.get("carrier") is None and _valid_card_target(card, pc, side)]


def _legal_actions(game, pack, side):
    acts = []
    phase = game.get("phase")
    if phase in (None, "lobby", "finished"):
        return acts
    acts.append({"type": "resign", "cost": 0})
    if game.get('choices') and phase == 'command':
        choice = game['choices'][0]
        if choice['side'] == side:
            acts.extend(dict(type='decide', index=i, cost=0) for i in range(len(choice['values'])))
        return acts
    if phase == "reaction":
        pend = game.get("pending")
        if pend and pend.get("side") == side:
            p = game["players"][side]
            for zid in sorted(set(p["hand"])):
                card = _card(pack, zid)
                if card and card.get('counter') and powers.ceiling(game, pack, p) >= card['cost']:
                    acts.append({"type": "counter", "zid": zid, "cost": int(card.get("cost", 0) or 0)})
            acts.append({"type": "pass", "cost": 0})
        return acts
    if game.get("active") != side:
        return acts
    p = game["players"][side]
    for u in pack.get("units", []):
        for o in _deploy_options(game, pack, side, u["uid"]):
            entry = {"type": "deploy", "uid": u["uid"], "pos": o["pos"], "cost": o["cost"]}
            if o.get("carrier") is not None:
                entry["carrier"] = o["carrier"]
            acts.append(entry)
    for pc in game["pieces"]:
        if pc["side"] != side:
            continue
        u = _unit(pack, pc["uid"])
        if not u:
            continue
        for m in _move_options(game, pack, side, pc, u):
            acts.append({"type": "move", "id": pc["id"], "pos": m["pos"], "cost": m["cost"]})
        for a in _attack_options(game, pack, side, pc, u):
            acts.append({"type": "attack", "id": pc["id"], "target": a["id"], "cost": 0})
        if powers.can_step(game, pack, p, pc):
            acts.append(dict(type='skill', id=pc['id'], cost=0))
    cap = powers.ceiling(game, pack, p)
    for zid in set(p["hand"]):
        card = _card(pack, zid)
        if not card or card.get("counter"):
            continue
        if powers.rule(card, 'discard'):
            acts.append(dict(type='discard', zid=zid, cost=0))
        c = powers.card_cost(game, p, card)
        if cap < c:
            continue
        if card.get("target", "none") == "none":
            if powers.playable(game, pack, side, card):
                acts.append({"type": "play", "zid": zid, "cost": c})
        else:
            for t in _card_targets(game, side, card):
                if powers.playable(game, pack, side, card, t):
                    acts.append({"type": "play", "zid": zid, "target": t["id"], "cost": c})
    acts.append({"type": "end", "cost": 0})
    return acts


# ---------------------------------------------------------------------------
# combat helpers used during mutation
# ---------------------------------------------------------------------------
def _tower_intercept(cb, pc, landing):
    """An enemy tower destroys air that enters its defended column's home cells."""
    game, pack = cb.game, cb.pack
    unit = _unit(pack, pc["uid"])
    if not unit or unit.get("branch") != "air" or not board.on_grid(landing):
        return False
    zone = board.zone_side(landing)
    if zone == pc['side']:
        return False
    x = board.x_of(landing)
    for t in list(game["pieces"]):
        tu = _unit(pack, t["uid"])
        depth = abs(board.y_of(landing) - board.back_y(t['side']))
        forward_flak = tu and board.is_front(landing) and depth <= 1 + powers.rule(tu, 'flak')
        if t['side'] != pc['side'] and (t['side'] == zone or forward_flak) and tu and tu.get('mode') == 'tower':
            if board.tower_column(t["pos"]) == x and _remove_piece(cb, pc, "destroy", source=t):
                cb.log(f"{_position_name(t['pos'])} 拦截 {_unit_name(pack, pc)} · {_position_name(landing)}",
                       'intercept', t['side'], t, pc)
                return True
    return False


def _auto_fire(cb, mover, landing):
    """Enemy units directly ahead covering ``landing`` destroy the mover."""
    game, pack = cb.game, cb.pack
    if not board.on_grid(landing):
        return False
    if mover.get("hiddenUntil", 0) >= game["turn"]:
        return False
    x, y = board.x_of(landing), board.y_of(landing)
    for e in list(game["pieces"]):
        if e["side"] == mover["side"] or e.get("carrier") is not None or not board.on_grid(e["pos"]):
            continue
        ex, ey = board.xy_of(e["pos"])
        owner = game['players'][mover['side']]
        if (owner.get('lastLine') == ex and ex not in owner['lost']
                and ey == board.back_y(mover['side']) + 2 * board.forward(mover['side'])):
            continue
        if ex != x:
            continue
        if mover["side"] == 0 and not ey < y:
            continue
        if mover["side"] == 1 and not ey > y:
            continue
        eu = _unit(pack, e["uid"])
        if not eu or not _attack_relation(game, pack, eu, e, {**mover, 'pos':landing}):
            continue
        if _emit(cb, "auto", "before", side=e["side"], unit=e, source=mover):
            continue
        removed = _remove_piece(cb, mover, eu.get("damage", "kill"), source=e)
        _emit(cb, "auto", "after", side=e["side"], unit=e, source=mover)
        if removed:
            cb.log(f"{_unit_name(pack, e)} {_position_name(e['pos'])} 自动攻击 → {_unit_name(pack, mover)} {_position_name(landing)}",
                   'auto', e['side'], e, mover)
            return True
    return False


def _try_capture(cb, pc):
    game, pack = cb.game, cb.pack
    unit = _unit(pack, pc["uid"])
    if not unit or not unit.get("capture") or not board.on_grid(pc["pos"]):
        return
    enemy = 1 - pc["side"]
    if board.y_of(pc["pos"]) != board.back_y(enemy):
        return
    x = board.x_of(pc["pos"])
    defender = game["players"][enemy]
    if x in defender["lost"]:
        return
    if _emit(cb, "capture", "before", side=enemy, unit=pc):
        return
    defender["lost"].append(x)
    cb.log(f"{game['players'][pc['side']]['name']} 攻陷 {chr(65+x)} 战线 · {defender['name']} 已失守 {len(defender['lost'])}/4",
           'capture', pc['side'], pc, pc['side'], enemy)
    if 'choices' in game:
        game['players'][pc['side']]['lastCapture'] = powers.turn_round(game)
    _emit(cb, "capture", "after", side=enemy, unit=pc)


# ---------------------------------------------------------------------------
# action handlers
# ---------------------------------------------------------------------------
def _apply_deploy(cb, side, action, special=False):
    game, pack = cb.game, cb.pack
    uid = _req_int(action.get("uid"), "单位编号")
    unit = _unit(pack, uid)
    if not unit:
        raise ValueError("单位不存在")
    pos = _req_int(action.get("pos"), "位置")
    carrier = action.get("carrier")
    if carrier is not None:
        carrier = _req_int(carrier, "载具编号")
    if special == 'front':
        opts = [dict(pos=pos, carrier=None, cost=0)] if not _occupied(game, pos) else []
    else:
        opts = _deploy_options(game, pack, side, uid, special)
    match = [o for o in opts if o["pos"] == pos and o.get("carrier") == carrier]
    if not match:
        raise ValueError("不合法的部署")
    opt = match[0]
    p = game["players"][side]
    if opt["cost"] > 0 and p["fee"] < opt["cost"]:
        raise ValueError("费用不足")
    plan = None
    if special != 'front' and carrier is None and unit.get("branch") != "air" and unit.get("mode") != "tower":
        plan = _push_plan(game, pack, side, board.x_of(pos))
        if plan is None:
            raise ValueError("不合法的部署")
    cand = {
        "id": game["nextId"],
        "uid": uid,
        "side": side,
        "pos": pos,
        "carrier": carrier,
        "moved": 0,
        "attacked": False,
        "hiddenUntil": 0,
    }
    if _emit(cb, "deploy", "before", side=side, unit=cand):
        return
    price, charge = (0, 'special') if special else powers.deploy_price(p, unit)
    if p['fee'] < price:
        cb.log('部署前效果改变了可用费用，部署取消', 'cancel', side, dict(side=side, uid=uid))
        return
    if carrier is not None and _byid(game, carrier) is None:
        return
    if plan:
        for pid, newpos in plan.items():
            mover = _byid(game, pid)
            if mover:
                cb.log(f"{_unit_name(pack, mover)} 前推 · {_position_name(mover['pos'])} → {_position_name(newpos)}",
                       'push', mover['side'], mover, route=[_position_name(mover['pos']), _position_name(newpos)])
                mover["pos"] = newpos
                for c in game["pieces"]:
                    if c.get("carrier") == mover["id"]:
                        c["pos"] = newpos
    powers.deployed(cb, p, unit, cand, charge, price)
    payment = f"{price} 费，余 {p['fee']}" if price else '免费'
    game["nextId"] = cand["id"] + 1
    game["pieces"].append(cand)
    where = "（运输舰内）" if carrier is not None else ""
    cb.log(f"{p['name']} 部署 {unit['name']}{where} · {_position_name(pos)}（{payment}）",
           'deploy', side, cand, _byid(game, carrier) if carrier is not None else None,
           route=['后备', _position_name(pos) + (' 舰内' if carrier is not None else '')], cost=price)
    _emit(cb, "deploy", "after", side=side, unit=cand)


def _apply_move(cb, side, action, special=None):
    game, pack = cb.game, cb.pack
    pc = _byid(game, _req_int(action.get("id"), '单位编号'))
    if not pc or pc["side"] != side:
        raise ValueError("单位不存在")
    unit = _unit(pack, pc["uid"])
    if not unit:
        raise ValueError("单位不存在")
    if unit.get("mode") == "tower":
        raise ValueError("防空塔不可移动")
    if not special and pc['moved'] >= powers.move_limit(game, pc, unit):
        raise ValueError("该单位本回合移动次数已用尽")
    target = _req_int(action.get("pos"), "位置")
    plan = {'kind': 'move'} if special == 'drop' else _dest_plan(game, pack, side, pc, unit, target)
    if not plan:
        raise ValueError("不合法的移动")
    p = game["players"][side]
    cost = 0 if special else powers.move_cost(p, pc, plan['cost'])
    if p["fee"] < cost:
        raise ValueError("费用不足")
    kind = plan["kind"]
    if _emit(cb, 'move', 'before', side=side, unit=pc, line=target % 5 if target < 40 else None):
        return
    if not _alive(game, pc) or p['fee'] < cost:
        return
    if kind == 'load' and not _alive(game, plan['carrier']):
        return
    origin = pc['pos']
    p['fee'] -= cost
    if not special:
        pc['moved'] += 1
    ship = _byid(game, pc['carrier']) if pc.get('carrier') is not None else plan.get('carrier')
    pc['carrier'] = plan['carrier']['id'] if kind == 'load' else None
    pc['pos'] = target
    powers.moved(cb, p, pc, cost, special)
    # The final position alone loses the destination of a sortie or intercepted move.
    game['lastMove'] = dict(seq=game.get('lastMove', {}).get('seq', 0) + 1,
                            id=pc['id'], pos=target)
    verb = {'load': '登舰', 'disembark': '离舰', 'ram': '突击', 'bomber': '轰炸'}.get(kind, '移动')
    cb.log(f"{p['name']} 的{unit['name']} {verb} · {_position_name(origin)} → {_position_name(target)}（{cost} 费，余 {p['fee']}）",
           kind, side, pc, ship, plan.get('victim'), route=[_position_name(origin), _position_name(target)], cost=cost)
    if kind != 'load':
        # Resolve interception at the landing cell before a movement attack.
        if not _tower_intercept(cb, pc, target) and _alive(game, pc):
            _auto_fire(cb, pc, target)
        victim = plan.get('victim')
        radius = min(7, powers.rule(unit, 'blast'))
        if kind == 'bomber' and radius and _alive(game, pc):
            if not _emit(cb, 'ram', 'before', side=side, unit=pc, source=victim) and _alive(game, pc):
                for other in list(game['pieces']):
                    if other is not pc and powers.distance(target, other['pos']) <= radius:
                        _remove_piece(cb, other, 'destroy', source=pc)
                _emit(cb, 'ram', 'after', side=side, unit=pc, source=victim)
        elif victim and _alive(game, pc) and _alive(game, victim):
            if not _emit(cb, 'ram', 'before', side=side, unit=pc, source=victim) and _alive(game, pc):
                _remove_piece(cb, victim, unit['damage'], source=pc)
                _emit(cb, 'ram', 'after', side=side, unit=pc, source=victim)
        if _alive(game, pc):
            if kind == 'bomber' or (victim and _alive(game, victim)):
                pc['pos'] = origin
                if kind == 'bomber':
                    cb.log(f"{unit['name']} 已返回{_position_name(origin)}", 'return', side, pc)
                else:
                    cb.log(f"{unit['name']} 突击受阻 · 退回 {_position_name(origin)}", 'retreat', side, pc)
            for cargo in game['pieces']:
                if cargo.get('carrier') == pc['id']:
                    cargo['pos'] = pc['pos']
            _try_capture(cb, pc)
    _emit(cb, 'move', 'after', side=side, unit=pc, line=target % 5 if target < 40 else None)


def _position_name(pos):
    if board.is_airfield(pos):
        return f'机场 {pos % 2 + 1}'
    if board.is_tower(pos):
        return f'防空塔 {chr(65 + board.tower_column(pos))}'
    x, y = board.xy_of(pos)
    return f'{chr(65+x)}{y+1}'


def _apply_attack(cb, side, action):
    game, pack = cb.game, cb.pack
    pc = _byid(game, _req_int(action.get("id"), '单位编号'))
    if not pc or pc["side"] != side:
        raise ValueError("单位不存在")
    if pc.get("carrier") is not None:
        raise ValueError("运输中的单位无法攻击")
    unit = _unit(pack, pc["uid"])
    if not unit:
        raise ValueError("单位不存在")
    if not powers.may_attack(game, pc, unit):
        raise ValueError("该单位本回合无法再次攻击")
    target = _byid(game, _req_int(action.get("target"), "目标"))
    if not target or target["side"] == side or target.get("carrier") is not None:
        raise ValueError("不合法的攻击目标")
    if not _attack_relation(game, pack, unit, pc, target):
        raise ValueError("目标不在攻击范围内")
    if _emit(cb, "attack", "before", side=side, unit=pc, source=target) or not _alive(game, pc):
        return
    cb.log(f"{game['players'][side]['name']} 的{unit['name']} {_position_name(pc['pos'])} 攻击 {_unit_name(pack, target)} {_position_name(target['pos'])}",
           'attack', side, pc, target, route=[_position_name(pc['pos']), _position_name(target['pos'])])
    _remove_piece(cb, target, unit.get("damage", "kill"), source=pc)
    if powers.blitz(game['players'][side], unit):
        pc['strikes'] = pc.get('strikes', 0) + 1
    pc["attacked"] = True
    _emit(cb, "attack", "after", side=side, unit=pc, source=target)


def _has_counter(game, pack, side):
    p = game["players"][side]
    for zid in set(p["hand"]):
        card = _card(pack, zid)
        if card and card.get('counter') and powers.ceiling(game, pack, p) >= card['cost']:
            return True
    return False


def _resolve_play(cb, side, zid, target):
    game, pack = cb.game, cb.pack
    card = _card(pack, zid)
    if not card:
        return
    chosen = _byid(game, target) if target is not None else None
    if _emit(cb, "play", "before", side=side, card=card, chosen=chosen):
        cb.log(f"战术牌 {card.get('name', zid)} 效果被阻止", 'cancel', side, card, chosen)
        return
    cb.log(f"结算战术牌 {card.get('name', zid)}", 'resolve', side, card, chosen)
    _emit(cb, "play", "after", side=side, card=card, chosen=chosen)


def _apply_play(cb, side, action, offered=False):
    game, pack = cb.game, cb.pack
    zid = _req_int(action.get("zid"), "战术牌编号")
    card = _card(pack, zid)
    if not card:
        raise ValueError("战术牌不存在")
    p = game["players"][side]
    if zid not in p["hand"]:
        raise ValueError("手中没有这张战术牌")
    if card.get("counter"):
        raise ValueError("反制牌只能在响应时打出")
    cost = powers.card_cost(game, p, card)
    if powers.ceiling(game, pack, p) < cost:
        raise ValueError("费用不足")
    target = action.get("target")
    tgt = card.get("target", "none")
    if tgt == "none":
        if target is not None:
            raise ValueError("该战术牌无需选择目标")
    else:
        if target is None:
            raise ValueError("该战术牌需要选择目标")
        if not _valid_card_target(card, _byid(game, _req_int(target, "目标")), side):
            raise ValueError("不合法的战术牌目标")
    if not powers.playable(game, pack, side, card, _byid(game, target), offered):
        raise ValueError('不符合战术牌发动条件')
    p["fee"] -= cost
    cb.paid = cost
    if 'choices' in game:
        p['uses'][str(zid)] = p['uses'].get(str(zid), 0) + 1
    p["hand"].remove(zid)
    if card['copies']:
        game["discard"].append(zid)
    cb.play(side, card, target, cost)
    if not offered and card.get("country") is None and not card.get("counter") and _has_counter(game, pack, 1 - side):
        game["pending"] = {"side": 1 - side, "zid": zid}
        if target is not None:
            game["pending"]["target"] = target
        game["pendingPlay"] = {"side": side, "zid": zid, "target": target, "cost": cost}
        game["phase"] = "reaction"
        return
    _resolve_play(cb, side, zid, target)


def _resolve_reaction(cb):
    """Resolve from the last counter back to the original paid play."""
    game, pack = cb.game, cb.pack
    play = game['pendingPlay']
    game.update(pending=None, pendingPlay=None, phase='command')
    counters = play.get('counters', [])
    while counters:
        side, zid = counters.pop()
        card = _card(pack, zid)
        cb.paid = card['cost']
        if _emit(cb, 'play', 'before', side=side, card=card, chosen=None):
            cb.log(f"反制牌 {card['name']} 效果被阻止", 'cancel', side, card)
            continue
        _emit(cb, 'play', 'after', side=side, card=card, chosen=None)
        # A successful counter consumes the preceding card without firing its hooks.
        if counters:
            victim = _card(pack, counters.pop()[1])
            cb.log(f"反制牌 {victim['name']} 的效果被反制", 'negate', side, card, victim)
        else:
            original = _card(pack, play['zid'])
            cb.log(f"战术牌 {original['name']} 的效果被反制", 'negate', side, card, original)
            return
    cb.paid = play.get('cost', _card(pack, play['zid'])['cost'])
    _resolve_play(cb, play['side'], play['zid'], play.get('target'))


def _apply_pass(cb, side):
    game = cb.game
    pend = game.get("pending")
    if game.get("phase") != "reaction" or not pend or pend.get("side") != side:
        raise ValueError("当前无法放弃响应")
    cb.log(f"{game['players'][side]['name']} 放弃反制", 'pass', side, side, _card(cb.pack, pend['zid']))
    _resolve_reaction(cb)


def _apply_counter(cb, side, action):
    game, pack = cb.game, cb.pack
    pend = game.get("pending")
    if game.get("phase") != "reaction" or not pend or pend.get("side") != side:
        raise ValueError("当前无法发动反制")
    zid = _req_int(action.get("zid"), "战术牌编号")
    card = _card(pack, zid)
    if not card or not card.get("counter"):
        raise ValueError("该牌不是反制牌")
    p = game["players"][side]
    if zid not in p["hand"]:
        raise ValueError("手中没有这张反制牌")
    cost = int(card.get("cost", 0) or 0)
    if powers.ceiling(game, pack, p) < cost:
        raise ValueError("费用不足")
    p["fee"] -= cost
    p["hand"].remove(zid)
    game["discard"].append(zid)
    cb.play(side, card)
    game['pendingPlay'].setdefault('counters', []).append((side, zid))
    if _has_counter(game, pack, 1 - side):
        pend.update(side=1 - side, zid=zid)
    else:
        _resolve_reaction(cb)


def _apply_end(cb, side):
    game = cb.game
    _emit(cb, "turnEnd", "before", side=side)
    _emit(cb, "turnEnd", "after", side=side)
    powers.end(cb, side)
    if game.get('choices'):
        game['ending'] = True
        return
    _finish_turn(cb, side)


def _finish_turn(cb, side):
    game = cb.game
    if 'choices' in game:
        _check_win(game, cb.pack, cb)
        if game['winner'] is not None:
            return
    cb.log(f"{game['players'][side]['name']} 结束回合 · 余 {game['players'][side]['fee']} 费", 'turnEnd', side)
    game["turn"] += 1
    _begin_turn(game, cb.pack, cb, 1 - side)


# ---------------------------------------------------------------------------
# public mutation entry point
# ---------------------------------------------------------------------------
def apply_action(game, pack, side, action):
    if side not in (0, 1):
        raise ValueError("无效座位")
    if not isinstance(action, dict):
        raise ValueError("行动格式错误")
    if game.get("phase") == "finished":
        raise ValueError("对局已结束")
    typ = action.get("type")
    if not isinstance(typ, str) or typ not in _ACTION_TYPES:
        raise ValueError("未知行动")
    cb = _Ctx(game, pack)
    with action_scope(game):
        # Responses and mandatory choices complete the existing command;
        # unrelated player actions must never merge merely because names match.
        if typ not in ('pass', 'counter', 'decide'):
            begin_action(game)
        if typ == "resign":
            if game.get("phase") == "lobby":
                raise ValueError("对局尚未开始")
            game["winner"] = 1 - side
            game["phase"] = "finished"
            game["pending"] = None
            game["pendingPlay"] = None
            cb.log(f"{game['players'][side]['name']} 认输", 'resign', side)
            return
        if typ == 'decide':
            powers.decide(cb, side, _req_int(action.get('index'), '选项'))
            if not game.get('choices') and game.pop('ending', False):
                _finish_turn(cb, game['active'])
                return
        elif game.get('choices') and game['phase'] == 'command':
            raise ValueError('请先完成战术选择')
        elif typ == "pass":
            _apply_pass(cb, side)
        elif typ == "counter":
            _apply_counter(cb, side, action)
        elif game.get("phase") == "reaction":
            raise ValueError("请先响应对方的战术牌")
        else:
            if game.get("active") != side:
                raise ValueError("还未轮到你行动")
            if typ == "deploy":
                _apply_deploy(cb, side, action)
            elif typ == "move":
                _apply_move(cb, side, action)
            elif typ == "attack":
                _apply_attack(cb, side, action)
            elif typ == "play":
                _apply_play(cb, side, action)
            elif typ == 'skill':
                powers.skill(cb, side, _req_int(action.get('id'), '单位'))
            elif typ == 'discard':
                powers.discard(cb, side, _req_int(action.get('zid'), '战术牌'))
            elif typ == "end":
                _apply_end(cb, side)
        if typ != 'end' and not game.get('choices'):
            _check_win(game, pack, cb)
    del game['logs'][:-1000]
