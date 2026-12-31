"""Unit tests for warflag.rules (pack validation, matrix parser, demo pack).

Runs with either ``python -m unittest`` or ``pytest``.
"""

from __future__ import annotations

import base64
import copy
import json
import unittest

from warflag.rules import (
    MAX_PACK_BYTES,
    demo_pack,
    parse_matrix,
    validate_entity_file,
    validate_pack,
)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _png_data_uri() -> str:
    raw = base64.b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgYAAAAAMA"
        "ASsJTYQAAAAASUVORK5CYII="
    )
    return "data:image/png;base64," + base64.b64encode(raw).decode("ascii")


def _unit(uid: int = 0, **overrides) -> dict:
    unit = {
        "name": f"单位{uid}",
        "description": "",
        "hooks": [],
        "uid": uid,
        "branch": "land",
        "cost": 1,
        "moves": 1,
        "movement": "x, 2, x, 2, o, 2, x, 2, x",
        "attack": "x, f, x, f, o, f, x, f, x",
        "damage": "kill",
        "targets": [],
        "cross": False,
        "machine": False,
        "capture": True,
        "mode": "normal",
        "cargo": [],
        "capacity": 0,
        "icon": "",
    }
    unit.update(overrides)
    return unit


def _card(zid: int = 0, **overrides) -> dict:
    card = {
        "name": f"战术牌{zid}",
        "description": "",
        "hooks": [],
        "zid": zid,
        "cost": 1,
        "copies": 2,
        "country": None,
        "art": "",
        "target": "none",
        "counter": False,
    }
    card.update(overrides)
    return card


def _country(cid: int = 0, **overrides) -> dict:
    country = {
        "name": f"国家{cid}",
        "description": "",
        "hooks": [],
        "cid": cid,
        "fee": 0,
        "cards": [],
        "lines": ["land", "sea", "land", "sea", "land"],
        "icon": "",
        "back": "",
    }
    country.update(overrides)
    return country


def _pack(**overrides) -> dict:
    pack = {
        "version": 1,
        "name": "测试规则",
        "description": "",
        "author": "tester",
        "units": [_unit(0)],
        "cards": [],
        "countries": [_country(0)],
    }
    pack.update(overrides)
    return pack


class ParseMatrixTests(unittest.TestCase):
    def test_global_single_number(self) -> None:
        self.assertEqual(parse_matrix("4."), {None: 4})
        self.assertEqual(parse_matrix("4"), {None: 4})
        self.assertEqual(parse_matrix(" 12 "), {None: 12})

    def test_move_cost_limits(self) -> None:
        self.assertEqual(parse_matrix("0."), {None: 0})
        self.assertEqual(parse_matrix("0,o,9999."), {(-1, 0): 0, (1, 0): 9999})
        for invalid in ["-1", "1.5", "10000"]:
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                parse_matrix(f"x,o,{invalid}.")

    def test_disabled(self) -> None:
        self.assertEqual(parse_matrix("x."), {})
        self.assertEqual(parse_matrix(""), {})
        self.assertEqual(parse_matrix("   \n  "), {})

    def test_cross_movement(self) -> None:
        result = parse_matrix(
            "x, x, 2, x, x,\n"
            "x, x, 2, x, x,\n"
            "2, 2, o, 2, 2,\n"
            "x, x, 2, x, x,\n"
            "x, x, 2, x, x."
        )
        self.assertEqual(
            result,
            {
                (0, -2): 2, (0, -1): 2,
                (-2, 0): 2, (-1, 0): 2, (1, 0): 2, (2, 0): 2,
                (0, 1): 2, (0, 2): 2,
            },
        )

    def test_comma_only_square_is_split(self) -> None:
        # The brief shows a 3x3 matrix with commas only; rows must be inferred.
        result = parse_matrix("x, 2, x, 2, o, 2, x, 2, x")
        self.assertEqual(result, {(0, -1): 2, (-1, 0): 2, (1, 0): 2, (0, 1): 2})

    def test_attack_adjacent(self) -> None:
        result = parse_matrix("x, f, x,\nf, o, f,\nx, f, x.", attack=True)
        self.assertEqual(result, {(0, -1): 1, (-1, 0): 1, (1, 0): 1, (0, 1): 1})

    def test_ram_center_only_without_origin(self) -> None:
        result = parse_matrix("x, x, x,\nx, f, x,\nx, x, x.", attack=True)
        self.assertEqual(result, {(0, 0): 1})

    def test_single_f_is_ram(self) -> None:
        self.assertEqual(parse_matrix("f", attack=True), {(0, 0): 1})

    def test_non_square(self) -> None:
        # 3 rows x 2 cols, origin at (row1, col0).
        result = parse_matrix("1, 2,\no, 3,\n4, 5", attack=False)
        self.assertEqual(
            result,
            {(0, -1): 1, (1, -1): 2, (1, 0): 3, (0, 1): 4, (1, 1): 5},
        )

    def test_attack_rejects_numbers(self) -> None:
        with self.assertRaises(ValueError):
            parse_matrix("2, f, x,\nf, o, f,\nx, f, x.", attack=True)

    def test_rejects_two_origins(self) -> None:
        with self.assertRaises(ValueError):
            parse_matrix("o, 1, o,\nx, x, x,\nx, x, x")

    def test_rejects_ragged_rows(self) -> None:
        with self.assertRaises(ValueError):
            parse_matrix("1, 2, 3,\no, 1")

    def test_rejects_unknown_token(self) -> None:
        with self.assertRaises(ValueError):
            parse_matrix("x, z, x,\nx, o, x,\nx, x, x")

    def test_even_matrix_without_origin_rejected(self) -> None:
        with self.assertRaises(ValueError):
            parse_matrix("1, 2,\n3, 4")


