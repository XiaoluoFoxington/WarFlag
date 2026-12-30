"""Tests for warflag.effects: hook validation and bounded execution."""

from __future__ import annotations

import copy
import unittest

from warflag.effects import (
    MAX_DRAW,
    MAX_HOOK_FIRES,
    MAX_REPEAT,
    MAX_STEPS,
    action_scope,
    emit,
    validate_hooks,
)


# --------------------------------------------------------------------------- #
# Fixtures
# --------------------------------------------------------------------------- #


def unit(uid, hooks=None, cost=1, moves=1, branch="land"):
    return {
        "name": f"u{uid}", "description": "", "hooks": hooks or [],
        "uid": uid, "branch": branch, "cost": cost, "moves": moves,
        "movement": "x.", "attack": "f", "damage": "kill", "targets": [],
        "cross": False, "machine": False, "capture": False, "mode": "normal",
        "cargo": [], "capacity": 0, "icon": "",
    }


def card(zid, hooks=None, target="none", country=None):
    return {
        "name": f"c{zid}", "description": "", "hooks": hooks or [],
        "zid": zid, "cost": 1, "copies": 1, "country": country, "art": "",
        "target": target, "counter": False,
    }


def country(cid, hooks=None, lines=None):
    return {
        "name": f"k{cid}", "description": "", "hooks": hooks or [],
        "cid": cid, "fee": 0, "cards": [],
        "lines": lines or ["land", "sea", "land", "sea", "land"],
        "icon": "", "back": "",
    }


def pack(units=None, cards=None, countries=None):
    return {
        "version": 1, "name": "t", "description": "", "author": "",
        "units": units or [], "cards": cards or [],
        "countries": countries or [country(0), country(1)],
    }


def piece(pid, uid, side, pos, hidden=0):
    return {
        "id": pid, "uid": uid, "side": side, "pos": pos, "carrier": None,
        "moved": 0, "attacked": False, "hiddenUntil": hidden,
    }


def players(a_cid=0, b_cid=1):
    return [
        {"name": "A", "cid": a_cid, "fee": 5, "free": 0, "lost": [], "hand": [3]},
        {"name": "B", "cid": b_cid, "fee": 5, "free": 0, "lost": [0, 3], "hand": []},
    ]


def game(pieces=None, players=None, turn=3, logs=None):
    return {
        "players": players or [
            {"name": "A", "cid": 0, "fee": 5, "free": 0, "lost": [], "hand": [3]},
            {"name": "B", "cid": 1, "fee": 5, "free": 0, "lost": [0, 3], "hand": []},
        ],
        "pieces": pieces or [], "turn": turn, "active": 0, "phase": "command",
        "winner": None, "deck": [3], "discard": [], "logs": logs or [],
        "pending": None,
    }


class Engine:
    """Minimal engine stand-in providing remove/draw closures."""

    def __init__(self, g, p, echo_destroy=False):
        self.game = g
        self.pack = p
        self.removed = []
        self.drawn = []
        self.echo_destroy = echo_destroy

    def remove(self, target, death, source=None):
        self.removed.append((target["id"], death, source["id"] if source else None))
        if self.echo_destroy:
            emit(self.game, self.pack, "destroy", "after", side=target["side"],
                 unit=target, source=source, remove=self.remove, draw=self.draw)

    def draw(self, side):
        self.drawn.append(side)


def fire(engine, event, when, **kwargs):
    return emit(engine.game, engine.pack, event, when, remove=engine.remove,
                draw=engine.draw, **kwargs)


# --------------------------------------------------------------------------- #
# Validation
# --------------------------------------------------------------------------- #


