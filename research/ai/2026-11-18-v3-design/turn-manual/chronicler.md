# 记录者（chronicler）

[手册目录](README.md) · [英雄规则](../../2026-11-15-branch-targets/source/src/heroes/chronicler/index.js) · 专属网络 `chronicler`

## 一回合的流程

```mermaid
flowchart TD
  S([回合开始])
  S --> TS["可能先问<br/>遗迹论破：选择盖牌<br/>古今互鉴：选择1张弃牌<br/>虚弱：摸牌或跳过<br/>五系束缚：摸牌或跳过"]
  TS -->|"有可用启动"| R_act{"启动根菜单"}
  TS -->|"无可用启动"| R_direct{"单层行动菜单"}
  R_after{"启动结算后的菜单<br/>按结算后的手牌和形态重建"}
  R_act -->|"启动·古今互鉴"| A_activate_pastPresent["（可能）古今互鉴：选择1张弃牌<br/>古今互鉴：选择交换到遗迹的手牌<br/>（可能）古今互鉴：选择盖牌"] --> R_after
  R_act -->|"跳过启动"| R_after
  R_after --> G_normal
  R_direct --> G_normal
  R_direct --> G_special
  R_act --> G_special
  E([行动结束])
  subgraph G_normal["普通行动"]
    O_heroSkill_unityOfKnowledge["知行合一<br/>知行合一：选择一张立即使用，或放弃 → （可能）知行合一：选择1张弃牌 → （可能）古今互鉴：选择1张弃牌"]
    O_attack["攻击<br/>选一张攻击牌 → 选目标"]
    O_spell["法术<br/>选一张法术牌 → 选目标"]
    O_attack_ruinRebuttal["遗迹论破攻击<br/>选攻击牌＋目标＋盖牌（有差别的项） → （可能）遗迹论破：选择盖牌 → （可能）是否发动·引稽编鉴"]
    O_heroSkill_myriadRuins["秘境万象<br/>（可能）秘境万象：2法伤目标"]
    O_attack_historicalCompilation["引稽编鉴攻击<br/>选一张攻击牌＊ → 选目标 → 古今互鉴：选择交换到遗迹的手牌 → （可能）古今互鉴：选择盖牌"]
    O_heroSkill_unityOfKnowledge ~~~ O_attack
    O_attack ~~~ O_spell
    O_spell ~~~ O_attack_ruinRebuttal
    O_attack_ruinRebuttal ~~~ O_heroSkill_myriadRuins
    O_heroSkill_myriadRuins ~~~ O_attack_historicalCompilation
  end
  G_normal --> E
  subgraph G_special["特殊行动"]
    O_refine["提炼<br/>选星石组成"]
    O_purchase["购买<br/>直接执行"]
    O_synthesize["合成<br/>选星石组成＊"]
    O_refine ~~~ O_purchase
    O_purchase ~~~ O_synthesize
  end
  G_special --> E
  End([回合结束])
  E -.->|"有额外行动"| R_extra{"额外行动菜单<br/>来源限定"}
  R_extra -.->|"限定的普通行动"| G_normal
  R_extra -->|"放弃额外行动"| End
  E --> End
```

菱形是根菜单。方框里每一行是一个根选项和选中后本人依次回答的题；普通行动与特殊行动分开，额外行动只能选来源允许的普通行动或放弃。「（可能）」表示这道题在部分结算里根本不存在；参数总要决定、只是有时只有一种取值的，不标（可能）。「＊」表示样本里这一步每次都只有一种取值，由程序直接选，不送进网络。任何一步只有一种取值时都由程序直接选。「（有差别的项）」表示参数包只问候选之间实际有差别的那几项。爆牌弃牌、治疗抵挡、应战是结算中途插入的题，不画在流程里。

## 根选项

根菜单的请求编码都是 `action.direction`。「出现在」列出该选项出现过的根菜单。

