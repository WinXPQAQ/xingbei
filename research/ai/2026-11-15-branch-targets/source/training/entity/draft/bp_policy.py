"""Unified Ban/Pick Policy-Value Transformer supporting both SimpleBP (unseated + Nash) and Official CM02 (seated + Insert Ban)."""
import torch
import torch.nn as nn
import torch.nn.functional as F

from .bp_env import PASS_ACTION
from .hero_pools import ALL_HEROES, EMPTY_HERO_IDX, HERO_TO_IDX, NEW_HERO_PROXIES

# Per-pool-hero status codes:
# 0: available in pool
# 1: banned by red
# 2: banned by blue
# 3: picked by red (unseated, SimpleBP)
# 4: picked by blue (unseated, SimpleBP)
# 5..10: placed directly into CM seats 0..5 (CM02: 5=红1, 6=蓝1, 7=蓝2, 8=红2, 9=红3, 10=蓝3)
NUM_HERO_STATUSES = 11

MODE_TO_IDX = {'simple_bp': 0, 'cm02': 1}
ACTION_TYPE_TO_IDX = {'ban': 0, 'pick': 1, 'insert_ban': 2}


def encode_bp_state(state):
    """Encode a SimpleBPState or CM02BPState (in BP phase) into fixed-schema numpy/python arrays.

    Returns dict:
        hero_ids: list[int] of len N (pool heroes, 1..70)
        statuses: list[int] of len N (0..10)
        legal_mask: list[bool] of len N+1 (indices 0..N-1 = pool heroes, index N = PASS_ACTION)
        actions: list[str] of len N+1 (pool heroes + PASS_ACTION)
        meta: tuple of 7 ints:
            (mode_idx, team_idx, action_type_idx, target_seat_plus1, red_ib, blue_ib, progress_idx)
    """
    pool = state.pool
    n = len(pool)
    red_bans = set(state.red_bans)
    blue_bans = set(state.blue_bans)
    seat_of = {}
    if state.mode == 'cm02':
        for s, h in enumerate(state.seats):
            if h is not None:
                seat_of[h] = s
        red_unseated = set()
        blue_unseated = set()
    else:
        red_unseated = set(state.red_picks)
        blue_unseated = set(state.blue_picks)

    hero_ids = []
    statuses = []
    legal_set = set(state.legal_actions())
    legal_mask = []
    for h in pool:
        hero_ids.append(HERO_TO_IDX[h])
        if h in red_bans:
            st = 1
        elif h in blue_bans:
            st = 2
        elif h in seat_of:
            st = 5 + seat_of[h]
        elif h in red_unseated:
            st = 3
        elif h in blue_unseated:
            st = 4
        else:
            st = 0
        statuses.append(st)
        legal_mask.append(h in legal_set)

    # Extra slot at index N for PASS_ACTION (legal only during CM02 insert_ban windows).
    legal_mask.append(PASS_ACTION in legal_set)
    actions = list(pool) + [PASS_ACTION]

    mode_idx = MODE_TO_IDX[state.mode]
    team_idx = 0 if state.current_team == 'red' else 1
    atype_idx = ACTION_TYPE_TO_IDX.get(state.current_action_type, 0)
    seat_p1 = 0 if state.target_seat is None else (int(state.target_seat) + 1)  # 0=none, 1..6=seat 0..5
    red_ib = int(state.red_insert_ban_left)
    blue_ib = int(state.blue_insert_ban_left)
    picks_done = len(state.red_picks) + len(state.blue_picks)
    bans_done = len(state.red_bans) + len(state.blue_bans)
    progress = min(15, picks_done * 2 + min(bans_done, 5))

    meta = (mode_idx, team_idx, atype_idx, seat_p1, red_ib, blue_ib, progress)
    return {
        'hero_ids': hero_ids,
        'statuses': statuses,
        'legal_mask': legal_mask,
        'actions': actions,
        'meta': meta,
    }