class TestValidateHooks(unittest.TestCase):
    def test_accepts_empty_and_valid(self):
        self.assertIsNone(validate_hooks([]))
        hooks = [{
            "event": "kill", "when": "before", "scope": "unit",
            "blocks": [{"op": "cancel"}, {"op": "remove", "target": "unit"}],
        }]
        snapshot = copy.deepcopy(hooks)
        self.assertIsNone(validate_hooks(hooks))
        self.assertEqual(hooks, snapshot, "validate_hooks must not mutate input")

    def test_all_block_ops_accepted(self):
        blocks = [
            {"op": "cancel"},
            {"op": "fee", "target": "self", "value": 2},
            {"op": "free", "target": "self", "value": {"variable": "n"}},
            {"op": "hide", "target": "chosen", "value": {"target": "self", "field": "turn"}},
            {"op": "draw", "target": "self", "value": 1},
            {"op": "give", "target": "self", "value": 3},
            {"op": "kill", "target": "enemy"},
            {"op": "remove", "target": "unit"},
            {"op": "destroy", "target": "all"},
            {"op": "set", "name": "n", "value": 1},
            {"op": "if", "left": 1, "cmp": "==", "right": 1, "then": [], "else": []},
            {"op": "repeat", "value": 2, "body": [{"op": "cancel"}]},
            {"op": "each", "target": "friends", "body": []},
        ]
        validate_hooks([{"event": "income", "when": "after", "scope": "self", "blocks": blocks}])

    def test_rejects_non_list(self):
        with self.assertRaises(ValueError):
            validate_hooks({"event": "move"})

    def test_rejects_hook_extra_and_missing_keys(self):
        good = {"event": "move", "when": "after", "scope": "unit", "blocks": []}
        for mutated in (
            {**good, "extra": 1},
            {"event": "move", "when": "after", "scope": "unit"},
        ):
            with self.assertRaises(ValueError):
                validate_hooks([mutated])

    def test_rejects_bad_enums(self):
        cases = [
            {"event": "nope", "when": "after", "scope": "unit", "blocks": []},
            {"event": "move", "when": "during", "scope": "unit", "blocks": []},
            {"event": "move", "when": "after", "scope": "global", "blocks": []},
            {"event": "move", "when": "after", "scope": "unit",
             "blocks": [{"op": "fee", "target": "nobody", "value": 1}]},
            {"event": "move", "when": "after", "scope": "unit",
             "blocks": [{"op": "if", "left": {"target": "self", "field": "bogus"},
                         "cmp": "==", "right": 1, "then": [], "else": []}]},
            {"event": "move", "when": "after", "scope": "unit",
             "blocks": [{"op": "if", "left": 1, "cmp": "=", "right": 1,
                         "then": [], "else": []}]},
        ]
        for hook in cases:
            with self.assertRaises(ValueError):
                validate_hooks([hook])

    def test_rejects_bad_values(self):
        bad_values = [True, {"variable": "  "}, {"variable": 3},
                      {"target": "self"}, {"target": "self", "field": "fee", "x": 1},
                      float("nan"), float("inf"), "3", None]
        for value in bad_values:
            hook = {"event": "move", "when": "after", "scope": "unit",
                    "blocks": [{"op": "fee", "target": "self", "value": value}]}
            with self.assertRaises(ValueError, msg=f"value={value!r}"):
                validate_hooks([hook])

    def test_rejects_wrong_block_keys(self):
        cases = [
            {"op": "cancel", "target": "self"},
            {"op": "fee", "target": "self"},
            {"op": "kill"},
            {"op": "set", "name": "", "value": 1},
            {"op": "if", "left": 1, "cmp": "==", "right": 1, "then": []},
            {"op": "repeat", "value": 1, "body": {}},
            {"op": "each", "target": "all", "body": "x"},
        ]
        for block in cases:
            hook = {"event": "move", "when": "after", "scope": "unit", "blocks": [block]}
            with self.assertRaises(ValueError):
                validate_hooks([hook])

    def test_rejects_excessive_depth(self):
        block = {"op": "fee", "target": "self", "value": 1}
        for _ in range(33):
            block = {"op": "if", "left": 1, "cmp": "==", "right": 1,
                     "then": [block], "else": []}
        hook = {"event": "move", "when": "after", "scope": "unit", "blocks": [block]}
        with self.assertRaises(ValueError):
            validate_hooks([hook])

    def test_rejects_too_many_blocks(self):
        blocks = [{"op": "fee", "target": "self", "value": 1} for _ in range(4097)]
        hook = {"event": "move", "when": "after", "scope": "unit", "blocks": blocks}
        with self.assertRaises(ValueError):
            validate_hooks([hook])


# --------------------------------------------------------------------------- #
# Execution basics
# --------------------------------------------------------------------------- #


