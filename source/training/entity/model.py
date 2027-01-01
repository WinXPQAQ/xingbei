"""Entity policy prototype. Separate actor/critic; no privileged observations.

Vocabulary is explicit and checkpointed. Unknown features map to UNK, never hash.
An entity is encoded once; candidate pointers reuse contextual entity vectors.
"""
import math
import hashlib
import json
import os
from copy import deepcopy
import torch
from torch import nn

SCHEMA = 'entities-v7'
# Every value of a hero's public `form` state. Append only: the index selects a
# row of the hero head's form input. Index 0 is "no form".
FORMS = ('bleeding', 'boilingBlood', 'darkMoon', 'dragonFist', 'elfBlessing', 'eternalPrisoner',
         'exhausted', 'flame', 'glassRealm', 'heavenSin', 'holyFlame', 'iaido', 'phantom', 'prayer',
         'radiant', 'raging', 'runeBurst', 'shadowPrison', 'shikigami', '审判', '怜悯', '暗影', '潜行', '英灵')
FORM_IDS = {form: i+1 for i, form in enumerate(FORMS)}
# Heroes whose menus differ most between forms score any non-null form with a
# second hero head (initialized as a copy of the hero head).
FORM_SPLIT_HEROES = frozenset(('holyArcher', 'primalArcher', 'trickHolyArcher', 'yinYangMaster', 'bloodWitch',
                               'magicLancer', 'magicSwordsman', 'prayer', 'adjudicator', 'moonGoddess'))
FORM_PARAMETERS = ('v3_form_input', 'v3_form_score')
# Append-only registry of all 74 hero identities for unified entity-v3.3/v3.4/v3.6 conditioning.
# Index 0 is reserved for unknown/unconditioned hero. Never reorder existing indices!
HEROES_V33 = (
    'adjudicator', 'adventurer', 'apprenticeProducer', 'assassin', 'azureFlameWitch', 'bard',
    'barrierMaster', 'battleMage', 'beastWarrior', 'berserker', 'bloodSwordSpirit', 'bloodWitch',
    'brave', 'butterflyDancer', 'cardinal', 'chronicler', 'curseTalisman', 'defiler',
    'delinquentGirl', 'elementalist', 'elfArcher', 'enviousGirl', 'fighter', 'gluttonousGirl',
    'godEater', 'greedyGirl', 'guardianAngel', 'headMaid', 'heretic', 'heroicPuppet',
    'holidayMage', 'holyAdjudicator', 'holyArcher', 'holyLancer', 'inquisitor', 'lawgiver',
    'magicArcher', 'magicArcherEX', 'magicLancer', 'magicSwordsman', 'magicalGirl', 'marksman',
    'mischiefGirl', 'missionary', 'moonGoddess', 'mystic', 'nobleLady', 'orchestraLeader',
    'plagueMage', 'prayer', 'primalArcher', 'priest', 'ranger', 'redLotusKnight',
    'sage', 'saint', 'sealer', 'slothGirl', 'soulWarlock', 'spiritTide',
    'starfallWitch', 'swordChild', 'swordEmperor', 'swordWitch', 'talismanMaster', 'templar',
    'trickAdventurer', 'trickHolyArcher', 'valkyrie', 'windSwordmaster', 'witchHunter', 'yinYangMaster',
    'elderPriest', 'sinBishop',
)
HERO_IDS_V33 = {hero: i + 1 for i, hero in enumerate(HEROES_V33)}
# 0=ordinaryPlay, 1=econ(purchase/synthesize), 2=refine, 3=activate, 4=heroSkill, 5=other
ACTION_FAMILY_COUNT = 6
ACTION_FAMILY_OTHER = 5
BELIEF_CLASSES = 25
CARD_COUNT_V36_SYMBOLS = (
    'number:unseen_dark', 'number:unseen_water', 'number:unseen_fire',
    'number:unseen_wind', 'number:unseen_thunder', 'number:unseen_earth', 'number:unseen_light',
    'number:unseen_total', 'number:unseen_attack',
    'number:unseen_holyLight', 'number:unseen_magicBullet', 'number:unseen_holyShield',
    'number:unseen_poison', 'number:unseen_weakness',
    'number:unseen_holyLight_ratio', 'number:unseen_attack_ratio',
    'number:known_dark', 'number:known_water', 'number:known_fire',
    'number:known_wind', 'number:known_thunder', 'number:known_earth', 'number:known_light',
    'number:known_attack', 'number:known_holyLight', 'number:known_magicBullet',
)
REFINE_V41_SENTINEL = 'number:candTeamGemRatio'
REFINE_V41_SYMBOLS = (
    'number:candTeamGemRatio',
    'number:candTeamCrystalRatio',
    'number:candTeamHasGem',
    'number:candTeamGemShare',
    'number:candOwnEnergySpace',
    'number:candOwnGemCount',
    'number:candOwnCrystalCount',
    'number:candRefineCrystalOnly',
)
TACTICAL_V38_SENTINEL = 'number:enemySynthThreat'
TACTICAL_V38_SYMBOLS = (
    'number:enemySynthThreat',
    'number:actsBeforeNextAlly',
    'number:candBlocksLethalSynth',
    'number:candImmediateSynthWin',
    'number:candLeavesLethalOpen',
    'number:candEnergyDeficit',
)
OBS_V40_SENTINEL = 'number:candAllyHandSpace'
OBS_V40_SYMBOLS = (
    'number:unansweredMissingCount',
    'number:maxUnansweredMissing',
    'number:candEnemyUnansweredMatch',
    'number:candMaxEnemyUnanswered',
    'number:candAllyMissingRisk',
    'number:candAllyHighRiskMissing',
    'number:candAllyOverflowDanger',
    'number:candIsSelf',
    'number:candAllyHandSpace',
    'number:candAllyHealing',
    'number:candAllyHealingHeadroom',
    'number:candAllyHasShield',
    'number:candAllyDebuffCount',
    'number:candAllyEnergySpace',
    'number:candAllyOpenDoorScore',
    'number:teamPersonalEnergyTotal',
    'number:allyWithEnergyCount',
    'number:allyRefinedRecentCount',
    'number:candRefineUnlocksPaidSkill',
    'number:candRefineLeavesTeamStones',
    'number:candEnemyMoralePressure',
)
TEAM_COORD_V42_SENTINEL = 'number:candSynthLeavesStones'
TEAM_COORD_V42_SYMBOLS = ('number:allyNeedsGem', 'number:allyNeedsAnyEnergy', 'number:allyCanRefineClean', 'number:isImmediateNextAlly', 'number:candSynthLeavesStones', 'number:candSynthTeamCups', 'number:candSynthStarvesImmediateAlly', 'number:candSynthStarvesNextAlly', 'number:candSynthStarvesGemCore', 'number:candSynthHasSafeAlternative')
HISTORY_V40_SENTINEL = 'kind=turnSummary'
HISTORY_V40_LEGACY_SENTINEL = 'meta:keepLegacyHistory32'
CLEAN_MISSING_V40_SENTINEL = 'meta:cleanUnansweredMissing'
HISTORY_V40_SYMBOLS = (
    'kind=turnSummary',
    'mainAction=attack',
    'mainAction=spell',
    'mainAction=skill',
    'mainAction=purchase',
    'mainAction=synthesize',
    'mainAction=refine',
    'mainAction=unable',
    'mainAction=other',
    'number:turnDmgDealt',
    'number:turnMoraleDelta',
    'number:turnRefinedStones',
    'number:turnPaidSkills',
    'number:turnLightsSpent',
    'number:turnShieldsBroken',
    'number:turnCupsGained',
)


def collate_privileged(items, device='cpu'):
    """Collate omniscient CTDE training labels (strictly isolated from policy observations)."""
    privs = [
        (item.get('privileged') if isinstance(item, dict) and ('observation' in item or 'privileged' in item) else item)
        for item in items
    ]
    if not privs or all(p is None for p in privs):
        return None
    size = len(privs)
    hands = torch.zeros((size, 5, BELIEF_CLASSES), dtype=torch.float32)
    pool = torch.zeros((size, BELIEF_CLASSES), dtype=torch.float32)
    deck = torch.zeros((size, BELIEF_CLASSES), dtype=torch.float32)
    mask = torch.zeros((size,), dtype=torch.bool)
    for i, p in enumerate(privs):
        if p is None:
            continue
        h = p.get('hands')
        pl = p.get('pool')
        dk = p.get('deck')
        if not (isinstance(h, list) and len(h) == 5 and all(len(row) == BELIEF_CLASSES for row in h)
                and isinstance(pl, list) and len(pl) == BELIEF_CLASSES
                and isinstance(dk, list) and len(dk) == BELIEF_CLASSES):
            raise ValueError('Malformed privileged CTDE state')
        hands[i] = torch.tensor(h, dtype=torch.float32)
        pool[i] = torch.tensor(pl, dtype=torch.float32)
        deck[i] = torch.tensor(dk, dtype=torch.float32)
        mask[i] = True
    return dict(hands=hands.to(device), pool=pool.to(device), deck=deck.to(device), mask=mask.to(device))


