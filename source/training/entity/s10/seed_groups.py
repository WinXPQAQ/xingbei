"""Disjoint synthetic sampling lanes within each generation."""


def source(seed):
    if type(seed)!=int or not 2004200000<=seed<2**32:
        raise ValueError('invalid training seed')
    lane=(seed-2004200000)%100000//10000
    if lane>2:
        raise ValueError('unassigned training lane')
    return ('selfplay','rival_V','rival_M')[lane]


def check_training(start,end,opponent):
    expected='rival_'+opponent if opponent else 'selfplay'
    if not start<end or start//10000!=(end-1)//10000 or source(start)!=expected or end>2**32:
        raise ValueError('wrong training lane')


def team(seed):
    return 'red' if seed%2==0 else 'blue'