class TestEmitBasics(unittest.TestCase):
    def test_no_hooks_returns_false(self):
        p = pack([unit(0)])
        g = game([piece(1, 0, 0, 0)])
        eng = Engine(g, p)
        self.assertFalse(fire(eng, "move", "after", side=0, unit=g["pieces"][0]))

    def test_after_fee_to_owner(self):
        hooks = [{"event": "destroy", "when": "after", "scope": "unit",
                  "blocks": [{"op": "fee", "target": "owner", "value": 2}]}]
        p = pack([unit(5, hooks)])
        victim = piece(1, 5, 0, 0)
        g = game([victim])
        eng = Engine(g, p)
        self.assertFalse(fire(eng, "destroy", "after", side=0, unit=victim))
        self.assertEqual(g["players"][0]["fee"], 7)

    def test_before_cancel_returns_true(self):
        hooks = [{"event": "kill", "when": "before", "scope": "unit",
                  "blocks": [{"op": "cancel"}]}]
        p = pack([unit(5, hooks)])
        victim = piece(1, 5, 0, 0)
        g = game([victim])
        eng = Engine(g, p)
        self.assertTrue(fire(eng, "kill", "before", side=0, unit=victim))

    def test_cancel_after_is_ignored(self):
        hooks = [{"event": "move", "when": "after", "scope": "unit",
                  "blocks": [{"op": "cancel"}]}]
        p = pack([unit(0, hooks)])
        mover = piece(1, 0, 0, 0)
        g = game([mover])
        eng = Engine(g, p)
        self.assertFalse(fire(eng, "move", "after", side=0, unit=mover))

    def test_blocks_after_cancel_still_run_then_stop(self):
        hooks = [
            {"event": "kill", "when": "before", "scope": "unit",
             "blocks": [{"op": "cancel"}, {"op": "fee", "target": "self", "value": 1}]},
            {"event": "kill", "when": "before", "scope": "unit",
             "blocks": [{"op": "fee", "target": "self", "value": 10}]},
        ]
        p = pack([unit(5, hooks)])
        victim = piece(1, 5, 0, 0)
        g = game([victim])
        eng = Engine(g, p)
        self.assertTrue(fire(eng, "kill", "before", side=0, unit=victim))
        # first hook's post-cancel block runs (+1); second hook skipped.
        self.assertEqual(g["players"][0]["fee"], 6)

    def test_cancel_and_remove_uses_engine_closure(self):
        hooks = [{"event": "kill", "when": "before", "scope": "unit",
                  "blocks": [{"op": "cancel"}, {"op": "remove", "target": "unit"}]}]
        p = pack([unit(5, hooks)])
        victim = piece(1, 5, 0, 0)
        attacker = piece(2, 0, 1, 2)
        g = game([victim, attacker])
        eng = Engine(g, p)
        fire(eng, "kill", "before", side=0, unit=victim, source=attacker)
        self.assertEqual(eng.removed, [(1, "remove", 2)])

    def test_before_candidate_not_in_pieces(self):
        hooks = [{"event": "deploy", "when": "before", "scope": "unit",
                  "blocks": [{"op": "fee", "target": "actor", "value": -2}]}]
        p = pack([unit(0, hooks)])
        candidate = piece(9, 0, 0, 40)
        g = game([])
        eng = Engine(g, p)
        fire(eng, "deploy", "before", side=0, unit=candidate)
        self.assertEqual(g["players"][0]["fee"], 3)

    def test_no_runtime_state_persisted_on_game(self):
        p = pack([unit(0)])
        g = game([piece(1, 0, 0, 0)])
        before = set(g)
        eng = Engine(g, p)
        fire(eng, "move", "after", side=0, unit=g["pieces"][0])
        self.assertEqual(set(g), before)

    def test_unknown_event_ignored(self):
        p = pack([unit(0)])
        g = game([piece(1, 0, 0, 0)])
        eng = Engine(g, p)
        self.assertFalse(fire(eng, "bogus", "after", side=0))
        self.assertTrue(any("未知事件" in line for line in g["logs"]))


# --------------------------------------------------------------------------- #
# Scopes
# --------------------------------------------------------------------------- #