def collate_bp_states(encoded_list, device='cpu'):
    """Pad variable-length hero pools into a batched tensor dict."""
    B = len(encoded_list)
    max_n = max(len(e['hero_ids']) for e in encoded_list)
    hero_ids = torch.zeros((B, max_n), dtype=torch.long, device=device)
    statuses = torch.zeros((B, max_n), dtype=torch.long, device=device)
    pad_mask = torch.ones((B, max_n), dtype=torch.bool, device=device)  # True = padded
    legal_mask = torch.zeros((B, max_n + 1), dtype=torch.bool, device=device)
    meta = torch.zeros((B, 7), dtype=torch.long, device=device)

    for i, e in enumerate(encoded_list):
        n = len(e['hero_ids'])
        hero_ids[i, :n] = torch.tensor(e['hero_ids'], dtype=torch.long, device=device)
        statuses[i, :n] = torch.tensor(e['statuses'], dtype=torch.long, device=device)
        pad_mask[i, :n] = False
        legal_mask[i, :n] = torch.tensor(e['legal_mask'][:n], dtype=torch.bool, device=device)
        legal_mask[i, max_n] = bool(e['legal_mask'][n])  # PASS slot always sits at max_n
        meta[i] = torch.tensor(e['meta'], dtype=torch.long, device=device)

    return {
        'hero_ids': hero_ids,
        'statuses': statuses,
        'pad_mask': pad_mask,
        'legal_mask': legal_mask,
        'meta': meta,
        'max_n': max_n,
    }


class BPPolicyValueNet(nn.Module):
    """Pool-Item Set Transformer outputting legal BP policy logits + P(Red wins) value estimate."""

    def __init__(
        self,
        num_heroes=len(ALL_HEROES),
        d_model=128,
        n_heads=4,
        n_layers=4,
        ffn_dim=256,
        dropout=0.05,
    ):
        super().__init__()
        self.num_heroes = int(num_heroes)
        self.d_model = int(d_model)
        self.n_heads = int(n_heads)
        self.n_layers = int(n_layers)
        self.ffn_dim = int(ffn_dim)
        self.dropout = float(dropout)

        self.hero_emb = nn.Embedding(self.num_heroes + 1, d_model, padding_idx=EMPTY_HERO_IDX)
        self.status_emb = nn.Embedding(NUM_HERO_STATUSES, d_model)

        # Global step conditioning embeddings
        self.mode_emb = nn.Embedding(2, d_model)
        self.team_emb = nn.Embedding(2, d_model)
        self.atype_emb = nn.Embedding(3, d_model)
        self.seat_emb = nn.Embedding(7, d_model)     # 0=none, 1..6=seat 0..5
        self.red_ib_emb = nn.Embedding(2, d_model)
        self.blue_ib_emb = nn.Embedding(2, d_model)
        self.progress_emb = nn.Embedding(16, d_model)

        self.cls_token = nn.Parameter(torch.randn(1, 1, d_model) * 0.02)
        self.pass_token = nn.Parameter(torch.randn(1, 1, d_model) * 0.02)
        self.in_norm = nn.LayerNorm(d_model)

        layer = nn.TransformerEncoderLayer(
            d_model=d_model,
            nhead=n_heads,
            dim_feedforward=ffn_dim,
            dropout=dropout,
            activation='gelu',
            batch_first=True,
            norm_first=True,
        )
        self.encoder = nn.TransformerEncoder(layer, num_layers=n_layers, enable_nested_tensor=False)
        self.out_norm = nn.LayerNorm(d_model)

        # Per-action policy scorer conditioned on [action_tok, cls_tok, global_ctx]
        self.policy_head = nn.Sequential(
            nn.Linear(d_model * 2, d_model),
            nn.GELU(),
            nn.Linear(d_model, 1),
        )
        # Value head predicting logit of P(Red wins)
        self.value_head = nn.Sequential(
            nn.Linear(d_model * 2, d_model),
            nn.GELU(),
            nn.Linear(d_model, 1),
        )

    def forward(self, batch):
        hero_ids = batch['hero_ids']      # (B, N)
        if hero_ids.max().item() > self.num_heroes:
            hero_ids = torch.where(hero_ids <= self.num_heroes, hero_ids, torch.zeros_like(hero_ids))
        statuses = batch['statuses']      # (B, N)
        pad_mask = batch['pad_mask']      # (B, N) True=pad
        legal_mask = batch['legal_mask']  # (B, N+1) True=legal
        meta = batch['meta']              # (B, 7)
        B, N = hero_ids.shape

        g_ctx = (
            self.mode_emb(meta[:, 0])
            + self.team_emb(meta[:, 1])
            + self.atype_emb(meta[:, 2])
            + self.seat_emb(meta[:, 3])
            + self.red_ib_emb(meta[:, 4])
            + self.blue_ib_emb(meta[:, 5])
            + self.progress_emb(meta[:, 6])
        )  # (B, d)

        pool_toks = self.hero_emb(hero_ids) + self.status_emb(statuses) + g_ctx.unsqueeze(1)
        cls_tok = self.cls_token.expand(B, 1, -1) + g_ctx.unsqueeze(1)
        pass_tok = self.pass_token.expand(B, 1, -1) + g_ctx.unsqueeze(1)

        # Sequence layout: [CLS, hero_0..hero_{N-1}, PASS]
        seq = self.in_norm(torch.cat([cls_tok, pool_toks, pass_tok], dim=1))
        full_pad = torch.cat([
            torch.zeros((B, 1), dtype=torch.bool, device=pad_mask.device),
            pad_mask,
            torch.zeros((B, 1), dtype=torch.bool, device=pad_mask.device),
        ], dim=1)

        enc = self.out_norm(self.encoder(seq, src_key_padding_mask=full_pad))
        cls_out = enc[:, 0, :]       # (B, d)
        act_out = enc[:, 1:, :]      # (B, N+1, d): indices 0..N-1 = pool heroes, index N = PASS

        cls_exp = cls_out.unsqueeze(1).expand(-1, N + 1, -1)
        raw_logits = self.policy_head(torch.cat([act_out, cls_exp], dim=-1)).squeeze(-1)
        masked_logits = raw_logits.masked_fill(~legal_mask, -1e9)

        val_logit = self.value_head(torch.cat([cls_out, g_ctx], dim=-1)).squeeze(-1)
        return masked_logits, torch.sigmoid(val_logit), val_logit

    def init_hero_embeddings_from_vdraft(self, vdraft_model):
        """Warm-start hero embeddings from trained V_draft for instant domain alignment."""
        with torch.no_grad():
            if vdraft_model.hero_emb.weight.shape == self.hero_emb.weight.shape:
                self.hero_emb.weight.copy_(vdraft_model.hero_emb.weight)

    def export_checkpoint(self, extra=None):
        payload = {
            'architecture': 'bp-policy-value-v1',
            'heroes': list(ALL_HEROES[:self.num_heroes]),
            'config': {
                'num_heroes': self.num_heroes,
                'd_model': self.d_model,
                'n_heads': self.n_heads,
                'n_layers': self.n_layers,
                'ffn_dim': self.ffn_dim,
                'dropout': self.dropout,
            },
            'state_dict': {k: v.detach().cpu() for k, v in self.state_dict().items()},
        }
        if extra:
            payload.update(extra)
        return payload

    @classmethod
    def from_checkpoint(cls, checkpoint, device='cpu'):
        model = cls(**checkpoint['config'])
        model.load_state_dict(checkpoint['state_dict'], strict=True)
        model.to(device)
        model.eval()
        return model


