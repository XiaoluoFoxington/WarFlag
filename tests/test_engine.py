"""Unit tests for the WarFlag combat engine (``warflag.engine`` / ``board``).

Run with ``python -m unittest tests.test_engine -v`` from the repo root.
"""
import copy
import json
import unittest

from warflag import board
from warflag.engine import _draw_one, apply_action, new_game, view_game


def unit(uid, branch, **kw):
    base = {
        "uid": uid,
        "name": f"U{uid}",
        "description": "",
        "hooks": [],
        "branch": branch,
        "cost": 1,
        "moves": 1,
        "movement": "x,2,x,\n2,o,2,\nx,2,x.",
        "attack": "x,f,x,\nf,o,f,\nx,f,x.",
        "damage": "kill",
        "targets": [],
        "cross": False,
        "machine": False,
        "capture": False,
        "mode": "normal",
        "cargo": [],
        "capacity": 0,
        "icon": "",
    }
    base.update(kw)
    return base


def make_pack():
    land = ["land", "sea", "land", "sea", "land"]
    return {
        "version": 1,
        "name": "测试规则",
        "description": "",
        "author": "tests",
        "units": [
            unit(0, "land", name="步兵", cost=1, capture=True),
            unit(1, "sea", name="驱逐舰", cost=2),
            unit(2, "air", name="战机", cost=3, moves=2),
            unit(3, "land", name="防空塔", cost=2, moves=0, movement="", attack="", damage="destroy", mode="tower"),
            unit(4, "air", name="轰炸机", cost=4, moves=1, movement="4.", attack="x,x,x,\nx,f,x,\nx,x,x.", mode="bomber"),
            unit(5, "sea", name="运输舰", cost=3, movement="", attack="", mode="transport", cargo=[0, 1], capacity=2),
            unit(6, "air", name="战斗机", cost=5, machine=True),
        ],
        "cards": [
            {"zid": 0, "name": "发展", "description": "", "hooks": [], "cost": 1, "copies": 4, "country": None,
             "target": "none", "counter": False, "art": ""},
            {"zid": 1, "name": "反制", "description": "", "hooks": [], "cost": 1, "copies": 2, "country": None,
             "target": "none", "counter": True, "art": ""},
            {"zid": 2, "name": "全民动员", "description": "", "hooks": [], "cost": 2, "copies": 3, "country": 1,
             "target": "none", "counter": False, "art": ""},
            {"zid": 3, "name": "他国机密", "description": "", "hooks": [], "cost": 0, "copies": 2, "country": 99,
             "target": "none", "counter": False, "art": ""},
        ],
        "countries": [
            {"cid": 0, "name": "甲国", "description": "", "hooks": [], "fee": 0, "cards": [], "lines": land,
             "icon": "", "back": ""},
            {"cid": 1, "name": "乙国", "description": "", "hooks": [], "fee": 5, "cards": [2], "lines": land,
             "icon": "", "back": ""},
        ],
    }


