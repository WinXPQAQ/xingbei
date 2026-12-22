// Pure classifier for deck-top reveal-and-remove presentation events (e.g. Delinquent Girl's 喧哗上等).
export function classifyDeckReveal(event, countSoFar = 0) {
  if (
    event?.type !== "move"
    || event.from?.zone !== "deck"
    || event.to?.zone !== "outside"
    || event.visibility === "hidden"
    || !event.card
  ) {
    return null;
  }
  const index = Math.max(0, Number(countSoFar) || 0) + 1;
  const isBrawl = event.card.category === "basic"
    && Boolean(event.view?.players?.some(player => player.hero?.id === "delinquentGirl"));
  if (!isBrawl) {
    return {
      isBrawl: false,
      index,
      continues: false,
      isMax: false,
      reason: "",
      headerTitle: "翻开牌库顶",
      badgeText: `第 ${index} 张`,
      tagText: "移出游戏",
      tagKind: "stop",
    };
  }
  const fates = Array.isArray(event.card.fates)
    ? event.card.fates
    : (event.card.fate ? [event.card.fate] : []);
  const isBlood = fates.includes("X");
  const isSpell = event.card.type === "spell";
  const matched = isBlood || isSpell;
  const isMax = index >= 3;
  const continues = matched && !isMax;
  const reason = isBlood && isSpell ? "血 · 法术" : isBlood ? "血命格" : isSpell ? "法术牌" : "";
  const tagText = isMax
    ? "3连满伤 · +3"
    : continues
      ? `${reason} · 连翻`
      : "停止翻牌";
  const tagKind = isMax ? "max" : continues ? "chain" : "stop";
  const badgeText = isMax ? `伤害 +${index} MAX` : `伤害 +${index}`;
  return {
    isBrawl: true,
    index,
    continues,
    isMax,
    reason,
    headerTitle: "喧哗上等",
    badgeText,
    tagText,
    tagKind,
  };
}
