"""Public battle history. Keep v1 text intact and attach only public identifiers."""

WINDOW = 300


def begin_action(game):
    """A player command and its responses share an ID, even across a save."""
    game['reportAction'] = game.get('reportAction', 0) + 1


def record(game, message, kind='effect', side=None, *objects, opening=False, route=None, cost=None):
    logs = game.get('logs') if isinstance(game, dict) else None
    if not isinstance(logs, list):
        return
    # A seat is an integer, a public card has a zid and a piece has a uid.
    # Never serialize a whole player, effect context or private card acquisition.
    refs = []
    for obj in objects:
        if obj is None:
            continue
        if isinstance(obj, int):
            refs.append(dict(side=obj))
        elif 'zid' in obj:
            refs.append(dict(zid=obj['zid']))
        else:
            refs.append({key: obj[key] for key in ('side', 'uid', 'id') if key in obj})
    if side is not None and dict(side=side) not in refs:
        refs.append(dict(side=side))
    # Metadata is a suffix: older saves can start recording mid-match.
    meta = game.setdefault('logMeta', [])
    entry = dict(kind=kind, side=side, refs=refs, action=game.get('reportAction', 0))
    # Capture actual waypoints and payment here. The final board and current
    # hand prices cannot reconstruct a sortie, interception or discount.
    if route:
        entry['route'] = route
    if cost is not None:
        entry['cost'] = cost
    meta.append(entry)
    del meta[:-WINDOW]
    logs.append(message if opening else f"[{game.get('turn', 1)}] {message}")
