"""Alternating responses preserve a paid, targeted tactical play."""
import json
import unittest
from pathlib import Path

from warflag.engine import apply_action, new_game, view_game


class CounterChainTest(unittest.TestCase):
    def setUp(self):
        path = Path(__file__).resolve().parents[1] / 'docs' / 'other' / '默认规则.pack.json'
        self.pack = json.loads(path.read_text(encoding='utf-8'))
        cards = {c['name']: c['zid'] for c in self.pack['cards']}
        self.advance, self.counter = cards['前进'], cards['反制']
        self.game = new_game(self.pack, [dict(name=n, cid=0) for n in '甲乙'], opener=0)
        self.a, self.b = self.game['players']
        self.a.update(fee=20, hand=[self.advance, self.counter])
        self.b.update(fee=20, hand=[self.counter, self.counter])
        tank = next(u['uid'] for u in self.pack['units'] if u['name'] == '轻型坦克')
        self.act(0, 'deploy', uid=tank, pos=35)
        self.tank = self.game['pieces'][0]
        self.act(0, 'play', zid=self.advance, target=self.tank['id'])

    def act(self, side, kind, **fields):
        apply_action(self.game, self.pack, side, dict(type=kind, **fields))

    def respond(self, side):
        self.act(side, 'counter', zid=self.counter)

    def test_pass_after_two_counters_restores_targeted_effect_once(self):
        self.respond(1)
        view = view_game(self.game, self.pack, 0)
        self.assertEqual(view['pending'], dict(side=0, zid=self.counter, original=self.advance,
                                               depth=1, target=self.tank['id']))
        self.assertEqual({a['type'] for a in view['legal']}, {'pass', 'counter', 'resign'})
        with self.assertRaises(ValueError):
            self.respond(1)
        with self.assertRaises(ValueError):
            self.act(1, 'pass')
        self.respond(0)
        self.assertEqual(self.tank['pos'], 35)
        self.act(1, 'pass')
        self.assertEqual(self.tank['pos'], 30)
        self.assertEqual((self.a['fee'], self.b['fee']), (15, 18))
        self.assertEqual(self.game['discard'], [self.advance, self.counter, self.counter])
        self.assertEqual(self.game['phase'], 'command')
        self.assertIsNone(self.game['pendingPlay'])

    def test_third_counter_negates_original_without_another_window(self):
        for side in (1, 0, 1):
            self.respond(side)
        self.assertEqual(self.tank['pos'], 35)
        self.assertEqual(self.game['phase'], 'command')
        self.assertIsNone(self.game['pending'])
        self.assertEqual([m['kind'] for m in self.game['logMeta'][-2:]], ['negate', 'negate'])
        self.assertEqual((self.a['fee'], self.b['fee']), (15, 16))

    def test_unaffordable_response_does_not_pause(self):
        self.a['fee'] = 1
        self.respond(1)
        self.assertEqual(self.game['phase'], 'command')
        self.assertEqual(self.tank['pos'], 35)
        self.assertEqual(self.a['hand'], [self.counter])