class DemoPackTests(unittest.TestCase):
    def test_demo_is_valid(self) -> None:
        pack = demo_pack()
        validate_pack(pack)
        self.assertEqual(pack["version"], 1)
        self.assertEqual(len(pack["countries"]), 3)

    def test_demo_is_fresh_copy(self) -> None:
        first = demo_pack()
        first["units"][0]["name"] = "改动"
        self.assertNotEqual(demo_pack()["units"][0]["name"], "改动")

    def test_demo_covers_mechanisms(self) -> None:
        pack = demo_pack()
        modes = {u["mode"] for u in pack["units"]}
        self.assertEqual(modes, {"normal", "tower", "bomber", "transport"})
        self.assertTrue(any(u["cross"] for u in pack["units"]))
        self.assertTrue(any(u["machine"] for u in pack["units"]))
        self.assertTrue(any(c["counter"] for c in pack["cards"]))
        self.assertTrue(any(c["country"] is not None for c in pack["cards"]))
        branches = {u["branch"] for u in pack["units"]}
        self.assertEqual(branches, {"land", "sea", "air"})
        # 战斗机 hook: kill-before cancel + destroy after fee.
        fighter = next(u for u in pack["units"] if u["name"] == "战斗机")
        events = {(h["event"], h["when"]) for h in fighter["hooks"]}
        self.assertIn(("kill", "before"), events)
        self.assertIn(("destroy", "after"), events)


