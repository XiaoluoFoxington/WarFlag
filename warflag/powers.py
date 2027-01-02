"""Engine adapters for reusable effect blocks (no default pack IDs or names).

The normal interpreter runs all hooks, including nested choice and timer bodies.
Only static `rules` declarations are read directly during action enumeration.
"""
from __future__ import annotations

import random

from . import board, effects, engine as E
from .report import begin_action


def rules(entity, op):
    for hook in entity.get('hooks', []):
        if hook['event'] == 'rules':
            yield from (b for b in hook['blocks'] if b['op'] == op)


def rule(entity, key):
    kind = 'unitRule' if 'uid' in entity else 'cardRule'
    value = 0
    for block in rules(entity, kind):
        if block['rule'] == key:
            value = block['value']
    return max(0, value)


def base(unit):
    return next((b['uid'] for b in rules(unit, 'upgradeOf')), unit['uid'])


def init(game, pack):
    def needs_state(b):
        if b['op'] in effects.BLOCK_SPEC['ops']:
            return True
        if any(isinstance(v, dict) and v.get('field') in effects.BLOCK_SPEC['fields'] for v in b.values()):
            return True
        return any(needs_state(child) for key in ('then', 'else', 'body') for child in b.get(key, []))

    if not any(needs_state(b) for k in ('countries', 'cards', 'units') for obj in pack[k]
               for h in obj.get('hooks', []) for b in h['blocks']):
        return
    game.update(choices=[], timers=[])
    for p in game['players']:
        country = E._country(pack, p['cid'])
        p.update(credits={}, upgrades=[], quota={}, limits={}, actions={}, marks={}, permissions={},
                 deployed=0, spent=0, kills=0, dead=0, income=0, discount=0, moveTax=0,
                 surcharge=0, aid=0, reserves=0, grace=0, steps={}, usedSteps={}, uses={})
        for action in rules(country, 'actions'):
            p['actions'][action['branch']] = max(0, action['value'])


def turn_round(game):
    return (game['turn'] + 1) // 2


def frozen(game, p):
    return p.get('permafrost') or p.get('freeze')


def protected(game, side, pos):
    defender = game['players'][1 - side]
    return (board.zone_side(pos) == 1 - side and defender.get('lastLine') == pos % 5
            and len(defender['lost']) < 4 and pos % 5 not in defender['lost'])


def status(pack, p):
    labels = []
    for key, label in [('discount', '部署减费'), ('income', '额外收入'), ('moveTax', '移动加费'),
                       ('reserves', '强化机会'), ('grace', '坚守回合'), ('aid', '移动返费'),
                       ('surcharge', '部署加费'), ('deployed', '本回合部署')]:
        if p.get(key):
            labels.append(f'{label} {p[key]}')
    if 'lastLine' in p:
        labels.append(f"固守战线 {chr(65 + p['lastLine'])}")
    if p.get('upgradeLimit') and p['upgrades']:
        labels.append(f"强化限前 {p['upgradeLimit']} 次部署（剩 {max(0, p['upgradeLimit'] - p['deployed'])}）")
    for key, label in [('land', '陆军'), ('sea', '海军'), ('air', '空军')]:
        if key in p['quota']:
            labels.append(f"{label}可部署 {p['quota'][key]}/{p['limits'][key]}")
    for u in pack['units']:
        uid = str(u['uid'])
        if u['uid'] in p['upgrades']:
            labels.append(f"{u['name']}强化")
        for attr, label in [('credits','免费'), ('permissions','解锁'), ('steps','免费前进')]:
            count = p[attr].get(uid, 0)
            if count:
                labels.append(f"{u['name']}{label} ×{count}")
    return labels


def _upgraded(p, original):
    limit = p.get('upgradeLimit', 0)
    return original in p.get('upgrades', []) and (not limit or p['deployed'] < limit)


def eligible(p, unit):
    if p.get('quota', {}).get(unit['branch']) == 0 or rule(unit, 'cardOnly'):
        return False
    if rule(unit, 'locked') and not p['permissions'].get(str(unit['uid'])):
        return False
    original = base(unit)
    if original != unit['uid']:
        return _upgraded(p, original) or p['reserves'] > 0
    return not _upgraded(p, original)


def deploy_price(p, unit):
    for uid in (unit['uid'], base(unit)):
        if p.get('credits', {}).get(str(uid)):
            return 0, str(uid)
    if p['free']:
        return 0, 'free'
    return max(0, unit['cost'] - p.get('discount', 0)) + p.get('surcharge', 0), None


