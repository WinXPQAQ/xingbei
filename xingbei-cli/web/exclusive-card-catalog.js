// Complete official effect catalog and non-intrusive inspection dialog for all hero Exclusive Cards (专属牌).
import { sanitizeOfficialSkillHtml } from "./skill-catalog.js";
import { OFFICIAL_SKILL_HTML } from "./official-skill-texts.js";

export const EXCLUSIVE_CARD_META = {
  fivefoldBinding: {
    name: "五系束缚",
    heroName: "封印师",
    image: "fivefoldBinding",
    rawHtml: OFFICIAL_SKILL_HTML.fivefoldBinding
      || "<span class=\"tiaoJian\">(若你拥有【五系束缚】)</span>你的行动阶段开始前选择以下一项执行：<br>·摸(2+X)张牌[强制]，X为场上封印的数量，但X最高为2。<br>·跳过你的行动阶段。<br>无论选择哪一项，触发后移除此卡。",
  },
  provocation: {
    name: "挑衅",
    heroName: "勇者",
    image: "provocation",
    rawHtml: "<span class=\"tiaoJian\">(若你拥有【挑衅】)</span>你在行动阶段必须且只能主动攻击勇者，否则跳过本回合行动阶段。行动阶段结束或跳过后移除此卡。",
  },
  soulLink: {
    name: "灵魂链接",
    heroName: "灵魂术士",
    image: "soulLink",
    rawHtml: "<span class=\"tiaoJian\">(每当灵魂术士与拥有【灵魂链接】的队友之间有人承受伤害⑥时)</span>灵魂术士可移除X点<span class=\"lan\">【蓝色灵魂】</span>，将X点伤害转移给另一人，转移后的伤害为法术伤害⑥。",
  },
  sharedFate: {
    name: "同生共死",
    heroName: "血之巫女",
    image: "sharedFate",
    rawHtml: OFFICIAL_SKILL_HTML.sharedFate
      || "<span class=\"tiaoJian\">(若你拥有【同生共死】)</span><br>·在巫女【普通形态】下，巫女和你手牌上限各-2。<br>·在巫女【流血形态】下，巫女和你手牌上限各+1。",
  },
  eternalMovement: {
    name: "永恒乐章",
    heroName: "吟游诗人",
    image: "eternalMovement",
    rawHtml: "<span class=\"greentext\">[响应]激昂狂想曲</span><br><span class=\"tiaoJian\">(回合开始时若你拥有【永恒乐章】)</span>选择以下一项执行：<br>·吟游诗人对2名目标对手各造成1点法术伤害③。<br>·你弃2张牌。<br><span class=\"greentext\">[响应]胜利交响诗</span><br><span class=\"tiaoJian\">(回合结束时若你拥有【永恒乐章】)</span>选择以下一项执行：<br>·将我方【战绩区】的1个星石提炼成为你的能量。<br>·为我方【战绩区】+1[宝石]，你+1[治疗]。",
  },
  roseGarden: {
    name: "血蔷薇庭院",
    heroName: "血色剑灵",
    image: "roseGarden",
    rawHtml: OFFICIAL_SKILL_HTML.roseGarden
      || "<span class=\"tiaoJian\">(此卡在场时)</span>所有角色的[治疗]无法用于抵御伤害；<span class=\"tiaoJian\">(血色剑灵的回合结束时)</span>移除此卡。",
  },
  inquisitionCourt: {
    name: "异端裁决所",
    heroName: "圣庭检察士",
    image: "inquisitionCourt",
    rawHtml: "【异端裁决所】的[治疗]上限为4。<br><span class=\"tiaoJian\">(裁决论定)</span>我方目标角色[治疗]溢出时，【异端裁决所】+1[治疗]，若因此增加则圣庭监察士+1[水晶]。<br><span class=\"tiaoJian\">(庇护领域)</span>我方受伤害③时可移除【异端裁决所】3[治疗]令本次伤害-1并+1<span class=\"hong\">【裁决】</span>。<br><span class=\"tiaoJian\">(恩典神授)</span>提炼时可移除【异端裁决所】3[治疗]将提炼星石交给队友。",
  },
  royalOrb: {
    name: "王权宝珠",
    heroName: "红衣主教／铸律者",
    image: "royalOrb",
    rawHtml: "<span class=\"greentext\">[被动]圣律威压</span><br><span class=\"tiaoJian\">(此卡转移或放置到你面前时)</span>选择以下一项发动：<br>·选择1张与此卡上牌种类相同的牌弃置之[展示]。<br>·摸2张牌[强制]，铸律者阵营士气-1。<span class=\"tiaoJian\">(若<span class=\"lan\">【圣遗物】</span>数&lt;1)</span>移除此卡。<br><span class=\"greentext\">[被动]神言咏赞</span><br><span class=\"tiaoJian\">(【圣律威压】结算完后)</span>将此卡转移到你右手边最近的玩家面前。<span class=\"tiaoJian\">(若因此转移至铸律者面前)</span>铸律者选择：转回【红衣主教】并移除此卡，或移除X点<span class=\"hong\">【银制子弹】</span>(X&lt;3)令目标摸X张牌并移除此卡。",
  },
  windTunnel: {
    name: "风穴",
    heroName: "女仆长",
    image: "windTunnel",
    rawHtml: "<span class=\"greentext\">[被动]影之风</span><br><span class=\"tiaoJian\">(若你拥有【风穴】，当你主动攻击命中的攻击牌置入弃牌堆时)</span>将该牌面朝下放置在女仆长角色旁作为【影】。你每次[攻击行动]结束时，女仆长+1<span class=\"hong\">【糸】</span>。<br><span class=\"greentext\">[响应]风止</span><br><span class=\"tiaoJian\">(若你拥有【风穴】，你的回合结束时发动)</span>将手牌补到上限[强制]，弃2张牌，将弃牌面朝下放置在女仆长角色旁作为【影】，然后移除【风穴】。",
  },
  absoluteRealm: {
    name: "绝界",
    heroName: "结界师",
    image: "absoluteRealm",
    rawHtml: "<span class=\"greentext\">[被动]灭界破散</span><br><span class=\"tiaoJian\">(结界师的【结界】为0时)</span>结界师[横置]，移除【绝界】。<span class=\"tiaoJian\">(拥有此卡的角色回合结束前)</span>结界师移除1个【结界】。<br><span class=\"greentext\">[响应]白二羯磨</span><br><span class=\"tiaoJian\">(若你拥有【绝界】，你的[攻击行动]结束时发动)</span>结界师+1<span class=\"hong\">【祭】</span>，你将1个【结界】加入手牌[强制]。<br><span class=\"greentext\">[被动]虚空境</span><br><span class=\"tiaoJian\">(若你拥有【绝界】)</span>你拥有的基础效果无法触发。",
  },
  lawStarlight: {
    name: "律法：繁星",
    heroName: "星坠女巫",
    image: "lawStarlight",
    rawHtml: "<span class=\"greentext\">[响应]繁星</span><br><span class=\"tiaoJian\">(当移除的【卢恩】包含4个不同系别或4个不同命格)</span>对所有对手各造成1点法术伤害③；<span class=\"tiaoJian\">(若同时包含4个不同系别与4个不同命格)</span>目标队友额外+1[宝石]。",
  },
  lawMoonlight: {
    name: "律法：影月",
    heroName: "星坠女巫",
    image: "lawMoonlight",
    rawHtml: "<span class=\"greentext\">[响应]影月</span><br><span class=\"tiaoJian\">(当移除的【卢恩】包含X对相同系别的【卢恩】，X&gt;1)</span>对目标角色造成X点法术伤害③。<span class=\"tiaoJian\">(当移除的【卢恩】包含X对相同命格的【卢恩】，X&gt;1)</span>任意分配X点[治疗]给1~2位我方角色。",
  },
  lawEclipse: {
    name: "律法：蚀日",
    heroName: "星坠女巫",
    image: "lawEclipse",
    rawHtml: "<span class=\"greentext\">[响应]蚀日</span><br><span class=\"tiaoJian\">(当移除的【卢恩】包含每3个相同系别的【卢恩】)</span>你+1[宝石]。<span class=\"tiaoJian\">(当移除的【卢恩】包含每3个相同命格的【卢恩】)</span>我方【战绩区】+1[宝石]。",
  },
  leftScale: {
    name: "天平·左",
    heroName: "圣仲裁者",
    image: "leftScale",
    rawHtml: "<span class=\"greentext\">[被动]罪灭之左</span><br><span class=\"tiaoJian\">(每当本卡上的牌数增加，且增加后本卡上的牌数&gt;1)</span>对(X-1)名目标对手造成1点攻击伤害③，X为本卡上的牌数。<br>【天平·左】上的牌上限为3；达到上限则无法再放置新牌。",
  },
  rightScale: {
    name: "天平·右",
    heroName: "圣仲裁者",
    image: "rightScale",
    rawHtml: "<span class=\"greentext\">[被动]圣方之右</span><br><span class=\"tiaoJian\">(每当本卡上的牌被弃掉且弃牌数&gt;1)</span>你+1[治疗]。<br>【天平·右】上的牌上限为3；达到上限则无法再放置新牌。",
  },
  primalCannon: {
    name: "圣煌辉光炮",
    heroName: "原初之弓",
    image: "primalCannon",
    rawHtml: "<span class=\"tiaoJian\">(仅【圣煌形态】下可发动，移除4点<span class=\"hong\">【信仰】</span>，并额外移除等同我方落后士气的<span class=\"hong\">【信仰】</span>数)</span>所有角色将手牌调整为4张，我方【星杯区】+1星杯，然后将一方士气调整与另一方相同，此卡翻面为【圣煌余辉】。",
  },
  primalAfterglow: {
    name: "圣煌余辉",
    heroName: "原初之弓",
    image: "primalAfterglow",
    rawHtml: "<span class=\"tiaoJian\">(仅【圣煌形态】下可发动，移除4点<span class=\"hong\">【信仰】</span>，并额外移除等同我方落后士气的<span class=\"hong\">【信仰】</span>数)</span>所有角色将手牌调整为4张，我方【星杯区】+1星杯，然后将一方士气调整与另一方相同，然后移除【圣煌余辉】。",
  },
  waypoint: {
    name: "路标",
    heroName: "传教士",
    image: "waypoint",
    rawHtml: "<span class=\"greentext\">[响应]告解式[回合限定]</span><br><span class=\"tiaoJian\">(此卡被转移至你面前时，你摸2张牌[强制])</span>我方【战绩区】+1[水晶]，然后将此卡转移至你左手边最近的角色面前，传教士弃1张牌。",
  },
  sinWaypoint: {
    name: "路标（大罪司教）",
    heroName: "大罪司教",
    image: "waypoint",
    rawHtml: "<span class=\"greentext\">[响应]忏悔式[回合限定]</span><br><span class=\"tiaoJian\">(此卡被转移至你面前时，你摸2张牌[强制])</span>我方【战绩区】+1[水晶]，然后将此卡转移至你左手边最近的角色面前，大罪司教弃1张牌。<br><span class=\"tiaoJian\">(神的代行)</span>大罪司教的行动顺序改为拥有【路标】的角色之后。",
  },
  doomProphecy: {
    name: "末日预言",
    heroName: "异教徒",
    image: "doomProphecy",
    rawHtml: "<span class=\"greentext\">[被动]末日预言</span><br><span class=\"tiaoJian\">(此卡在场时，每当有角色因承受伤害而摸牌时)</span>本次摸牌的第1张牌改为自【预言】处获得。<span class=\"tiaoJian\">(最后1张【预言】被移除或获得且结算完后)</span>将此卡翻面为【天雷劫火】或【地裂波涛】。【预言】上限为6。<br><span class=\"greentext\">[被动]天雷劫火 / 地裂波涛</span><br><span class=\"tiaoJian\">(翻面展示时)</span>异教徒弃X张对应系别牌(最高4)摸X张，目标对手弃Y张同系牌，对其造成(X+1)点法术伤害③。<br><span class=\"greentext\">[被动]灾殃止息</span><br><span class=\"tiaoJian\">(异教徒回合开始时，若为翻面灾殃态)</span>移除此卡。",
  },
  blissfulDream: {
    name: "极乐梦境",
    heroName: "古神祭祀",
    image: "blissfulDream",
    rawHtml: OFFICIAL_SKILL_HTML.blissfulDream
      || "<span class=\"greentext\">[被动]极乐梦境</span><br><span class=\"tiaoJian\">(若此卡上没有【梦兆】)</span>将此卡翻面。【梦兆】上限为6；古神祭祀回合开始时，【梦兆】耗尽触发轰雷烈火或地动怒涛并移除此卡。",
  },
  demonBlade: {
    name: "魔刃",
    heroName: "噬神者",
    image: "demonBlade",
    rawHtml: "<span class=\"greentext\">[被动]魔刃</span><br><span class=\"tiaoJian\">(此卡视为手牌，使用、打出或弃置【魔刃】时)</span>选择此卡视为火系或水系的血类命格攻击牌。<br><span class=\"greentext\">[被动]渗蚀</span><br><span class=\"tiaoJian\">(非噬神者使用、打出或弃置【刃】时)</span>噬神者对其造成3点法术伤害③并移除【刃】。<span class=\"tiaoJian\">(【刃】因技能放置在角色旁时)</span>对该角色造成1点法术伤害③并移除【刃】。",
  },
  alienBlade: {
    name: "异刃",
    heroName: "噬神者",
    image: "alienBlade",
    rawHtml: "<span class=\"greentext\">[被动]异刃</span><br><span class=\"tiaoJian\">(此卡视为手牌，使用、打出或弃置【异刃】时)</span>选择此卡视为雷系或风系的血类命格攻击牌。<br><span class=\"greentext\">[被动]渗蚀</span><br><span class=\"tiaoJian\">(非噬神者使用、打出或弃置【刃】时)</span>噬神者对其造成3点法术伤害③并移除【刃】。<span class=\"tiaoJian\">(【刃】因技能放置在角色旁时)</span>对该角色造成1点法术伤害③并移除【刃】。",
  },
};

