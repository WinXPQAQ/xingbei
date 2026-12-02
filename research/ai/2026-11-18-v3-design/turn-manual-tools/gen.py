"""Generate turn-manual/<hero>.md from trace.json, probe.json and notes/.

Usage: python3 gen.py <trace.json> <probe.json> <turn-manual-dir>
The README is hand-maintained; only the block between the heroes markers is
regenerated.
"""
import json
import re
import sys
from pathlib import Path

BT = chr(96)
B3 = BT * 3
HERE = Path(__file__).parent
trace = json.load(open(sys.argv[1]))
probe = json.load(open(sys.argv[2]))
OUT = Path(sys.argv[3])
heroes, NAMES = probe['heroes'], probe['names']
T = lambda s: s.replace('§', BT)

PHASES = ('act', 'direct', 'after', 'extra')
PH = {'act': '启动根菜单', 'direct': '单层行动菜单', 'after': '启动结算后的菜单', 'extra': '额外行动菜单'}
PH_SHORT = {'act': '启动', 'direct': '单层', 'after': '启动后', 'extra': '额外'}
DIR = {'attack': '攻击', 'spell': '法术', 'purchase': '购买', 'synthesize': '合成', 'refine': '提炼',
       'pass': '放弃额外行动', 'refresh': '无法行动重摸'}
SPECIAL_DIRS = {'purchase', 'synthesize', 'refine', 'refresh'}
MODE = {'draw': '摸牌', 'discard': '弃牌', 'add': '增加', 'remove': '移除', 'normal': '通常', 'raging': '狂怒',
        'crystal': '水晶', 'gem': '宝石', 'refill': '补满', 'shed': '蜕皮', 'support': '支援', 'attack': '攻击',
        'self': '对自己', 'enemy': '对敌人', 'convert': '转换', 'steal': '偷取', 'damage': '伤害', 'heal': '治疗',
        'turn': '额外回合', 'reset': '重置', 'faith': '信仰', 'healing': '治疗', 'spell': '法术', 'blessing': '祝福',
        'blueSoul': '蓝魂', 'yellowSoul': '黄魂', 'basic': '基础系', 'dark': '暗', 'water': '水', 'fire': '火',
        'wind': '风', 'thunder': '雷', 'earth': '地', 'light': '光'}
PART = {'card': '手牌', 'element': '属性', 'amount': '数值', 'fees': '星石组成', 'costCards': '费用牌',
        'coveredCards': '盖牌', 'targets': '目标', 'targetCount': '目标人数', 'completion': '整组参数'}
BASE = {'skillChoice': '是否发动', 'playerChoice': '选一名角色', 'numberChoice': '选数值或模式',
        'effectChoice': '选一张牌或放弃', 'weakness': '虚弱：摸牌或跳过', 'bindingChoice': '五系束缚：摸牌或跳过',
        'healing': '治疗抵挡点数', 'response': '应战', 'overflow': '爆牌弃牌（逐张）', 'energyChoice': '能量支付组成'}
INSERTED = ('overflow', 'healing', 'response')
FORM_OF = {'adjudicator': '审判', 'assassin': '潜行', 'azureFlameWitch': 'flame', 'bard': 'eternalPrisoner',
           'barrierMaster': 'glassRealm', 'beastWarrior': 'iaido', 'bloodWitch': 'bleeding', 'brave': 'exhausted',
           'defiler': 'raging', 'elfArcher': 'elfBlessing', 'fighter': 'dragonFist', 'headMaid': 'shadowPrison',
           'heroicPuppet': 'runeBurst', 'holyAdjudicator': 'heavenSin', 'holyArcher': 'radiant', 'primalArcher': 'radiant',
           'trickHolyArcher': 'radiant', 'magicLancer': 'phantom', 'magicSwordsman': '暗影', 'moonGoddess': 'darkMoon',
           'prayer': 'prayer', 'redLotusKnight': 'boilingBlood', 'saint': '怜悯', 'templar': 'holyFlame',
           'valkyrie': '英灵', 'yinYangMaster': 'shikigami'}