| 根选项 | 类别 | 根候选编码 | 评分 | 出现在 | 选中后依次再问 |
|---|---|---|---|---|---|
| 启动·古今互鉴 | 启动 | `{direction:"activate", skillId:"pastPresent"}` | 英雄 | 启动 | （可能）古今互鉴：选择1张弃牌 → 古今互鉴：选择交换到遗迹的手牌 → （可能）古今互鉴：选择盖牌 |
| 跳过启动 | 启动 | `{direction:"activate", mode:"skip"}` | 通用→英雄 | 启动 | 直接执行 |
| 知行合一 | 普通行动 | `{direction:"heroSkill", skillId:"unityOfKnowledge"}` | 英雄 | 单层、启动后、额外 | 知行合一：选择一张立即使用，或放弃 → （可能）知行合一：选择1张弃牌 → （可能）古今互鉴：选择1张弃牌 → （可能）知行合一：知行合一目标 |
| 攻击 | 普通行动 | `{direction:"attack"}` | 通用→英雄 | 单层、启动后 | 选一张攻击牌 → 选目标 |
| 法术 | 普通行动 | `{direction:"spell"}` | 通用→英雄 | 单层、启动后、额外 | 选一张法术牌 → 选目标 |
| 遗迹论破攻击 | 普通行动 | `{direction:"attack", skillId:"ruinRebuttal"}` | 英雄 | 单层、启动后 | 选攻击牌＋目标＋盖牌（有差别的项） → （可能）遗迹论破：选择盖牌 → （可能）是否发动·引稽编鉴 |
| 秘境万象 | 普通行动 | `{direction:"heroSkill", skillId:"myriadRuins"}` | 英雄 | 单层、启动后、额外 | （可能）秘境万象：2法伤目标 |
| 引稽编鉴攻击 | 普通行动 | `{direction:"attack", skillId:"historicalCompilation"}` | 英雄 | 单层、启动后 | 选一张攻击牌＊ → 选目标 → 古今互鉴：选择交换到遗迹的手牌 → （可能）古今互鉴：选择盖牌 |
| 提炼 | 特殊行动 | `{direction:"refine"}` | 英雄 | 启动、单层 | 选星石组成 |
| 购买 | 特殊行动 | `{direction:"purchase"}` | 通用→英雄 | 启动、单层 | 直接执行 |
| 合成 | 特殊行动 | `{direction:"synthesize"}` | 通用→英雄 | 启动、单层 | 选星石组成＊ |
| 放弃额外行动 | 放弃 | `{direction:"pass"}` | 通用→英雄 | 额外 | 直接执行 |

**启动·古今互鉴之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 古今互鉴：选择1张弃牌 | `cardChoice.cardSet(ancientLoreCost)` | 选择1张弃牌 | 1–6 | 牌 1 张 | 英雄 | 视情况 |
| 古今互鉴：选择交换到遗迹的手牌 | `cardChoice.cardSet(archiveExchangeHand)` | 选择交换到遗迹的手牌 | 2–16 | 放弃；牌 1/2 张 | 英雄 | 每次 |
| 古今互鉴：选择盖牌 | `effectChoice.complete(archiveExchangeRuins)` | 古今互鉴：选择盖牌 | 1–4 | 一张牌；放弃 | 英雄 | 视情况 |

**知行合一之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 知行合一：选择一张立即使用，或放弃 | `effectChoice.complete(studyCard)` | 知行合一：选择一张立即使用，或放弃 | 2–3 | 放弃；一张牌 | 英雄 | 每次 |
| 知行合一：选择1张弃牌 | `cardChoice.cardSet(studyCost)` | 选择1张弃牌 | 1–6 | 牌 1 张 | 英雄 | 视情况 |
| 古今互鉴：选择1张弃牌 | `cardChoice.cardSet(ancientLoreCost)` | 选择1张弃牌 | 1–6 | 牌 1 张 | 英雄 | 视情况 |
| 知行合一：知行合一目标 | `playerChoice.complete(studyTarget)` | 知行合一目标 | 1–6 | 一名角色 | 英雄 | 视情况 |

