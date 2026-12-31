"""Regression tests for the shipped rules and unit ownership."""
import base64
import json
import unittest
from pathlib import Path

from warflag.engine import apply_action, new_game, view_game
from warflag.rules import validate_pack


DEFAULT = Path(__file__).resolve().parents[1] / 'docs' / 'other' / '默认规则.pack.json'


def default_pack():
    return json.loads(DEFAULT.read_text(encoding='utf-8'))


class DefaultPackTest(unittest.TestCase):
    def test_roster_and_ownership(self):
        pack = default_pack()
        validate_pack(pack)
        self.assertEqual({c['cid']: c['name'] for c in pack['countries']}, {
            0: '日本', 1: '德意志第三帝国', 2: '苏维埃社会主义共和国联盟', 3: '美国',
        })
        for kind in ('countries', 'cards', 'units'):
            for obj in pack[kind]:
                self.assertNotIn('ability', obj)
                if kind != 'units' and not obj.get('counter'):
                    self.assertTrue(obj['hooks'], obj['name'])
        expected_units = {
            None: '步兵 轻型坦克 重型坦克 防空塔 运输舰 战列舰 潜艇 轰炸机 战斗机',
            1: '犹太集中营', 2: '强化步兵 强化轻型坦克 强化重型坦克 强化防空塔', 3: '核弹轰炸机',
        }
        expected_cards = {
            None: '发展 隐匿 前进 大动员 反制 间谍 土匪 军备竞争 休养生息',
            0: '关东募兵 武士道 大屠杀 细菌部队', 1: '潜艇战 柏林防空塔 犹太集中营 海狮计划',
            2: '五年计划 最后的战线 凛冬已至',
            3: '战争债券 美联储的协助 美联储的制裁 黑奴解放 研发核武 空降',
        }
        for kind, expected in [('units', expected_units), ('cards', expected_cards)]:
            self.assertCountEqual([(obj.get('country'), obj['name']) for obj in pack[kind]],
                                  [(cid, name) for cid, names in expected.items() for name in names.split()])

    def test_capture_roster(self):
        self.assertCountEqual([u['name'] for u in default_pack()['units'] if u['capture']],
                              '步兵 轻型坦克 重型坦克 战列舰 强化步兵 强化轻型坦克 强化重型坦克'.split())

    def test_each_image_is_a_distinct_embedded_svg(self):
        pack = default_pack()
        seen = set()
        for kind, field in [('units', 'icon'), ('cards', 'art'), ('countries', 'icon'), ('countries', 'back')]:
            for obj in pack[kind]:
                with self.subTest(kind=kind, name=obj['name'], field=field):
                    header, payload = obj[field].split(',', 1)
                    self.assertEqual(header, 'data:image/svg+xml;base64')
                    raw = base64.b64decode(payload, validate=True)
                    self.assertTrue(raw.lstrip().startswith(b'<svg'))
                    self.assertFalse(raw in seen, 'duplicate SVG')
                    seen.add(raw)
        self.assertEqual(len(seen), 49)