def expand_bp_policy_checkpoint(checkpoint, target_num_heroes=len(ALL_HEROES)):
    """Append-only zero-regression expansion of BPPolicyValueNet checkpoint (e.g. 70 -> 72 heroes)."""
    old_n = int(checkpoint['config']['num_heroes'])
    if old_n >= target_num_heroes:
        return checkpoint
    new_ckpt = {
        **checkpoint,
        'heroes': list(ALL_HEROES[:target_num_heroes]),
        'config': {**checkpoint['config'], 'num_heroes': target_num_heroes},
        'state_dict': {k: v.clone() for k, v in checkpoint['state_dict'].items()},
    }
    added = ALL_HEROES[old_n:target_num_heroes]
    old_w = checkpoint['state_dict']['hero_emb.weight']
    new_w = old_w.new_zeros((target_num_heroes + 1, old_w.shape[1]))
    new_w[:old_n + 1] = old_w
    mean_row = old_w[1:old_n + 1].mean(dim=0)
    for h in added:
        dst = HERO_TO_IDX[h]
        proxy = NEW_HERO_PROXIES.get(h)
        if proxy and HERO_TO_IDX[proxy] <= old_n:
            new_w[dst] = old_w[HERO_TO_IDX[proxy]]
        else:
            new_w[dst] = mean_row
    new_ckpt['state_dict']['hero_emb.weight'] = new_w
    BPPolicyValueNet.from_checkpoint(new_ckpt, device='cpu')
    return new_ckpt