FORM_SPLIT = {'holyArcher', 'primalArcher', 'trickHolyArcher', 'yinYangMaster', 'bloodWitch', 'magicLancer',
              'magicSwordsman', 'prayer', 'adjudicator', 'moonGoddess'}
RULE_DIR = {h: re.sub(r'(?<!^)(?=[A-Z])', '-', h).lower().replace('magic-archer-e-x', 'magic-archer-ex') for h in heroes}


TIMINGS = {}
for _h in heroes.values():
    for _s in _h['skills']:
        TIMINGS.setdefault(_s['id'], set()).update(_s['timings'])
# Triggers that follow from the chosen action itself stay with its root option.
FLOW = {'attackDeclared', 'attackHit', 'attackMiss', 'attackActionEnd', 'attackResolved', 'spellActionStart',
        'spellActionEnd', 'specialActionStart', 'specialActionEnd', 'activation'}
TIMING_NAME = {'damageBefore': '伤害前', 'damageAfter': '伤害后', 'damageActual': '实际受伤', 'damageActualBefore': '实际受伤前',
               'damageRedirect': '伤害转移', 'healingBefore': '治疗前', 'healingOverflow': '治疗溢出', 'healingChanged': '治疗变化',
               'moraleBefore': '士气下降前', 'moraleAfter': '士气下降后', 'drawBefore': '摸牌前', 'turnEnd': '回合结束',
               'turnStart': '回合开始', 'turnBefore': '回合开始前', 'actionPhaseStart': '行动阶段开始', 'actionPhaseEnd': '行动阶段结束',
               'cardsDiscarded': '弃牌后', 'handChanged': '手牌变化', 'cardExposed': '牌被展示', 'shieldUsed': '圣盾生效',
               'formEntered': '进入形态', 'cardsCleanedUp': '清理牌', 'basicEffectAttached': '基础效果附着',
               'basicEffectResolved': '基础效果结算', 'basicEffectRemoved': '基础效果移除', 'attackResponseBefore': '应战前'}


def triggered(key, node, root_skill):
    """A question raised by a trigger unrelated to the chosen action (damage, morale, turn end...)."""
    parent = parent_of(node) if node else None
    if not parent or parent == root_skill:
        return None
    timings = TIMINGS.get(parent)
    if not timings or timings & FLOW:
        return None
    return parent


def name(skill):
    return NAMES.get(skill, skill)


def option_label(label):
    p = label.split('/')
    d = p[0]
    mode = lambda i: ('·' + MODE.get(p[i], name(p[i]))) if len(p) > i else ''
    if d == 'activate':
        return '跳过启动' if p[1] == 'skip' else '启动·' + name(p[1]) + mode(2)
    if d == 'heroSkill':
        return name(p[1]) + mode(2)
    if d == 'attack' and len(p) > 1:
        return name(p[1]) + '攻击' + mode(2)
    return DIR.get(d, d)


def option_code(label):
    p = label.split('/')
    f = [f'direction:"{p[0]}"']
    if len(p) > 1 and p[1] != 'skip':
        f.append(f'skillId:"{p[1]}"')
    if p[0] == 'activate' and p[1] == 'skip':
        f.append('mode:"skip"')
    elif len(p) > 2:
        f.append(f'mode:"{p[2]}"')
    return '§{' + ', '.join(f) + '}§'


def is_ordinary(label):
    p = label.split('/')
    return (p[0] in DIR and p[0] != 'refine' and len(p) == 1) or label == 'activate/skip'


def kind(h, label):
    p = label.split('/')
    if p[0] == 'activate':
        return 'activate'
    if p[0] == 'pass':
        return 'pass'
    if p[0] in SPECIAL_DIRS:
        return 'special'
    if p[0] == 'heroSkill' and heroes[h]['specTypes'].get(p[1]) == 'special':
        return 'special'
    return 'normal'


def parts_label(parts):
    return '选一张手牌' if parts == ['card'] else '选' + '＋'.join(PART.get(x, x) for x in parts)


