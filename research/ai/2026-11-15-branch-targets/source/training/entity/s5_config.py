"""Fixed R1.6 panel. Never use these interventions in evaluation."""
TARGET = tuple('swordEmperor mystic sinBishop spiritTide swordWitch brave magicArcher holyAdjudicator prayer bard bloodWitch elderPriest gluttonousGirl magicSwordsman redLotusKnight swordChild'.split())
GEM = frozenset('sage berserker magicalGirl holidayMage gluttonousGirl plagueMage holyLancer '
                'magicSwordsman beastWarrior bloodWitch soulWarlock starfallWitch swordWitch headMaid slothGirl'.split())
P_WAKE = .16
WEIGHTS = {'G':2., 'H':2.5}
STYLE = {'G':.12, 'H':.16}


def intervene(entry, meta, rng, epsilon, previous):
    entry['bad_refine_index'] = meta['refineIndex'] if meta.get('gemOnlyNoGem') else -1
    if entry['bad_refine_index'] >= 0:
        entry['gem_only_no_gem'] = True
        entry['gem_only_bad_refine'] = entry['choice'] == meta['refineIndex']
    if meta['hero'] not in TARGET:
        return
    entry['kl_exempt'] = meta['klCandidate']
    if meta['direction']:
        entry['focus_direction'] = True
        if meta['root'] < 0 or not epsilon:
            return
        if entry['p_old_refine'] >= P_WAKE:
            entry['skipped_awake'] = True
            return
        if rng.random() >= epsilon:
            return
        entry['choice'] = meta['root']
    elif (meta['fees'] and previous and previous.get('probed_refine')
          and previous['seat'] == entry['seat'] and previous.get('focus_direction')):
        entry['choice'] = rng.choice(meta['fees'])
    else:
        return
    entry.update(probed_refine=True, refine_index=meta['ordinal'])