class ValidatePackTests(unittest.TestCase):
    def test_minimal_pack_ok(self) -> None:
        validate_pack(_pack())

    def test_empty_name_allowed(self) -> None:
        validate_pack(_pack(name="", description="", author=""))

    def test_not_a_dict(self) -> None:
        with self.assertRaises(ValueError):
            validate_pack([])  # type: ignore[arg-type]

    def test_wrong_version(self) -> None:
        with self.assertRaises(ValueError):
            validate_pack(_pack(version=2))

    def test_missing_key(self) -> None:
        pack = _pack()
        del pack["author"]
        with self.assertRaises(ValueError) as ctx:
            validate_pack(pack)
        self.assertIn("author", str(ctx.exception))

    def test_unknown_key(self) -> None:
        with self.assertRaises(ValueError):
            validate_pack(_pack(extra=1))

    def test_needs_country(self) -> None:
        with self.assertRaises(ValueError):
            validate_pack(_pack(countries=[]))

    def test_needs_capturable_unit(self) -> None:
        with self.assertRaises(ValueError):
            validate_pack(_pack(units=[_unit(0, capture=False)]))

    def test_immobile_capturer_is_not_enough(self) -> None:
        with self.assertRaises(ValueError):
            validate_pack(_pack(units=[_unit(0, movement="", capture=True)]))

    def test_duplicate_uid(self) -> None:
        with self.assertRaises(ValueError):
            validate_pack(_pack(units=[_unit(0), _unit(0, name="另一个")]))

    def test_duplicate_cid(self) -> None:
        with self.assertRaises(ValueError):
            validate_pack(_pack(countries=[_country(0), _country(0)]))

    def test_bool_is_not_int(self) -> None:
        with self.assertRaises(ValueError):
            validate_pack(_pack(units=[_unit(0, cost=True)]))

    def test_negative_cost(self) -> None:
        with self.assertRaises(ValueError):
            validate_pack(_pack(units=[_unit(0, cost=-1)]))

    def test_targets_must_reference_units(self) -> None:
        with self.assertRaises(ValueError):
            validate_pack(_pack(units=[_unit(0, targets=[9])]))

    def test_duplicate_targets_rejected(self) -> None:
        with self.assertRaises(ValueError):
            validate_pack(_pack(units=[_unit(0, targets=[0, 0])]))

    def test_card_country_must_exist(self) -> None:
        with self.assertRaises(ValueError):
            validate_pack(_pack(cards=[_card(0, country=7)]))

    def test_country_cards_must_exist(self) -> None:
        with self.assertRaises(ValueError):
            validate_pack(_pack(countries=[_country(0, cards=[5])]))

    def test_country_cannot_start_with_other_country_exclusive(self) -> None:
        pack = _pack(
            cards=[_card(0, country=1)],
            countries=[_country(0, cards=[0]), _country(1)],
        )
        with self.assertRaises(ValueError):
            validate_pack(pack)

    def test_country_may_repeat_duplicate_start_cards(self) -> None:
        pack = _pack(
            cards=[_card(0)],
            countries=[_country(0, cards=[0, 0])],
        )
        validate_pack(pack)

    def test_lines_must_be_five(self) -> None:
        with self.assertRaises(ValueError):
            validate_pack(_pack(countries=[_country(0, lines=["land", "sea"])]))

    def test_lines_values(self) -> None:
        with self.assertRaises(ValueError):
            validate_pack(
                _pack(countries=[_country(0, lines=["land", "sea", "land", "sea", "air"])])
            )

    def test_counter_card_has_no_hooks(self) -> None:
        with self.assertRaises(ValueError):
            validate_pack(
                _pack(cards=[_card(0, counter=True, hooks=[
                    {"event": "play", "when": "after", "scope": "self", "blocks": []}
                ])])
            )

    def test_counter_card_target_none(self) -> None:
        with self.assertRaises(ValueError):
            validate_pack(_pack(cards=[_card(0, counter=True, target="friend")]))

    def test_card_copies_at_least_one(self) -> None:
        with self.assertRaises(ValueError):
            validate_pack(_pack(cards=[_card(0, copies=0)]))

    def test_oversized_pack(self) -> None:
        big = "x" * (MAX_PACK_BYTES + 1)
        with self.assertRaises(ValueError):
            validate_pack(_pack(description=big))