def stage_label(stage):
    return parts_label(stage.split('+'))


def title_of(node):
    titles = node.get('titles') or {}
    if not titles:
        return ''
    best = max(titles, key=titles.get)
    return best if len(best) <= 24 else best[:23] + '…'


def parent_of(node):
    parents = node.get('parents') or {}
    return max(parents, key=parents.get) if parents else None


def qlabel(key, node=None):
    t, st, sk = key.split('|')[:3]
    if t == 'action':
        return stage_label(st)
    if t == 'cardChoice':
        base = '逐张选牌' if st == 'selectCards' else '选一组牌'
    else:
        base = BASE.get(t, f'{t}.{st}')
    if not sk or t in ('weakness', 'bindingChoice'):
        return base
    skill = sk if sk in NAMES else (parent_of(node) if node else None) or sk
    title = title_of(node) if node else ''
    # The engine's own prompt is clearer than a generic question name.
    if title and not re.search(r'\d号|玩家|[A-Za-z]', title):
        if '：' in title and len(title) <= 20:
            return title
        if len(title) <= 16:
            return name(skill) + '：' + title.rstrip('：:')
    return base + '·' + name(skill)


def qcode(key):
    t, st, sk = key.split('|')[:3]
    return '§' + t + '.' + st + (f'({sk})' if sk and t != 'action' else '') + '§'


def route(key, root_route='英雄'):
    t, _, sk = key.split('|')[:3]
    if t == 'action':
        return root_route
    if t in INSERTED or t in ('weakness', 'bindingChoice') or not sk:
        return '通用→英雄'
    return '英雄'


def size(node):
    k = sorted(map(int, node['sizes']))
    return str(k[0]) if k[0] == k[-1] else f'{k[0]}–{k[-1]}'


SAMPLE_KEYS = {'card': {'手牌'}, 'element': {'属性'}, 'amount': {'数值', '数量'}, 'fees': {'星石'},
               'costCards': {'费用牌'}, 'coveredCards': {'费用牌'}, 'targets': {'目标'}, 'targetCount': {'目标'}}


def samples(node, t, stage=None):
    """Readable candidate examples from recorded shapes, limited to the parameters the question asks."""
    vals = {}
    for s in node['shapes']:
        if s == 'decline':
            vals.setdefault('放弃', set()).add('')
            continue
        if s.startswith('cards×'):
            vals.setdefault('牌', set()).add(s[6:])
            continue
        if s.startswith(('string:', 'number:', 'boolean:')):
            kind_, v = s.split(':', 1)
            if t == 'playerChoice':
                vals.setdefault('一名角色', set()).add('')
            elif re.fullmatch(r'c\d+', v):
                vals.setdefault('一张牌', set()).add('')
            elif kind_ == 'boolean':
                vals.setdefault('是否', set()).add('')
            else:
                vals.setdefault('值', set()).add(MODE.get(v, v))
            continue
        try:
            o = json.loads(s)
        except ValueError:
            continue
        if 'mode' in o and o['mode'] is not None:
            m = str(o['mode'])
            head = m.split(':')[0]
            if head in ('water', 'fire', 'wind', 'thunder', 'earth', 'light', 'dark'):
                vals.setdefault('属性', set()).add(MODE[head])
            nums = [x for x in m.split(':') if x.isdigit()]
            if stage and 'fees' in stage.split('+') and len(nums) == 2 and len(m.split(':')) == 2:
                vals.setdefault('星石', set()).add(f'{nums[0]}宝石{nums[1]}水晶')
            elif nums:
                vals.setdefault('数值', set()).add(m)
        if 'count' in o:
            vals.setdefault('数量', set()).add(str(o['count']))
        if 'stones' in o:
            vals.setdefault('星石', set()).add(o['stones'])
        if 'cardIds' in o:
            n = o['cardIds'] - (1 if 'index' in o else 0)
            if n:
                vals.setdefault('费用牌', set()).add(str(n))
        if 'targetIds' in o:
            vals.setdefault('目标', set()).add(str(o['targetIds']))
        elif 'targetId' in o:
            vals.setdefault('目标', set()).add('1')
        if 'index' in o and not vals.get('手牌'):
            vals.setdefault('手牌', set()).add('1')
    if t == 'action' and stage:
        keep = set().union(*(SAMPLE_KEYS.get(x, set()) for x in stage.split('+')))
        vals = {k: v for k, v in vals.items() if k in keep} or vals
    out = []
    for k, v in vals.items():
        v = sorted(x for x in v if x != '')

        def short(xs):
            return '/'.join(xs[:6]) + ('/…' if len(xs) > 6 else '')
        if k in ('费用牌', '目标', '牌'):
            out.append(f'{k} {short(v)} {"人" if k == "目标" else "张"}')
        elif v:
            out.append(f'{k} {short(v)}')
        else:
            out.append(k)
    return '；'.join(out) or '—'