const PROPHECY_FACE_NAMES = {
  doom: "末日预言",
  thunderFire: "天雷劫火（灾殃）",
  earthWater: "地裂波涛（灾殃）",
};

const DREAM_FACE_NAMES = {
  dream: "极乐梦境",
  thunderFire: "轰雷烈火",
  earthWater: "地动怒涛",
};

export function resolveExclusiveCardInfo(game, { exclusiveId, cardId = null, ownerId = null, viewerId = null, revealAll = false } = {}) {
  const card = cardId ? game?.cards?.get?.(cardId) : null;
  let key = exclusiveId;
  if (key === "primalCannon" && card?.attachment?.data?.face === "afterglow") {
    key = "primalAfterglow";
  }
  const meta = EXCLUSIVE_CARD_META[key] ?? EXCLUSIVE_CARD_META[card?.name] ?? null;
  const fallbackName = game?.effects?.get?.(exclusiveId)?.name ?? card?.name ?? exclusiveId ?? "专属牌";
  const title = meta?.name ?? fallbackName;
  const useFlippedArt = card?.name && ["thunderCatastrophe", "earthCatastrophe"].includes(card.name);
  const imageName = useFlippedArt
    ? card.name
    : (meta?.image ?? (key === "primalAfterglow" ? "primalAfterglow" : card?.name ?? exclusiveId));
  const imageSrc = `/assets/card/${imageName}.png`;

  const tags = ["专属牌"];
  if (meta?.heroName) tags.push(`所属：${meta.heroName}`);

  const owner = ownerId != null ? game?.player?.(ownerId) : (card?.location?.playerId != null ? game?.player?.(card.location.playerId) : null);
  if (owner) {
    if (key === "roseGarden") tags.push("全场生效");
    else tags.push(`位置：${owner.name}·${owner.hero.name}`);
  }

  const sourceId = card?.attachment?.sourcePlayerId ?? null;
  if (sourceId != null && sourceId !== owner?.id) {
    const source = game?.player?.(sourceId);
    if (source) tags.push(`来源：${source.name}·${source.hero.name}`);
  }

  // Live runtime state badges for stateful exclusive cards (respecting hidden information).
  const canSeeOwnerSecret = Boolean(revealAll || (owner && viewerId === owner.id));
  if (owner) {
    if (key === "inquisitionCourt" && owner.hero.id === "inquisitor") {
      tags.push(`裁决所治疗 ${owner.hero.state?.courtHealing ?? 0}/4`);
    } else if (key === "doomProphecy" && owner.hero.id === "heretic") {
      const revealed = owner.hero.state?.revealedFace;
      const secretFace = canSeeOwnerSecret ? owner.hero.state?.prophecyFace : null;
      const faceLabel = revealed
        ? (PROPHECY_FACE_NAMES[revealed] ?? "灾殃")
        : secretFace && PROPHECY_FACE_NAMES[secretFace]
          ? `末日预言（背面：${PROPHECY_FACE_NAMES[secretFace]}）`
          : "末日预言";
      const count = owner.covered?.filter(c => c.location?.pile === "prophecy").length ?? 0;
      tags.push(`当前面：${faceLabel}`, `预言 ${count}/6`);
    } else if (key === "blissfulDream" && owner.hero.id === "elderPriest") {
      const revealed = owner.hero.state?.revealedFace;
      const secretFace = canSeeOwnerSecret ? owner.hero.state?.dreamFace : null;
      const faceLabel = revealed
        ? (DREAM_FACE_NAMES[revealed] ?? "灾殃")
        : secretFace && DREAM_FACE_NAMES[secretFace]
          ? `极乐梦境（背面：${DREAM_FACE_NAMES[secretFace]}）`
          : "极乐梦境";
      const count = owner.covered?.filter(c => c.location?.pile === "omen").length ?? 0;
      tags.push(`当前面：${faceLabel}`, `梦兆 ${count}/6`);
    } else if (key === "leftScale" || key === "rightScale") {
      const count = owner.covered?.filter(c => c.location?.pile === key).length ?? 0;
      tags.push(`牌数 ${count}/3`);
    } else if (key === "royalOrb") {
      const orbOwner = game?.players?.find(p => ["lawgiver", "cardinal"].includes(p.hero.id));
      const count = orbOwner?.covered?.filter(c => c.location?.pile === "orb").length ?? 0;
      tags.push(`宝珠牌 ${count} 张`);
    } else if (key === "absoluteRealm") {
      const bm = game?.players?.find(p => p.hero.id === "barrierMaster");
      const count = bm?.covered?.filter(c => c.location?.pile === "barrier").length ?? 0;
      tags.push(`结界 ${count}/2`);
    }
  }

  const bodyHtml = meta?.rawHtml
    ? sanitizeOfficialSkillHtml(meta.rawHtml)
    : sanitizeOfficialSkillHtml("该专属牌暂无更多补充说明。");

  return { id: key, title, imageSrc, tags, bodyHtml };
}