def belief_nll_loss(belief_delta, privileged):
    """Cross-entropy over other seats' true hand card classes with unseen pool prior."""
    if privileged is None or not privileged['mask'].any():
        zero = belief_delta.sum() * 0.0
        return zero, 0.0, 0.0
    m = privileged['mask']
    hands = privileged['hands'][m]  # [N, 5, 25]
    pool = privileged['pool'][m]    # [N, 25]
    delta = belief_delta[m]         # [N, 5, 25]
    prior = pool.clamp_min(1e-3).log()[:, None, :].expand(-1, 5, -1)
    total_cards = hands.sum().clamp_min(1.0)
    pred_lp = (prior + delta).log_softmax(-1)
    nll = -(hands * pred_lp).sum() / total_cards
    with torch.no_grad():
        uniform_lp = prior.log_softmax(-1)
        uniform_nll = float((-(hands * uniform_lp).sum() / total_cards).item())
    return nll, float(nll.detach().item()), uniform_nll


def features(token):
    yield 'kind=' + token['kind'], 1.0
    for key, value in token['categorical'].items():
        for item in value if isinstance(value, list) else [value]:
            yield f'{key}={item}', 1.0
    for key, value in token['numbers'].items():
        if value is not None:
            yield 'number:' + key, math.copysign(math.log1p(abs(value)), value)