def deployed(cb, p, unit, piece, charge, cost):
    if charge == 'free':
        p['free'] -= 1
    p['fee'] -= cost
    if 'choices' not in cb.game:
        return
    if charge != 'special':
        original = base(unit)
        if original != unit['uid'] and not _upgraded(p, original):
            p['reserves'] -= 1
        p['deployed'] += 1
        if unit['branch'] in p['quota']:
            p['quota'][unit['branch']] -= 1
        if charge not in (None, 'free'):
            p['credits'][charge] -= 1
        if rule(unit, 'locked'):
            p['permissions'][str(unit['uid'])] -= 1
    p['spent'] += cost


def blitz(p, unit):
    return p.get('actions', {}).get(unit['branch'], 0) if unit['moves'] else 0


def move_limit(game, piece, unit):
    if piece.get('restTurn') == game['turn']:
        return 0
    p = game['players'][piece['side']]
    bonus = blitz(p, unit) + piece.get('bonusMove', 0)
    if piece['attacked']:
        return max(0, bonus + 1 - piece.get('strikes', 1))
    return unit['moves'] + bonus


def may_attack(game, piece, unit):
    bonus = blitz(game['players'][piece['side']], unit)
    strikes = piece.get('strikes', int(piece['attacked']))
    return strikes + max(0, piece['moved'] - piece.get('bonusMove', 0)) <= bonus


def move_cost(p, piece, cost):
    return 0 if piece.get('freeMoves') else cost + p.get('moveTax', 0)


def moved(cb, p, piece, cost, special):
    if 'choices' not in cb.game:
        return
    p['spent'] += cost
    if piece.get('freeMoves') and not special:
        piece['freeMoves'] -= 1
    if p['aid'] and piece.get('aidTurn') != cb.game['turn']:
        piece['aidTurn'] = cb.game['turn']
        p['fee'] += p['aid']
        cb.log(f"首次移动 · {p['name']} 获得 {p['aid']} 费用", 'income', piece['side'], piece)


def forward(game, pack, pc):
    if not pc or not board.on_grid(pc['pos']) or pc.get('carrier') is not None or pc.get('restTurn') == game['turn']:
        return None
    unit = E._unit(pack, pc['uid'])
    if not unit['moves'] or unit['mode'] == 'bomber':
        return None
    target = pc['pos'] + board.W * board.forward(pc['side'])
    if E._dest_plan(game, pack, pc['side'], pc, unit, target):
        return target
    return None


def can_step(game, pack, p, pc):
    key = str(pc['uid'])
    return (p.get('steps', {}).get(key, 0) > p.get('usedSteps', {}).get(key, 0)
            and forward(game, pack, pc) is not None)


def step(cb, side, pc):
    target = forward(cb.game, cb.pack, pc)
    if target is not None:
        E._apply_move(cb, side, dict(id=pc['id'], pos=target), special='step')


def skill(cb, side, pid):
    p = cb.game['players'][side]
    pc = E._byid(cb.game, pid)
    if not pc or pc['side'] != side or not can_step(cb.game, cb.pack, p, pc):
        raise ValueError('不能发动免费前进')
    key = str(pc['uid'])
    p['usedSteps'][key] = p['usedSteps'].get(key, 0) + 1
    step(cb, side, pc)


def card_cost(game, p, card):
    cost = card['cost']
    for block in rules(card, 'price'):
        basis = {'deployed': p['deployed'], 'lost': len(p['lost']), 'round': turn_round(game), 'cards': len(p['hand'])}
        cost += basis[block['basis']] * block['factor']
    return max(0, cost)


def ceiling(game, pack, p):
    if 'choices' in game and any(rule(E._unit(pack, pc['uid']), 'cap') for pc in game['pieces']):
        return min(p['spent'], p['fee'])
    return p['fee']


def drop_cells(game, pack, pc):
    unit = E._unit(pack, pc['uid'])
    return [pos for pos in range(board.CELLS) if board.zone_side(pos) in (None, pc['side'])
            and not E._occupied(game, pos) and E._allowed_terrain(unit, E._terrain_at(pack, game, pos))]