export function createExclusiveCardDialog(root) {
  const overlay = document.createElement("div");
  overlay.id = "exclusive-card-dialog";
  overlay.className = "overlay-card-modal hidden";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-labelledby", "exclusive-card-title");

  const card = document.createElement("div");
  card.className = "overlay-card-panel exclusive-card-panel";
  card.innerHTML = `
    <div class="exclusive-card-head">
      <div class="exclusive-card-art"><img id="exclusive-card-img" src="" alt=""></div>
      <div class="exclusive-card-meta">
        <h3 id="exclusive-card-title"></h3>
        <div id="exclusive-card-tags" class="exclusive-card-tags"></div>
      </div>
      <button type="button" class="exclusive-card-close ghost" aria-label="关闭专属牌说明">关闭</button>
    </div>
    <div id="exclusive-card-body" class="exclusive-card-body"></div>
  `;
  overlay.append(card);
  root.append(overlay);

  const imgEl = card.querySelector("#exclusive-card-img");
  const titleEl = card.querySelector("#exclusive-card-title");
  const tagsEl = card.querySelector("#exclusive-card-tags");
  const bodyEl = card.querySelector("#exclusive-card-body");
  const closeBtn = card.querySelector(".exclusive-card-close");

  let open = false;
  let previousFocus = null;

  function hide() {
    if (!open) return;
    open = false;
    overlay.classList.add("hidden");
    previousFocus?.focus?.();
    previousFocus = null;
  }

  function show(info) {
    if (!info) return;
    previousFocus = document.activeElement;
    imgEl.src = info.imageSrc;
    imgEl.alt = info.title;
    titleEl.textContent = info.title;
    tagsEl.replaceChildren();
    for (const text of info.tags ?? []) {
      const span = document.createElement("span");
      span.className = "exclusive-card-tag";
      span.textContent = text;
      tagsEl.append(span);
    }
    bodyEl.innerHTML = info.bodyHtml;
    open = true;
    overlay.classList.remove("hidden");
    closeBtn.focus();
  }

  closeBtn.addEventListener("click", hide);
  overlay.addEventListener("click", event => {
    if (event.target === overlay) hide();
  });

  return {
    show,
    hide,
    isOpen: () => open,
  };
}
