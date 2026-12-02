// Reuse each hero's existing comparison of declaring vs saving the fee. Resolve
// it for the specific attack and target the tactical teacher already selected.
import { attackDeclarations } from '../v3-attacks.mjs';
import { v3CardKey } from '../decision-space.mjs';

const skillsByHero = {
  ranger:['bulletShot'], godEater:['devour','annihilate'],
  swordEmperor:['angelSoul','demonSoul'], chronicler:['ruinRebuttal','historicalCompilation'],
  swordChild:['windSword'], delinquentGirl:['bloodyRoar'], magicArcherEX:['precisionShot'],
};
const decisions = new WeakMap();

export function plannedDeclaration(input, baseline, planned, policy) {
  const {game, playerId, candidates, decisionScope, v3} = input;
  const skills = skillsByHero[v3.hero];
  if (!skills || !decisionScope) return null;
  const option = candidates[baseline];
  const key = id => v3CardKey(game, playerId, game.cards.get(id));
  const saved = decisions.get(decisionScope);
  if (saved && option?.declaration) {
    const sameCards = ids => ids.length === saved.cardIds.length &&
      ids.every((id,i) => key(id) === key(saved.cardIds[i]));
    const i = candidates.findIndex(c => c.skillId === saved.skillId && c.targetId === saved.targetId &&
      c.element === saved.element && c.mode === saved.mode && c.count === saved.count && sameCards(c.cardIds));
    return i >= 0 ? i : null;
  }
  const play = planned?.type === 'activate' ? planned.plan?.action : planned;
  if (option?.direction !== 'attack' || play?.type !== 'play' ||
      !candidates.some(c => skills.includes(c.skillId))) return null;
  const entry = game.legalCards(playerId).find(e => e.index === play.index && e.targets.includes(play.targetId));
  if (!entry || entry.card.type !== 'attack') return null;
  const [route] = attackDeclarations(game, playerId, [{...entry, targets:[play.targetId]}], undefined,
    {skills, choose:(request, view) => policy.chooseAiRuleDecision(request, view)});
  if (!route) return null;
  const choice = route.commands[0];
  const i = candidates.findIndex(c => c.direction === 'attack' && c.skillId === choice.skillId &&
    (c.mode === undefined || c.mode === choice.mode));
  if (i < 0) return null;
  decisions.set(decisionScope, choice);
  return i;
}