def playable(game, pack, side, card, chosen=None, offered=False):
    p = game['players'][side]
    if not offered and rule(card, 'response'):
        return False
    limit = 1 if rule(card, 'unique') else rule(card, 'limit')
    if limit and p['uses'].get(str(card['zid']), 0) >= limit:
        return False
    for block in rules(card, 'blockIfMarked'):
        if p['marks'].get(block['name']):
            return False
    if chosen:
        unit = E._unit(pack, chosen['uid'])
        flags = {'air': unit['branch'] == 'air', 'immobile': not unit['moves'],
                 'tower': unit['mode'] == 'tower', 'nonstandard': unit['mode'] != 'normal'}
        if any(flags[b['filter']] for b in rules(card, 'exclude')):
            return False
        if any(b['uid'] == chosen['uid'] for b in rules(card, 'excludeUnit')):
            return False
    # Only unconditional operations constrain target/placement previews. Never
    # evaluate scripts, mutate state, or roll random choices from a view.
    for hook in card['hooks']:
        if hook['event'] != 'play':
            continue
        for block in hook['blocks']:
            if block['op'] == 'relocate' and block['target'] == 'chosen':
                if not chosen or chosen.get('restTurn') == game['turn']:
                    return False
                if block['direction'] == 'forward':
                    if forward(game, pack, chosen) is None:
                        return False
                elif not drop_cells(game, pack, chosen):
                    return False
            if block['op'] == 'spawn' and block['placement'] == 'choose' and block['target'] == 'self':
                if not E._deploy_options(game, pack, side, block['uid'], special=True):
                    return False
            if block['op'] == 'fortify' and len(p['lost']) == board.W:
                return False
    return True


def discard(cb, side, zid):
    p = cb.game['players'][side]
    card = E._card(cb.pack, zid)
    if not card or zid not in p['hand'] or not rule(card, 'discard'):
        raise ValueError('不能弃置该牌')
    if E._emit(cb, 'discard', 'before', side=side, card=card):
        return
    p['hand'].remove(zid)
    if card['copies']:
        cb.game['discard'].append(zid)
    cb.log(f"{p['name']} 弃置 {card['name']}", 'discard', side, card)
    E._emit(cb, 'discard', 'after', side=side, card=card)


