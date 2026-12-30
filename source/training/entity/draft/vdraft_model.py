"""Seat-Aware Draft Value Transformer (V_draft) predicting P(Red wins) for full or partial 6-seat rosters."""
import math
import torch
import torch.nn as nn
import torch.nn.functional as F

from .hero_pools import (
    ALL_HEROES,
    EMPTY_HERO_IDX,
    HERO_TO_IDX,
    NEW_HERO_PROXIES,
    SEAT_LAYOUTS,
    layout_local_roles,
    layout_next_ally_gap,
    layout_team_bits,
)


class DraftValueNet(nn.Module):
    """Seat-aware Transformer + additive Hero x Seat main-effect skip for 70-hero x 6-layout win prediction.

    Supports both:
      - Full 6-hero rosters (seating optimization, 6x6 Nash matrices, BP terminal evaluation)
      - Partial rosters with [EMPTY] slots (normal-mode marginal seat scoring & BP mid-draft heuristics)
    """

    def __init__(
        self,
        num_heroes=len(ALL_HEROES),
        d_model=128,
        n_heads=4,
        n_layers=4,
        ffn_dim=256,
        dropout=0.10,
    ):
        super().__init__()
        self.num_heroes = int(num_heroes)
        self.d_model = int(d_model)
        self.n_heads = int(n_heads)
        self.n_layers = int(n_layers)
        self.ffn_dim = int(ffn_dim)
        self.dropout = float(dropout)

        # Precompute fixed structural tables for the 6 valid two-pair layouts.
        team_table = torch.tensor([layout_team_bits(i) for i in range(len(SEAT_LAYOUTS))], dtype=torch.long)
        role_table = torch.tensor([layout_local_roles(i) for i in range(len(SEAT_LAYOUTS))], dtype=torch.long)
        gap_table = torch.tensor([layout_next_ally_gap(i) for i in range(len(SEAT_LAYOUTS))], dtype=torch.long)
        self.register_buffer('team_table', team_table)
        self.register_buffer('role_table', role_table)
        self.register_buffer('gap_table', gap_table)
        self.register_buffer('seat_positions', torch.arange(6, dtype=torch.long))
        # Post-hoc temperature calibration parameter (fit on held-out val-rosters).
        self.register_buffer('temperature', torch.tensor(1.0, dtype=torch.float32))

        # Token embeddings (0 = [EMPTY]).
        self.hero_emb = nn.Embedding(self.num_heroes + 1, d_model, padding_idx=EMPTY_HERO_IDX)
        self.empty_token = nn.Parameter(torch.randn(1, 1, d_model) * 0.02)
        self.team_emb = nn.Embedding(2, d_model)
        self.seat_emb = nn.Embedding(6, d_model)
        self.role_emb = nn.Embedding(3, d_model)
        self.gap_emb = nn.Embedding(6, d_model)  # gaps 1..5
        self.layout_emb = nn.Embedding(len(SEAT_LAYOUTS), d_model)
        self.cls_token = nn.Parameter(torch.randn(1, 1, d_model) * 0.02)
        self.in_norm = nn.LayerNorm(d_model)

        # Direct sample-efficient additive Hero x Seat/Role main effects (Red positive, Blue negative).
        # Captures base hero winrate + exact seat-position sensitivity cleanly before pairwise attention.
        self.hero_base = nn.Embedding(self.num_heroes + 1, 1, padding_idx=EMPTY_HERO_IDX)
        self.hero_seat_delta = nn.Embedding(self.num_heroes + 1, 6, padding_idx=EMPTY_HERO_IDX)
        self.hero_role_delta = nn.Embedding(self.num_heroes + 1, 3, padding_idx=EMPTY_HERO_IDX)
        self.layout_bias = nn.Embedding(len(SEAT_LAYOUTS), 1)
        nn.init.zeros_(self.hero_base.weight)
        nn.init.zeros_(self.hero_seat_delta.weight)
        nn.init.zeros_(self.hero_role_delta.weight)
        nn.init.zeros_(self.layout_bias.weight)

        encoder_layer = nn.TransformerEncoderLayer(
            d_model=d_model,
            nhead=n_heads,
            dim_feedforward=ffn_dim,
            dropout=dropout,
            activation='gelu',
            batch_first=True,
            norm_first=True,
        )
        self.encoder = nn.TransformerEncoder(encoder_layer, num_layers=n_layers, enable_nested_tensor=False)
        self.out_norm = nn.LayerNorm(d_model)

        # Team-comparative readout: [cls, red_mean, blue_mean, red_mean - blue_mean, red_mean * blue_mean, red_max - blue_max]
        readout_dim = d_model * 6
        self.head = nn.Sequential(
            nn.Linear(readout_dim, d_model),
            nn.GELU(),
            nn.Dropout(dropout),
            nn.Linear(d_model, d_model // 2),
            nn.GELU(),
        )
        self.win_head = nn.Linear(d_model // 2, 1)
        # Auxiliary variance-reducing targets: (redMorale-blueMorale)/15, (redCups-blueCups)/5, P(finish=='cups')
        self.aux_head = nn.Linear(d_model // 2, 3)

    def forward(self, hero_idx, layout_idx):
        """
        Args:
            hero_idx: LongTensor (B, 6), 0 = [EMPTY], 1..70 = hero ID
            layout_idx: LongTensor (B,), 0..5
        Returns:
            dict with 'win_logit' (B,), 'morale_diff' (B,), 'cup_diff' (B,), 'cup_finish_logit' (B,)
        """
        B = hero_idx.shape[0]
        # Safely map any out-of-range hero indices (e.g. querying a legacy 70-hero checkpoint with 72-hero pool).
        if hero_idx.max().item() > self.num_heroes:
            hero_idx = torch.where(hero_idx <= self.num_heroes, hero_idx, torch.zeros_like(hero_idx))
        teams = self.team_table[layout_idx]           # (B, 6) 0=red, 1=blue
        roles = self.role_table[layout_idx]           # (B, 6) 0=solo, 1=first, 2=second
        gaps = self.gap_table[layout_idx]             # (B, 6) 1..5
        seats = self.seat_positions.unsqueeze(0).expand(B, 6)

        is_empty = (hero_idx == EMPTY_HERO_IDX).unsqueeze(-1)  # (B, 6, 1)
        h_tok = self.hero_emb(hero_idx)
        h_tok = torch.where(is_empty, self.empty_token.expand(B, 6, -1), h_tok)

        tokens = (
            h_tok
            + self.team_emb(teams)
            + self.seat_emb(seats)
            + self.role_emb(roles)
            + self.gap_emb(gaps)
            + self.layout_emb(layout_idx).unsqueeze(1)
        )
        cls = (self.cls_token.expand(B, 1, -1) + self.layout_emb(layout_idx).unsqueeze(1))
        seq = self.in_norm(torch.cat([cls, tokens], dim=1))  # (B, 7, d)
        encoded = self.out_norm(self.encoder(seq))

        cls_out = encoded[:, 0, :]
        seat_out = encoded[:, 1:, :]  # (B, 6, d)

        red_mask = (teams == 0).unsqueeze(-1).float()   # (B, 6, 1), 3 seats
        blue_mask = (teams == 1).unsqueeze(-1).float()  # (B, 6, 1), 3 seats

        red_mean = (seat_out * red_mask).sum(dim=1) / 3.0
        blue_mean = (seat_out * blue_mask).sum(dim=1) / 3.0
        red_max = seat_out.masked_fill(teams.unsqueeze(-1) != 0, -1e9).max(dim=1).values
        blue_max = seat_out.masked_fill(teams.unsqueeze(-1) != 1, -1e9).max(dim=1).values

        feat = torch.cat(
            [cls_out, red_mean, blue_mean, red_mean - blue_mean, red_mean * blue_mean, red_max - blue_max],
            dim=-1,
        )
        hidden = self.head(feat)

        # Additive main-effect skip: +1 for Red seats, -1 for Blue seats, 0 for [EMPTY].
        team_sign = (1.0 - 2.0 * teams.float()) * (hero_idx != EMPTY_HERO_IDX).float()  # (B, 6)
        base_contrib = self.hero_base(hero_idx).squeeze(-1)                              # (B, 6)
        seat_contrib = self.hero_seat_delta(hero_idx).gather(-1, seats.unsqueeze(-1)).squeeze(-1)
        role_contrib = self.hero_role_delta(hero_idx).gather(-1, roles.unsqueeze(-1)).squeeze(-1)
        linear_logit = ((base_contrib + seat_contrib + role_contrib) * team_sign).sum(dim=-1)
        linear_logit = linear_logit + self.layout_bias(layout_idx).squeeze(-1)

        win_logit = self.win_head(hidden).squeeze(-1) + linear_logit
        aux = self.aux_head(hidden)
        return {
            'win_logit': win_logit,
            'morale_diff': aux[:, 0],
            'cup_diff': aux[:, 1],
            'cup_finish_logit': aux[:, 2],
        }

    @torch.inference_mode()
    def predict_probs(self, hero_idx, layout_idx):
        out = self.forward(hero_idx, layout_idx)
        t = self.temperature.clamp(min=0.2, max=5.0)
        return torch.sigmoid(out['win_logit'] / t)

    def export_checkpoint(self, extra=None):
        payload = {
            'architecture': 'vdraft-transformer-v1',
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
        cfg = checkpoint['config']
        model = cls(**cfg)
        model.load_state_dict(checkpoint['state_dict'], strict=True)
        model.to(device)
        model.eval()
        return model


def encode_rosters(hero_ids_list, layout_idx_list, device='cpu', max_hero_idx=None):
    """Convert list of 6-element hero-id lists (None/'' allowed for [EMPTY]) and layout indices to tensors."""
    rows = []
    for roster in hero_ids_list:
        assert len(roster) == 6
        row = []
        for h in roster:
            if h is None or h == '':
                row.append(EMPTY_HERO_IDX)
                continue
            idx = HERO_TO_IDX.get(h, EMPTY_HERO_IDX)
            if max_hero_idx is not None and idx > max_hero_idx:
                proxy = NEW_HERO_PROXIES.get(h)
                idx = HERO_TO_IDX.get(proxy, EMPTY_HERO_IDX) if proxy else EMPTY_HERO_IDX
            row.append(idx)
        rows.append(row)
    hero_t = torch.tensor(rows, dtype=torch.long, device=device)
    layout_t = torch.tensor(layout_idx_list, dtype=torch.long, device=device)
    return hero_t, layout_t


def expand_vdraft_checkpoint(checkpoint, target_num_heroes=len(ALL_HEROES)):
    """Append-only zero-regression expansion of DraftValueNet checkpoint (e.g. 70 -> 72 heroes)."""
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
    for key in ('hero_emb.weight', 'hero_base.weight', 'hero_seat_delta.weight', 'hero_role_delta.weight'):
        old_w = checkpoint['state_dict'][key]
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
        new_ckpt['state_dict'][key] = new_w
    DraftValueNet.from_checkpoint(new_ckpt, device='cpu')
    return new_ckpt