def chain(rec, label):
    """Questions after choosing a root option.

    A parameter part of every executed command is always answered; when it had a
    single legal value the program fills it in (marked as such). Only questions
    that do not exist in some resolutions are '(可能)'.
    """
    o = rec['options'].get(label)
    if not o:
        return [], []
    paths = [(p.split('>') if p else [], n) for p, n in o['paths'].items()]
    total = sum(n for _, n in paths) or 1
    executed = o.get('executed', 0)
    params = o.get('params', {})
    always_params = {k for k, n in params.items() if executed and n >= 0.9 * executed}
    # Per parameter: where it is asked, with which others, and how often.
    pos, asked, present, together = {}, {}, {}, {}
    for p, n in paths:
        for idx, stage in enumerate(p):
            parts = [x for x in stage.rstrip('?').split('+') if x in PART]
            for x in parts:
                pos.setdefault(x, []).append((idx, n))
                present[x] = present.get(x, 0) + n
                if not stage.endswith('?'):
                    asked[x] = asked.get(x, 0) + n
                for y in parts:
                    together[(x, y)] = together.get((x, y), 0) + n
    names = set(pos) | always_params
    order = sorted((x for x in PART if x in names), key=lambda x: (
        sum(i * n for i, n in pos.get(x, [])) / max(1, sum(n for _, n in pos.get(x, []))) if asked.get(x) else -1))
    groups = []
    for x in order:
        g = groups[-1] if groups else None
        # Two parameters share a question when they are packed together in most samples.
        if g and x in pos and all(y in pos and together.get((x, y), 0) >= 0.5 * min(present[x], present[y]) for y in g):
            g.append(x)
        else:
            groups.append([x])
    steps, variants = [], sorted({p_.rstrip('?') for p, _ in paths for p_ in p}, key=lambda v: -sum(n for p, n in paths if v in [q.rstrip('?') for q in p]))
    for g in groups:
        always = any(x in always_params for x in g) or max(present.get(x, 0) for x in g) >= 0.9 * total
        single = all(asked.get(x, 0) == 0 for x in g)
        stage = '+'.join(g)
        steps.append(dict(stage=stage, union=g, variants=[v for v in variants if set(v.split('+')) & set(g)],
                          always=always, single=single, key=f'action|{stage}||{label}'))
    follow = []
    top = o['chosen']
    pos = o.get('followPos', {})
    root_skill = label.split('/')[1] if '/' in label else None
    for key, n in sorted(o['follow'].items(), key=lambda x: pos.get(x[0], 0) / x[1]):
        if n >= max(2, 0.05 * top) and key.split('|')[0] not in INSERTED \
                and not triggered(key, rec['nodes'].get(key), root_skill):
            follow.append(dict(key=key, always=n >= 0.9 * top, count=n))
    return steps, follow


def other_paths(rec, label):
    o = rec['options'].get(label) or {}
    paths = [p for p, _ in sorted(o.get('paths', {}).items(), key=lambda x: -x[1]) if p]
    return paths if len({p.replace('?', '') for p in paths}) > 1 else []