**遗迹论破攻击之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 3 | 目标 1 人 | 英雄 | 每次 |
| 遗迹论破：选择盖牌 | `effectChoice.complete(ruinRebuttal)` | 遗迹论破：选择盖牌 | 1–3 | 放弃；一张牌 | 英雄 | 视情况 |
| 是否发动·引稽编鉴 | `skillChoice.complete(historicalCompilation)` | 引稽编鉴：对手交1牌入遗迹，可交换至多2牌 | 2 | 是否 | 英雄 | 视情况 |

样本中实际出现的提问顺序（只问有差别的参数，只有一种取值的步骤标＊，组合超过 96 项时分步问）：`action.targets`；`action.card+coveredCards+targets`；`action.card+targets`；`action.targets` → `action.coveredCards`；`action.card+targets` → `action.coveredCards`。

**秘境万象之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 秘境万象：2法伤目标 | `playerChoice.complete(myriadTargets)` | 秘境万象：2法伤目标 | 5–6 | 一名角色 | 英雄 | 视情况 |

**引稽编鉴攻击之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 3 | 目标 1 人 | 英雄 | 每次 |
| 古今互鉴：选择交换到遗迹的手牌 | `cardChoice.cardSet(archiveExchangeHand)` | 选择交换到遗迹的手牌 | 2–16 | 放弃；牌 1/2 张 | 英雄 | 每次 |
| 古今互鉴：选择盖牌 | `effectChoice.complete(archiveExchangeRuins)` | 古今互鉴：选择盖牌 | 1–4 | 一张牌；放弃 | 英雄 | 视情况 |

普通攻击、法术每次都要决定 `action.card`（选一张攻击牌或法术牌，等价牌合并）和 `action.targets`（选该牌可指定的目标）；只有一张可出的牌或只有一个合法目标时由程序直接选。牌候选自带它能指定的目标（`availabletargets`），所以只能打一个人的牌（如多数角色的魔弹）在选牌时已经看得到目标。提炼、合成问 `action.fees`（星石组成）。这些不再逐项列表。

## 回合开始时

本回合第一个根菜单之前由本人回答的题。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 遗迹论破：选择盖牌 | `effectChoice.complete(ruinRebuttal)` | 遗迹论破：选择盖牌 | 1–3 | 放弃；一张牌 | 英雄 | 23 |
| 古今互鉴：选择1张弃牌 | `cardChoice.cardSet(ancientLoreCost)` | 选择1张弃牌 | 1–6 | 牌 1 张 | 英雄 | 13 |
| 虚弱：摸牌或跳过 | `weakness.complete` | — | 2 | 值 skip/摸牌 | 通用→英雄 | 8 |
| 五系束缚：摸牌或跳过 | `bindingChoice.complete(fivefoldBinding)` | 五系束缚 | 2 | 值 skip/摸牌 | 通用→英雄 | 6 |

## 结算中插入的题

伤害、摸牌、应战窗口等结算中途插入的题，与选了哪个根选项、回合走到哪一步没有固定关系。例如手牌已满时，对方发动自己的技能，插入的结算让本英雄超出手牌上限，就会问爆牌弃牌，不要求本英雄的行动以自己为目标。「出现」为本人回合内的次数，回合外遇到的同类题见下一节。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 爆牌弃牌（逐张） | `overflow.selectCards` | 爆牌：弃2张牌 | 6–10 | 牌 1 张 | 通用→英雄 | 20 |
| 治疗抵挡点数 | `healing.complete` | 使用治疗抵挡伤害 | 2–3 | 值 0/1/2 | 通用→英雄 | 4 |
| 应战 | `response.complete` | — | 1–9 | 放弃；目标 1 人；手牌 1 | 通用→英雄 | 1 |

## 回合外的题

别人回合中由本英雄作答的题。「出现」为次数。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 应战 | `response.complete` | — | 1–9 | 放弃；目标 1 人；手牌 1 | 通用→英雄 | 229 |
| 爆牌弃牌（逐张） | `overflow.selectCards` | 爆牌：弃2张牌 | 6–10 | 牌 1 张 | 通用→英雄 | 95 |
| 治疗抵挡点数 | `healing.complete` | 使用治疗抵挡伤害 | 2–3 | 值 0/1/2 | 通用→英雄 | 28 |

