import {playableCards} from '../../../src/playable-cards.js';
import {v3CardKey} from '../../decision-space.mjs';
// A successful teacherIndex alone is insufficient. Some nodes use bestIndex,
// and others merge interchangeable cards. Check the actual command at the leaf.
export function canonical(game, seat, request, cmd) {
  const key = card => v3CardKey(game, seat, card);
  if (request.type === 'cardChoice' && Array.isArray(cmd))
    return cmd.map(i => key((request.cards ?? game.player(seat).hand)[i])).sort();
  if (request.type !== 'action') return cmd;
  const out = {...cmd};
  if (cmd.type === 'play') {
    out.index = key(playableCards(game.player(seat))[cmd.index]);
    if (cmd.declaration?.skillId === null) delete out.declaration;
  }
  if (cmd.type === 'skill') {
    out.cardIds = (cmd.cardIds ?? []).map(id => key(game.cards.get(id))).sort();
    out.targetIds = cmd.targetIds ?? [];
  }
  return out;
}