class ModeLockTests(unittest.TestCase):
    def test_tower_must_be_immobile(self) -> None:
        tower = _unit(0, mode="tower", capture=False, moves=1, movement="", attack="")
        with self.assertRaises(ValueError):
            validate_pack(_pack(units=[tower, _unit(1)]))

    def test_tower_valid(self) -> None:
        tower = _unit(
            1, mode="tower", capture=False, moves=0, movement="", attack="",
            damage="destroy",
        )
        validate_pack(_pack(units=[_unit(0), tower]))

    def test_tower_must_be_land(self) -> None:
        tower = _unit(1, mode="tower", capture=False, moves=0, movement="", attack="",
                      branch="sea")
        with self.assertRaises(ValueError):
            validate_pack(_pack(units=[_unit(0), tower]))

    def test_bomber_needs_global_movement(self) -> None:
        bomber = _unit(1, mode="bomber", capture=False, branch="air", moves=2,
                       movement="x, 2, x, 2, o, 2, x, 2, x",
                       attack="x, x, x, x, f, x, x, x, x")
        with self.assertRaises(ValueError):
            validate_pack(_pack(units=[_unit(0), bomber]))

    def test_bomber_valid(self) -> None:
        bomber = _unit(1, mode="bomber", capture=False, branch="air", moves=2,
                       movement="4.", attack="x, x, x, x, f, x, x, x, x")
        validate_pack(_pack(units=[_unit(0), bomber]))

    def test_transport_cannot_attack(self) -> None:
        transport = _unit(1, mode="transport", capture=False, branch="sea", capacity=1,
                          attack="x, f, x, f, o, f, x, f, x")
        with self.assertRaises(ValueError):
            validate_pack(_pack(units=[_unit(0), transport]))

    def test_transport_capacity_required(self) -> None:
        transport = _unit(1, mode="transport", capture=False, branch="sea", capacity=0,
                          attack="")
        with self.assertRaises(ValueError):
            validate_pack(_pack(units=[_unit(0), transport]))

    def test_transport_cargo_must_be_ordinary_land(self) -> None:
        transport = _unit(1, mode="transport", capture=False, branch="sea", capacity=1,
                          attack="", cargo=[2])
        naval = _unit(2, branch="sea")
        with self.assertRaises(ValueError):
            validate_pack(_pack(units=[_unit(0), transport, naval]))

    def test_normal_unit_cannot_have_cargo_capacity(self) -> None:
        with self.assertRaises(ValueError):
            validate_pack(_pack(units=[_unit(0, capacity=1)]))


class ImageTests(unittest.TestCase):
    def test_empty_ok(self) -> None:
        validate_pack(_pack(units=[_unit(0, icon="")]))

    def test_valid_png(self) -> None:
        validate_pack(_pack(units=[_unit(0, icon=_png_data_uri())]))

    def test_rejects_http(self) -> None:
        with self.assertRaises(ValueError):
            validate_pack(_pack(units=[_unit(0, icon="https://example.com/a.png")]))

    def test_rejects_svg_data_uri(self) -> None:
        with self.assertRaises(ValueError):
            validate_pack(_pack(units=[_unit(0, icon="data:image/svg+xml;base64,PHN2Zz4=")]))

    def test_rejects_mismatched_magic(self) -> None:
        # Claim PNG but supply JPEG magic.
        payload = base64.b64encode(b"\xff\xd8\xff\xe0" + b"\x00" * 20).decode("ascii")
        with self.assertRaises(ValueError):
            validate_pack(_pack(units=[_unit(0, icon="data:image/png;base64," + payload)]))

    def test_rejects_bad_base64(self) -> None:
        with self.assertRaises(ValueError):
            validate_pack(_pack(units=[_unit(0, icon="data:image/png;base64,not-base64!!")]))


class EntityFileTests(unittest.TestCase):
    def test_valid_unit_file(self) -> None:
        validate_entity_file({"version": 1, "kind": "unit", "data": _unit(3)})

    def test_valid_hooks_file(self) -> None:
        validate_entity_file(
            {"version": 1, "kind": "hooks", "data": [
                {"event": "deploy", "when": "after", "scope": "unit",
                 "blocks": [{"op": "fee", "target": "self", "value": 1}]}
            ]}
        )

    def test_bad_kind(self) -> None:
        with self.assertRaises(ValueError):
            validate_entity_file({"version": 1, "kind": "spell", "data": {}})

    def test_version_must_be_one(self) -> None:
        with self.assertRaises(ValueError):
            validate_entity_file({"version": 2, "kind": "unit", "data": _unit(3)})


if __name__ == "__main__":
    unittest.main()
