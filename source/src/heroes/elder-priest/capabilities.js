export default function capabilities(c) {
  const covers = Math.max(0, c.p.coveredCount ?? 0);
  const revealed = Boolean(c.hs.revealedFace);
  const enter = c.energyReady * Number(!c.hs.enterDreamUsed) * Number(!revealed) * Number(covers === 0);
  const threatReady = revealed ? 1 : covers > 0 ? 0.25 / covers : 0;
  return {
    spellThreats: [c.threat('blissfulDream', 1 + Math.min(3, c.groupCount()), threatReady, { route: 'dreamRevealed' })],
    turnover: { draw: enter, exchange: Math.max(6 * enter, (c.hs.damagedEnemies?.length ?? 0) ? 1 : 0) },
    notes: ['不读取极乐梦境暗面；入梦先摸6后盖6计换牌，不将盖牌当净减压。'],
  };
}