class TestScopes(unittest.TestCase):
    def make(self, scope):
        hooks = [{"event": "move", "when": "after", "scope": scope,
                  "blocks": [{"op": "fee", "target": "self", "value": 1}]}]
        return pack([unit(7, hooks)])

    def test_unit_scope_only_subject(self):
        p = self.make("unit")
        subject = piece(1, 7, 0, 0)
        g = game([subject, piece(2, 7, 1, 5)])
        eng = Engine(g, p)
        fire(eng, "move", "after", side=0, unit=subject)
        self.assertEqual(g["players"][0]["fee"], 6)

    def test_self_scope_fires_for_side_owned_piece_definition(self):
        p = self.make("self")
        other = piece(1, 0, 0, 5)          # subject unrelated uid
        g = game([other, piece(2, 7, 0, 10)])
        eng = Engine(g, p)
        fire(eng, "move", "after", side=0, unit=other)
        self.assertEqual(g["players"][0]["fee"], 6)

    def test_enemy_scope_requires_enemy_piece(self):
        p = self.make("enemy")
        mover = piece(1, 0, 0, 0)
        g = game([mover, piece(2, 7, 1, 5)])
        eng = Engine(g, p)
        fire(eng, "move", "after", side=0, unit=mover)
        # listener is the enemy holder (side 1); target self == side 1
        self.assertEqual(g["players"][1]["fee"], 6)
        self.assertEqual(g["players"][0]["fee"], 5)

    def test_any_scope_no_side_requirement(self):
        p = self.make("any")
        mover = piece(1, 9, 1, 5)
        g = game([mover, piece(2, 7, 1, 6)])
        eng = Engine(g, p)
        fire(eng, "move", "after", side=0, unit=mover)
        self.assertEqual(g["players"][1]["fee"], 6)

    def test_line_scope_uses_column(self):
        p = self.make("line")
        mover = piece(1, 0, 0, 0)          # col 0
        g = game([mover, piece(2, 7, 1, 5)])  # col 0 too
        eng = Engine(g, p)
        fire(eng, "move", "after", side=0, unit=mover)
        self.assertEqual(g["players"][1]["fee"], 6)

        g2 = game([piece(1, 0, 0, 0), piece(2, 7, 1, 6)])  # col 1
        eng2 = Engine(g2, p)
        fire(eng2, "move", "after", side=0, unit=g2["pieces"][0])
        self.assertEqual(g2["players"][1]["fee"], 5)

    def test_line_scope_ignores_airfield_positions(self):
        p = self.make("line")
        flyer = piece(1, 0, 0, 40)         # airfield, not on board
        g = game([flyer])
        eng = Engine(g, p)
        fire(eng, "move", "after", side=0, unit=flyer)
        self.assertEqual(g["players"][0]["fee"], 5)


class TestCountriesAndCards(unittest.TestCase):
    def test_country_self_only_for_matching_cid(self):
        hooks = [{"event": "income", "when": "after", "scope": "self",
                  "blocks": [{"op": "fee", "target": "self", "value": 1}]}]
        p = pack(countries=[country(0, hooks), country(1)])
        g = game()
        eng = Engine(g, p)
        fire(eng, "income", "after", side=0)
        self.assertEqual(g["players"][0]["fee"], 6)
        fire(eng, "income", "after", side=1)
        self.assertEqual(g["players"][1]["fee"], 5)

    def test_country_any_shared_country_fires_once(self):
        hooks = [{"event": "turnStart", "when": "after", "scope": "any",
                  "blocks": [{"op": "fee", "target": "self", "value": 1}]}]
        p = pack(countries=[country(0, hooks), country(1, hooks)])
        g = game(players(a_cid=0, b_cid=0))   # both share country 0
        eng = Engine(g, p)
        fire(eng, "turnStart", "after", side=0)
        self.assertEqual(g["players"][0]["fee"], 6)
        self.assertEqual(g["players"][1]["fee"], 6)

    def test_country_any_other_country_still_fires(self):
        hooks = [{"event": "turnStart", "when": "after", "scope": "any",
                  "blocks": [{"op": "fee", "target": "self", "value": 1}]}]
        p = pack(countries=[country(0, hooks), country(1)])
        g = game()
        eng = Engine(g, p)
        fire(eng, "turnStart", "after", side=0)
        self.assertEqual(g["players"][0]["fee"], 6)

    def test_country_enemy_scope_acts_for_enemy_holder(self):
        hooks = [{"event": "income", "when": "after", "scope": "enemy",
                  "blocks": [{"op": "fee", "target": "self", "value": 1}]}]
        p = pack(countries=[country(1, hooks), country(0)])
        g = game()   # side 1 uses country 1
        eng = Engine(g, p)
        fire(eng, "income", "after", side=0)
        self.assertEqual(g["players"][1]["fee"], 6)

    def test_country_unit_scope_never_matches(self):
        hooks = [{"event": "income", "when": "after", "scope": "unit",
                  "blocks": [{"op": "fee", "target": "self", "value": 1}]}]
        p = pack(countries=[country(0, hooks)])
        g = game()
        eng = Engine(g, p)
        fire(eng, "income", "after", side=0)
        self.assertEqual(g["players"][0]["fee"], 5)

    def test_card_listens_only_to_own_play(self):
        hooks = [{"event": "play", "when": "after", "scope": "enemy",
                  "blocks": [{"op": "draw", "target": "self", "value": 2}]}]
        c = card(3, hooks)
        p = pack(cards=[c])
        g = game()
        eng = Engine(g, p)
        # unrelated move event with card passed must not fire the play hook
        fire(eng, "move", "after", side=0)
        self.assertEqual(eng.drawn, [])
        # play fires the card's own hook regardless of scope
        fire(eng, "play", "after", side=0, card=c)
        self.assertEqual(eng.drawn, [0, 0])