def step_text(step, label=''):
    root = label.split('/')[0]
    card = '攻击牌' if root == 'attack' else '法术牌' if root == 'spell' else '手牌'
    parts = step['union']
    if parts == ['card']:
        text = '选一张' + card
    else:
        text = '选' + '＋'.join(card if x == 'card' else PART[x] for x in parts)
    if len(step['variants']) > 1:
        text += '（有差别的项）'
    if step['single']:
        text += '＊'
    return text


def chain_text(rec, label, sep=' → ', limit=4):
    steps, follow = chain(rec, label)
    items = [('' if s['always'] else '（可能）') + step_text(s, label) for s in steps]
    items += [('' if f['always'] else '（可能）') + qlabel(f['key'], rec['nodes'].get(f['key'])) for f in follow[:limit]]
    return sep.join(items) or '直接执行'


def ml(s):
    return s.replace('"', "'")


def mid(s):
    return re.sub(r'[^A-Za-z0-9]', '_', s)


def flowchart(h, rec, menus):
    G = ['flowchart TD', '  S([回合开始])']
    prev = 'S'
    ts = [k for k, n in sorted(rec['turnStart'].items(), key=lambda x: -x[1]) if n >= 2][:4]
    if ts:
        G.append('  S --> TS["可能先问<br/>' + ml('<br/>'.join(qlabel(k, rec['nodes'].get(k)) for k in ts)) + '"]')
        prev = 'TS'
    options = menus['options']
    normal = [l for l in options if kind(h, l) == 'normal']
    special = [l for l in options if kind(h, l) == 'special']
    act = [l for l in options if kind(h, l) == 'activate']
    both = 'act' in menus['phases'] and 'direct' in menus['phases']
    if 'act' in menus['phases']:
        G.append(f'  {prev} -->' + ('|"有可用启动"|' if both else '') + ' R_act{"启动根菜单"}')
    if 'direct' in menus['phases']:
        G.append(f'  {prev} -->' + ('|"无可用启动"|' if both else '') + ' R_direct{"单层行动菜单"}')
    if act:
        G.append('  R_after{"启动结算后的菜单<br/>按结算后的手牌和形态重建"}')
        for l in act:
            text = option_label(l)
            c = chain_text(rec, l, '<br/>', 3)
            if l == 'activate/skip' or c == '直接执行':
                G.append(f'  R_act -->|"{ml(text)}"| R_after')
            else:
                G.append(f'  R_act -->|"{ml(text)}"| A_{mid(l)}["{ml(c)}"] --> R_after')
        G.append('  R_after --> G_normal')
    if 'direct' in menus['phases']:
        G.append('  R_direct --> G_normal')
        if special:
            G.append('  R_direct --> G_special')
    if 'act' in menus['phases'] and any(l in menus['by_phase'].get('act', ()) for l in special):
        G.append('  R_act --> G_special')

    def box(gid, title, labels):
        G.append(f'  subgraph {gid}["{title}"]')
        ids = []
        for l in labels:
            only_extra = set(menus['seen'][l]) == {'extra'}
            text = option_label(l) + ('（仅额外行动）' if only_extra else '') + '<br/>' + chain_text(rec, l, ' → ', 3)
            nid = 'O_' + mid(l)
            G.append(f'    {nid}["{ml(text)}"]')
            ids.append(nid)
        for a, b in zip(ids, ids[1:]):
            G.append(f'    {a} ~~~ {b}')
        G.append('  end')
        G.append(f'  {gid} --> E')
    G.append('  E([行动结束])')
    if normal:
        box('G_normal', '普通行动', normal)
    if special:
        box('G_special', '特殊行动', special)
    G.append('  End([回合结束])')
    if 'extra' in menus['phases']:
        G.append('  E -.->|"有额外行动"| R_extra{"额外行动菜单<br/>来源限定"}')
        G.append('  R_extra -.->|"限定的普通行动"| G_normal')
        if 'pass' in options:
            G.append('  R_extra -->|"放弃额外行动"| End')
    G.append('  E --> End')
    return G


