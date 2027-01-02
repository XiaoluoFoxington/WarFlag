"""Acceptance checks with the same pack, public commands and JSON boundary as a LAN match."""
from __future__ import annotations

import json
import random
import unittest

from warflag.engine import apply_action, new_game, view_game
from pathlib import Path
from warflag.rules import validate_pack


class Campaign(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pack = json.loads(Path(__file__).with_name('mechanics.json').read_text('utf8'))
        validate_pack(cls.pack)

    def setup_game(self, first, countries=(0, 0)):
        players = [{'name': f'指挥官{i}', 'cid': cid} for i, cid in enumerate(countries)]
        self.game = new_game(self.pack, players, opener=first)

    def move(self, side, **cmd):
        view = view_game(self.game, self.pack, side)
        available = [{k:v for k,v in act.items() if k != 'cost'} for act in view['legal']]
        self.assertIn(cmd, available)
        apply_action(self.game, self.pack, side, cmd)
        self.game = json.loads(json.dumps(self.game, ensure_ascii=False))
        return view_game(self.game, self.pack, side)

    def test_four_captures_both_directions_without_touching_private_state(self):
        for side in range(2):
            with self.subTest(side=side):
                self.setup_game(side)
                for col in range(4):
                    origin = col + (0 if side else 35)
                    unit = 2 if col%2 else 0
                    view = self.move(side, type='deploy', uid=unit, pos=origin)
                    piece = next(pc for pc in view['pieces'] if pc['pos']==origin)
                    for distance in (2,4,6,7):
                        target = origin + (5 if side else -5)*distance
                        view = self.move(side,type='move',id=piece['id'],pos=target)
                        if distance == 7:
                            self.assertEqual(view['players'][1-side]['lost'], list(range(col+1)))
                            self.assertFalse(view['players'][side]['lost'])
                            if col == 3:
                                break
                        self.move(side, type='end')
                        self.move(1-side, type='end')
                self.assertEqual(view['phase'], 'finished')
                self.assertEqual(view['winner'], side)
                self.assertEqual(view['legal'], [])
                self.assertEqual(view_game(self.game, self.pack, 1-side)['winner'], side)

    def test_commands_from_private_views_remain_playable_after_serialization(self):
        rng = random.Random(42)
        for countries in ((0,1), (1,2), (2,0)):
            self.setup_game(0, countries)
            for i in range(120):
                views = [view_game(self.game,self.pack,s) for s in (0,1)]
                self.assertEqual(views[0]['pieces'],views[1]['pieces'])
                if views[0]['phase']=='finished':
                    break
                for side, v in enumerate(views):
                    self.assertNotIn('deck',v)
                    self.assertNotIn('hand',v['players'][1-side])
                    self.assertEqual(v['players'][side]['handCount'],len(v['hand']))
                    self.assertGreaterEqual(v['players'][side]['fee'],0)
                    for zid in v['hand']:
                        card = next(c for c in self.pack['cards'] if c['zid']==zid)
                        self.assertIn(card['country'],(None,countries[side]))
                    for a in v['legal']:
                        self.assertLessEqual(a['cost'],v['players'][side]['fee'],a)
                occupied = {p['pos']:p for p in v['pieces'] if p['carrier'] is None}
                self.assertEqual(len(occupied),sum(p['carrier'] is None for p in v['pieces']))
                for p in v['pieces']:
                    if p['carrier'] is not None:
                        self.assertEqual(occupied[p['pos']]['id'],p['carrier'])
                active, = [s for s,v in enumerate(views) if any(a['type']!='resign' for a in v['legal'])]
                actions = [a for a in views[active]['legal'] if a['type']!='resign']
                if i % 6 == 5 and any(a['type']=='end' for a in actions):
                    self.move(active,type='end')
                else:
                    action = rng.choice(actions)
                    self.move(active,**{k:v for k,v in action.items() if k!='cost'})


if __name__ == '__main__':
    unittest.main()