# --------------------------------------------------------------------------- #
# Targets and fields
# --------------------------------------------------------------------------- #


class TestTargets(unittest.TestCase):
    def hook_for(self, target, op="fee", value=1):
        return [{"event": "move", "when": "after", "scope": "any",
                 "blocks": [{"op": op, "target": target, "value": value}]}]

    def test_self_listener_relative_on_enemy_event(self):
        # hook on uid 7 reacts on enemy (side 1) owned unit; 'self' is side 1.
        p = pack([unit(7, self.hook_for("self"))])
        g = game([piece(1, 7, 1, 0)])
        eng = Engine(g, p)
        fire(eng, "move", "after", side=0, unit=g["pieces"][0])
        self.assertEqual(g["players"][1]["fee"], 6)
        self.assertEqual(g["players"][0]["fee"], 5)

    def test_actor_is_event_side(self):
        p = pack([unit(7, self.hook_for("actor"))])
        g = game([piece(1, 7, 1, 0)])
        eng = Engine(g, p)
        fire(eng, "move", "after", side=0, unit=g["pieces"][0])
        self.assertEqual(g["players"][0]["fee"], 6)
        self.assertEqual(g["players"][1]["fee"], 5)

    def test_enemy_is_opposite_of_listener(self):
        p = pack([unit(7, self.hook_for("enemy"))])
        g = game([piece(1, 7, 1, 0)])
        eng = Engine(g, p)
        fire(eng, "move", "after", side=0, unit=g["pieces"][0])
        # listener side 1 -> enemy is side 0
        self.assertEqual(g["players"][0]["fee"], 6)
        self.assertEqual(g["players"][1]["fee"], 5)

    def test_owner_from_unit(self):
        p = pack([unit(7, self.hook_for("owner"))])
        subject = piece(1, 7, 1, 0)
        g = game([subject])
        eng = Engine(g, p)
        fire(eng, "move", "after", side=0, unit=subject)
        self.assertEqual(g["players"][1]["fee"], 6)

    def test_chosen_hide(self):
        p = pack([unit(7, self.hook_for("chosen", op="hide", value=2))])
        chosen = piece(1, 0, 0, 0)
        g = game([chosen, piece(2, 7, 0, 5)], turn=3)
        eng = Engine(g, p)
        fire(eng, "move", "after", side=0, unit=g["pieces"][1], chosen=chosen)
        self.assertEqual(chosen["hiddenUntil"], 4)

    def test_all_friends_enemies(self):
        p = pack([unit(7, [
            {"event": "move", "when": "after", "scope": "any",
             "blocks": [{"op": "hide", "target": "all", "value": 1}]},
        ])])
        g = game([piece(1, 7, 0, 0), piece(2, 0, 1, 5)], turn=3)
        eng = Engine(g, p)
        fire(eng, "move", "after", side=0, unit=g["pieces"][0])
        self.assertEqual(g["pieces"][0]["hiddenUntil"], 3)
        self.assertEqual(g["pieces"][1]["hiddenUntil"], 3)

    def test_line_target(self):
        p = pack([unit(7, self.hook_for("line", op="hide", value=1))])
        mover = piece(1, 7, 0, 0)             # col 0, uid 7 so the line hook fires
        same = piece(2, 0, 1, 5)              # col 0
        other = piece(3, 0, 0, 6)             # col 1
        g = game([mover, same, other], turn=3)
        eng = Engine(g, p)
        fire(eng, "move", "after", side=0, unit=mover)
        self.assertEqual(same["hiddenUntil"], 3)
        self.assertEqual(other["hiddenUntil"], 0)

    def test_land_sea_by_country_lines(self):
        p = pack([unit(7, self.hook_for("sea", op="hide", value=1))])
        land_piece = piece(1, 7, 0, 0)        # col 0 land (line hook subject)
        sea_piece = piece(2, 0, 0, 6)         # col 1 sea
        g = game([land_piece, sea_piece], turn=3)
        eng = Engine(g, p)
        fire(eng, "move", "after", side=0)
        self.assertEqual(land_piece["hiddenUntil"], 0)
        self.assertEqual(sea_piece["hiddenUntil"], 3)

    def test_each_iterates_and_exposes_item(self):
        blocks = [{"op": "each", "target": "friends", "body": [
            {"op": "hide", "target": "each", "value": 1},
        ]}]
        p = pack([unit(7, [{"event": "move", "when": "after", "scope": "any",
                            "blocks": blocks}])])
        g = game([piece(1, 7, 0, 0), piece(2, 0, 0, 5), piece(3, 0, 1, 6)], turn=3)
        eng = Engine(g, p)
        fire(eng, "move", "after", side=0, unit=g["pieces"][0])
        self.assertEqual(g["pieces"][0]["hiddenUntil"], 3)
        self.assertEqual(g["pieces"][1]["hiddenUntil"], 3)
        self.assertEqual(g["pieces"][2]["hiddenUntil"], 0)

    def test_field_values(self):
        # fee += self.fee (variable capture roundtrip)
        hooks = [{"event": "move", "when": "after", "scope": "any",
                  "blocks": [
                      {"op": "set", "name": "cap",
                       "value": {"target": "self", "field": "fee"}},
                      {"op": "fee", "target": "self", "value": {"variable": "cap"}},
                  ]}]
        p = pack([unit(7, hooks)])
        g = game([piece(1, 7, 0, 0)], players=[
            {"name": "A", "cid": 0, "fee": 4, "free": 0, "lost": [], "hand": []},
            {"name": "B", "cid": 1, "fee": 5, "free": 0, "lost": [], "hand": []},
        ])
        eng = Engine(g, p)
        fire(eng, "move", "after", side=0, unit=g["pieces"][0])
        self.assertEqual(g["players"][0]["fee"], 8)

    def test_count_field(self):
        hooks = [{"event": "move", "when": "after", "scope": "any",
                  "blocks": [{"op": "fee", "target": "self",
                              "value": {"target": "friends", "field": "count"}}]}]
        p = pack([unit(7, hooks)])
        g = game([piece(1, 7, 0, 0), piece(2, 7, 0, 5)], turn=3)
        eng = Engine(g, p)
        fire(eng, "move", "after", side=0, unit=g["pieces"][0])
        self.assertEqual(g["players"][0]["fee"], 7)

    def test_zid_field(self):
        hooks = [{"event": "play", "when": "after", "scope": "self",
                  "blocks": [{"op": "fee", "target": "self",
                              "value": {"target": "actor", "field": "zid"}}]}]
        c = card(4, hooks)
        p = pack(cards=[c])
        g = game()
        eng = Engine(g, p)
        fire(eng, "play", "after", side=0, card=c)
        self.assertEqual(g["players"][0]["fee"], 9)

    def test_undefined_variable_is_zero(self):
        hooks = [{"event": "move", "when": "after", "scope": "any",
                  "blocks": [{"op": "fee", "target": "self",
                              "value": {"variable": "missing"}}]}]
        p = pack([unit(7, hooks)])
        g = game([piece(1, 7, 0, 0)])
        eng = Engine(g, p)
        fire(eng, "move", "after", side=0, unit=g["pieces"][0])
        self.assertEqual(g["players"][0]["fee"], 5)