def node_rows(rec, keys, root_route):
    rows = []
    for key, how in keys:
        n = rec['nodes'].get(key)
        if not n:
            continue
        t = title_of(n)
        rows.append(f'| {qlabel(key, n)} | {qcode(key)} | {t or "—"} | {size(n)} | {samples(n, key.split("|")[0], key.split("|")[1])} | {route(key, root_route)} | {how} |')
    return rows


HEAD = '| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |\n|---|---|---|---|---|---|---|'


def notes(h):
    path = HERE / 'notes' / f'{h}.md'
    text = path.read_text() if path.exists() else '<!-- header -->\n<!-- rules -->\n<!-- tail -->\n'
    parts = re.split(r'^<!-- (header|rules|tail) -->\n', text, flags=re.M)
    return {parts[i]: parts[i + 1].strip() for i in range(1, len(parts), 2)}


def page(h):
    meta, rec = heroes[h], trace[h]
    note = notes(h)
    phases_seen = {}
    for ph in PHASES:
        for l in rec['roots'].get(ph, {}):
            phases_seen.setdefault(l, []).append(ph)
    # Cardinal's page lists only its own options (Lawgiver has its own page).
    if h == 'cardinal':
        own = {s['id'] for s in meta['skills']}
        phases_seen = {l: v for l, v in phases_seen.items() if len(l.split('/')) < 2 or l.split('/')[1] in own or l == 'activate/skip'}
    order = {'activate': 0, 'normal': 1, 'special': 2, 'pass': 3}
    options = sorted(phases_seen, key=lambda l: (order[kind(h, l)], -sum(rec['roots'][p].get(l, 0) for p in phases_seen[l])))
    menus = dict(options=options, seen=phases_seen, phases=[p for p in PHASES if rec['roots'].get(p)],
                 by_phase={p: set(rec['roots'].get(p, {})) for p in PHASES})
    L = [f'# {meta["name"]}（{h}）', '',
         f'[手册目录](README.md) · [英雄规则](../../2026-11-15-branch-targets/source/src/heroes/{RULE_DIR[h]}/index.js) · 专属网络 §{h}§', '']
    if h in FORM_OF:
        f = FORM_OF[h]
        L += [(f'**形态**　§{f}§。评分头输入形态；处在该形态时改用独立的形态评分头（初始复制英雄评分头），无形态时用英雄评分头。'
               if h in FORM_SPLIT else f'**形态**　§{f}§。评分头输入形态（从零初始化），与无形态共用同一个英雄评分头。'), '']
    if note.get('header'):
        L += [note['header'], '']
    L += ['## 一回合的流程', '', B3 + 'mermaid', *flowchart(h, rec, menus), B3, '',
          '菱形是根菜单。方框里每一行是一个根选项和选中后本人依次回答的题；普通行动与特殊行动分开，额外行动只能选来源允许的普通行动或放弃。'
          '「（可能）」表示这道题在部分结算里根本不存在；参数总要决定、只是有时只有一种取值的，不标（可能）。'
          '「＊」表示样本里这一步每次都只有一种取值，由程序直接选，不送进网络。'
          '任何一步只有一种取值时都由程序直接选。「（有差别的项）」表示参数包只问候选之间实际有差别的那几项。'
          '爆牌弃牌、治疗抵挡、应战是结算中途插入的题，不画在流程里。', '']
    L += ['## 根选项', '', '根菜单的请求编码都是 §action.direction§。「出现在」列出该选项出现过的根菜单。', '',
          '| 根选项 | 类别 | 根候选编码 | 评分 | 出现在 | 选中后依次再问 |', '|---|---|---|---|---|---|']
    KIND = {'activate': '启动', 'normal': '普通行动', 'special': '特殊行动', 'pass': '放弃'}
    for l in options:
        rr = '通用→英雄' if is_ordinary(l) else '英雄'
        L.append(f'| {option_label(l)} | {KIND[kind(h, l)]} | {option_code(l)} | {rr} | {"、".join(PH_SHORT[p] for p in phases_seen[l])} | {chain_text(rec, l)} |')
    L.append('')
    plain = {'attack', 'spell', 'refine', 'synthesize', 'purchase', 'pass', 'refresh', 'activate/skip'}
    for l in options:
        if l in plain:
            continue
        steps, follow = chain(rec, l)
        if not steps and not follow:
            continue
        rr = '通用→英雄' if is_ordinary(l) else '英雄'
        keys = []
        for st in steps:
            # The detail row is the node of the most common stage containing this step's parameters.
            cands = [k for k in rec['nodes'] if k.startswith('action|') and k.endswith('|' + l) and set(k.split('|')[1].split('+')) & set(st['union'])]
            if cands:
                k = max(cands, key=lambda k: rec['nodes'][k]['count'])
                if k not in [x for x, _ in keys]:
                    keys.append((k, '每次' if st['always'] else '视情况'))
        keys += [(f['key'], '每次' if f['always'] else '视情况') for f in follow]
        L += [f'**{option_label(l)}之后**', '', HEAD, *node_rows(rec, keys, rr)]
        multi = other_paths(rec, l)
        if multi:
            L.append('')
            L.append('样本中实际出现的提问顺序（只问有差别的参数，只有一种取值的步骤标＊，组合超过 96 项时分步问）：'
                     + '；'.join(' → '.join('§action.' + x.rstrip('?') + '§' + ('＊' if x.endswith('?') else '') for x in p.split('>')) for p in multi[:5]) + '。')
        L.append('')
    L += ['普通攻击、法术每次都要决定 §action.card§（选一张攻击牌或法术牌，等价牌合并）和 §action.targets§（选该牌可指定的目标）；'
          '只有一张可出的牌或只有一个合法目标时由程序直接选。牌候选自带它能指定的目标（§availabletargets§），'
          '所以只能打一个人的牌（如多数角色的魔弹）在选牌时已经看得到目标。提炼、合成问 §action.fees§（星石组成）。这些不再逐项列表。', '']
    ts = sorted(rec['turnStart'].items(), key=lambda x: -x[1])
    if ts:
        L += ['## 回合开始时', '', '本回合第一个根菜单之前由本人回答的题。', '', HEAD,
              *node_rows(rec, [(k, n) for k, n in ts if n >= 2], '英雄'), '']
    ins = sorted(rec['inserted'].items(), key=lambda x: -x[1])
    trig = {}
    for l, o in rec['options'].items():
        root_skill = l.split('/')[1] if '/' in l else None
        for key, n in o['follow'].items():
            parent = triggered(key, rec['nodes'].get(key), root_skill)
            if parent and key.split('|')[0] not in INSERTED:
                trig[key] = trig.get(key, 0) + n
    trig = sorted(((k, n) for k, n in trig.items() if n >= 2), key=lambda x: -x[1])
    if ins or trig:
        L += ['## 结算中插入的题', '',
              '伤害、摸牌、应战窗口等结算中途插入的题，与选了哪个根选项、回合走到哪一步没有固定关系。'
              '例如手牌已满时，对方发动自己的技能，插入的结算让本英雄超出手牌上限，就会问爆牌弃牌，不要求本英雄的行动以自己为目标。'
              '「出现」为本人回合内的次数，回合外遇到的同类题见下一节。', '']
        if ins:
            L += [HEAD, *node_rows(rec, ins, '英雄'), '']
        if trig:
            L += ['技能在伤害、士气、摸牌、回合开始或结束等时点触发时提的题，同样不属于某个根选项：', '',
                  '| 题 | 请求编码 | 触发技能 | 触发时点 | 候选数 | 候选样例 | 评分 | 出现 |', '|---|---|---|---|---|---|---|---|']
            for key, n in trig:
                node = rec['nodes'][key]
                parent = parent_of(node)
                when = '、'.join(sorted(TIMING_NAME.get(t, t) for t in TIMINGS.get(parent, ())))
                L.append(f'| {qlabel(key, node)} | {qcode(key)} | {name(parent)} | {when} | {size(node)} | {samples(node, key.split("|")[0])} | {route(key)} | {n} |')
            L.append('')
    out = sorted(rec['out'].items(), key=lambda x: -x[1])
    out = [(k, n) for k, n in out if not set(rec['nodes'][k]['sizes']) <= {'1'}]
    L += ['## 回合外的题', '', '别人回合中由本英雄作答的题。「出现」为次数。', '']
    L += [HEAD, *node_rows(rec, out, '英雄'), ''] if out else ['样本中没有出现。', '']
    L += ['## 规则要点', '', '样本覆盖不到的分支以这里和规则源码为准。', '', note.get('rules', ''), '']
    P = [f'回合({meta["name"]}):']
    if ts:
        P.append('  回合开始: 视情况问 ' + '、'.join(qlabel(k, rec['nodes'].get(k)) for k, n in ts if n >= 2))
    for ph in PHASES:
        if ph not in menus['phases']:
            continue
        labels = [l for l in options if ph in phases_seen[l]]
        P.append(f'  {PH[ph]}: 问 action.direction ∈ {{' + '，'.join(option_label(l) for l in labels) + '}')
    for title, group in (('启动', 'activate'), ('普通行动', 'normal'), ('特殊行动', 'special')):
        labels = [l for l in options if kind(h, l) == group]
        if not labels:
            continue
        P.append(f'  {title}:')
        for l in labels:
            tail = ' → 启动结算后的菜单' if group == 'activate' else ''
            P.append(f'    若 {option_label(l)}: {chain_text(rec, l)}{tail}')
    if ins or trig:
        P.append('  结算中随时可能插入（不属于任何根选项）: ' + '、'.join([qlabel(k) for k, _ in ins] + [qlabel(k, rec['nodes'].get(k)) for k, _ in trig]))
    if out:
        P.append('  回合外: ' + '；'.join(qlabel(k, rec['nodes'].get(k)) for k, _ in out[:6]))
    P.append('  # （可能）= 只在部分局面出现')
    L += ['## 伪代码', '', B3 + 'text', *P, B3, '']
    x = meta.get('sample')
    if x:
        msg = (f"构造种子 §{x['seed']}§。选择方向 §{x['opt']}§" + ('时，' if x['stage'] == 'direction' else '后，')
               + f"节点 §action.{x['stage']}§ 有 {x['n']} 项，下列为第 {x['idx']} 项的编码节选（下标从 0 开始）。")
        J = lambda v: json.dumps(v, ensure_ascii=False, separators=(',', ':'))
        L += ['## 一次实际输入', '', msg, '', B3 + 'text', 'categorical = ' + J(x['cat'])]
        if x['num']:
            L.append('numbers     = ' + J(x['num']))
        if x['ref']:
            L.append('refs        = ' + J(x['ref']))
        L += [B3, '']
    if note.get('tail'):
        L += [note['tail'], '']
    return T('\n'.join(L)).rstrip() + '\n', bool(menus['phases'] and 'act' in menus['phases']), [
        option_label(l) for l in options if not is_ordinary(l) and kind(h, l) != 'pass']


rows = []
for h in sorted(heroes, key=lambda h: heroes[h]['name']):
    if h not in trace:
        continue
    text, has_act, exclusive = page(h)
    (OUT / f'{h}.md').write_text(text)
    rows.append(f'| [{heroes[h]["name"]}]({h}.md) | {"有" if has_act else "无"} | {"、".join(exclusive)} |')
readme = OUT / 'README.md'
text = readme.read_text()
block = '<!-- heroes:start -->\n| 身份 | 启动 | 专属根选项 |\n|---|---|---|\n' + '\n'.join(rows) + '\n<!-- heroes:end -->'
text, n = re.subn(r'<!-- heroes:start -->.*?<!-- heroes:end -->', lambda m: block, text, flags=re.S)
if n != 1:
    raise SystemExit('README lacks the heroes markers')
readme.write_text(text)
print(len(rows), 'pages')
