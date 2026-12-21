export default function capabilities(c) {
  const devotion = Math.max(0, c.hs.devotion ?? 0);
  const canAuthority = c.energyReady * Number(!c.hs.authorityUsed);
  const canShackle = c.chance({ fate: 'S' }) * Number(!c.hs.authorityUsed);
  const canOracle = Number(devotion >= 3 && !c.hs.oracleUsed) * c.attack;
  const spellAction = Math.min(1, canShackle + canAuthority);
  const normalPlay = Math.min(1, Math.max(c.attack, c.spell * 0.5, spellAction));
  const waypointEnemy = c.enemies.find(e => (e.effects ?? []).some(eff => eff.name === 'sinWaypoint'));
  const gospelThreat = waypointEnemy && c.p.healing > 0 && waypointEnemy.count >= waypointEnemy.limit
    ? [c.threat('gospel', 1, 0.5, { targets: [waypointEnemy.id], route: 'gospelOverflow' })]
    : [];
  return {
    normalPlay,
    drawThreats: gospelThreat,
    discard: { self: canShackle, enemy: Math.min(1.5, c.attack * 0.5 + spellAction + canOracle * 0.5) },
    turnover: { draw: Math.min(1, spellAction * 0.5), exchange: canAuthority * 0.5 },
    notes: ['大罪司教无启动技，依赖圣命格信仰之枷与属灵权柄主动推进路标并通过赦罪迫敌弃牌。'],
  };
}