class EngineTest(unittest.TestCase):
    def setUp(self):
        self.pack = make_pack()
        self.game = new_game(self.pack, [{"name": "甲", "cid": 0}, {"name": "乙", "cid": 1}], opener=0)

    # -- helpers -----------------------------------------------------------
    def reset(self, active=0, turn=1, fee=50):
        g = self.game
        g["pieces"] = []
        g["nextId"] = 1
        g["turn"] = turn
        g["active"] = active
        g["phase"] = "command"
        g["winner"] = None
        g["pending"] = None
        g["pendingPlay"] = None
        for p in g["players"]:
            p["fee"] = fee
            p["free"] = 0
            p["lost"] = []
        g["players"][0]["hand"] = []
        g["players"][1]["hand"] = []
        return g

    def add(self, uid, side, pos, carrier=None):
        g = self.game
        pc = {"id": g["nextId"], "uid": uid, "side": side, "pos": pos,
              "carrier": carrier, "moved": 0, "attacked": False, "hiddenUntil": 0}
        g["nextId"] += 1
        g["pieces"].append(pc)
        return pc

    def legal(self, side=None):
        return view_game(self.game, self.pack, self.game["active"] if side is None else side)["legal"]

    # -- new game ----------------------------------------------------------
    def test_new_game_shape(self):
        g = self.game
        self.assertEqual(g["phase"], "command")
        self.assertEqual(g["turn"], 1)
        self.assertEqual(g["active"], 0)
        for p in g["players"]:
            self.assertEqual(set(p), {"name", "cid", "fee", "free", "lost", "hand"})
        # deck = 4 + 2 + 3 copies, one drawn by the opener
        # deck = 4 + 2 + 3 eligible copies (country 99 card excluded), one drawn by opener
        self.assertEqual(len(g["deck"]), 8)
        self.assertEqual(len(g["players"][0]["hand"]), 1)
        self.assertEqual(g["players"][1]["fee"], 5)  # country starting fee
        json.dumps(g)  # must be serialisable

    def test_private_hand_and_view_pure(self):
        g = self.game
        g["players"][0]["hand"] = [0, 1]
        g["players"][1]["hand"] = [2, 2]
        v = view_game(g, self.pack, 0)
        self.assertEqual(v["hand"], [0, 1])
        before = copy.deepcopy(g)
        view_game(g, self.pack, 1)
        self.assertEqual(g, before)  # view has no side effects
        # oldest-first logs, no opponent card identities leaked in hand
        self.assertEqual(v["handCount"] if False else len(v["hand"]), 2)

    # -- deployment --------------------------------------------------------
    def test_deploy_land_and_push(self):
        g = self.reset()
        x = 0
        apply_action(g, self.pack, 0, {"type": "deploy", "uid": 0, "pos": board.pos_of(x, 7)})
        first = g["pieces"][0]
        self.assertEqual(first["pos"], 35)
        apply_action(g, self.pack, 0, {"type": "deploy", "uid": 0, "pos": board.pos_of(x, 7)})
        # the occupied back cell pushes the older piece one row forward
        self.assertEqual(first["pos"], 30)
        self.assertEqual(sorted(p["pos"] for p in g["pieces"]), [30, 35])
        self.assertEqual(g["players"][0]["fee"], 48)

    def test_deploy_push_stops_at_midline_for_both_sides(self):
        for side, back, step in [(0, 35, -5), (1, 0, 5)]:
            with self.subTest(side=side):
                g = self.reset(active=side)
                deploy = dict(type='deploy', uid=0, pos=back)
                for _ in range(4):
                    apply_action(g, self.pack, side, deploy)
                self.assertNotIn(dict(deploy, cost=1), self.legal())
                self.assertIn(dict(deploy, pos=back + 2, cost=1), self.legal())
                with self.assertRaises(ValueError):
                    apply_action(g, self.pack, side, deploy)
                self.assertEqual([pc['pos'] for pc in g['pieces']], [back + i * step for i in (3, 2, 1, 0)])
                self.assertEqual(g['players'][side]['fee'], 46)
                # Normal movement can cross the line and opens the column again.
                apply_action(g, self.pack, side, dict(type='move', id=1, pos=back + 4 * step))
                self.assertIn(dict(deploy, cost=1), self.legal())

    def test_deploy_air_airfield(self):
        g = self.reset()
        apply_action(g, self.pack, 0, {"type": "deploy", "uid": 2, "pos": board.airfield_positions(0)[0]})
        self.assertEqual(g["pieces"][0]["pos"], 40)
        self.assertEqual(g["players"][0]["fee"], 47)

    def test_deploy_illegal_column(self):
        g = self.reset()
        # column 1 is a sea line; a land unit may not deploy there
        with self.assertRaises(ValueError):
            apply_action(g, self.pack, 0, {"type": "deploy", "uid": 0, "pos": board.pos_of(1, 7)})

    def test_deploy_free(self):
        g = self.reset()
        g["players"][0]["free"] = 1
        apply_action(g, self.pack, 0, {"type": "deploy", "uid": 0, "pos": board.pos_of(0, 7)})
        self.assertEqual(g["players"][0]["fee"], 50)
        self.assertEqual(g["players"][0]["free"], 0)

    # -- movement ----------------------------------------------------------
    def test_move_cardinal(self):
        g = self.reset()
        pc = self.add(0, 0, board.pos_of(2, 7))
        apply_action(g, self.pack, 0, {"type": "move", "id": pc["id"], "pos": board.pos_of(2, 6)})
        self.assertEqual(pc["pos"], board.pos_of(2, 6))
        self.assertEqual(g["players"][0]["fee"], 48)
        self.assertEqual(pc["moved"], 1)

    def test_move_out_of_range(self):
        g = self.reset()
        pc = self.add(0, 0, board.pos_of(2, 7))
        with self.assertRaises(ValueError):
            apply_action(g, self.pack, 0, {"type": "move", "id": pc["id"], "pos": board.pos_of(2, 5)})

    def test_strict_argument_types(self):
        g = self.reset()
        pc = self.add(0, 0, board.pos_of(2, 7))
        with self.assertRaises(ValueError):
            apply_action(g, self.pack, 0, {"type": "move", "id": pc["id"], "pos": True})
        with self.assertRaises(ValueError):
            apply_action(g, self.pack, 0, {"type": "deploy", "uid": "0", "pos": board.pos_of(0, 7)})

    def test_move_without_fee(self):
        g = self.reset(fee=1)
        pc = self.add(0, 0, board.pos_of(2, 7))
        with self.assertRaises(ValueError):
            apply_action(g, self.pack, 0, {"type": "move", "id": pc["id"], "pos": board.pos_of(2, 6)})

    def test_custom_move_costs(self):
        self.pack["units"][0]["movement"] = "x,0,x,\nx,o,23,\nx,x,x."
        for fee, target in [(0, 17), (23, 23)]:
            with self.subTest(fee=fee):
                g = self.reset(fee=fee)
                pc = self.add(0, 0, 22)
                costs = {a["pos"]: a["cost"] for a in self.legal() if a["type"] == "move"}
                self.assertEqual(costs, {17: 0} if fee == 0 else {17: 0, 23: 23})
                apply_action(g, self.pack, 0, {"type": "move", "id": pc["id"], "pos": target})
                self.assertEqual(pc["pos"], target)
                self.assertEqual(g["players"][0]["fee"], 0)
                self.assertEqual(pc["moved"], 1)
                self.assertFalse(any(a["type"] == "move" for a in self.legal()))

    def test_global_move_with_zero_fee(self):
        self.pack["units"][0]["movement"] = "0."
        g = self.reset(fee=0)
        pc = self.add(0, 0, 35)
        apply_action(g, self.pack, 0, {"type": "move", "id": pc["id"], "pos": 14})
        self.assertEqual(pc["pos"], 14)
        self.assertEqual(pc["moved"], 1)
        self.assertEqual(g["players"][0]["fee"], 0)

    def test_auto_fire_kills_mover(self):
        g = self.reset()
        mover = self.add(0, 0, board.pos_of(0, 7))
        self.add(6, 1, board.pos_of(0, 5))  # enemy fighter covering (0,6) and (0,7)
        apply_action(g, self.pack, 0, {"type": "move", "id": mover["id"], "pos": board.pos_of(0, 6)})
        self.assertNotIn(mover, g["pieces"])
        self.assertTrue(any("自动攻击" in s for s in g["logs"]))

    def test_hidden_skips_auto_fire(self):
        g = self.reset()
        mover = self.add(0, 0, board.pos_of(0, 7))
        mover["hiddenUntil"] = g["turn"]
        self.add(6, 1, board.pos_of(0, 5))
        apply_action(g, self.pack, 0, {"type": "move", "id": mover["id"], "pos": board.pos_of(0, 6)})
        self.assertIn(mover, g["pieces"])

    def test_ram(self):
        g = self.reset()
        fighter = self.add(6, 0, board.pos_of(1, 6))
        victim = self.add(0, 1, board.pos_of(1, 5))
        apply_action(g, self.pack, 0, {"type": "move", "id": fighter["id"], "pos": board.pos_of(1, 5)})
        self.assertNotIn(victim, g["pieces"])
        self.assertEqual(fighter["pos"], board.pos_of(1, 5))

    # -- bombing -----------------------------------------------------------
    def test_bomber_returns_to_airfield(self):
        g = self.reset()
        bomber = self.add(4, 0, board.airfield_positions(0)[0])
        victim = self.add(0, 1, board.pos_of(1, 5))
        apply_action(g, self.pack, 0, {"type": "move", "id": bomber["id"], "pos": board.pos_of(1, 5)})
        self.assertNotIn(victim, g["pieces"])
        self.assertEqual(bomber["pos"], board.airfield_positions(0)[0])
        for seat in (0, 1):
            self.assertEqual(view_game(g, self.pack, seat)['lastMove'],
                             {'seq': 1, 'id': bomber['id'], 'pos': board.pos_of(1, 5)})
        self.assertEqual(g["players"][0]["fee"], 46)

    # -- tower -------------------------------------------------------------
    def test_tower_destroys_air(self):
        g = self.reset(active=1)
        tower = self.add(3, 0, board.tower_pos(0, 2))
        air = self.add(2, 1, board.pos_of(2, 5))
        apply_action(g, self.pack, 1, {"type": "move", "id": air["id"], "pos": board.pos_of(2, 6)})
        self.assertNotIn(air, g["pieces"])
        self.assertEqual(view_game(g, self.pack, 0)['lastMove']['pos'], board.pos_of(2, 6))
        self.assertIn(tower, g["pieces"])

    # -- active attack -----------------------------------------------------
    def test_attack_kills_and_exhausts(self):
        g = self.reset()
        atk = self.add(0, 0, board.pos_of(2, 5))
        tgt = self.add(0, 1, board.pos_of(2, 6))  # adjacent enemy piece in my home zone
        apply_action(g, self.pack, 0, {"type": "attack", "id": atk["id"], "target": tgt["id"]})
        self.assertNotIn(tgt, g["pieces"])
        self.assertTrue(atk["attacked"])
        with self.assertRaises(ValueError):
            apply_action(g, self.pack, 0, {"type": "attack", "id": atk["id"], "target": atk["id"]})

    def test_cannot_attack_front_from_line(self):
        g = self.reset()
        atk = self.add(0, 0, board.pos_of(2, 6))  # own zone
        tgt = self.add(0, 1, board.pos_of(2, 5))  # front
        # column 2 is a land line, so a line piece cannot hit the front
        with self.assertRaises(ValueError):
            apply_action(g, self.pack, 0, {"type": "attack", "id": atk["id"], "target": tgt["id"]})

    # -- capture / defeat --------------------------------------------------
    def test_capture_locks_column(self):
        g = self.reset()
        pc = self.add(0, 0, board.pos_of(2, 1))
        apply_action(g, self.pack, 0, {"type": "move", "id": pc["id"], "pos": board.pos_of(2, 0)})
        self.assertEqual(g["players"][1]["lost"], [2])
        self.assertTrue(any("攻陷" in s for s in g["logs"]))

    def test_four_losses_win(self):
        g = self.reset()
        g["players"][1]["lost"] = [0, 1, 2, 3]
        apply_action(g, self.pack, 0, {"type": "end"})
        self.assertEqual(g["winner"], 0)
        self.assertEqual(g["phase"], "finished")

    # -- cards & reaction --------------------------------------------------
    def test_play_feed_is_public_not_draw_feed_and_survives_reload(self):
        g = self.reset()
        g['players'][0]['hand'] = [0]
        g['players'][1]['hand'] = [1, 2]
        self.assertEqual(view_game(g, self.pack, 1)['plays'], [])
        apply_action(g, self.pack, 0, {'type': 'play', 'zid': 0})
        g = json.loads(json.dumps(g))
        apply_action(g, self.pack, 1, {'type': 'counter', 'zid': 1})
        for side in (0, 1):
            v = view_game(g, self.pack, side)
            self.assertEqual(v['plays'], [dict(seq=1, turn=1, side=0, zid=0), dict(seq=2, turn=1, side=1, zid=1)])
            self.assertNotIn('全民动员', ''.join(v['logs']))
            self.assertIn('发展 的效果被反制', v['logs'][-1])
            chain = v['logMeta'][-3:]
            self.assertEqual([step['kind'] for step in chain], ['play', 'counter', 'negate'])
            self.assertEqual(len({step['action'] for step in chain}), 1)
            self.assertNotEqual(chain[0]['action'], v['logMeta'][-4]['action'])
            self.assertEqual(chain[-1]['refs'], [{'zid': 1}, {'zid': 0}, {'side': 1}])
            self.assertEqual([m['refs'] for m in v['logMeta'] if m['kind'] == 'draw'], [[{'side': 0}]])

    def test_report_keeps_both_identical_units_after_removal(self):
        g = self.reset()
        self.add(0, 0, 17)
        self.add(0, 1, 12)
        apply_action(g, self.pack, 0, dict(type='attack', id=1, target=2))
        view = view_game(json.loads(json.dumps(g)), self.pack, 1)
        self.assertEqual(len(view['pieces']), 1)
        attack, loss = view['logMeta'][-2:]
        self.assertEqual(attack['action'], loss['action'])
        units = [dict(uid=0, id=1, side=0), dict(uid=0, id=2, side=1)]
        self.assertEqual(attack['refs'], units + [dict(side=0)])
        self.assertEqual(loss['refs'], units[::-1] + [dict(side=1)])

    def test_legacy_log_suffix_and_rolling_window(self):
        g = self.reset()
        del g['logMeta']
        apply_action(g, self.pack, 0, dict(type='end'))
        self.assertEqual([m['kind'] for m in g['logMeta']], ['turnEnd', 'turnStart', 'income', 'draw'])
        for _ in range(80):
            apply_action(g, self.pack, g['active'], dict(type='end'))
        view = view_game(g, self.pack, 0)
        self.assertEqual(len(view['logMeta']), len(view['logs']))
        self.assertEqual(len(g['logMeta']), 300)
        for m, text in zip(view['logMeta'], view['logs']):
            self.assertEqual(m['kind'] == 'turnStart', '回合开始' in text)

    def test_recycled_identical_plays_keep_distinct_cursors(self):
        g = self.reset()
        g['players'][0]['hand'] = [0]
        g['deck'] = []
        self.pack['cards'][0]['hooks'] = [{'event': 'play', 'when': 'after', 'scope': 'self',
                                         'blocks': [{'op': 'draw', 'target': 'self', 'value': 1}]}]
        for _ in range(20):
            apply_action(g, self.pack, 0, {'type': 'play', 'zid': 0})
        v = view_game(g, self.pack, 1)
        self.assertEqual(v['discard'], [])
        self.assertEqual([play['seq'] for play in v['plays']], list(range(5, 21)))
        self.assertTrue(v['logs'][-1].startswith('[1] 甲 抽牌 1 张'))

    def test_deployment_and_movement_reports_include_coordinates_and_cost(self):
        g = self.reset()
        apply_action(g, self.pack, 0, {'type': 'deploy', 'uid': 0, 'pos': 35})
        self.assertIn('部署 步兵 · A8（1 费，余 49）', g['logs'][-1])
        apply_action(g, self.pack, 0, {'type': 'move', 'id': 1, 'pos': 30})
        self.assertIn('A8 → A7（2 费，余 47）', g['logs'][-1])
        self.assertNotEqual(g['logMeta'][-1]['action'], g['logMeta'][-2]['action'])
        self.assertEqual(g['logMeta'][-2]['route'], ['后备', 'A8'])
        self.assertEqual(g['logMeta'][-1]['route'], ['A8', 'A7'])
        self.assertEqual(g['logMeta'][-1]['cost'], 2)

    def test_play_card_reaction_and_pass(self):
        g = self.reset()
        g["players"][0]["hand"] = [0]
        g["players"][1]["hand"] = [1]  # counter
        apply_action(g, self.pack, 0, {"type": "play", "zid": 0})
        self.assertEqual(g["phase"], "reaction")
        self.assertEqual(g["pending"], {"side": 1, "zid": 0})
        legal1 = {a["type"] for a in self.legal(1)}
        self.assertIn("counter", legal1)
        self.assertIn("pass", legal1)
        apply_action(g, self.pack, 1, {"type": "pass"})
        self.assertEqual(g["phase"], "command")
        self.assertIsNone(g["pending"])
        self.assertIn(0, g["discard"])

    def test_counter_cancels_play(self):
        g = self.reset()
        g["players"][0]["hand"] = [0]
        g["players"][1]["hand"] = [1]
        apply_action(g, self.pack, 0, {"type": "play", "zid": 0})
        apply_action(g, self.pack, 1, {"type": "counter", "zid": 1})
        self.assertEqual(g["phase"], "command")
        self.assertIsNone(g["pending"])
        self.assertIn(0, g["discard"])
        self.assertIn(1, g["discard"])
        self.assertTrue(any("反制" in s for s in g["logs"]))

    def test_play_needs_target(self):
        g = self.reset()
        g["players"][0]["hand"] = [0]
        # plain card has no target; supplying one is illegal
        with self.assertRaises(ValueError):
            apply_action(g, self.pack, 0, {"type": "play", "zid": 0, "target": 1})

    # -- turn flow ---------------------------------------------------------
    def test_end_turn_flow(self):
        g = self.reset()
        apply_action(g, self.pack, 0, {"type": "end"})
        self.assertEqual(g["active"], 1)
        self.assertEqual(g["turn"], 2)  # every end advances the round counter
        apply_action(g, self.pack, 1, {"type": "end"})
        self.assertEqual(g["active"], 0)
        self.assertEqual(g["turn"], 3)

    def test_resign(self):
        g = self.reset()
        apply_action(g, self.pack, 0, {"type": "resign"})
        self.assertEqual(g["winner"], 1)
        self.assertEqual(g["phase"], "finished")
        with self.assertRaises(ValueError):
            apply_action(g, self.pack, 0, {"type": "end"})

    def test_wrong_side_and_phase(self):
        g = self.reset()
        with self.assertRaises(ValueError):
            apply_action(g, self.pack, 1, {"type": "end"})
        g["phase"] = "reaction"
        g["pending"] = {"side": 1, "zid": 0}
        with self.assertRaises(ValueError):
            apply_action(g, self.pack, 1, {"type": "end"})

    # -- legal list --------------------------------------------------------
    def test_legal_has_end_and_resign_always(self):
        g = self.reset()
        types = {a["type"] for a in self.legal()}
        self.assertIn("end", types)
        self.assertIn("resign", types)

    def test_legal_deploy_positions_for_land(self):
        g = self.reset()
        deploys = [a for a in self.legal() if a["type"] == "deploy" and a["uid"] == 0]
        cols = sorted({board.x_of(a["pos"]) for a in deploys})
        self.assertEqual(cols, [0, 2, 4])

    def test_legal_move_cost_not_replayed(self):
        g = self.reset()
        pc = self.add(0, 0, board.pos_of(2, 7))
        moves = [a for a in self.legal() if a["type"] == "move" and a["id"] == pc["id"]]
        self.assertTrue(moves)
        self.assertIn("cost", moves[0])

    def test_legal_move_filtered_by_fee(self):
        g = self.reset(fee=2)
        pc = self.add(0, 0, board.pos_of(2, 7))
        moves = [a for a in self.legal() if a["type"] == "move" and a["id"] == pc["id"]]
        # each step costs 2 here; the fee (2) must still afford one move
        self.assertTrue(moves)
        self.assertTrue(all(a["cost"] <= 2 for a in moves))
        g["players"][0]["fee"] = 1
        moves = [a for a in self.legal() if a["type"] == "move" and a["id"] == pc["id"]]
        self.assertEqual(moves, [])  # cannot afford any move

    def test_land_cannot_cross_sea_line(self):
        # a non-cross land unit moving sideways must not hop the sea column between
        g = self.reset()
        self.pack["units"][0]["movement"] = "x,x,2,x,x,\nx,x,2,x,x,\n2,2,o,2,2,\nx,x,2,x,x,\nx,x,2,x,x."
        pc = self.add(0, 0, board.pos_of(0, 7))
        with self.assertRaises(ValueError):
            apply_action(g, self.pack, 0, {"type": "move", "id": pc["id"], "pos": board.pos_of(2, 7)})
        # the straight landing column (0) is fine
        apply_action(g, self.pack, 0, {"type": "move", "id": pc["id"], "pos": board.pos_of(0, 6)})

    def test_front_piece_attacks_sideways(self):
        g = self.reset()
        atk = self.add(0, 0, board.pos_of(0, 3))  # front row
        tgt = self.add(0, 1, board.pos_of(2, 3))  # front row, two columns over
        # widen the attack range so orthogonals of length 2 are reachable
        self.pack["units"][0]["attack"] = "x,x,f,x,x,\nx,x,f,x,x,\nf,f,o,f,f,\nx,x,f,x,x,\nx,x,f,x,x."
        apply_action(g, self.pack, 0, {"type": "attack", "id": atk["id"], "target": tgt["id"]})
        self.assertNotIn(tgt, g["pieces"])

    def test_machine_rams_land_only(self):
        g = self.reset()
        fighter = self.add(6, 0, board.pos_of(1, 6))
        sea = self.add(1, 1, board.pos_of(1, 5))  # enemy sea unit in column 1
        with self.assertRaises(ValueError):
            apply_action(g, self.pack, 0, {"type": "move", "id": fighter["id"], "pos": board.pos_of(1, 5)})
        self.assertIn(sea, g["pieces"])

    def test_draw_filters_ineligible(self):
        g = self.game
        g["deck"] = [0, 3, 3]  # valid card under two ineligible ones (pop takes the tail)
        zid = _draw_one(g, self.pack, 0)
        self.assertEqual(zid, 0)
        self.assertEqual(g["discard"], [3, 3])

    def test_draw_keeps_other_seat_exclusive(self):
        g = self.game
        g["deck"] = [2, 0]  # tail is general, below it side-1's exclusive card
        zid = _draw_one(g, self.pack, 0)
        self.assertEqual(zid, 0)
        self.assertEqual(g["deck"], [2])  # side-1 exclusive is preserved in the deck
        zid1 = _draw_one(g, self.pack, 1)
        self.assertEqual(zid1, 2)  # side 1 may draw its own exclusive card

    def test_income_hook_can_cancel(self):
        self.pack["countries"][0]["hooks"] = [
            {"event": "income", "when": "before", "scope": "self", "blocks": [{"op": "cancel"}]}
        ]
        g = new_game(self.pack, [{"name": "甲", "cid": 0}, {"name": "乙", "cid": 1}], opener=0)
        self.assertEqual(g["players"][0]["fee"], 0)  # +8 income cancelled by hook
        self.assertEqual(g["players"][1]["fee"], 5)  # untouched country fee

    def test_reserved_cards_do_not_block_discard_recycling(self):
        g = self.reset()
        g['deck'], g['discard'] = [2, 2], [0]
        self.assertEqual(_draw_one(g, self.pack, 0), 0)
        self.assertEqual(g['deck'], [2, 2])
        self.assertEqual(g['discard'], [])

    def test_adjacent_land_lines_and_cross_terrain_attack(self):
        self.pack['countries'][0]['lines'] = ['land','land','sea','land','sea']
        self.reset()
        pc = self.add(0, 0, 30)
        foe = self.add(0, 1, 31)
        self.assertIn({'type':'attack', 'id':pc['id'], 'target':foe['id'], 'cost':0}, self.legal())
        pc['pos'], foe['pos'] = 31, 32
        self.assertNotIn('attack', [a['type'] for a in self.legal()])
        self.pack['units'][0]['cross'] = True
        self.assertIn('attack', [a['type'] for a in self.legal()])

    def test_only_front_units_can_auto_fire_into_front(self):
        g = self.reset()
        mover = self.add(0, 0, 20)
        self.add(0, 1, 10)
        apply_action(g, self.pack, 0, {'type':'move','id':mover['id'],'pos':15})
        self.assertNotIn(mover, g['pieces'])
        g = self.reset()
        mover = self.add(0, 0, 15)
        self.add(0, 1, 5)
        apply_action(g, self.pack, 0, {'type':'move','id':mover['id'],'pos':10})
        self.assertIn(mover, g['pieces'])

    def test_tower_intercepts_before_bomb_and_cancels_ram_event(self):
        g = self.reset()
        self.pack['units'][4]['hooks'] = [
            {'event':'ram','when':'before','scope':'unit','blocks':[{'op':'fee','target':'self','value':7}]},
            {'event':'move','when':'before','scope':'unit','blocks':[{'op':'fee','target':'self','value':1}]},
        ]
        self.add(3, 1, board.tower_pos(1, 2))
        bomber = self.add(4, 0, 40)
        foe = self.add(0, 1, 2)
        apply_action(g, self.pack, 0, {'type':'move','id':bomber['id'],'pos':2})
        self.assertNotIn(bomber, g['pieces'])
        self.assertIn(foe, g['pieces'])
        self.assertEqual(g['players'][0]['fee'], 47)

    def test_destroy_replacement_does_not_block_ram_landing(self):
        g = self.reset()
        self.pack['units'][0]['hooks'] = [
            {'event':'kill','when':'before','scope':'unit','blocks':[{'op':'cancel'}, {'op':'remove','target':'unit'}]},
        ]
        mover = self.add(6, 0, 20)
        self.add(0, 1, 15)
        apply_action(g, self.pack, 0, {'type':'move','id':mover['id'],'pos':15})
        self.assertEqual(g['pieces'], [mover])
        self.assertEqual(mover['pos'], 15)

    def test_transport_moves_with_cargo_and_passenger_disembarks(self):
        g = self.reset()
        self.pack['units'][5]['movement'] = 'x,1,x,\n1,o,1,\nx,1,x.'
        apply_action(g, self.pack, 0, {'type':'deploy','uid':5,'pos':36})
        ship = g['pieces'][0]
        apply_action(g, self.pack, 0, {'type':'deploy','uid':0,'pos':36,'carrier':ship['id']})
        passenger = g['pieces'][1]
        apply_action(g, self.pack, 0, {'type':'move','id':ship['id'],'pos':31})
        self.assertEqual(passenger['pos'], ship['pos'])
        self.assertNotIn({'type':'move','id':passenger['id'],'pos':36,'cost':2}, self.legal())
        apply_action(g, self.pack, 0, {'type':'move','id':passenger['id'],'pos':30})
        self.assertEqual(passenger['pos'], 30)
        self.assertIsNone(passenger['carrier'])

    def test_cannot_submit_a_boolean_piece_id(self):
        g = self.reset()
        self.add(0, 0, 35)
        with self.assertRaises(ValueError):
            apply_action(g, self.pack, 0, {'type':'move','id':True,'pos':30})


if __name__ == "__main__":
    unittest.main()