class UnitCountryTest(unittest.TestCase):
    def setUp(self):
        # Strip powers so no upgrade prerequisite can mask an ownership bug.
        self.pack = default_pack()
        self.pack['cards'] = []
        self.pack['countries'] = self.pack['countries'][:2]
        for country in self.pack['countries']:
            country.update(cards=[], hooks=[], icon='', back='')
        infantry, carrier = (next(u for u in self.pack['units'] if u['name'] == name)
                             for name in ('步兵', '运输舰'))
        infantry['hooks'] = []
        infantry.pop('country', None)
        infantry.update(uid=0, targets=[], icon='')
        carrier.update(uid=4, cargo=[0, 1], icon='')
        self.pack['units'] = [infantry, dict(infantry, uid=1, country=0), carrier]

    def test_missing_and_null_mean_shared_but_zero_is_exclusive(self):
        shared = self.pack['units'][0]
        validate_pack(self.pack)
        shared['country'] = None
        validate_pack(self.pack)
        shared['country'] = 0
        with self.assertRaisesRegex(ValueError, '国家 1'):
            validate_pack(self.pack)
        shared['country'] = 1
        validate_pack(self.pack)  # one mobile capturer per country, no shared ones
        shared['moves'] = 0
        with self.assertRaisesRegex(ValueError, '国家 1'):
            validate_pack(self.pack)

    def test_invalid_unit_country(self):
        for owner in (False, True, '0', -1, 0.0, 99):
            with self.subTest(owner=owner):
                self.pack['units'][1]['country'] = owner
                with self.assertRaisesRegex(ValueError, r'units\[1\]\.country'):
                    validate_pack(self.pack)

    def test_foreign_unit_cannot_deploy_on_land_or_aboard_transport(self):
        validate_pack(self.pack)
        for cid in (0, 1):
            with self.subTest(cid=cid):
                game = new_game(self.pack, [{'name': '甲', 'cid': cid}, {'name': '乙', 'cid': 1 - cid}], opener=0)
                apply_action(game, self.pack, 0, {'type': 'deploy', 'uid': 4, 'pos': 36})
                carrier = game['pieces'][0]['id']
                legal = view_game(game, self.pack, 0)['legal']
                if cid == 1:
                    self.assertFalse(any(a.get('uid') == 1 for a in legal))
                for dest in ({'pos': 35}, {'pos': 36, 'carrier': carrier}):
                    shared = dict(type='deploy', uid=0, cost=1, **dest)
                    exclusive = dict(shared, uid=1)
                    self.assertIn(shared, legal)
                    if cid == 0:
                        self.assertIn(exclusive, legal)
                        apply_action(game, self.pack, 0, exclusive)
                    else:
                        with self.assertRaises(ValueError):
                            apply_action(game, self.pack, 0, exclusive)
                self.assertEqual(len(game['pieces']), 3 if cid == 0 else 1)