def distance(origin, target):
    if board.is_tower(target):
        side = board.tower_side(target)
        target = board.pos_of(board.tower_column(target), board.back_y(side) + board.forward(side))
    if not board.on_grid(origin) or not board.on_grid(target):
        return 99
    return max(abs(origin % 5 - target % 5), abs(origin // 5 - target // 5))


def read_field(ctx, target, field):
    rnd = turn_round(ctx.game)
    if field == 'round':
        return rnd
    if field == 'oddRound':
        return rnd % 2
    total = 0
    for ref in effects._targets(ctx, target):
        item = ref.obj
        if ref.kind == 'player':
            if field == 'lastLineSafe':
                total += int('lastLine' in item and item['lastLine'] not in item['lost'])
            elif field == 'idleRounds':
                total += max(0, rnd - item.get('lastCapture', 0) - 1)
            elif field in ('lastIncome', 'spent', 'grace', 'deployed', 'dead', 'kills'):
                total += item.get(field, 0)
        elif field == 'air':
            total += int(E._unit(ctx.pack, item['uid'])['branch'] == 'air')
        elif field == 'baseUid':
            total += base(E._unit(ctx.pack, item['uid']))
        elif field == 'back':
            total += int(board.y_of(item['pos']) == board.back_y(1-item['side']))
        elif field == 'moved':
            total += item['moved']
        elif field == 'distance' and ctx.unit:
            total += distance(ctx.unit['pos'], item['pos'])
    return total


# Persist only references into the room's immutable snapshot, never a copied
# subgraph per iteration. Enumeration order uses JSON array indices only.
def _program(cb, block=None):
    if not hasattr(cb, 'programs'):
        def visit(blocks):
            for b in blocks:
                yield b
                for key in ('body', 'then', 'else'):
                    if key in b:
                        yield from visit(b[key])
                for opt in b.get('options', []):
                    yield from visit(opt['body'])
        cb.programs = [b for k in ('units', 'cards', 'countries') for entity in cb.pack[k]
                       for hook in entity['hooks'] for b in visit(hook['blocks'])]
        cb.indices = {id(b): i for i, b in enumerate(cb.programs)}
    return cb.programs if block is None else cb.indices[id(block)]


def snapshot(cb, ctx, block):
    data = dict(index=_program(cb, block), side=ctx.owner, actor=ctx.side, variables=dict(ctx.vars))
    if ctx.public_card is not None:
        data['publicCard'] = ctx.public_card['zid']
    for key in ('unit', 'chosen', 'source'):
        pc = getattr(ctx, key)
        if pc:
            data[key] = pc['id']
    return data


def resume(cb, data, option=None, chosen=None):
    block = _program(cb)[data['index']]
    body = block['body'] if option is None else block['options'][option]['body']
    refs = {k: E._byid(cb.game, data.get(k)) for k in ('unit', 'chosen', 'source')}
    if chosen is not None:
        refs['chosen'] = chosen
    effects.resume(cb.game, cb.pack, data['side'], body, remove=cb.remove, draw=cb.draw,
                   extend=cb.extend, variables=data['variables'], actor=data['actor'], **refs)


def ask(game, side, kind, title, options, **data):
    if options and len(game['choices']) < 64:
        game['choices'].append(dict(side=side, kind=kind, title=title,
                                    labels=[x[0] for x in options], values=[x[1] for x in options], **data))


def spawn(cb, side, uid, placement, count):
    game, pack = cb.game, cb.pack
    p = game['players'][side]
    unit = E._unit(pack, uid)
    if not unit or unit.get('country') not in (None, p['cid']):
        return
    for _ in range(min(count, 40)):
        if placement == 'front':
            if unit['mode'] != 'normal' or unit['branch'] == 'air':
                return
            cells = [pos + board.W * board.forward(side) for pos in board.back_row_positions(side)
                     if pos % 5 not in p['lost'] and E._allowed_terrain(unit, E._terrain_at(pack, game, pos))]
            cells = [pos for pos in cells if not E._occupied(game, pos)]
        else:
            cells = [o['pos'] for o in E._deploy_options(game, pack, side, uid, special=True) if o['carrier'] is None]
        if not cells:
            return
        if placement == 'auto':
            E._apply_deploy(cb, side, dict(uid=uid, pos=cells[0]), special=True)
        else:
            opts = [(E._position_name(pos), pos) for pos in cells]
            if placement in ('front','optional'):
                opts.append(('放弃', None))
            ask(game, side, 'spawn', f"选择{unit['name']}部署位置", opts, uid=uid, placement=placement, remaining=count-1)
            return


def offer(cb, side, zid, count):
    p = cb.game['players'][side]
    card = E._card(cb.pack, zid)
    if not count or not card or card['country'] not in (None, p['cid']) or not rule(card, 'discard'):
        return
    opts = [('弃置', False)]
    price = card_cost(cb.game, p, card)
    if (not card['counter'] and card['target'] == 'none' and ceiling(cb.game, cb.pack, p) >= price
            and playable(cb.game, cb.pack, side, card, offered=True)):
        opts.insert(0, (f'打出 · {price} 费', True))
    ask(cb.game, side, 'offer', f"{card['name']} · 剩 {count} 张", opts, zid=zid, remaining=count-1)


def _change(obj, key, value, mode):
    result = value + (obj.get(key, 0) if mode == 'add' else 0)
    obj[key] = max(-999999, min(999999, result))


def execute(cb, ctx, block):
    """Called by the bounded interpreter for one extension op or field read."""
    game, pack = cb.game, cb.pack
    op = block['op']
    if op == 'readField':
        return read_field(ctx, block['target'], block['field'])
    if game['winner'] is not None:
        return
    def val(name):
        return max(-999999, min(999999, effects._as_int(effects._value(ctx, block[name]))))
    value = val('value') if 'value' in block else 0
    if op == 'math':
        a, b = val('left'), val('right')
        result = {'add': a+b, 'sub': a-b, 'mul': a*b, 'min': min(a,b), 'max': max(a,b), 'mod': a % b if b else 0}
        ctx.vars[block['dest']] = max(-999999, min(999999, result[block['symbol']]))
        return
    if op == 'pickUnit':
        if not ctx.unit:
            return
        air = E._unit(pack, ctx.unit['uid'])['branch'] == 'air'
        allow_air = block['group'] == 'all' or (air and block['group'] == 'sameAir')
        radius = min(7, val('radius'))
        opts = []
        for ref in effects._targets(ctx, block['target']):
            pc = ref.obj
            if ref.kind != 'piece' or pc['carrier'] is not None or not E._alive(game, pc):
                continue
            if not allow_air and E._unit(pack, pc['uid'])['branch'] == 'air':
                continue
            if distance(ctx.unit['pos'], pc['pos']) <= radius:
                opts.append((f"{E._unit_name(pack, pc)} · {E._position_name(pc['pos'])}", pc['id']))
        if opts:
            ask(game, ctx.owner, op, block['title'], opts + [('放弃', None)], context=snapshot(cb, ctx, block))
        return
    if op == 'bid':
        if not ctx.card:
            return
        p = game['players'][ctx.owner]
        paid = getattr(cb, 'paid', ctx.card['cost'])
        minimum = max(paid, val('minimum'), 0)
        cap = min(val('maximum'), ceiling(game, pack, dict(p, fee=p['fee'] + paid)), minimum + 99)
        ask(game, ctx.owner, op, f"{ctx.card['name']} · 选择总费用", [(f'{i} 费', i) for i in range(minimum, cap+1)],
            paid=paid, context=snapshot(cb, ctx, block), dest=block['dest'])
        return
    for ref in effects._targets(ctx, block['target']):
        obj = ref.obj
        if ref.kind == 'piece':
            if op == 'change':
                key = block['stat']
                if key in ('rest', 'nextRest'):
                    delta = (2 if obj['side'] == game['active'] else 1) if key == 'nextRest' else 0
                    obj['restTurn'] = game['turn'] + delta if value else 0
                elif key in ('bonusMove', 'freeMoves'):
                    _change(obj, key, value, block['mode'])
                    obj[key] = max(0, obj[key])
            elif op == 'relocate' and E._alive(game, obj) and obj.get('restTurn') != game['turn']:
                if block['direction'] == 'forward':
                    step(cb, obj['side'], obj)
                else:
                    opts = [(E._position_name(pos), pos) for pos in drop_cells(game, pack, obj)]
                    ask(game, ctx.owner, 'drop', '选择空降位置', opts, piece=obj['id'])
            continue
        side, p = ref.side, obj
        if op == 'change':
            key = block['stat']
            if key not in ('rest', 'nextRest', 'freeMoves', 'bonusMove'):
                _change(p, key, value, block['mode'])
                if key != 'income':
                    p[key] = max(0, p[key])
        elif op == 'mark':
            _change(p['marks'], block['name'], value, block['mode'])
        elif op == 'readMark':
            ctx.vars[block['dest']] = p['marks'].get(block['name'], 0)
        elif op == 'schedule':
            if len(game['timers']) < 256:
                timing = block['timing']
                first = game['turn'] + (0 if timing in ('currentEnd', 'everyEnd') else 1)
                game['timers'].append(dict(side=side, start=first, timing=timing, context=snapshot(cb, ctx, block)))
            else:
                cb.log('定时效果达到上限')
        elif op == 'choose':
            opts = [(o['label'], i) for i, o in enumerate(block['options'])]
            ask(game, side, op, block['title'], opts, context=snapshot(cb, ctx, block))
        elif op in ('permission', 'credit', 'grantStep'):
            key = {'permission':'permissions', 'credit':'credits', 'grantStep':'steps'}[op]
            uid = str(block['uid'])
            p[key][uid] = max(0, min(9999, p[key].get(uid, 0) + value))
        elif op == 'quota':
            branch = block['branch']
            if value < 0:
                p['limits'].pop(branch, None)
                p['quota'].pop(branch, None)
            else:
                p['limits'][branch] = p['quota'][branch] = value
        elif op == 'spawn':
            spawn(cb, side, block['uid'], block['placement'], min(value, 40))
        elif op == 'randomCard':
            source = game['deck'] if block['pool'] == 'deck' else game['players'][1-side]['hand']
            cards = [z for z in source if E._card(pack, z)['country'] is None]
            for zid in random.sample(cards, min(len(cards), max(0, value), 100)):
                source.remove(zid)
                p['hand'].append(zid)
            if cards:
                cb.log(f"{p['name']} 随机取得通用战术牌", 'draw', side)
        elif op == 'takeCard':
            zid = block['zid']
            if zid in game['deck'] and E._eligible(pack, game, zid, side):
                game['deck'].remove(zid)
                p['hand'].append(zid)
        elif op == 'offer':
            offer(cb, side, block['zid'], max(0, min(value, 100)))
        elif op == 'fortify':
            ask(game, side, op, '选择固守战线', [(f'战线 {chr(65+x)}', x) for x in range(5) if x not in p['lost']])
        elif op == 'upgrade':
            units = [u for u in pack['units'] if base(u) != u['uid']
                     and base(u) not in p['upgrades'] and u.get('country') in (None, p['cid'])]
            title = f"选择强化单位（每回合前 {p['upgradeLimit']} 次部署生效）" if p.get('upgradeLimit') else '选择永久强化'
            ask(game, side, op, title, [(u['name'], base(u)) for u in units],
                upgrades=[u['uid'] for u in units])
        elif op == 'win':
            game.update(phase='finished', winner=side, choices=[], pending=None, pendingPlay=None)
            cb.log(f"{p['name']} 通过效果获胜", 'win', side)
            return


def decide(cb, side, index):
    game, pack = cb.game, cb.pack
    if game['phase'] != 'command' or not game.get('choices'):
        raise ValueError('当前没有待选项')
    q = game['choices'][0]
    if side != q['side'] or index >= len(q['values']):
        raise ValueError('无法选择该项')
    game['choices'].pop(0)
    key, value = q['kind'], q['values'][index]
    # Each offered card is a separate play or discard, not another step in
    # the turn-opening supply entry that prompted the choice.
    if key == 'offer':
        begin_action(game)
    p = game['players'][side]
    chosen = E._byid(game, value) if key == 'pickUnit' else None
    subject = E._byid(game, q['piece']) if key == 'drop' else chosen
    if key == 'spawn':
        subject = dict(side=side, uid=q['uid'])
    elif key == 'upgrade' and 'upgrades' in q:
        subject = dict(side=side, uid=q['upgrades'][index])
    zid = q['zid'] if key == 'offer' else q.get('context', {}).get('publicCard')
    cb.log(f"{p['name']} · {q['title']} → {q['labels'][index]}", 'decide', side,
           E._card(pack, zid) if zid is not None else None, subject)
    if value is None:
        return
    if key == 'choose':
        resume(cb, q['context'], option=value)
    elif key == 'pickUnit':
        if chosen:
            resume(cb, q['context'], chosen=chosen)
    elif key == 'upgrade':
        p['upgrades'].append(value)
    elif key == 'bid':
        if value - q['paid'] <= p['fee']:
            p['fee'] -= value - q['paid']
            q['context']['variables'][q['dest']] = value
            resume(cb, q['context'])
    elif key == 'fortify':
        p['lastLine'] = value
    elif key == 'drop':
        pc = E._byid(game, q['piece'])
        if pc and value in drop_cells(game, pack, pc):
            E._apply_move(cb, pc['side'], dict(id=pc['id'], pos=value), special='drop')
    elif key == 'spawn':
        front = q['placement'] == 'front'
        if front:
            valid = not E._occupied(game, value) and value % 5 not in p['lost']
        else:
            valid = any(o['pos'] == value and o['carrier'] is None for o in E._deploy_options(game, pack, side, q['uid'], special=True))
        if valid:
            E._apply_deploy(cb, side, dict(uid=q['uid'], pos=value), special='front' if front else True)
        if q['remaining']:
            spawn(cb, side, q['uid'], q['placement'], q['remaining'])
    elif key == 'offer':
        zid = q['zid']
        card = E._card(pack, zid)
        p['hand'].append(zid)
        if value and playable(game, pack, side, card, offered=True) and card_cost(game, p, card) <= ceiling(game, pack, p):
            E._apply_play(cb, side, dict(zid=zid), offered=True)
        else:
            discard(cb, side, zid)
        if q['remaining']:
            offer(cb, side, zid, q['remaining'])


def _timers(cb, side, start):
    game = cb.game
    for item in list(game['timers']):
        timing = item['timing']
        if (item['side'] != side or item['start'] > game['turn']
                or (timing in ('start', 'everyStart')) != start):
            continue
        if not timing.startswith('every'):
            game['timers'].remove(item)
        resume(cb, item['context'])


def begin(cb, side):
    game = cb.game
    if 'choices' not in game:
        return
    for p in game['players']:
        if game['turn'] % 2:
            p.update(spent=0, freeze=0)
        p.update(uses={}, aid=0, surcharge=0)
    p = game['players'][side]
    p.update(deployed=0, kills=0, usedSteps={}, quota=p['limits'].copy())
    for pc in game['pieces']:
        pc.pop('bonusMove', None)
    _timers(cb, side, True)


def end(cb, side):
    game, pack = cb.game, cb.pack
    if 'choices' not in game:
        return
    _timers(cb, side, False)
    p = game['players'][side]
    for zid in list(p['hand']):
        card = E._card(pack, zid)
        if rule(card, 'expire'):
            p['hand'].remove(zid)
            cb.log(f"{card['name']} · 回合结束弃置", 'discard', side, card)