# --------------------------------------------------------------------------- #
# Effect ops
# --------------------------------------------------------------------------- #


class TestOps(unittest.TestCase):
    def test_fee_and_free_clamped_at_zero(self):
        hooks = [{"event": "move", "when": "after", "scope": "any", "blocks": [
            {"op": "fee", "target": "self", "value": -100000},
            {"op": "free", "target": "self", "value": -3},
            {"op": "free", "target": "self", "value": 2},
        ]}]
        p = pack([unit(7, hooks)])
        g = game([piece(1, 7, 0, 0)])
        eng = Engine(g, p)
        fire(eng, "move", "after", side=0, unit=g["pieces"][0])
        self.assertEqual(g["players"][0]["fee"], 0)
        self.assertEqual(g["players"][0]["free"], 2)

    def test_hide_formula(self):
        hooks = [{"event": "move", "when": "after", "scope": "any",
                  "blocks": [{"op": "hide", "target": "chosen", "value": 2}]}]
        p = pack([unit(7, hooks)])
        target = piece(1, 7, 0, 0)
        g = game([target, piece(2, 7, 1, 5)], turn=3)
        eng = Engine(g, p)
        fire(eng, "move", "after", side=0, unit=target, chosen=target)
        self.assertEqual(target["hiddenUntil"], 4)  # turn + N - 1

    def test_hide_zero_leaves_visible(self):
        hooks = [{"event": "move", "when": "after", "scope": "any",
                  "blocks": [{"op": "hide", "target": "chosen", "value": 0}]}]
        p = pack([unit(7, hooks)])
        target = piece(1, 7, 0, 0)
        g = game([target, piece(2, 7, 1, 5)], turn=3)
        eng = Engine(g, p)
        fire(eng, "move", "after", side=0, unit=target, chosen=target)
        self.assertEqual(target["hiddenUntil"], 2)  # turn - 1 => already visible

    def test_draw_calls_closure(self):
        hooks = [{"event": "play", "when": "after", "scope": "self",
                  "blocks": [{"op": "draw", "target": "self", "value": 2}]}]
        c = card(3, hooks)
        p = pack(cards=[c])
        g = game()
        eng = Engine(g, p)
        fire(eng, "play", "after", side=0, card=c)
        self.assertEqual(eng.drawn, [0, 0])

    def test_draw_count_is_clamped(self):
        hooks = [{"event": "play", "when": "after", "scope": "self",
                  "blocks": [{"op": "draw", "target": "self", "value": 10 ** 9}]}]
        c = card(3, hooks)
        p = pack(cards=[c])
        g = game()
        eng = Engine(g, p)
        fire(eng, "play", "after", side=0, card=c)
        self.assertEqual(len(eng.drawn), MAX_DRAW)

    def test_give_adds_known_zid(self):
        hooks = [{"event": "play", "when": "after", "scope": "self",
                  "blocks": [{"op": "give", "target": "self", "value": 9}]}]
        p = pack(cards=[card(3, hooks), card(9)])
        g = game()
        eng = Engine(g, p)
        fire(eng, "play", "after", side=0, card=p["cards"][0])
        self.assertEqual(g["players"][0]["hand"], [3, 9])

    def test_give_unknown_zid_logs_and_ignores(self):
        hooks = [{"event": "play", "when": "after", "scope": "self",
                  "blocks": [{"op": "give", "target": "self", "value": 99}]}]
        c = card(3, hooks)
        p = pack(cards=[c])
        g = game()
        eng = Engine(g, p)
        fire(eng, "play", "after", side=0, card=c)
        self.assertEqual(g["players"][0]["hand"], [3])
        self.assertTrue(any("zid=99" in line for line in g["logs"]))

    def test_give_respects_exclusive_country(self):
        hooks = [{"event": "play", "when": "after", "scope": "self",
                  "blocks": [{"op": "give", "target": "self", "value": 9}]}]
        p = pack(cards=[card(3, hooks), card(9, country=1)])
        g = game()   # player 0 uses country 0, exclusive card belongs to 1
        eng = Engine(g, p)
        fire(eng, "play", "after", side=0, card=p["cards"][0])
        self.assertEqual(g["players"][0]["hand"], [3])
        self.assertTrue(any("专属牌" in line for line in g["logs"]))

    def test_death_only_affects_pieces_in_play(self):
        hooks = [{"event": "move", "when": "after", "scope": "any",
                  "blocks": [{"op": "kill", "target": "chosen"}]}]
        p = pack([unit(7, hooks)])
        present = piece(1, 0, 0, 0)
        absent = piece(2, 0, 1, 6)
        g = game([present])
        eng = Engine(g, p)
        fire(eng, "move", "after", side=0, chosen=absent)
        self.assertEqual(eng.removed, [])

    def test_nested_destroy_hook_via_engine_closure(self):
        # fighter: kill before -> cancel + destroy(self); destroy after -> owner +2
        fighter_hooks = [
            {"event": "kill", "when": "before", "scope": "unit",
             "blocks": [{"op": "cancel"}, {"op": "destroy", "target": "unit"}]},
            {"event": "destroy", "when": "after", "scope": "unit",
             "blocks": [{"op": "fee", "target": "owner", "value": 2}]},
        ]
        p = pack([unit(5, fighter_hooks)])
        victim = piece(1, 5, 0, 0)
        g = game([victim])
        eng = Engine(g, p, echo_destroy=True)
        with action_scope(g):
            cancelled = fire(eng, "kill", "before", side=0, unit=victim)
        self.assertTrue(cancelled)
        self.assertEqual(eng.removed, [(1, "destroy", None)])
        self.assertEqual(g["players"][0]["fee"], 7)

    def test_repeat_runs_body(self):
        hooks = [{"event": "move", "when": "after", "scope": "any",
                  "blocks": [{"op": "repeat", "value": 5,
                              "body": [{"op": "fee", "target": "self", "value": 1}]}]}]
        p = pack([unit(7, hooks)])
        g = game([piece(1, 7, 0, 0)])
        eng = Engine(g, p)
        fire(eng, "move", "after", side=0, unit=g["pieces"][0])
        self.assertEqual(g["players"][0]["fee"], 10)