class DefaultGameplayTest(unittest.TestCase):
    def setUp(self):
        self.pack = default_pack()
        self.units = {u['name']: u['uid'] for u in self.pack['units']}
        self.cards = {c['name']: c['zid'] for c in self.pack['cards']}
        self.game = new_game(self.pack, [{'name': '甲', 'cid': 0}, {'name': '乙', 'cid': 0}], opener=0)
        self.me, self.enemy = self.game['players']
        for player in self.game['players']:
            player.update(fee=20, hand=[])
        self.game['deck'] = [self.cards['发展']] * 8

    def add(self, name, side, pos):
        piece = dict(id=self.game['nextId'], uid=self.units[name], side=side, pos=pos,
                     moved=0, attacked=False, carrier=None, hiddenUntil=0)
        self.game['nextId'] += 1
        self.game['pieces'].append(piece)
        return piece

    def act(self, kind, **fields):
        apply_action(self.game, self.pack, self.game['active'], dict(type=kind, **fields))

    def play(self, name, **fields):
        zid = self.cards[name]
        self.me['hand'].append(zid)
        legal = view_game(self.game, self.pack, 0)['legal']
        self.assertTrue(any(a['type'] == 'play' and a['zid'] == zid and a.get('target') == fields.get('target')
                            for a in legal), f'{name} not offered for {fields}')
        self.act('play', zid=zid, **fields)

    def destinations(self, piece):
        legal = view_game(self.game, self.pack, piece['side'])['legal']
        return {a['pos'] for a in legal if a['type'] == 'move' and a['id'] == piece['id']}

    def test_battleship_captures_a_sea_line_but_submarine_does_not(self):
        sub = self.add('潜艇', 0, 6)
        ship = self.add('战列舰', 0, 8)
        self.act('move', id=sub['id'], pos=1)
        self.assertEqual(self.enemy['lost'], [])
        self.act('move', id=ship['id'], pos=3)
        self.assertEqual(self.enemy['lost'], [3])

    def test_development_grants_two_after_paying_one(self):
        self.play('发展')
        self.assertEqual(self.me['fee'], 21)

    def test_hide_blocks_auto_fire_then_bombing_for_one_enemy_turn(self):
        infantry = self.add('步兵', 0, 20)
        self.add('轻型坦克', 1, 10)
        bomber = self.add('轰炸机', 1, 42)
        self.play('隐匿', target=infantry['id'])
        self.act('move', id=infantry['id'], pos=15)
        self.assertIn(infantry, self.game['pieces'])
        self.act('end')
        self.assertNotIn(15, self.destinations(bomber))
        with self.assertRaises(ValueError):
            self.act('move', id=bomber['id'], pos=15)
        self.act('end')
        self.act('end')
        self.assertIn(15, self.destinations(bomber))

    def test_advance_is_free_and_preserves_regular_move(self):
        tank = self.add('轻型坦克', 0, 35)
        self.play('前进', target=tank['id'])
        self.assertEqual((tank['pos'], self.me['fee']), (30, 19))
        self.act('move', id=tank['id'], pos=25)
        self.assertEqual((tank['pos'], self.me['fee']), (25, 18))

    def test_mobilize_only_waives_three_infantry_deployments(self):
        self.play('大动员')
        self.act('deploy', uid=self.units['轻型坦克'], pos=35)
        self.assertEqual(self.me['fee'], 17)
        for pos, balance in [(35, 17), (37, 17), (39, 17), (37, 16)]:
            self.act('deploy', uid=self.units['步兵'], pos=pos)
            self.assertEqual(self.me['fee'], balance)
        self.assertEqual(len(self.game['pieces']), 5)

    def test_counter_prevents_pending_effect_and_charges_both_players(self):
        self.enemy['hand'] = [self.cards['反制']]
        self.play('发展')
        self.assertEqual(self.game['phase'], 'reaction')
        apply_action(self.game, self.pack, 1, {'type': 'counter', 'zid': self.cards['反制']})
        self.assertEqual(self.game['phase'], 'command')
        self.assertEqual((self.me['fee'], self.enemy['fee']), (19, 18))
        self.assertCountEqual(self.game['discard'], [self.cards['发展'], self.cards['反制']])

    def test_spy_takes_only_a_general_card(self):
        self.enemy['hand'] = [self.cards['武士道'], self.cards['隐匿']]
        self.play('间谍')
        self.assertEqual(self.enemy['hand'], [self.cards['武士道']])
        self.assertEqual(self.me['hand'], [self.cards['隐匿']])
        self.play('间谍')
        self.assertEqual(self.enemy['hand'], [self.cards['武士道']])
        self.assertEqual(self.me['hand'], [self.cards['隐匿']])

    def test_bandits_transfer_two_after_paying_three(self):
        self.play('土匪')
        self.assertEqual((self.me['fee'], self.enemy['fee']), (19, 18))

    def test_arms_race_compares_only_each_sides_next_turn(self):
        self.play('军备竞争')
        self.act('deploy', uid=self.units['步兵'], pos=35)  # this turn doesn't count
        self.act('end')
        self.act('deploy', uid=self.units['步兵'], pos=0)
        self.act('end')
        self.assertEqual((self.me['fee'], self.enemy['fee']), (24, 27))
        self.act('end')
        self.assertEqual((self.me['fee'], self.enemy['fee']), (19, 35))

    def test_arms_race_tie_costs_neither_side(self):
        self.play('军备竞争')
        for _ in range(3):
            self.act('end')
        self.assertEqual((self.me['fee'], self.enemy['fee']), (25, 36))

    def test_rest_rewards_owner_and_locks_only_target_next_turn(self):
        target = self.add('步兵', 1, 0)
        other = self.add('步兵', 1, 2)
        self.play('休养生息', target=target['id'])
        self.assertEqual((self.me['fee'], self.enemy['fee']), (15, 20))
        self.act('end')
        self.assertEqual(self.enemy['fee'], 33)
        self.assertIn(7, self.destinations(other))
        self.assertFalse(self.destinations(target))
        with self.assertRaises(ValueError):
            self.act('move', id=target['id'], pos=5)
        self.act('end')
        self.act('end')
        self.assertIn(5, self.destinations(target))
        self.assertEqual(self.enemy['fee'], 41)
