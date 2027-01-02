"""Scenarios for the manuscript nations, through the same commands as both clients."""
import json
import unittest
from pathlib import Path

from warflag.engine import new_game, apply_action, view_game


class Nations(unittest.TestCase):
    def start(self, first, second):
        self.pack = json.loads((Path(__file__).parents[1] / 'docs/other/默认规则.pack.json').read_text('utf8'))
        self.g = new_game(self.pack, [dict(name='甲', cid=first), dict(name='乙', cid=second)], opener=0)
        self.a, self.b = self.g['players']
        self.g['deck'] = [0] * 20
        for p in (self.a, self.b):
            p['hand'] = [z for z in p['hand'] if z >= 9]

    def act(self, kind, **args):
        apply_action(self.g, self.pack, self.g['active'], dict(type=kind, **args))

    def decide(self, index=0):
        side = self.g['choices'][0]['side']
        apply_action(self.g, self.pack, side, dict(type='decide', index=index))

    def view(self, side=0):
        return view_game(self.g, self.pack, side)

    def piece(self, uid, side, pos):
        pid = self.g['nextId']
        self.g['nextId'] += 1
        self.g['pieces'].append(dict(uid=uid, side=side, pos=pos, id=pid, carrier=None,
                                     moved=0, attacked=False, hiddenUntil=0))
        return pid

    def test_policy_choice_private_serializable_and_aid_per_piece(self):
        self.start(0, 3)
        self.assertEqual(self.view()['decision']['options'], [])
        self.assertEqual(len(self.view(1)['decision']['options']), 2)
        for side, cmd in [(0, dict(type='end')), (0, dict(type='decide', index=1)),
                          (1, dict(type='decide', index=-1)), (1, dict(type='decide', index=7))]:
            with self.assertRaises(ValueError):
                apply_action(self.g, self.pack, side, cmd)
        self.decide()
        self.assertEqual(json.loads(json.dumps(self.g)), self.g)
        self.decide()  # first discard gives enough to play the second
        self.decide()
        steps = self.view()['logMeta']
        self.assertNotEqual(next(s['action'] for s in steps if s['kind'] == 'discard'),
                            next(s['action'] for s in steps if s['kind'] == 'play'))
        self.assertEqual(self.a['aid'], 1)
        self.assertEqual(self.b['fee'], 0)
        self.act('deploy', uid=0, pos=35)
        self.act('move', id=1, pos=30)
        self.assertEqual(self.a['fee'], 8)
        self.act('end')
        self.assertEqual(self.b['hand'].count(20), 2)
        self.act('discard', zid=20)
        self.act('play', zid=20)
        self.act('end')
        self.assertEqual(self.a['aid'], 0)
        self.decide(1)
        self.decide()
        self.assertEqual(len(self.view(1)['decision']['options']), 1)  # sanctions do not stack
        self.decide()
        self.assertIn(dict(type='deploy', uid=0, pos=35, cost=2), self.view()['legal'])
        self.act('end')
        self.assertEqual((self.a['fee'], self.b['fee']), (14, 23))

    def test_bond_shortfalls_settle_separately(self):
        for balance, left, drops in [(4, 0, 0), (3, 1, 1), (2, 0, 1), (0, 0, 2)]:
            with self.subTest(balance=balance):
                self.start(3, 0)
                self.a['hand'].append(20)
                self.act('play', zid=20)
                self.act('play', zid=20)
                self.act('end')
                for _ in range(3):
                    self.decide()
                self.b['fee'] = balance
                self.act('end')
                self.assertEqual((self.b['fee'], self.a['hand'].count(25)), (left, drops))

    def test_research_free_sorties_and_area_damage(self):
        self.start(3, 1)
        self.a['fee'] = 240
        with self.assertRaises(ValueError):
            self.act('deploy', uid=14, pos=40)
        self.act('play', zid=24)
        self.act('deploy', uid=14, pos=40)
        self.piece(0, 1, 15)
        self.piece(0, 0, 21)
        self.piece(0, 1, 19)  # no wrapping at row boundary
        self.act('move', id=1, pos=20)
        self.assertEqual([pc['pos'] for pc in self.g['pieces']], [40, 19])
        self.assertEqual(self.a['fee'], 40)
        with self.assertRaises(ValueError):
            self.act('deploy', uid=14, pos=41)
        for remaining in [0, 10]:
            self.act('end')
            for _ in range(3):
                self.decide()
            self.act('end')
            before = self.a['fee']
            self.act('move', id=1, pos=0)
            self.assertEqual(before - self.a['fee'], remaining)

    def test_airdrop_and_permanent_income(self):
        self.start(3, 0)
        self.a['hand'].append(25)
        self.act('play', zid=23)
        self.act('deploy', uid=0, pos=36)
        self.act('play', zid=25, target=1)
        self.assertNotIn('B1', self.view()['decision']['options'])
        cells = self.view()['decision']['dropCells']
        self.assertNotIn('dropCells', self.view(1)['decision'])
        self.assertNotIn(36, cells)  # occupied
        self.assertNotIn(1, cells)  # enemy territory
        self.decide(cells.index(19))
        self.assertEqual(self.g['pieces'][0]['pos'], 19)
        self.act('end')
        for _ in range(3):
            self.decide()
        before = self.a['fee']
        self.act('end')
        self.assertEqual(self.a['fee'] - before, 12)

    def test_bushido_recruit_and_wager(self):
        self.start(0, 2)
        self.act('deploy', uid=0, pos=35)
        self.assertEqual(self.view()['prices']['9'], 1)
        self.act('play', zid=9)
        self.act('deploy', uid=2, pos=37)
        self.assertEqual((self.a['deployed'], self.a['fee']), (2, 3))
        self.act('play', zid=10)
        self.decide()
        self.act('skill', id=1)
        with self.assertRaises(ValueError):
            self.act('skill', id=1)
        self.act('move', id=1, pos=25)
        self.act('end')
        self.act('end')
        self.assertTrue({3, 11, 12} <= set(self.a['hand']))
        self.act('play', zid=12)
        before = self.a['fee']
        self.act('play', zid=11)
        self.decide(2)
        self.act('end')
        self.assertEqual(before - self.a['fee'], 3)
        self.assertEqual(self.b['hand'].count(2), 3)
        self.assertIn(dict(type='deploy', uid=0, pos=1, cost=2), self.view(1)['legal'])

    def test_recruit_caps_each_branch_even_when_infantry_is_free(self):
        self.start(0, 2)
        self.a['fee'] = 50
        self.act('play', zid=9)
        for uid, pos in [(0, 35), (1, 37), (5, 36), (6, 38), (8, 40), (7, 41)]:
            self.act('deploy', uid=uid, pos=pos)
        self.assertEqual(self.a['fee'], 50 - (0 + 1 + 3 + 2 + 9 + 7))
        self.act('move', id=5, pos=15)  # reopen an airport slot
        self.assertFalse(any(a['type'] == 'deploy' for a in self.view()['legal']))
        for uid, pos in [(0, 39), (5, 36), (7, 40)]:
            with self.assertRaises(ValueError):
                self.act('deploy', uid=uid, pos=pos)
        self.act('end')
        self.act('end')
        self.assertIn(dict(type='deploy', uid=0, pos=39, cost=0), self.view()['legal'])
        self.assertEqual(self.a['quota'], {'land': 2, 'sea': 2, 'air': 2})

    def test_kamikaze_optional_and_only_nearby(self):
        self.start(1, 0)
        tank = self.piece(1, 0, 20)
        target = self.piece(0, 1, 15)
        self.piece(0, 0, 19)
        self.act('attack', id=tank, target=target)
        self.assertEqual(len(self.view(1)['decision']['options']), 2)
        self.decide()
        self.assertEqual(self.b['marks']['本轮已反击'], 1)
        self.assertEqual([pc['pos'] for pc in self.g['pieces']], [19])

    def test_fighter_only_attacks_aircraft(self):
        self.start(1, 2)
        fighter = self.piece(8, 0, 21)
        air = [u['uid'] for u in self.pack['units'] if u['branch'] == 'air']
        self.assertCountEqual(self.pack['units'][8]['targets'], air)
        targets = [self.piece(uid, 1, pos) for uid, pos in zip(air, [15, 16, 17])]
        for uid, pos in [(0, 20), (5, 22)]:
            victim = self.piece(uid, 1, pos)
            with self.assertRaises(ValueError):
                self.act('attack', id=fighter, target=victim)
        self.assertCountEqual([a['target'] for a in self.view()['legal'] if a['type'] == 'attack'], targets)
        self.act('attack', id=fighter, target=targets[1])
        self.assertNotIn(targets[1], [pc['id'] for pc in self.g['pieces']])

    def test_fighter_auto_fire_also_requires_aircraft(self):
        for uid in (0, 8):
            with self.subTest(uid=uid):
                self.start(1, 2)
                self.piece(8, 1, 15)
                mover = self.piece(uid, 0, 25)
                self.act('move', id=mover, pos=20)
                self.assertEqual(any(pc['id'] == mover for pc in self.g['pieces']), uid == 0)

    def test_only_a_fallen_aircraft_can_retaliate_against_aircraft(self):
        for uid in (0, 5, 8):
            with self.subTest(uid=uid):
                self.start(1, 0)
                # Give the attacker unrestricted targets to isolate the retaliation filter.
                self.pack['units'][8]['targets'] = []
                fighter = self.piece(8, 0, 20)
                target = self.piece(uid, 1, 15)
                self.piece(0, 0, 16)
                self.act('attack', id=fighter, target=target)
                labels = ' '.join(self.view(1)['decision']['options'])
                self.assertIn('步兵', labels)
                self.assertEqual('战斗机' in labels, uid == 8)
                self.assertFalse(any(a.get('id') == fighter for a in self.view()['legal']))
                self.decide(len(self.view(1)['decision']['options']) - 1)
                self.assertFalse(any(a.get('id') == fighter for a in self.view()['legal']))

    def test_japan_fifth_line_grace_ends_after_four_own_turns(self):
        self.start(1, 0)
        self.b['lost'] = [0, 1, 2, 3]
        self.piece(0, 1, 25)
        pid = self.piece(0, 0, 9)
        self.act('move', id=pid, pos=4)
        self.assertEqual(self.b['grace'], 4)
        for i in range(8):
            self.assertIsNone(self.g['winner'])
            self.act('end')
        self.assertEqual(self.g['winner'], 0)

    def test_germany_income_blitz_and_reinforcement(self):
        self.start(1, 0)
        self.assertEqual(self.a['fee'], 10)
        self.act('play', zid=13)
        self.act('deploy', uid=0, pos=35)
        self.act('move', id=1, pos=30)
        self.act('move', id=1, pos=25)
        sub = self.piece(6, 0, 6)
        self.act('move', id=sub, pos=1)
        self.act('end')
        self.assertEqual(self.g['active'], 0)
        self.decide()
        self.assertEqual(self.g['active'], 1)
        self.assertEqual(sum(pc['uid'] == 6 for pc in self.g['pieces']), 2)
        self.assertNotIn(16, self.a['hand'])
        self.act('end')
        self.assertEqual(self.a['fee'], 24)
        self.assertEqual(self.a['hand'].count(16), 1)

    def test_german_towers_camp_and_target_rules(self):
        self.start(1, 0)
        self.a['fee'] = 12  # Towers + facility + tank + tactic; test the cap, not affordability.
        self.act('play', zid=14)
        self.assertEqual(len(self.g['pieces']), 3)
        self.act('play', zid=15)
        self.decide()
        self.assertEqual(self.g['pieces'][-1]['uid'], 9)
        self.piece(6, 1, 11)
        pid = self.piece(0, 1, 12)
        with self.assertRaises(ValueError):
            self.act('play', zid=16, target=pid)
        self.act('deploy', uid=1, pos=37)
        self.assertEqual([a['target'] for a in self.view()['legal'] if a.get('zid') == 16], [pid])
        self.act('play', zid=16, target=pid)
        self.assertFalse(any(pc['id'] == pid for pc in self.g['pieces']))

    def test_soviet_ice_plan_and_last_line(self):
        self.start(2, 1)
        self.assertEqual(self.view()['players'][0]['lines'], ['land'] * 5)
        self.act('play', zid=17)
        self.decide(2)
        self.act('deploy', uid=1, pos=36)
        self.act('deploy', uid=2, pos=37)
        self.assertEqual(self.a['fee'], 5)
        self.act('play', zid=18)
        self.decide(4)
        self.act('end')
        attacker = self.piece(0, 1, 29)
        with self.assertRaises(ValueError):
            self.act('move', id=attacker, pos=34)
        self.a['lost'] = [0, 1, 2, 3]
        self.act('move', id=attacker, pos=34)
        self.act('end')
        self.assertIsNone(self.g['winner'])
        self.assertEqual(self.a['fee'], 16)
        self.assertEqual(self.view()['players'][0]['lines'][0], 'sea')

    def test_soviet_upgrades_only_on_first_two_deployments(self):
        self.start(1, 2)
        pid = self.piece(1, 0, 7)
        self.act('move', id=pid, pos=2)
        self.decide()  # infantry
        self.act('end')
        self.b['fee'] = 50
        self.act('deploy', uid=1, pos=1)  # tank uses the first slot
        with self.assertRaises(ValueError):
            self.act('deploy', uid=0, pos=3)
        self.act('deploy', uid=10, pos=3)
        self.assertEqual(self.b['reserves'], 0)
        with self.assertRaises(ValueError):
            self.act('deploy', uid=10, pos=4)
        self.act('deploy', uid=0, pos=4)
        self.b['reserves'] = 1  # independent five-death bonus
        self.act('deploy', uid=10, pos=1)
        self.assertEqual(self.b['reserves'], 0)
        self.act('end')
        self.act('end')
        self.act('deploy', uid=10, pos=3)
        self.act('deploy', uid=10, pos=4)
        self.assertEqual(self.b['reserves'], 0)

    def test_soviet_loss_three_upgrade_and_winter(self):
        self.start(1, 2)
        self.b['lost'] = [0, 1]
        pid = self.piece(1, 0, 7)
        self.piece(0, 1, 10)
        self.act('move', id=pid, pos=2)
        self.assertIn(19, self.b['hand'])
        self.decide()
        self.act('end')
        self.act('deploy', uid=10, pos=3)
        self.act('play', zid=19)
        self.assertEqual([pc['uid'] for pc in self.g['pieces']], [0, 10])
        self.act('end')
        self.assertEqual(self.view()['players'][0]['lines'], ['land'] * 5)
        self.act('deploy', uid=0, pos=35)
        self.assertIn(dict(type='move', id=4, pos=30, cost=1), self.view()['legal'])
