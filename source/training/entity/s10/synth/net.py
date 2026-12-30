"""Legal-information networks for S10. The public value API stays in [-1, 1]."""
import torch
from torch import nn

from model import EntityPolicy, HISTORY_V40_SENTINEL, HISTORY_V40_SYMBOLS, Vocabulary

SHAPES = {'N0': (256, 4), 'N1': (256, 4), 'N2': (384, 6), 'N3': (512, 8)}
FORMAT = 's10-legal-v1'


class LegalNet(EntityPolicy):
    """Use the V3.9 public paths only. N3 evaluates both heads in one trunk pass."""
    def __init__(self, arm, vocab):
        width, depth = SHAPES[{'C1':'N0', 'C2':'N2'}.get(arm, arm)]
        if not all(s in vocab.ids for s in HISTORY_V40_SYMBOLS):
            raise ValueError('Missing turnSummary symbols')
        super().__init__(len(vocab.symbols), width=width, layers=depth, heads=width // 64,
                         v34=True, value_scale=1., cand_entity_attn=arm not in ('N0','C1'),
                         cand_self_attn=arm not in ('N0','C1'),
                         actor_mask_token_id=vocab.id(HISTORY_V40_SENTINEL) if arm in ('N0','C1') else None)
        self.arm = arm
        if arm == 'N3':
            self.critic = self.actor
        self.aux = nn.Linear(width, 4) if arm != 'N0' else None

    def _heads(self, batch, *, policy=True):
        # Summary entities reference player tokens only, with no incoming edges.
        # N0 masks them from both heads, retaining all 32 legacy history events.
        x = self._actor_batch(batch)
        logits = None
        if policy:
            q, actions, players, pad, ent, ent_pad = self.actor(
                x, return_players=True, return_entities=True)
            valid = ~x['mask'][:, x['entities']:]
            logits = self.v34_logits(q[:, None].expand_as(actions), actions, players, pad,
                                     x, valid, entities=ent, entity_pad=ent_pad)
            logits = logits.masked_fill(~valid, -torch.inf)
        if not policy or self.arm != 'N3':
            q = self.critic(x, with_actions=False)
        cond = self.v34_critic_cond
        roster = self._v34_roster_context(x, cond['hero_embed'], cond['form_embed'],
                                          cond['roster_proj'], q.shape[0], q.device)
        gamma, beta = cond['film'](roster).chunk(2, dim=-1)
        h = q * (1 + gamma) + beta
        # Parent predict_values = tanh(raw). Hence p(win) = sigmoid(2 * raw).
        if self.arm in ('C1','C2'):
            h = nn.functional.dropout(h, .2, self.training)
        raw = self.value[:3](h).squeeze(-1).float()
        return logits, raw, self.aux(h).float() if self.aux is not None else None

    def value_logits_both(self, batch, privileged=None, *, outcomes=False):
        if privileged is not None or outcomes:
            raise ValueError('S10 only accepts legal observations')
        _, raw, _ = self._heads(batch, policy=False)
        return raw, raw, torch.zeros_like(raw)

    def forward(self, batch, privileged=None, *, training_heads=False):
        if privileged is not None:
            raise ValueError('S10 only accepts legal observations')
        logits, raw, aux = self._heads(batch)
        if training_heads:
            return logits.float(), 2 * raw, aux
        return logits, torch.tanh(raw)

    def export(self, vocab):
        state = {k: v.detach().to(device='cpu', dtype=torch.float16)
                 for k, v in self.state_dict().items()
                 if not (self.arm == 'N3' and k.startswith('critic.'))}
        if any(not torch.isfinite(v).all() for v in state.values()):
            raise ValueError('Non-finite FP16 export')
        return dict(format=FORMAT, arm=self.arm, symbols=vocab.symbols, state=state)


def load_export(path, device='cpu'):
    obj = torch.load(path, map_location='cpu', weights_only=True)
    if obj['format'] != FORMAT:
        raise ValueError('Unrecognized S10 model')
    vocab = Vocabulary(obj['symbols'])
    net = LegalNet(obj['arm'], vocab)
    state = obj['state']
    if net.arm == 'N3':
        if any(k.startswith('critic.') for k in state):
            raise ValueError('Unexpected second trunk')
        state = dict(state, **{'critic.' + k[6:]: v for k, v in state.items() if k.startswith('actor.')})
    net.load_state_dict(state, strict=True)
    return net.eval().to(device), vocab
