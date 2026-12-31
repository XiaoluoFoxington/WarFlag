"""Parameter changes, copying, and deleting graphs must change gameplay without code changes."""
import copy
import json
import unittest
from pathlib import Path

from warflag.engine import apply_action, new_game, view_game
from warflag.rules import validate_pack


class EditableEffects(unittest.TestCase):
    def setUp(self):
        self.pack = json.loads((Path(__file__).parents[1] / 'docs/other/默认规则.pack.json').read_text('utf8'))
        self.cards = self.pack['cards']
        self.nations = self.pack['countries']
        self.units = self.pack['units']

    def start(self, cid=0):
        validate_pack(self.pack)
        self.g = new_game(self.pack, [{'cid': cid, 'name': '甲'}, {'cid': 0, 'name': '乙'}], opener=0)
        self.g['deck'] = [0] * 10
        self.g['players'][1]['hand'] = []
        self.p = self.g['players'][0]
        # new_game has already drawn a random card for the opener.
        self.p['hand'] = list(self.nations[cid]['cards'])

    def act(self, kind, **kw):
        apply_action(self.g, self.pack, self.g['active'], dict(type=kind, **kw))

    def legal(self):
        return view_game(self.g, self.pack, 0)['legal']

    def test_move_plan_to_new_card_edit_choice_then_resume(self):
        custom = copy.deepcopy(self.cards[17])
        custom.update(zid=150, name='本地试验', country=0, cost=0)
        change, choose = custom['hooks'][0]['blocks']
        change['value'] = 6
        choose['options'] = [{'label': '两艘战列舰', 'body': [dict(op='credit', target='self', uid=5, value=2),
                                                          dict(op='fee', target='enemy', value=3)]}]
        self.cards.append(custom)
        self.nations[0]['cards'] = [150]
        self.start()
        self.act('play', zid=150)
        self.assertEqual(view_game(self.g, self.pack, 0)['decision']['options'], ['两艘战列舰'])
        self.g = json.loads(json.dumps(self.g))
        self.pack = json.loads(json.dumps(self.pack))
        self.act('decide', index=0)
        self.assertEqual(self.g['players'][1]['fee'], 3)
        choice = next(m for m in view_game(self.g, self.pack, 1)['logMeta'] if m['kind'] == 'decide')
        self.assertEqual(choice['refs'], [dict(zid=150), dict(side=0)])
        self.assertEqual(choice['action'], next(m['action'] for m in self.g['logMeta'] if m['kind'] == 'play'))
        for pos in (36, 38):
            self.act('deploy', uid=5, pos=pos)
        self.assertEqual(self.g['players'][0]['fee'], 8)
        self.act('end')
        self.act('end')
        self.assertEqual(self.g['players'][0]['fee'], 22)

    def test_cancelled_discard_keeps_the_card_private_in_reports(self):
        self.cards[20]['hooks'].append(dict(event='discard', when='before', scope='self', blocks=[
            dict(op='fee', target='self', value=1), dict(op='cancel')]))
        self.start(3)
        self.p['hand'] = [20]
        self.act('discard', zid=20)
        self.assertEqual(self.p['hand'], [20])
        event = view_game(self.g, self.pack, 1)['logMeta'][-1]
        self.assertEqual(event['kind'], 'effect')
        self.assertEqual(event['refs'], [dict(side=0)])

    def test_remove_graph_keeps_text_but_not_effect(self):
        self.cards[9]['hooks'] = []
        self.start()
        self.act('play', zid=9)
        for pos in (35, 37, 39):
            self.act('deploy', uid=0, pos=pos)
        self.assertEqual(self.p['fee'], 5)
        self.act('end')
        self.act('end')
        self.assertNotIn(3, self.p['hand'])

    def test_edit_static_price_quota_and_timer_separately(self):
        rules, play = self.cards[9]['hooks']
        rules['blocks'][0]['factor'] = 2
        for b in play['blocks']:
            if b['op'] == 'quota' and b['branch'] == 'land':
                b['value'] = 1
            if b['op'] == 'schedule':
                b['body'] = [dict(op='give', target='self', value=8)]
        self.start()
        self.act('deploy', uid=0, pos=35)
        self.assertIn(dict(type='play', zid=9, cost=2), self.legal())
        self.act('play', zid=9)
        self.act('deploy', uid=1, pos=37)
        self.assertEqual(self.p['fee'], 4)
        with self.assertRaises(ValueError):
            self.act('deploy', uid=0, pos=39)
        self.act('end')
        self.act('end')
        self.assertIn(8, self.p['hand'])
        self.assertNotIn(3, self.p['hand'])

    def test_reuse_country_hooks_with_different_country_id(self):
        self.nations[0]['hooks'] = [dict(event='income', when='after', scope='self',
                                         blocks=[dict(op='fee', target='self', value=5)])]
        self.start()
        self.assertEqual(self.p['fee'], 13)
        self.p['lost'] = [0, 1, 2, 3]
        self.act('deploy', uid=0, pos=39)
        self.assertEqual(self.g['winner'], 1)  # no leftover survival rule

    def test_custom_card_uses_deferred_variables_not_named_handlers(self):
        self.cards[9]['hooks'] = [dict(event='play', when='after', scope='self', blocks=[
            dict(op='set', name='份数', value=4),
            dict(op='schedule', target='enemy', timing='start', body=[
                dict(op='math', dest='总额', symbol='mul', left={'variable': '份数'}, right=3),
                dict(op='fee', target='self', value={'variable': '总额'})]),
            dict(op='set', name='份数', value=0)])]
        self.start()
        self.act('play', zid=9)
        self.act('end')
        self.assertEqual(self.p['fee'], 20)
        self.assertEqual(self.g['timers'], [])

    def test_empty_static_declarations_do_not_affect_unit(self):
        self.units[14]['hooks'] = []
        self.start(3)
        self.act('deploy', uid=14, pos=40)
        self.assertFalse(any(a['type'] == 'move' for a in self.legal()))

    def test_static_rules_reject_wrong_entity_and_dangling_nested_references(self):
        self.nations[0]['hooks'].append(copy.deepcopy(self.cards[9]['hooks'][0]))
        with self.assertRaisesRegex(ValueError, '常驻'):
            validate_pack(self.pack)
        self.nations[0]['hooks'].pop()
        self.cards[17]['hooks'][0]['blocks'][1]['options'][2]['body'][0]['uid'] = 9876
        with self.assertRaisesRegex(ValueError, '9876'):
            validate_pack(self.pack)