# --------------------------------------------------------------------------- #
# Limits / safety
# --------------------------------------------------------------------------- #


class TestLimits(unittest.TestCase):
    def test_repeat_clamped(self):
        hooks = [{"event": "move", "when": "after", "scope": "any",
                  "blocks": [{"op": "repeat", "value": 100000,
                              "body": [{"op": "set", "name": "n", "value": 1}]}]}]
        p = pack([unit(7, hooks)])
        g = game([piece(1, 7, 0, 0)])
        eng = Engine(g, p)
        fire(eng, "move", "after", side=0)  # must terminate quickly
        self.assertTrue(True)

    def test_step_budget_stops_and_logs(self):
        hooks = [{"event": "move", "when": "after", "scope": "any", "blocks": [
            {"op": "repeat", "value": 100, "body": [
                {"op": "repeat", "value": 100, "body": [
                    {"op": "fee", "target": "self", "value": 1},
                ]},
            ]},
        ]}]
        p = pack([unit(7, hooks)])
        g = game([piece(1, 7, 0, 0)])
        eng = Engine(g, p)
        fire(eng, "move", "after", side=0)
        self.assertTrue(any("步数" in line for line in g["logs"]))
        self.assertLessEqual(g["players"][0]["fee"], 5 + MAX_STEPS)

    def test_hook_fire_budget_across_action(self):
        hooks = [{"event": "move", "when": "after", "scope": "any",
                  "blocks": [{"op": "fee", "target": "self", "value": 1}]}]
        p = pack([unit(7, hooks)])
        subject = piece(1, 7, 0, 0)
        g = game([subject])
        eng = Engine(g, p)
        with action_scope(g):
            for _ in range(MAX_HOOK_FIRES + 20):
                fire(eng, "move", "after", side=0, unit=subject)
        self.assertEqual(g["players"][0]["fee"], 5 + MAX_HOOK_FIRES)
        self.assertTrue(any("钩子" in line for line in g["logs"]))

    def test_emit_recursion_depth_limited(self):
        hooks = [{"event": "destroy", "when": "after", "scope": "unit",
                  "blocks": [{"op": "remove", "target": "unit"}]}]
        p = pack([unit(9, hooks)])
        target = piece(1, 9, 0, 0)
        g = game([target])

        class Recurse:
            game = g
            pack = p

            def remove(inner, piece_, death, source=None):
                emit(g, p, "destroy", "after", side=0, unit=piece_,
                     remove=inner.remove, draw=inner.draw)

            def draw(inner, side):
                pass

        eng = Recurse()
        # must not raise; depth guard logs and unwinds
        fire(eng, "destroy", "after", side=0, unit=target)
        self.assertTrue(any("嵌套" in line for line in g["logs"]))

    def test_action_scope_resets_between_actions(self):
        hooks = [{"event": "move", "when": "after", "scope": "any",
                  "blocks": [{"op": "fee", "target": "self", "value": 1}]}]
        p = pack([unit(7, hooks)])
        subject = piece(1, 7, 0, 0)
        g = game([subject])
        eng = Engine(g, p)
        with action_scope(g):
            for _ in range(MAX_HOOK_FIRES):
                fire(eng, "move", "after", side=0, unit=subject)
        # new action gets a fresh budget
        with action_scope(g):
            fire(eng, "move", "after", side=0, unit=subject)
        self.assertEqual(g["players"][0]["fee"], 5 + MAX_HOOK_FIRES + 1)


if __name__ == "__main__":
    unittest.main()
