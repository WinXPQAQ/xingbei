"""S4-B stage-specific gates. Rows follow model.TACTICAL_V38_SYMBOLS order."""
import math


def awake(f):
    for key, size, required in [('actor_v38', 6, 6), ('actor_v41', 8, 8),
                                ('critic_v38', 6, 2), ('critic_v41', 8, 0)]:
        rows = f[key]['rows']
        if len(rows) != size or not all(math.isfinite(x) and x >= 0 for x in rows):
            return False
        if not all(x > 0 for x in rows[:required]):
            return False
    return True


def activity(hw, cup=None):
    games = 800 if cup is None else 120
    active = set()
    for panel in ([hw] if cup is None else [hw, cup]):
        if panel['completed'] != games or panel['truncated']:
            raise ValueError('Incomplete panel')
        active.update(h for h, v in panel['by_hero'].items() if v['refine'] or v['refine_actions'])
    rate = hw['refine']['total_refine'] / hw['refine']['total_turns']
    return dict(rate=rate, heroes=sorted(active),
                passed=rate >= .003 and len(active) >= (7 if cup is None else 5))


def midgate(summary, dev):
    anchors = dev['anchors']
    metric = activity(anchors['handwritten-v3'], anchors['cup-anchor'])
    return (metric['passed'] and awake(summary['features']) and summary['deep']['endings'] >= 4
            and max(summary[k]['misrefines'] for k in ('fast','deep')) <= 1), metric