## 规则要点

样本覆盖不到的分支以这里和规则源码为准。

- **启动**　古今互鉴（水晶）；加史料结算后可选两张手牌与遗迹交换。
- **行动**　启动结束后给普通行动。知行合一先翻两张，看到后选放弃或使用哪张、弃牌及目标；秘境万象先还史书再连翻，结束才选目标组。主动攻击可用遗迹论破（移除组），史书攻击可用引稽编鉴（目标自行交牌，再选交换组）。
- **结算中的作答**　稽古识典满三史料时自动开始，涉及弃哪张时由牌主选。
- **引擎结算**　传说之地开局展示、遗迹耗尽奖励和已用标记自动维护。选淬精炼在研究规则中仅有标记。

## 伪代码

```text
回合(记录者):
  回合开始: 视情况问 遗迹论破：选择盖牌、古今互鉴：选择1张弃牌、虚弱：摸牌或跳过、五系束缚：摸牌或跳过
  启动根菜单: 问 action.direction ∈ {启动·古今互鉴，跳过启动，提炼，购买，合成}
  单层行动菜单: 问 action.direction ∈ {知行合一，攻击，法术，遗迹论破攻击，秘境万象，引稽编鉴攻击，提炼，购买，合成}
  启动结算后的菜单: 问 action.direction ∈ {知行合一，攻击，法术，遗迹论破攻击，秘境万象，引稽编鉴攻击}
  额外行动菜单: 问 action.direction ∈ {知行合一，法术，秘境万象，放弃额外行动}
  启动:
    若 启动·古今互鉴: （可能）古今互鉴：选择1张弃牌 → 古今互鉴：选择交换到遗迹的手牌 → （可能）古今互鉴：选择盖牌 → 启动结算后的菜单
    若 跳过启动: 直接执行 → 启动结算后的菜单
  普通行动:
    若 知行合一: 知行合一：选择一张立即使用，或放弃 → （可能）知行合一：选择1张弃牌 → （可能）古今互鉴：选择1张弃牌 → （可能）知行合一：知行合一目标
    若 攻击: 选一张攻击牌 → 选目标
    若 法术: 选一张法术牌 → 选目标
    若 遗迹论破攻击: 选攻击牌＋目标＋盖牌（有差别的项） → （可能）遗迹论破：选择盖牌 → （可能）是否发动·引稽编鉴
    若 秘境万象: （可能）秘境万象：2法伤目标
    若 引稽编鉴攻击: 选一张攻击牌＊ → 选目标 → 古今互鉴：选择交换到遗迹的手牌 → （可能）古今互鉴：选择盖牌
  特殊行动:
    若 提炼: 选星石组成
    若 购买: 直接执行
    若 合成: 选星石组成＊
  结算中随时可能插入（不属于任何根选项）: 爆牌弃牌（逐张）、治疗抵挡点数、应战
  回合外: 应战；爆牌弃牌（逐张）；治疗抵挡点数
  # （可能）= 只在部分局面出现
```

## 一次实际输入

构造种子 `17`。选择方向 `attack/ruinRebuttal`后，节点 `action.card+coveredCards+targets` 有 6 项，下列为第 0 项的编码节选（下标从 0 开始）。

```text
categorical = {"type":"play","skill":"ruinRebuttal"}
numbers     = {"selectedCount":2}
refs        = {"cards":[8,12],"targets":[1],"skill":[18]}
```

<details>
<summary>核对注册技能与结算时点</summary>

下表列本身份挂载在常见时点的规则标识。进入时点后，引擎还要检查发动者、目标、状态与费用。自动结算和需要网络作答的区别见本页操作说明。

| 时点 | 注册规则 |
|---|---|
| 攻击宣告／命中／落空 | 遗迹论破 `ruinRebuttal`、引稽编鉴 `historicalCompilation` |

</details>