class Vocabulary:
    def __init__(self, symbols=None):
        self.symbols = symbols or ['<pad>', '<unknown>']
        self.ids = {symbol: i for i, symbol in enumerate(self.symbols)}
        self.digest = hashlib.sha256(json.dumps(self.symbols, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()

    @classmethod
    def fit(cls, observations):
        symbols = set()
        for observation in observations:
            for token in observation['entities'] + observation['candidates']:
                symbols.update(key for key, _ in features(token))
                for role, pointers in token['refs'].items():
                    symbols.update('ref:' + role + (f':{i}' if role == 'targets' else '') for i in range(len(pointers)))
        return cls(['<pad>', '<unknown>'] + sorted(symbols))

    def id(self, symbol):
        return self.ids.get(symbol, 1)



def pack_observation(observation, vocabulary):
    """Cache fixed features once per dataset, not on every optimizer step."""
    if observation['schema'] != SCHEMA or observation.get('wire'):
        raise ValueError('Expected raw entity observation')
    def pack(token):
        pairs = [(vocabulary.id(symbol), weight) for symbol, weight in features(token)]
        links = [(vocabulary.id('ref:' + role + (f':{i}' if role == 'targets' else '')), pointer)
                 for role, pointers in token['refs'].items() for i, pointer in enumerate(pointers)]
        return [[p[0] for p in pairs], [p[1] for p in pairs], [p[0] for p in links], [p[1] for p in links]]
    question = observation['entities'][observation['question']]['categorical']
    return dict(schema=SCHEMA, wire='sparse-v1', vocabulary=vocabulary.digest,
                question=observation['question'],
                decision_type=question['type'], decision_stage=question.get('stage', 'complete'),
                decision_skill=question.get('skill'),
                entities=[pack(t) for t in observation['entities']], candidates=[pack(t) for t in observation['candidates']],
                **({'v3': observation['v3']} if 'v3' in observation else {}))


def with_v3_routing(batch, observations, device, *, pack_route=False):
    routes = [observation.get('v3') for observation in observations]
    if all(route is None for route in routes):
        return batch
    ordinary, heroes, forms = [], [], []
    include_v34 = all(isinstance(route, dict) and route.get('roster') is not None for route in routes)
    roster_ids, teams, action_families = [], [], []
    for observation, route in zip(observations, routes):
        actions = (observation['action_count'] if observation.get('wire') == 'tensor-v1'
                   else len(observation['candidates']))
        if (not isinstance(route, dict) or not isinstance(route.get('hero'), str) or not route['hero']
                or not isinstance(route.get('ordinary'), list) or len(route['ordinary']) != actions
                or any(type(flag) is not bool for flag in route['ordinary'])):
            raise ValueError('Invalid V3 decision routing')
        form = route.get('form')
        if form is not None and form not in FORM_IDS:
            raise ValueError(f'Unknown V3 form: {form}')
        ordinary.append(route['ordinary'] + [False] * (batch['actions'] - actions))
        heroes.append(route['hero'])
        forms.append(form)
        if include_v34:
            roster = route.get('roster')
            team_list = route.get('teams')
            family_list = route.get('actionFamily')
            if (not isinstance(roster, list) or len(roster) != 6
                    or any(not isinstance(h, str) or not h for h in roster)):
                raise ValueError('Invalid V3.4 roster metadata')
            if (not isinstance(team_list, list) or len(team_list) != 6
                    or any(type(t) is not int or t not in (0, 1) for t in team_list)):
                raise ValueError('Invalid V3.4 teams metadata')
            if (not isinstance(family_list, list) or len(family_list) != actions
                    or any(type(f) is not int or not 0 <= f < ACTION_FAMILY_COUNT for f in family_list)):
                raise ValueError('Invalid V3.4 actionFamily metadata')
            roster_ids.append([HERO_IDS_V33.get(h, 0) for h in roster])
            teams.append(team_list)
            action_families.append(family_list + [ACTION_FAMILY_OTHER] * (batch['actions'] - actions))
    if pack_route:
        if not include_v34 or len(routes) != 1:
            raise ValueError('Expected a single V3.4 frame')
        return dict(batch, route_ids=roster_ids[0]+teams[0]+[FORM_IDS.get(forms[0], 0)],
                    ordinary=ordinary[0], families=action_families[0])
    result = {**batch, 'v3_ordinary': torch.tensor(ordinary, device=device, dtype=torch.bool),
              'v3_heroes': tuple(heroes), 'v3_forms': tuple(forms)}
    if include_v34:
        result['v3_roster_ids'] = torch.tensor(roster_ids, device=device, dtype=torch.long)
        result['v3_teams'] = torch.tensor(teams, device=device, dtype=torch.long)
        result['v3_action_family'] = torch.tensor(action_families, device=device, dtype=torch.long)
    return result


def prepare_observation(observation, vocabulary, *, pack_route=False):
    if observation.get('wire') == 'tensor-v1':
        if observation['schema'] != SCHEMA or observation['vocabulary'] != vocabulary.digest:
            raise ValueError('Tensor observation/checkpoint mismatch')
        return with_v3_routing(observation['tensors'], [observation], 'cpu', pack_route=pack_route)
    return collate([observation], vocabulary)


def collate_prepared(entries, device='cpu'):
    batch = collate_prepared_tokens(entries, device)
    if not any('v3_ordinary' in entry for entry in entries):
        return batch
    if not all('v3_ordinary' in entry and 'v3_heroes' in entry for entry in entries):
        raise ValueError('V3 routing missing from part of the policy batch')
    ordinary = nn.utils.rnn.pad_sequence(
        [entry['v3_ordinary'][0] for entry in entries], batch_first=True).to(device)
    result = {**batch, 'v3_ordinary': ordinary,
              'v3_heroes': tuple(entry['v3_heroes'][0] for entry in entries),
              'v3_forms': tuple(entry.get('v3_forms', (None,))[0] for entry in entries)}
    if all('v3_roster_ids' in entry and 'v3_teams' in entry and 'v3_action_family' in entry for entry in entries):
        result['v3_roster_ids'] = torch.cat([entry['v3_roster_ids'] for entry in entries], dim=0).to(device)
        result['v3_teams'] = torch.cat([entry['v3_teams'] for entry in entries], dim=0).to(device)
        result['v3_action_family'] = nn.utils.rnn.pad_sequence(
            [entry['v3_action_family'][0] for entry in entries],
            batch_first=True, padding_value=ACTION_FAMILY_OTHER).to(device)
    else:
        for key in ('v3_roster_ids', 'v3_teams', 'v3_action_family'):
            result.pop(key, None)
    return result


def collate_prepared_tokens(entries, device):
    if str(device).startswith('cuda') and os.environ.get('XINGBEI_COLLATE_MODE') == 'gpu':
        from batching import collate_gpu
        return collate_gpu(entries, device)
    if len(entries) == 1:
        return {key: value.to(device, copy=True) if isinstance(value, torch.Tensor) else value
                for key, value in entries[0].items()}
    entities = max(entry['entities'] for entry in entries)
    actions = max(entry['actions'] for entry in entries)
    width = entities + actions
    entity_counts = torch.tensor([entry['entities'] for entry in entries])
    action_counts = torch.tensor([entry['actions'] for entry in entries])
    batch = {key: torch.cat([entry[key] for entry in entries])
             for key in ('rows', 'ids', 'weights', 'source', 'target', 'roles', 'question')}
    # Repeat each observation's boundary, candidate padding and batch offset
    # across its features/references, then adjust all indices in two operations.
    layout = torch.stack((entity_counts, entities - entity_counts,
                          torch.arange(len(entries)) * width), dim=1)
    for key in ('rows', 'source'):
        lengths = torch.tensor([entry[key].numel() for entry in entries])
        positions = torch.repeat_interleave(layout, lengths, dim=0, output_size=batch[key].numel())
        batch[key] += (batch[key] >= positions[:, 0]) * positions[:, 1] + positions[:, 2]
        if key == 'source':
            batch['target'] += positions[:, 2]
    columns = torch.arange(width).unsqueeze(0)
    mask = ((columns >= entity_counts.unsqueeze(1))
            & ((columns < entities) | (columns >= entities + action_counts.unsqueeze(1))))
    return {**{key: value.to(device) for key, value in batch.items()},
            'mask': mask.to(device), 'entities': entities, 'actions': actions}


def collate(observations, vocabulary, device='cpu'):
    if any(o.get('wire') == 'tensor-v1' for o in observations):
        return collate_prepared([prepare_observation(o, vocabulary) for o in observations], device)
    if any(o['schema'] != SCHEMA for o in observations):
        raise ValueError('Incompatible observation schema')
    batch = len(observations)
    entity_count = max(len(o['entities']) for o in observations)
    action_count = max(len(o['candidates']) for o in observations)
    width = entity_count + action_count
    rows, ids, weights, source, target, role_ids = [], [], [], [], [], []
    mask = torch.ones((batch, width), dtype=torch.bool)
    for b, observation in enumerate(observations):
        packed = observation.get('wire') == 'sparse-v1'
        if observation.get('wire') not in (None, 'sparse-v1'):
            raise ValueError('Unknown wire format')
        if packed and observation['vocabulary'] != vocabulary.digest:
            raise ValueError('Wire/checkpoint vocabulary mismatch')
        for group, offset in [('entities', 0), ('candidates', entity_count)]:
            mask[b, offset:offset + len(observation[group])] = False
            for i, token in enumerate(observation[group]):
                row = b * width + offset + i
                if packed:
                    feature_ids, feature_weights, roles, pointers = token
                    if len(feature_ids) != len(feature_weights) or len(roles) != len(pointers):
                        raise ValueError('Malformed sparse token')
                    rows.extend([row] * len(feature_ids))
                    ids.extend(feature_ids)
                    weights.extend(feature_weights)
                    for role_id, pointer in zip(roles, pointers):
                        if not 0 <= pointer < len(observation['entities']):
                            raise ValueError('Invalid entity pointer')
                        source.append(row); target.append(b * width + pointer); role_ids.append(role_id)
                    continue
                entries = ((vocabulary.id(symbol), weight) for symbol, weight in features(token))
                relations = ((vocabulary.id('ref:' + role + (f':{i}' if role == 'targets' else '')), pointer)
                             for role, pointers in token['refs'].items() for i, pointer in enumerate(pointers))
                for feature_id, weight in entries:
                    rows.append(row); ids.append(feature_id); weights.append(weight)
                for role_id, pointer in relations:
                    if not 0 <= pointer < len(observation['entities']):
                        raise ValueError('Invalid entity pointer')
                    source.append(row); target.append(b * width + pointer); role_ids.append(role_id)
    tensor = lambda data, dtype=torch.long: torch.tensor(data, dtype=dtype, device=device)
    batch = dict(rows=tensor(rows), ids=tensor(ids), weights=tensor(weights, torch.float32),
                 source=tensor(source), target=tensor(target), roles=tensor(role_ids),
                 mask=mask.to(device), entities=entity_count, actions=action_count,
                 question=tensor([o['question'] for o in observations]))
    return with_v3_routing(batch, observations, device)


class EntityEncoder(nn.Module):
    def __init__(self, vocabulary_size, width=96, layers=2, heads=4):
        super().__init__()
        if width < heads or width % heads:
            raise ValueError(f'width ({width}) must be divisible by heads ({heads})')
        self.width = width
        self.heads = heads
        self.features = nn.Embedding(vocabulary_size, width, padding_idx=0)
        self.roles = nn.Embedding(vocabulary_size, width, padding_idx=0)
        self.norm = nn.LayerNorm(width)
        self.transformer = nn.TransformerEncoder(nn.TransformerEncoderLayer(
            width, heads, width * 3, dropout=0, batch_first=True, norm_first=True),
            layers, enable_nested_tensor=False)

    def tokens(self, batch):
        count = batch['mask'].numel()
        vectors = self.features.weight.new_zeros((count, self.width))
        vectors.index_add_(0, batch['rows'], self.features(batch['ids']) * batch['weights'][:, None])
        return self.norm(vectors)

    def relate(self, vectors, batch, contextual=None):
        values = vectors if contextual is None else contextual
        messages = values[batch['target']] * torch.tanh(self.roles(batch['roles']))
        relations = torch.zeros_like(vectors)
        relations.index_add_(0, batch['source'], messages)
        return self.norm(vectors + relations)

    def forward(self, batch, with_actions=True, return_players=False, return_entities=False):
        size, total = batch['mask'].shape
        count = batch['entities']
        raw = self.tokens(batch)
        linked = self.relate(raw, batch).reshape(size, total, self.width)
        entity_pad = batch['mask'][:, :count]
        contextual = self.transformer(linked[:, :count], src_key_padding_mask=entity_pad)
        question = contextual[torch.arange(size, device=contextual.device), batch['question']]
        if return_players:
            player_slots = min(6, count)
            players = contextual[:, :player_slots]
            player_pad = entity_pad[:, :player_slots]
            if player_slots < 6:
                pad_n = 6 - player_slots
                players = torch.cat((players, players.new_zeros((size, pad_n, self.width))), dim=1)
                player_pad = torch.cat((player_pad, torch.ones((size, pad_n), device=players.device, dtype=torch.bool)), dim=1)
        if not with_actions:
            if return_entities:
                return (question, players, player_pad, contextual, entity_pad) if return_players else (question, contextual, entity_pad)
            return (question, players, player_pad) if return_players else question
        # Candidate contents do not enter the entity Transformer. This avoids
        # quadratic attention across the potentially large candidate set.
        all_context = torch.cat((contextual, linked[:, count:]), dim=1).reshape(-1, self.width)
        actions = self.relate(raw, batch, all_context).reshape(size, total, self.width)[:, count:]
        if return_entities:
            return (question, actions, players, player_pad, contextual, entity_pad) if return_players else (question, actions, contextual, entity_pad)
        if return_players:
            return question, actions, players, player_pad
        return question, actions


class EntityPolicy(nn.Module):
    def __init__(
        self,
        vocabulary_size,
        width=96,
        layers=2,
        value_scale=1.0,
        v33=False,
        v34=False,
        v36_ctde=False,
        num_heroes=None,
        heads=4,
        critic_width=None,
        critic_layers=None,
        critic_heads=None,
        cand_entity_attn=False,
        cand_self_attn=False,
        priv_residual=False,
        actor_mask_token_id=None,
    ):
        super().__init__()
        heads = int(heads)
        c_width = int(critic_width) if critic_width is not None else int(width)
        c_layers = int(critic_layers) if critic_layers is not None else int(layers)
        c_heads = int(critic_heads) if critic_heads is not None else int(heads)
        if width < heads or width % heads or layers < 1 or not 1 <= value_scale <= 2:
            raise ValueError('Invalid entity model dimensions or value scale')
        if c_width < c_heads or c_width % c_heads or c_layers < 1:
            raise ValueError('Invalid critic model dimensions')
        if v36_ctde:
            v34 = True
        if v33 and v34:
            raise ValueError('EntityPolicy cannot enable both v33 and v34 simultaneously')
        self.num_heroes = int(num_heroes) if num_heroes is not None else len(HEROES_V33)
        self.heads = heads
        self.critic_width = c_width
        self.critic_layers = c_layers
        self.critic_heads = c_heads
        self.cand_entity_attn = bool(cand_entity_attn)
        self.cand_self_attn = bool(cand_self_attn)
        self.priv_residual = bool(priv_residual)
        self.actor_mask_token_id = int(actor_mask_token_id) if actor_mask_token_id is not None else None
        self.config = dict(vocabulary_size=vocabulary_size, width=width, layers=layers)
        if heads != 4:
            self.config['heads'] = heads
        if c_width != width:
            self.config['critic_width'] = c_width
        if c_layers != layers:
            self.config['critic_layers'] = c_layers
        if c_heads != heads:
            self.config['critic_heads'] = c_heads
        if self.cand_entity_attn:
            self.config['cand_entity_attn'] = True
        if self.cand_self_attn:
            self.config['cand_self_attn'] = True
        if self.priv_residual:
            self.config['priv_residual'] = True
        if self.actor_mask_token_id is not None:
            self.config['actor_mask_token_id'] = self.actor_mask_token_id
        self.actor = EntityEncoder(vocabulary_size, width=width, layers=layers, heads=heads)
        self.critic = EntityEncoder(vocabulary_size, width=c_width, layers=c_layers, heads=c_heads)
        self.value_scale = value_scale
        if value_scale != 1:
            self.config['value_scale'] = value_scale
        self.score = nn.Sequential(nn.Linear(width * 2, width), nn.GELU(), nn.Linear(width, 1))
        self.value = nn.Sequential(nn.Linear(c_width, c_width), nn.GELU(), nn.Linear(c_width, 1), nn.Tanh())
        self.v3_phase = None
        self.initial_hero_heads = False
        self.v33 = bool(v33)
        self.v34 = bool(v34)
        self.v36_ctde = bool(v36_ctde)
        if self.v33:
            self.config['v33'] = True
            self.config['num_heroes'] = self.num_heroes
            self._init_v33(width, c_width)
        elif self.v34:
            self.config['v34'] = True
            self.config['num_heroes'] = self.num_heroes
            self._init_v34(width, c_width)
            if self.v36_ctde:
                self.config['v36_ctde'] = True
                self._init_v36_ctde(width, c_width)
            if self.cand_entity_attn or self.cand_self_attn:
                self._init_v39_interactions(width)

    def _init_v33(self, width, c_width=None):
        """End-to-end unfrozen V3.3 unified multi-hero policy/value conditioning."""
        cw = c_width or width
        self.v33_hero_embed = nn.Embedding(self.num_heroes + 1, width, padding_idx=0)
        nn.init.normal_(self.v33_hero_embed.weight, mean=0.0, std=0.02)
        with torch.no_grad():
            self.v33_hero_embed.weight[0].zero_()
        self.v33_form_embed = nn.Embedding(len(FORMS) + 1, width, padding_idx=0)
        nn.init.normal_(self.v33_form_embed.weight, mean=0.0, std=0.02)
        with torch.no_grad():
            self.v33_form_embed.weight[0].zero_()
        self.v33_ordinary_embed = nn.Embedding(2, width * 2)
        nn.init.zeros_(self.v33_ordinary_embed.weight)
        self.v33_film = nn.Linear(width, width * 4)
        nn.init.zeros_(self.v33_film.weight)
        nn.init.zeros_(self.v33_film.bias)
        self.v33_hero_score = nn.Sequential(nn.Linear(width * 3, width), nn.GELU(), nn.Linear(width, 1))
        nn.init.zeros_(self.v33_hero_score[-1].weight)
        nn.init.zeros_(self.v33_hero_score[-1].bias)
        self.v33_critic_cond = nn.ModuleDict({
            'hero_embed': nn.Embedding(self.num_heroes + 1, cw, padding_idx=0),
            'form_embed': nn.Embedding(len(FORMS) + 1, cw, padding_idx=0),
            'film': nn.Linear(cw, cw * 2),
        })
        # Nonzero embedding init + zero FiLM init preserves exact identity at step 0
        # while ensuring immediate nonzero gradients through both FiLM and embeddings.
        nn.init.normal_(self.v33_critic_cond['hero_embed'].weight, mean=0.0, std=0.02)
        nn.init.normal_(self.v33_critic_cond['form_embed'].weight, mean=0.0, std=0.02)
        with torch.no_grad():
            self.v33_critic_cond['hero_embed'].weight[0].zero_()
            self.v33_critic_cond['form_embed'].weight[0].zero_()
        nn.init.zeros_(self.v33_critic_cond['film'].weight)
        nn.init.zeros_(self.v33_critic_cond['film'].bias)

    def _v33_hero_form_ids(self, batch, size, device):
        heroes = batch.get('v3_heroes')
        forms = batch.get('v3_forms') or (None,) * size
        hero_ids = torch.tensor(
            [HERO_IDS_V33.get(h, 0) if HERO_IDS_V33.get(h, 0) <= self.num_heroes else 0 for h in heroes] if heroes is not None else [0] * size,
            device=device, dtype=torch.long,
        )
        form_ids = torch.tensor(
            [FORM_IDS.get(f, 0) if f is not None else 0 for f in forms],
            device=device, dtype=torch.long,
        )
        return hero_ids, form_ids

    def v33_logits(self, features, batch, valid):
        if 'v3_ordinary' not in batch or 'v3_heroes' not in batch:
            raise ValueError('Unified V3.3 policy requires explicit V3 decision routing')
        size, actions, _ = features.shape
        hero_ids, form_ids = self._v33_hero_form_ids(batch, size, features.device)
        h_ctx = self.v33_hero_embed(hero_ids) + self.v33_form_embed(form_ids)
        ordinary_emb = self.v33_ordinary_embed((batch['v3_ordinary'] & valid).long())
        gamma, beta = self.v33_film(h_ctx).chunk(2, dim=-1)
        modulated = (features + ordinary_emb) * (1.0 + gamma[:, None, :]) + beta[:, None, :]
        base_score = self.score(modulated).squeeze(-1)
        h_expanded = h_ctx[:, None, :].expand(-1, actions, -1)
        hero_delta = self.v33_hero_score(torch.cat((modulated, h_expanded), dim=-1)).squeeze(-1)
        return base_score + hero_delta

    def _init_v34(self, width, c_width=None):
        """V3.4 roster-conditioned actor/critic + Candidate->6-Player cross-attention."""
        cw = c_width or width
        self.v34_hero_embed = nn.Embedding(self.num_heroes + 1, width, padding_idx=0)
        nn.init.normal_(self.v34_hero_embed.weight, mean=0.0, std=0.02)
        with torch.no_grad():
            self.v34_hero_embed.weight[0].zero_()
        self.v34_form_embed = nn.Embedding(len(FORMS) + 1, width, padding_idx=0)
        nn.init.normal_(self.v34_form_embed.weight, mean=0.0, std=0.02)
        with torch.no_grad():
            self.v34_form_embed.weight[0].zero_()
        self.v34_seat_embed = nn.Embedding(6, width)
        nn.init.normal_(self.v34_seat_embed.weight, mean=0.0, std=0.02)
        self.v34_roster_proj = nn.Sequential(nn.Linear(width * 4, width), nn.GELU(), nn.Linear(width, width))
        self.v34_family_embed = nn.Embedding(ACTION_FAMILY_COUNT, width * 2)
        nn.init.normal_(self.v34_family_embed.weight, mean=0.0, std=0.02)
        self.v34_ordinary_embed = nn.Embedding(2, width * 2)
        nn.init.normal_(self.v34_ordinary_embed.weight, mean=0.0, std=0.02)
        self.v34_film = nn.Linear(width, width * 4)
        nn.init.normal_(self.v34_film.weight, mean=0.0, std=0.01)
        nn.init.zeros_(self.v34_film.bias)
        self.v34_attn_q_norm = nn.LayerNorm(width)
        self.v34_attn_kv_norm = nn.LayerNorm(width)
        self.v34_cand_player_attn = nn.MultiheadAttention(width, self.heads, dropout=0.0, batch_first=True)
        self.v34_attn_out_norm = nn.LayerNorm(width)
        self.v34_hero_score = nn.Sequential(nn.Linear(width * 4, width), nn.GELU(), nn.Linear(width, 1))
        nn.init.normal_(self.v34_hero_score[-1].weight, mean=0.0, std=0.01)
        nn.init.zeros_(self.v34_hero_score[-1].bias)
        # Strictly separate critic roster conditioning (never shares weights with actor).
        self.v34_critic_cond = nn.ModuleDict({
            'hero_embed': nn.Embedding(self.num_heroes + 1, cw, padding_idx=0),
            'form_embed': nn.Embedding(len(FORMS) + 1, cw, padding_idx=0),
            'roster_proj': nn.Sequential(nn.Linear(cw * 4, cw), nn.GELU(), nn.Linear(cw, cw)),
            'film': nn.Linear(cw, cw * 2),
        })
        nn.init.normal_(self.v34_critic_cond['hero_embed'].weight, mean=0.0, std=0.02)
        nn.init.normal_(self.v34_critic_cond['form_embed'].weight, mean=0.0, std=0.02)
        with torch.no_grad():
            self.v34_critic_cond['hero_embed'].weight[0].zero_()
            self.v34_critic_cond['form_embed'].weight[0].zero_()
        nn.init.normal_(self.v34_critic_cond['film'].weight, mean=0.0, std=0.01)
        nn.init.zeros_(self.v34_critic_cond['film'].bias)

    def _init_v36_ctde(self, width, c_width=None):
        """V3.6 CTDE omniscient critic fusion + legal Actor auxiliary hand-belief head.

        Both final output layers are zero-initialized so warm-starting from an existing
        entity-v3.4 checkpoint is exact-identity at step 0 with immediate nonzero step-1 gradients.
        """
        cw = c_width or width
        priv_fuse = nn.Sequential(nn.Linear(cw * 3, cw), nn.GELU(), nn.Linear(cw, cw))
        if self.priv_residual:
            nn.init.normal_(priv_fuse[-1].weight, mean=0.0, std=0.02)
            nn.init.zeros_(priv_fuse[-1].bias)
        else:
            nn.init.zeros_(priv_fuse[-1].weight)
            nn.init.zeros_(priv_fuse[-1].bias)
        priv_modules = {
            'hand_proj': nn.Sequential(nn.Linear(BELIEF_CLASSES, cw), nn.GELU(), nn.Linear(cw, cw)),
            'seat_embed': nn.Embedding(5, cw),
            'deck_proj': nn.Sequential(nn.Linear(BELIEF_CLASSES, cw), nn.GELU(), nn.Linear(cw, cw)),
            'q_norm': nn.LayerNorm(cw),
            'kv_norm': nn.LayerNorm(cw),
            'attn': nn.MultiheadAttention(cw, self.critic_heads, dropout=0.0, batch_first=True),
            'fuse': priv_fuse,
        }
        if self.priv_residual:
            delta_head = nn.Linear(cw, 1)
            nn.init.zeros_(delta_head.weight)
            nn.init.zeros_(delta_head.bias)
            priv_modules['delta_head'] = delta_head
        self.v36_priv_critic = nn.ModuleDict(priv_modules)
        nn.init.normal_(self.v36_priv_critic['seat_embed'].weight, mean=0.0, std=0.02)
        belief_net = nn.Sequential(nn.Linear(width * 2, width), nn.GELU(), nn.Linear(width, BELIEF_CLASSES))
        nn.init.zeros_(belief_net[-1].weight)
        nn.init.zeros_(belief_net[-1].bias)
        self.v36_belief_head = nn.ModuleDict({
            'seat_embed': nn.Embedding(5, width),
            'net': belief_net,
        })
        nn.init.normal_(self.v36_belief_head['seat_embed'].weight, mean=0.0, std=0.02)

    def _init_v39_interactions(self, width):
        """Zero-initialized residual Candidate->All-Entities Cross-Attention & Set Candidate Self-Attention."""
        if self.cand_entity_attn:
            out_proj = nn.Linear(width, width)
            nn.init.zeros_(out_proj.weight)
            nn.init.zeros_(out_proj.bias)
            ffn = nn.Sequential(nn.LayerNorm(width), nn.Linear(width, width * 2), nn.GELU(), nn.Linear(width * 2, width))
            nn.init.zeros_(ffn[-1].weight)
            nn.init.zeros_(ffn[-1].bias)
            self.v39_cand_entity_attn = nn.ModuleDict({
                'q_norm': nn.LayerNorm(width),
                'kv_norm': nn.LayerNorm(width),
                'attn': nn.MultiheadAttention(width, self.heads, dropout=0.0, batch_first=True),
                'out_proj': out_proj,
                'ffn': ffn,
            })
        if self.cand_self_attn:
            s_out = nn.Linear(width, width)
            nn.init.zeros_(s_out.weight)
            nn.init.zeros_(s_out.bias)
            s_ffn = nn.Sequential(nn.LayerNorm(width), nn.Linear(width, width * 2), nn.GELU(), nn.Linear(width * 2, width))
            nn.init.zeros_(s_ffn[-1].weight)
            nn.init.zeros_(s_ffn[-1].bias)
            self.v39_cand_self_attn = nn.ModuleDict({
                'norm': nn.LayerNorm(width),
                'attn': nn.MultiheadAttention(width, self.heads, dropout=0.0, batch_first=True),
                'out_proj': s_out,
                'ffn': s_ffn,
            })

    def _compute_belief_delta(self, question, players):
        """Predict log multiplicative correction [B, 5, 25] from legal Actor player tokens 1..5."""
        other_players = players[:, 1:6]  # [B, 5, W]
        if other_players.shape[1] < 5:
            pad_n = 5 - other_players.shape[1]
            other_players = torch.cat((other_players, other_players.new_zeros((other_players.shape[0], pad_n, other_players.shape[2]))), dim=1)
        p_in = other_players + self.v36_belief_head['seat_embed'].weight.unsqueeze(0)
        q_in = question[:, None, :].expand(-1, 5, -1)
        return self.v36_belief_head['net'](torch.cat((p_in, q_in), dim=-1))

    def _v34_roster_context(self, batch, hero_embed, form_embed, roster_proj, size, device):
        if 'v3_roster_ids' not in batch or 'v3_teams' not in batch:
            raise ValueError('Unified V3.4 policy requires explicit V3.4 roster and team routing')
        roster_ids = batch['v3_roster_ids'].to(device)
        roster_ids = torch.where(roster_ids <= self.num_heroes, roster_ids, torch.zeros_like(roster_ids))
        teams = batch['v3_teams'].to(device)
        form_ids = batch.get('v3_form_ids')
        if form_ids is None:
            forms = batch.get('v3_forms') or (None,) * size
            form_ids = torch.tensor([FORM_IDS.get(f, 0) for f in forms], device=device, dtype=torch.long)
        roster_emb = hero_embed(roster_ids)  # [B, 6, W]
        own_emb = roster_emb[:, 0] + form_embed(form_ids)
        other_emb = roster_emb[:, 1:]  # [B, 5, W]
        other_teams = teams[:, 1:]  # [B, 5]
        ally_mask = other_teams == 0
        enemy_mask = other_teams == 1
        ally_mean = (other_emb * ally_mask.unsqueeze(-1)).sum(dim=1) / ally_mask.sum(dim=1, keepdim=True).clamp(min=1)
        enemy_mean = (other_emb * enemy_mask.unsqueeze(-1)).sum(dim=1) / enemy_mask.sum(dim=1, keepdim=True).clamp(min=1)
        # Strict descending seat priority [5, 4, 3, 2, 1] makes argmax tie-free across CPU/CUDA.
        seat_priority = torch.arange(5, 0, -1, device=device, dtype=torch.long).unsqueeze(0)
        first_ally_idx = (ally_mask.long() * seat_priority).argmax(dim=1)
        has_ally = ally_mask.any(dim=1).unsqueeze(-1).to(other_emb.dtype)
        next_ally_emb = other_emb[torch.arange(size, device=device), first_ally_idx] * has_ally
        return roster_proj(torch.cat((own_emb, ally_mean, next_ally_emb, enemy_mean), dim=-1))

    def _apply_v39_interactions(self, actions, entities, entity_pad, valid):
        x = actions
        if self.cand_entity_attn:
            m = self.v39_cand_entity_attn
            safe_ep = torch.where(entity_pad.all(dim=1, keepdim=True), torch.zeros_like(entity_pad), entity_pad)
            ao, _ = m['attn'](m['q_norm'](x), m['kv_norm'](entities), m['kv_norm'](entities),
                              key_padding_mask=safe_ep, need_weights=False)
            x = x + m['out_proj'](ao)
            x = x + m['ffn'](x)
        if self.cand_self_attn:
            m = self.v39_cand_self_attn
            cand_pad = ~valid
            safe_cp = torch.where(cand_pad.all(dim=1, keepdim=True), torch.zeros_like(cand_pad), cand_pad)
            h = m['norm'](x)
            so, _ = m['attn'](h, h, h, key_padding_mask=safe_cp, need_weights=False)
            x = x + m['out_proj'](so) * valid.unsqueeze(-1).to(x.dtype)
            x = x + m['ffn'](x) * valid.unsqueeze(-1).to(x.dtype)
        return x

    def v34_logits(self, query, actions, players, player_pad, batch, valid, entities=None, entity_pad=None, return_repr=False):
        if 'v3_ordinary' not in batch or 'v3_action_family' not in batch or 'v3_roster_ids' not in batch:
            raise ValueError('Unified V3.4 policy requires explicit V3.4 decision routing')
        size, num_actions, _ = actions.shape
        device = actions.device
        roster_ctx = self._v34_roster_context(
            batch, self.v34_hero_embed, self.v34_form_embed, self.v34_roster_proj, size, device,
        )
        if (self.cand_entity_attn or self.cand_self_attn) and entities is not None:
            actions = self._apply_v39_interactions(actions, entities, entity_pad, valid)
        q_in = self.v34_attn_q_norm(actions)
        kv_in = self.v34_attn_kv_norm(players + self.v34_seat_embed.weight.unsqueeze(0))
        attn_out, _ = self.v34_cand_player_attn(
            q_in, kv_in, kv_in, key_padding_mask=player_pad, need_weights=False,
        )
        attn_ctx = self.v34_attn_out_norm(actions + attn_out)
        features = torch.cat((query, attn_ctx), dim=-1)
        family_ids = torch.where(
            valid,
            batch['v3_action_family'].to(device),
            torch.full_like(batch['v3_action_family'], ACTION_FAMILY_OTHER, device=device),
        )
        family_emb = self.v34_family_embed(family_ids)
        ordinary_emb = self.v34_ordinary_embed((batch['v3_ordinary'] & valid).long())
        gamma, beta = self.v34_film(roster_ctx).chunk(2, dim=-1)
        modulated = (features + family_emb + ordinary_emb) * (1.0 + gamma[:, None, :]) + beta[:, None, :]
        base_score = self.score(modulated).squeeze(-1)
        roster_expanded = roster_ctx[:, None, :].expand(-1, num_actions, -1)
        hero_delta = self.v34_hero_score(torch.cat((modulated, roster_expanded, attn_out), dim=-1)).squeeze(-1)
        logits = base_score + hero_delta
        if return_repr:
            return logits, torch.cat((modulated, roster_expanded), dim=-1)
        return logits

    def critic_state_dict(self):
        state = {'critic': self.critic.state_dict(), 'value': self.value.state_dict()}
        if self.v33:
            state['v33_critic_cond'] = self.v33_critic_cond.state_dict()
        elif self.v34:
            state['v34_critic_cond'] = self.v34_critic_cond.state_dict()
            if self.v36_ctde:
                state['v36_priv_critic'] = self.v36_priv_critic.state_dict()
        return state

    def load_critic_state_dict(self, state):
        if self.v33 and 'v33_critic_cond' not in state:
            raise ValueError('Critic snapshot missing v33_critic_cond')
        if self.v34 and 'v34_critic_cond' not in state:
            raise ValueError('Critic snapshot missing v34_critic_cond')
        if self.v36_ctde and 'v36_priv_critic' not in state:
            raise ValueError('Critic snapshot missing v36_priv_critic')
        self.critic.load_state_dict(state['critic'])
        self.value.load_state_dict(state['value'])
        if self.v33:
            self.v33_critic_cond.load_state_dict(state['v33_critic_cond'])
        elif self.v34:
            self.v34_critic_cond.load_state_dict(state['v34_critic_cond'])
            if self.v36_ctde:
                self.v36_priv_critic.load_state_dict(state['v36_priv_critic'])

    def enable_v3(self):
        """Initialize independent hero scores from the existing V2 actor."""
        if self.v33 or self.v34:
            raise ValueError('Unified entity-v3.3/v3.4 policy cannot enable legacy frozen V3 mode')
        if self.v3_phase is not None:
            raise ValueError('V3 policy is already initialized')
        self.v3_reference_score = deepcopy(self.score).requires_grad_(False)
        # Retain the original parameter names for existing checkpoints and optimizer states.
        self.v3_sage_score = deepcopy(self.score)
        # Zero-initialized: hero scores are unchanged until the form input trains.
        self.v3_form_input = nn.Embedding(len(FORMS)+1, self.score[0].in_features, padding_idx=0)
        nn.init.zeros_(self.v3_form_input.weight)
        self.v3_form_score = deepcopy(self.v3_sage_score)
        self.actor.requires_grad_(False)
        self.set_v3_phase('shared')
        return self

    def use_initial_hero_heads(self):
        if self.v3_phase != 'shared':
            raise ValueError('Initial hero heads require a shared V3 checkpoint')
        self.initial_hero_heads = True

    def set_v3_phase(self, phase, hero=None):
        self.initial_hero_heads = False
        if phase not in ('shared', 'sage', 'specialist') or not hasattr(self, 'v3_sage_score'):
            raise ValueError('Expected an initialized V3 policy and a valid phase')
        if phase == 'specialist' and not hero:
            raise ValueError('A specialist checkpoint must identify its hero')
        self.v3_hero = hero if phase == 'specialist' else 'sage'
        self.v3_phase = phase
        self.score.requires_grad_(phase == 'shared')
        self.v3_sage_score.requires_grad_(phase != 'shared')
        for name in FORM_PARAMETERS:
            getattr(self, name).requires_grad_(phase != 'shared')

    def load_state_dict(self, state, strict=True, **kwargs):
        # V3 checkpoints saved before form inputs: zero form input, and a form
        # head equal to the saved hero head.
        if self.v3_phase is not None and not any(key.startswith('v3_form_') for key in state):
            state = dict(state)
            state['v3_form_input.weight'] = torch.zeros_like(self.v3_form_input.weight)
            for key, value in list(state.items()):
                if key.startswith('v3_sage_score.'):
                    state['v3_form_score.'+key[len('v3_sage_score.'):]] = value.clone()
        return super().load_state_dict(state, strict, **kwargs)

    def v3_hero_scores(self, features, batch):
        forms = batch.get('v3_forms') or (None,)*features.shape[0]
        ids = torch.tensor([FORM_IDS[f] if f is not None else 0 for f in forms], device=features.device)
        features = features + self.v3_form_input(ids)[:, None, :]
        scores = self.v3_sage_score(features).squeeze(-1)
        split = [f is not None and hero in FORM_SPLIT_HEROES for f, hero in zip(forms, batch['v3_heroes'])]
        if any(split):
            mask = torch.tensor(split, device=features.device).unsqueeze(1)
            scores = torch.where(mask, self.v3_form_score(features).squeeze(-1), scores)
        return scores

    def v3_logits(self, features, batch, valid):
        if 'v3_ordinary' not in batch or 'v3_heroes' not in batch:
            raise ValueError('V3 policy requires explicit decision routing')
        ordinary = batch['v3_ordinary'] & valid
        exclusive = valid & ~ordinary
        shared = self.score(features).squeeze(-1)
        reference = self.v3_reference_score(features).squeeze(-1)
        hero_scores = self.v3_hero_scores(features, batch)
        # Base updates change rankings among ordinary candidates. Preserve the
        # V2 total ordinary score relative to exclusive options at mixed roots.
        # All-ordinary and all-exclusive rows need no offset.
        mixed_ordinary = ordinary & exclusive.any(dim=1, keepdim=True)
        mixed = mixed_ordinary.any(dim=1, keepdim=True)
        def group_logsumexp(logits):
            masked = logits.masked_fill(~mixed_ordinary, -torch.inf)
            return torch.where(mixed, masked, 0.).logsumexp(dim=1, keepdim=True)
        shared = shared + (group_logsumexp(reference) - group_logsumexp(shared))
        specialist = torch.where(ordinary, shared + (hero_scores - reference), hero_scores)
        fallback_scores = torch.where(ordinary, shared, reference)
        if self.initial_hero_heads:
            return specialist
        matched = [hero == self.v3_hero for hero in batch['v3_heroes']]
        if all(matched):
            return specialist
        if not any(matched):
            return fallback_scores
        mask = torch.tensor(matched, device=features.device).unsqueeze(1)
        return torch.where(mask, specialist, fallback_scores)

    def _actor_batch(self, batch):
        if self.actor_mask_token_id is None:
            return batch
        if self.config['vocabulary_size'] != 3390:
            hits = batch['weights'].new_zeros(batch['mask'].numel())
            hits.index_add_(0, batch['rows'], (batch['ids'] == self.actor_mask_token_id).to(hits.dtype))
            return {**batch, 'mask': batch['mask'] | (hits.view_as(batch['mask']) > 0)}
        ts_rows = batch['rows'][batch['ids'] == self.actor_mask_token_id]
        if ts_rows.numel() == 0:
            return batch
        ts_mask = torch.zeros_like(batch['mask'])
        ts_mask.view(-1)[ts_rows] = True
        if self.config['vocabulary_size'] == 3390:
            # Masking alone changes the attention reduction width. Rebuild the
            # exact pre-summary actor layout. The critic keeps every token.
            size, width = ts_mask.shape
            n = batch['entities']
            keep = ~(ts_mask | batch['mask'])
            lengths = keep[:, :n].sum(1)
            compact = int(lengths.max())
            cols = torch.arange(compact, device=keep.device)
            new_width = compact + batch['actions']
            mask = torch.cat([cols[None, :] >= lengths[:, None], batch['mask'][:, n:]], 1)
            offsets = torch.arange(size, device=keep.device)[:, None] * new_width
            remap = torch.cat([keep[:, :n].long().cumsum(1)-1,
                               compact + torch.arange(batch['actions'], device=keep.device).expand(size, -1)], 1)
            q = remap.gather(1, batch['question'][:, None]).flatten()
            remap = (remap + offsets).flatten()
            keep = keep.flatten()
            f = keep[batch['rows']]
            e = keep[batch['source']] & keep[batch['target']]
            return dict(batch, entities=compact, mask=mask, question=q,
                        ids=batch['ids'][f], weights=batch['weights'][f], rows=remap[batch['rows'][f]],
                        roles=batch['roles'][e], source=remap[batch['source'][e]], target=remap[batch['target'][e]])
        return {**batch, 'mask': batch['mask'] | ts_mask}

    def policy_logits(self, batch):
        actor_batch = self._actor_batch(batch)
        valid = ~batch['mask'][:, batch['entities']:]
        if self.v34:
            need_ent = self.cand_entity_attn or self.cand_self_attn
            if need_ent:
                question, actions, players, player_pad, entities, entity_pad = self.actor(
                    actor_batch, return_players=True, return_entities=True,
                )
            else:
                question, actions, players, player_pad = self.actor(actor_batch, return_players=True)
                entities = entity_pad = None
            query = question[:, None].expand(-1, actions.shape[1], -1)
            logits = self.v34_logits(query, actions, players, player_pad, actor_batch, valid, entities=entities, entity_pad=entity_pad)
            return logits.masked_fill(~valid, -torch.inf)
        question, actions = self.actor(actor_batch)
        query = question[:, None].expand(-1, actions.shape[1], -1)
        features = torch.cat((query, actions), dim=-1)
        if self.v33:
            logits = self.v33_logits(features, actor_batch, valid)
        else:
            logits = (self.score(features).squeeze(-1) if self.v3_phase is None
                      else self.v3_logits(features, actor_batch, valid))
        return logits.masked_fill(~valid, -torch.inf)

    def policy_and_belief_logits(self, batch):
        """Single legal Actor forward returning (policy_logits, belief_delta or None)."""
        actor_batch = self._actor_batch(batch)
        valid = ~batch['mask'][:, batch['entities']:]
        if self.v34:
            need_ent = self.cand_entity_attn or self.cand_self_attn
            if need_ent:
                question, actions, players, player_pad, entities, entity_pad = self.actor(
                    actor_batch, return_players=True, return_entities=True,
                )
            else:
                question, actions, players, player_pad = self.actor(actor_batch, return_players=True)
                entities = entity_pad = None
            query = question[:, None].expand(-1, actions.shape[1], -1)
            logits = self.v34_logits(query, actions, players, player_pad, actor_batch, valid, entities=entities, entity_pad=entity_pad).masked_fill(~valid, -torch.inf)
            belief = self._compute_belief_delta(question, players) if self.v36_ctde else None
            return logits, belief
        return self.policy_logits(batch), None

    def policy_and_candidate_features(self, batch):
        """Single legal Actor forward returning (policy_logits, belief_delta, cand_repr [B, A, 3*W])."""
        actor_batch = self._actor_batch(batch)
        valid = ~batch['mask'][:, batch['entities']:]
        if not self.v34:
            return self.policy_logits(batch), None, None
        need_ent = self.cand_entity_attn or self.cand_self_attn
        if need_ent:
            question, actions, players, player_pad, entities, entity_pad = self.actor(
                actor_batch, return_players=True, return_entities=True,
            )
        else:
            question, actions, players, player_pad = self.actor(actor_batch, return_players=True)
            entities = entity_pad = None
        query = question[:, None].expand(-1, actions.shape[1], -1)
        logits, cand_repr = self.v34_logits(
            query, actions, players, player_pad, actor_batch, valid,
            entities=entities, entity_pad=entity_pad, return_repr=True,
        )
        belief = self._compute_belief_delta(question, players) if self.v36_ctde else None
        return logits.masked_fill(~valid, -torch.inf), belief, cand_repr

    def belief_logits(self, batch):
        """Predict log multiplicative hand-belief correction [B, 5, 25] from legal partial observations."""
        if not self.v36_ctde:
            raise ValueError('belief_logits requires an entity-v3.6 CTDE policy')
        actor_batch = self._actor_batch(batch)
        question, players, _ = self.actor(actor_batch, with_actions=False, return_players=True)
        return self._compute_belief_delta(question, players)

    def forward(self, batch, privileged=None):
        logits = self.policy_logits(batch)
        return logits, self.predict_values(batch, privileged=privileged)

    def _priv_fusion(self, critic, c_players, c_player_pad, privileged):
        dev = critic.device
        hands_feat = torch.log1p(privileged['hands'].to(dev))
        deck_feat = torch.log1p(privileged['deck'].to(dev))
        hand_emb = self.v36_priv_critic['hand_proj'](hands_feat)
        other_players = c_players[:, 1:6]
        other_pad = c_player_pad[:, 1:6]
        if other_players.shape[1] < 5:
            pad_n = 5 - other_players.shape[1]
            other_players = torch.cat((other_players, other_players.new_zeros((critic.shape[0], pad_n, critic.shape[1]))), dim=1)
            other_pad = torch.cat((other_pad, torch.ones((critic.shape[0], pad_n), device=dev, dtype=torch.bool)), dim=1)
        kv = self.v36_priv_critic['kv_norm'](other_players + hand_emb + self.v36_priv_critic['seat_embed'].weight.unsqueeze(0))
        q = self.v36_priv_critic['q_norm'](critic).unsqueeze(1)
        # Guard against an all-masked synthetic batch row causing NaN attention weights.
        safe_pad = torch.where(other_pad.all(dim=1, keepdim=True), torch.zeros_like(other_pad), other_pad)
        attn_out, _ = self.v36_priv_critic['attn'](q, kv, kv, key_padding_mask=safe_pad, need_weights=False)
        attn_out = attn_out.squeeze(1)
        deck_emb = self.v36_priv_critic['deck_proj'](deck_feat)
        return self.v36_priv_critic['fuse'](torch.cat((critic, attn_out, deck_emb), dim=-1))

    def value_logits_both(self, batch, privileged=None, *, outcomes=False):
        """Return (v_legal_logit, v_priv_logit, delta_logit) in a single critic encoder pass."""
        # Frozen zero residual must bypass atanh/clamp roundoff and saturation.
        if getattr(self,'frozen_zero_delta',False):
            privileged=None
        use_priv = self.v36_ctde and privileged is not None and privileged['mask'].any()
        if use_priv:
            critic, c_players, c_player_pad = self.critic(batch, with_actions=False, return_players=True)
        else:
            critic = self.critic(batch, with_actions=False)
        if self.v33:
            hero_ids, form_ids = self._v33_hero_form_ids(batch, critic.shape[0], critic.device)
            c_ctx = self.v33_critic_cond['hero_embed'](hero_ids) + self.v33_critic_cond['form_embed'](form_ids)
            c_gamma, c_beta = self.v33_critic_cond['film'](c_ctx).chunk(2, dim=-1)
            critic = critic * (1.0 + c_gamma) + c_beta
        elif self.v34:
            c_ctx = self._v34_roster_context(
                batch,
                self.v34_critic_cond['hero_embed'],
                self.v34_critic_cond['form_embed'],
                self.v34_critic_cond['roster_proj'],
                critic.shape[0],
                critic.device,
            )
            c_gamma, c_beta = self.v34_critic_cond['film'](c_ctx).chunk(2, dim=-1)
            critic = critic * (1.0 + c_gamma) + c_beta
        v_legal_logit = self.value[:3](critic).squeeze(-1)
        if outcomes:
            if privileged is not None:
                raise ValueError('Outcome head requires legal features only')
            return self.v4_outcome_head(critic), self.value_scale*torch.tanh(v_legal_logit)
        if not use_priv:
            return v_legal_logit, v_legal_logit, torch.zeros_like(v_legal_logit)
        dev = critic.device
        p_bool = privileged['mask'].to(dev)
        if self.priv_residual:
            # S6-1B (Agora Constraint B.3): decoupled logit-space residual avoids clipping
            # saturation near +-1 and keeps priv gradients strictly off V_legal.
            priv_h = self._priv_fusion(critic.detach(), c_players.detach(), c_player_pad, privileged)
            delta_logit = self.v36_priv_critic['delta_head'](priv_h).squeeze(-1)
            base_logit = torch.atanh(torch.tanh(v_legal_logit).detach().clamp(-0.999, 0.999))
            v_priv_logit = torch.where(p_bool, base_logit + delta_logit, v_legal_logit)
            return v_legal_logit, v_priv_logit, delta_logit * p_bool.to(delta_logit.dtype)
        p_mask = p_bool.unsqueeze(-1).to(critic.dtype)
        delta = self._priv_fusion(critic, c_players, c_player_pad, privileged)
        v_priv_logit = self.value[:3](critic + delta * p_mask).squeeze(-1)
        return v_legal_logit, v_priv_logit, v_priv_logit - v_legal_logit

    def value_logits(self, batch, privileged=None):
        v_legal_logit, v_priv_logit, _ = self.value_logits_both(batch, privileged=privileged)
        return v_priv_logit if (self.v36_ctde and privileged is not None and privileged['mask'].any()) else v_legal_logit

    def predict_values(self, batch, privileged=None):
        return torch.tanh(self.value_logits(batch, privileged=privileged)) * self.value_scale

    def checkpoint(self, vocabulary):
        arch = ('entity-v3.6' if self.v36_ctde
                else ('entity-v3.4' if self.v34
                      else ('entity-v3.3' if self.v33 else 'entity')))
        data = dict(schema=SCHEMA, architecture=arch,
                    config=self.config, symbols=vocabulary.symbols, state=self.state_dict())
        if self.v3_phase is not None:
            data.update(architecture='entity-v3', v3_phase=self.v3_phase)
            if self.v3_phase == 'specialist':
                data['v3_hero'] = self.v3_hero
        return data

    @classmethod
    def restore(cls, checkpoint):
        architecture = checkpoint.get('architecture', 'entity')
        if checkpoint['schema'] != SCHEMA or architecture not in ('entity', 'entity-v3', 'entity-v3.3', 'entity-v3.4', 'entity-v3.6'):
            raise ValueError('Incompatible checkpoint schema')
        cfg = dict(checkpoint['config'])
        if architecture == 'entity-v3.3':
            cfg['v33'] = True
            if 'num_heroes' not in cfg and 'v33_hero_embed.weight' in checkpoint['state']:
                cfg['num_heroes'] = int(checkpoint['state']['v33_hero_embed.weight'].shape[0]) - 1
        elif architecture == 'entity-v3.4':
            cfg['v34'] = True
            if 'num_heroes' not in cfg and 'v34_hero_embed.weight' in checkpoint['state']:
                cfg['num_heroes'] = int(checkpoint['state']['v34_hero_embed.weight'].shape[0]) - 1
        elif architecture == 'entity-v3.6':
            cfg['v34'] = True
            cfg['v36_ctde'] = True
            if 'num_heroes' not in cfg and 'v34_hero_embed.weight' in checkpoint['state']:
                cfg['num_heroes'] = int(checkpoint['state']['v34_hero_embed.weight'].shape[0]) - 1
        model = cls(**cfg)
        if architecture == 'entity-v3':
            model.enable_v3()
            model.set_v3_phase(checkpoint['v3_phase'], checkpoint.get('v3_hero'))
        if 'v4_outcome_head.weight' in checkpoint['state']:
            model.v4_outcome_head=nn.Linear(model.critic_width,4)
        model.load_state_dict(checkpoint['state'])
        if checkpoint.get('frozen_zero_delta'):
            assert model.priv_residual and all(not p.any() for p in model.v36_priv_critic['delta_head'].parameters())
            model.v36_priv_critic.requires_grad_(False)
            model.frozen_zero_delta=True
        return model, Vocabulary(checkpoint['symbols'])


def upgrade_v34_checkpoint_to_v36(checkpoint):
    """Exact-identity step-0 upgrade from entity-v3.4 to entity-v3.6 CTDE + public card-count vocab."""
    if checkpoint.get('schema') != SCHEMA or checkpoint.get('architecture') != 'entity-v3.4':
        raise ValueError(f'Expected entity-v3.4 checkpoint for V3.6 upgrade, got {checkpoint.get("architecture")!r}')
    old_symbols = list(checkpoint['symbols'])
    existing = set(old_symbols)
    added = [s for s in CARD_COUNT_V36_SYMBOLS if s not in existing]
    new_symbols = old_symbols + added
    cfg = dict(checkpoint['config'])
    cfg['vocabulary_size'] = len(new_symbols)
    cfg['v34'] = True
    cfg['v36_ctde'] = True
    new_model = EntityPolicy(**cfg)
    new_state = new_model.state_dict()
    old_state = checkpoint['state']
    embed_keys = {'actor.features.weight', 'actor.roles.weight', 'critic.features.weight', 'critic.roles.weight'}
    for key, tensor in old_state.items():
        if key not in new_state:
            raise ValueError(f'Unexpected legacy state key: {key}')
        if key in embed_keys:
            expanded = tensor.new_zeros((len(new_symbols), tensor.shape[1]))
            expanded[:len(old_symbols)] = tensor
            new_state[key] = expanded
        else:
            new_state[key] = tensor.clone()
    new_model.load_state_dict(new_state, strict=True)
    upgraded = new_model.checkpoint(Vocabulary(new_symbols))
    for meta_key in ('revision', 'rule_variant', 'menuVersion'):
        if meta_key in checkpoint:
            upgraded[meta_key] = checkpoint[meta_key]
    upgraded['v36_upgrade'] = dict(
        previous_architecture='entity-v3.4',
        previous_vocab_size=len(old_symbols),
        new_vocab_size=len(new_symbols),
        added_symbols=added,
    )
    return upgraded


def upgrade_checkpoint_v39_interactions(checkpoint, *, cand_entity_attn=True, cand_self_attn=False):
    """Exact-identity step-0 upgrade adding Candidate->All-Entities and/or Set Candidate Self-Attention."""
    if checkpoint.get('schema') != SCHEMA or checkpoint.get('architecture') not in ('entity-v3.4', 'entity-v3.6'):
        raise ValueError(f'Expected entity-v3.4/v3.6 checkpoint, got {checkpoint.get("architecture")!r}')
    cfg = dict(checkpoint['config'])
    if checkpoint.get('architecture') == 'entity-v3.6':
        cfg['v34'] = True
        cfg['v36_ctde'] = True
    else:
        cfg['v34'] = True
    cfg['cand_entity_attn'] = bool(cand_entity_attn)
    cfg['cand_self_attn'] = bool(cand_self_attn)
    new_model = EntityPolicy(**cfg)
    new_state = new_model.state_dict()
    for key, tensor in checkpoint['state'].items():
        if key not in new_state:
            raise ValueError(f'Unexpected legacy state key: {key}')
        new_state[key] = tensor.clone()
    new_model.load_state_dict(new_state, strict=True)
    vocab = Vocabulary(checkpoint['symbols'])
    upgraded = new_model.checkpoint(vocab)
    for meta_key in ('revision', 'rule_variant', 'menuVersion'):
        if meta_key in checkpoint:
            upgraded[meta_key] = checkpoint[meta_key]
    upgraded['v39_interaction_upgrade'] = dict(
        cand_entity_attn=bool(cand_entity_attn),
        cand_self_attn=bool(cand_self_attn),
    )
    return upgraded


def upgrade_checkpoint_priv_residual(checkpoint, *, reinit_fuse_std=0.02, seed=20261225):
    """Exact-identity step-0 upgrade enabling logit-space decoupled V_priv residual (priv_residual=True)."""
    if checkpoint.get('schema') != SCHEMA or checkpoint.get('architecture') != 'entity-v3.6':
        raise ValueError(f'Expected entity-v3.6 checkpoint, got {checkpoint.get("architecture")!r}')
    cfg = dict(checkpoint['config'])
    cfg['v34'] = True
    cfg['v36_ctde'] = True
    cfg['priv_residual'] = True
    if 'num_heroes' not in cfg and 'v34_hero_embed.weight' in checkpoint['state']:
        cfg['num_heroes'] = int(checkpoint['state']['v34_hero_embed.weight'].shape[0]) - 1
    new_model = EntityPolicy(**cfg)
    new_state = new_model.state_dict()
    for key, tensor in checkpoint['state'].items():
        if key not in new_state:
            raise ValueError(f'Unexpected legacy state key: {key}')
        new_state[key] = tensor.clone()
    if reinit_fuse_std > 0:
        gen = torch.Generator()
        gen.manual_seed(seed)
        w = new_state['v36_priv_critic.fuse.2.weight']
        noise = torch.empty(w.shape, dtype=w.dtype)
        noise.normal_(mean=0.0, std=reinit_fuse_std, generator=gen)
        new_state['v36_priv_critic.fuse.2.weight'] = noise.to(w.device)
        new_state['v36_priv_critic.fuse.2.bias'].zero_()
    # delta_head stays zero-init so Step-0 v_priv == v_legal (exact identity) while fuse.2 is active.
    new_state['v36_priv_critic.delta_head.weight'].zero_()
    new_state['v36_priv_critic.delta_head.bias'].zero_()
    new_model.load_state_dict(new_state, strict=True)
    upgraded = new_model.checkpoint(Vocabulary(checkpoint['symbols']))
    for meta_key in ('revision', 'rule_variant', 'menuVersion', 'vocab_expansion', 'hero_expansion'):
        if meta_key in checkpoint:
            upgraded[meta_key] = checkpoint[meta_key]
    upgraded['priv_residual_upgrade'] = dict(priv_residual=True, reinit_fuse_std=float(reinit_fuse_std))
    return upgraded
