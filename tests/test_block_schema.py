"""Shared effect catalog, nested validation and engine callback contracts."""

import copy
import unittest

from warflag import effects


def block(op, **overrides):
    params = effects.BLOCK_SPEC["ops"][op]["params"]
    values = {key: copy.deepcopy(param[2]) for key, param in params.items()}
    return {"op": op, **values, **overrides}


def hook(*blocks, event="play", when="after", scope="self"):
    return {"event": event, "when": when, "scope": scope, "blocks": list(blocks)}


def fee(value, target="self"):
    return {"op": "fee", "target": target, "value": value}


class TestSchema(unittest.TestCase):
    def test_all_catalog_defaults_validate_and_require_exact_keys(self):
        for op, spec in effects.BLOCK_SPEC["ops"].items():
            event = "rules" if spec["group"] == "规则" else "play"
            with self.subTest(op=op):
                item = block(op)
                snapshot = copy.deepcopy(item)
                effects.validate_hooks([hook(item, event=event)])
                self.assertEqual(item, snapshot)
                with self.assertRaises(ValueError):
                    effects.validate_hooks([hook({**item, "extra": 1}, event=event)])
                for name in spec["params"]:
                    incomplete = {k: v for k, v in item.items() if k != name}
                    with self.assertRaises(ValueError):
                        effects.validate_hooks([hook(incomplete, event=event)])

    def test_rejects_invalid_parameter_types_and_unknown_enums(self):
        invalid = {
            "uid": [-1, False, 1.0, "1"], "zid": [-1, True, 1.5, {}],
            "number": [-10000, 10000, 1.5, True, {"variable": "n"}],
            "value": [True, None, 10**500, {"target": [], "field": "fee"},
                      {"target": "self", "field": {}}, {"op": "readField"}],
            "text": ["", "  ", "字" * 121, 1], "target": [[], "absent"],
            "body": [None, {}, [{"op": "unknown"}]],
            "options": [None, [], [{}], [{"label": "a", "body": []}] * 9],
        }
        for op, spec in effects.BLOCK_SPEC["ops"].items():
            event = "rules" if spec["group"] == "规则" else "play"
            for key, (_, kind, _) in spec["params"].items():
                for value in invalid.get(kind, ["unknown", [], None]):
                    with self.subTest(op=op, key=key, value=value), self.assertRaises(ValueError):
                        effects.validate_hooks([hook(block(op, **{key: value}), event=event)])

    def test_rules_are_top_level_after_only(self):
        rule = block("cardRule")
        for bad in (
            hook(rule, event="rules", when="before"), hook(rule),
            hook(rule, fee(2), event="rules"), hook(block("win"), event="rules"),
            hook({"op": "repeat", "value": 1, "body": [rule]}),
            hook(block("schedule", body=[rule])),
            hook(block("choose", options=[{"label": "a", "body": [rule]}])),
        ):
            with self.subTest(hook=bad), self.assertRaises(ValueError):
                effects.validate_hooks([bad])

    def test_static_number_bounds(self):
        for value in (-9999, 0, 9999):
            effects.validate_hooks([hook(block("price", factor=value), event="rules")])
        for value in (-10000, 10000, False, 2.0, {"variable": "n"}):
            with self.assertRaisesRegex(ValueError, "factor"):
                effects.validate_hooks([hook(block("price", factor=value), event="rules")])

    def test_choice_records_and_nested_budgets(self):
        option = {"label": "字" * 120, "body": [fee(1)]}
        effects.validate_hooks([hook(block("choose", options=[option] * 8))])
        for bad in (None, {"label": "a"}, {**option, "extra": 1}, {**option, "label": " "},
                    {**option, "label": "a" * 121}, {**option, "body": [None]}):
            with self.subTest(option=bad), self.assertRaisesRegex(ValueError, r"options\[1\]"):
                effects.validate_hooks([hook(block("choose", options=[option, bad]))])

        nested = fee(1)
        for _ in range(effects.MAX_DEPTH - 1):
            nested = block("choose", options=[{"label": "a", "body": [nested]}])
        effects.validate_hooks([hook(nested)])
        with self.assertRaisesRegex(ValueError, "嵌套深度"):
            effects.validate_hooks([hook(block("schedule", body=[nested]))])
        half = {"label": "a", "body": [fee(1)] * (effects.MAX_BLOCK_TOTAL // 2)}
        with self.assertRaisesRegex(ValueError, "积木总数"):
            effects.validate_hooks([hook(block("choose", options=[half, half]))])


class TestDispatch(unittest.TestCase):
    def setUp(self):
        self.players = [{"cid": 0, "fee": 0}, {"cid": 1, "fee": 0}]
        self.game = {"players": self.players, "logs": [], "pieces": []}
        self.pack = {}
        self.callbacks = {"remove": None, "draw": None, "extend": None}

    def test_discard_only_current_card_and_country_watchers(self):
        card = {"zid": 7, "hooks": [hook(fee({"target": "self", "field": "zid"}), event="discard"),
                                    hook(fee(99), event="loss")]}
        watcher = hook(fee(2), event="discard", scope="enemy")
        self.pack["countries"] = [{"cid": 1, "hooks": [watcher]}]
        self.pack["cards"] = [card, {"zid": 8, "hooks": [watcher]}]
        self.pack["units"] = [{"uid": 9, "hooks": [watcher]}]
        self.game["pieces"] = [{"uid": 9, "side": 1}]
        for event in ("discard", "loss"):
            effects.emit(self.game, self.pack, event, "after", side=0, card=card, **self.callbacks)
        self.assertEqual([p["fee"] for p in self.players], [7, 2])

    def test_extension_dispatch_and_field_reads(self):
        calls = []

        def extend(ctx, item):
            calls.append((ctx.owner, ctx.side, item))
            if item["op"] == "readField":
                return 3

        value = {"target": "actor", "field": "round"}
        mark = block("mark", value={"variable": "n"})
        hooks = [hook(block("unitRule"), event="rules"),
                 hook(fee(value), mark, event="loss", scope="enemy")]
        effects.validate_hooks(hooks)
        self.pack["countries"] = [{"cid": 1, "hooks": hooks}]
        for event in ("rules", "loss"):
            effects.emit(self.game, self.pack, event, "after", side=0,
                         remove=None, draw=None, extend=extend)
        self.assertEqual(calls, [(1, 0, {"op": "readField", **value}), (1, 0, mark)])
        effects.emit(self.game, self.pack, "loss", "after", side=0, remove=None, draw=None)
        self.assertEqual(self.players[1]["fee"], 3)

    def test_resume_restores_targets_and_copies_variables(self):
        variables = {"n": 5}
        body = [fee({"variable": "n"}), {"op": "set", "name": "n", "value": 20},
                fee({"variable": "n"}, "actor"),
                *(fee({"target": target, "field": "uid"}) for target in ("unit", "source", "chosen"))]
        effects.resume(self.game, self.pack, 1, body, actor=0, unit={"uid": 1},
                       source={"uid": 2}, chosen={"uid": 4}, variables=variables, **self.callbacks)
        self.assertEqual([p["fee"] for p in self.players], [20, 12])
        self.assertEqual(variables, {"n": 5})

    def test_resume_dispatches_catalog_operations_and_fields(self):
        ops = [block(op) for op, spec in effects.BLOCK_SPEC["ops"].items() if spec["group"] != "规则"]
        values = [{"target": "actor", "field": name} for name in effects.BLOCK_SPEC["fields"]]
        body = ops + [fee(value) for value in values]
        effects.validate_hooks([hook(*body)])
        received = []

        def extend(ctx, item):
            self.assertEqual((ctx.owner, ctx.side), (1, 1))
            received.append(item)
            return 1

        effects.resume(self.game, self.pack, 1, body, remove=None, draw=None, extend=extend)
        self.assertEqual(received, ops + [{"op": "readField", **value} for value in values])
        self.assertEqual(self.players[1]["fee"], len(values))

    def test_resume_and_emit_share_step_budget(self):
        card = {"hooks": [hook(fee(1))]}
        with effects.action_scope(self.game) as rt:
            effects.emit(self.game, self.pack, "play", "after", side=0, card=card, **self.callbacks)
            effects.resume(self.game, self.pack, 1, [{"op": "cancel"}] * (effects.MAX_STEPS - 1)
                           + [fee(2)], **self.callbacks)
            effects.emit(self.game, self.pack, "play", "after", side=0, card=card, **self.callbacks)
            self.assertTrue(rt.stopped)
            self.assertEqual(rt.fires, 2)
        self.assertTrue(any("步数" in line for line in self.game["logs"]))
        self.assertEqual([p["fee"] for p in self.players], [1, 0])

    def test_recursive_resume_is_bounded_even_without_explicit_scope(self):
        def extend(ctx, item):
            effects.resume(ctx.game, ctx.pack, ctx.owner, [item], remove=None, draw=None, extend=extend)

        effects.resume(self.game, self.pack, 0, [block("mark")], remove=None, draw=None, extend=extend)
        self.assertTrue(any("嵌套" in line for line in self.game["logs"]))
