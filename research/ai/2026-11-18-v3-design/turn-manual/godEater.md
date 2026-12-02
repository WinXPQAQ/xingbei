# 噬神者（godEater）

[手册目录](README.md) · [英雄规则](../../2026-11-15-branch-targets/source/src/heroes/god-eater/index.js) · 专属网络 `godEater`

## 一回合的流程

```mermaid
flowchart TD
  S([回合开始])
  S --> TS["可能先问<br/>虚弱：摸牌或跳过<br/>共振：水晶，明弃2–3张同系牌<br/>五系束缚：摸牌或跳过<br/>共振：可获得场外的刃"]
  TS -->|"有可用启动"| R_act{"启动根菜单"}
  TS -->|"无可用启动"| R_direct{"单层行动菜单"}
  R_after{"启动结算后的菜单<br/>按结算后的手牌和形态重建"}
  R_act -->|"跳过启动"| R_after
  R_act -->|"启动·御刃·demonBlade"| A_activate_bladeControl_demonBlade["选费用牌＊"] --> R_after
  R_act -->|"启动·御刃·alienBlade"| A_activate_bladeControl_alienBlade["选费用牌＊"] --> R_after
  R_after --> G_normal
  R_direct --> G_normal
  R_direct --> G_special
  R_act --> G_special
  E([行动结束])
  subgraph G_normal["普通行动"]
    O_attack["攻击<br/>选一张攻击牌 → 选目标 → （可能）bladeElement：希望这张牌作为什么系别？ → （可能）侵刻：将这张刃加入攻击目标手牌"]
    O_spell["法术<br/>选一张法术牌 → 选目标"]
    O_attack_annihilate["殇灭攻击<br/>选一张攻击牌＊ → 选属性＊ → 选目标 → 选费用牌 → 殇灭：选择攻击目标以外的对手 → （可能）侵刻：将这张刃加入攻击目标手牌"]
    O_attack_devour["噬灭攻击<br/>选一张攻击牌＊ → 选属性＊ → 选目标 → 选费用牌 → （可能）侵刻：将这张刃加入攻击目标手牌"]
    O_heroSkill_ragnarok["诸神终焉<br/>（可能）诸神终焉：对1名对手额外造成2点法术伤害"]
    O_attack ~~~ O_spell
    O_spell ~~~ O_attack_annihilate
    O_attack_annihilate ~~~ O_attack_devour
    O_attack_devour ~~~ O_heroSkill_ragnarok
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
  E --> End
```

菱形是根菜单。方框里每一行是一个根选项和选中后本人依次回答的题；普通行动与特殊行动分开，额外行动只能选来源允许的普通行动或放弃。「（可能）」表示这道题在部分结算里根本不存在；参数总要决定、只是有时只有一种取值的，不标（可能）。「＊」表示样本里这一步每次都只有一种取值，由程序直接选，不送进网络。任何一步只有一种取值时都由程序直接选。「（有差别的项）」表示参数包只问候选之间实际有差别的那几项。爆牌弃牌、治疗抵挡、应战是结算中途插入的题，不画在流程里。

## 根选项

根菜单的请求编码都是 `action.direction`。「出现在」列出该选项出现过的根菜单。

| 根选项 | 类别 | 根候选编码 | 评分 | 出现在 | 选中后依次再问 |
|---|---|---|---|---|---|
| 跳过启动 | 启动 | `{direction:"activate", mode:"skip"}` | 通用→英雄 | 启动 | 直接执行 |
| 启动·御刃·demonBlade | 启动 | `{direction:"activate", skillId:"bladeControl", mode:"demonBlade"}` | 英雄 | 启动 | 选费用牌＊ |
| 启动·御刃·alienBlade | 启动 | `{direction:"activate", skillId:"bladeControl", mode:"alienBlade"}` | 英雄 | 启动 | 选费用牌＊ |
| 攻击 | 普通行动 | `{direction:"attack"}` | 通用→英雄 | 单层、启动后 | 选一张攻击牌 → 选目标 → （可能）bladeElement：希望这张牌作为什么系别？ → （可能）侵刻：将这张刃加入攻击目标手牌 |
| 法术 | 普通行动 | `{direction:"spell"}` | 通用→英雄 | 单层、启动后 | 选一张法术牌 → 选目标 |
| 殇灭攻击 | 普通行动 | `{direction:"attack", skillId:"annihilate"}` | 英雄 | 单层、启动后 | 选一张攻击牌＊ → 选属性＊ → 选目标 → 选费用牌 → 殇灭：选择攻击目标以外的对手 → （可能）侵刻：将这张刃加入攻击目标手牌 |
| 噬灭攻击 | 普通行动 | `{direction:"attack", skillId:"devour"}` | 英雄 | 单层、启动后 | 选一张攻击牌＊ → 选属性＊ → 选目标 → 选费用牌 → （可能）侵刻：将这张刃加入攻击目标手牌 |
| 诸神终焉 | 普通行动 | `{direction:"heroSkill", skillId:"ragnarok"}` | 英雄 | 单层、启动后 | （可能）诸神终焉：对1名对手额外造成2点法术伤害 |
| 提炼 | 特殊行动 | `{direction:"refine"}` | 英雄 | 启动、单层 | 选星石组成 |
| 购买 | 特殊行动 | `{direction:"purchase"}` | 通用→英雄 | 启动、单层 | 直接执行 |
| 合成 | 特殊行动 | `{direction:"synthesize"}` | 通用→英雄 | 启动、单层 | 选星石组成＊ |

**启动·御刃·demonBlade之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|

**启动·御刃·alienBlade之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|

**殇灭攻击之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 6 | 目标 1 人 | 英雄 | 每次 |
| 选费用牌 | `action.costCards` | — | 2–3 | 费用牌 1 张 | 英雄 | 每次 |
| 殇灭：选择攻击目标以外的对手 | `playerChoice.complete(annihilateTarget)` | 殇灭：选择攻击目标以外的对手 | 2 | 一名角色 | 英雄 | 每次 |
| 侵刻：将这张刃加入攻击目标手牌 | `skillChoice.complete(engraving)` | 侵刻：将这张刃加入攻击目标手牌 | 2 | 是否 | 英雄 | 视情况 |

样本中实际出现的提问顺序（只问有差别的参数，只有一种取值的步骤标＊，组合超过 96 项时分步问）：`action.targets` → `action.costCards`；`action.targets`。

**噬灭攻击之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 6 | 目标 1 人 | 英雄 | 每次 |
| 选费用牌 | `action.costCards` | — | 2–4 | 费用牌 1 张 | 英雄 | 每次 |
| 侵刻：将这张刃加入攻击目标手牌 | `skillChoice.complete(engraving)` | 侵刻：将这张刃加入攻击目标手牌 | 2 | 是否 | 英雄 | 视情况 |

样本中实际出现的提问顺序（只问有差别的参数，只有一种取值的步骤标＊，组合超过 96 项时分步问）：`action.targets`；`action.targets` → `action.costCards`。

**诸神终焉之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 诸神终焉：对1名对手额外造成2点法术伤害 | `playerChoice.complete(ragnarokTarget)` | 诸神终焉：对1名对手额外造成2点法术伤害 | 3 | 一名角色 | 英雄 | 视情况 |

普通攻击、法术每次都要决定 `action.card`（选一张攻击牌或法术牌，等价牌合并）和 `action.targets`（选该牌可指定的目标）；只有一张可出的牌或只有一个合法目标时由程序直接选。牌候选自带它能指定的目标（`availabletargets`），所以只能打一个人的牌（如多数角色的魔弹）在选牌时已经看得到目标。提炼、合成问 `action.fees`（星石组成）。这些不再逐项列表。

## 回合开始时

本回合第一个根菜单之前由本人回答的题。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 虚弱：摸牌或跳过 | `weakness.complete` | — | 2 | 值 skip/摸牌 | 通用→英雄 | 12 |
| 共振：水晶，明弃2–3张同系牌 | `cardChoice.cardSet(resonance)` | 共振：水晶，明弃2–3张同系牌 | 2–11 | 放弃；牌 2/3 张 | 英雄 | 4 |
| 五系束缚：摸牌或跳过 | `bindingChoice.complete(fivefoldBinding)` | 五系束缚 | 2 | 值 skip/摸牌 | 通用→英雄 | 3 |
| 共振：可获得场外的刃 | `numberChoice.complete(resonanceBlades)` | 共振：可获得场外的刃 | 2–4 | 放弃；值 alienBlade-0/alienBlade-1/alienBlade-2/alienBlade-3/alienBlade-4/alienBlade-5/… | 英雄 | 2 |

## 结算中插入的题

伤害、摸牌、应战窗口等结算中途插入的题，与选了哪个根选项、回合走到哪一步没有固定关系。例如手牌已满时，对方发动自己的技能，插入的结算让本英雄超出手牌上限，就会问爆牌弃牌，不要求本英雄的行动以自己为目标。「出现」为本人回合内的次数，回合外遇到的同类题见下一节。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 爆牌弃牌（逐张） | `overflow.selectCards` | 爆牌：弃1张牌 | 5–11 | 牌 1 张 | 通用→英雄 | 118 |
| 治疗抵挡点数 | `healing.complete` | 使用治疗抵挡伤害 | 2–3 | 值 0/1/2 | 通用→英雄 | 10 |
| 应战 | `response.complete` | — | 1–9 | 放弃；目标 1 人；手牌 1 | 通用→英雄 | 1 |

技能在伤害、士气、摸牌、回合开始或结束等时点触发时提的题，同样不属于某个根选项：

| 题 | 请求编码 | 触发技能 | 触发时点 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|---|
| 共振：水晶，明弃2–3张同系牌 | `cardChoice.cardSet(resonance)` | 共振 | 伤害前 | 2–11 | 放弃；牌 2/3 张 | 英雄 | 36 |
| 共振：可获得场外的刃 | `numberChoice.complete(resonanceBlades)` | 共振 | 伤害前 | 2–4 | 放弃；值 alienBlade-0/alienBlade-1/alienBlade-2/alienBlade-3/alienBlade-4/alienBlade-5/… | 英雄 | 25 |
| 共振：造成1点法术伤害 | `playerChoice.complete(resonanceTarget)` | 共振 | 伤害前 | 6 | 一名角色 | 英雄 | 13 |

## 回合外的题

别人回合中由本英雄作答的题。「出现」为次数。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 应战 | `response.complete` | — | 1–9 | 放弃；目标 1 人；手牌 1 | 通用→英雄 | 196 |
| 爆牌弃牌（逐张） | `overflow.selectCards` | 爆牌：弃1张牌 | 5–11 | 牌 1 张 | 通用→英雄 | 92 |
| 共振：水晶，明弃2–3张同系牌 | `cardChoice.cardSet(resonance)` | 共振：水晶，明弃2–3张同系牌 | 2–11 | 放弃；牌 2/3 张 | 英雄 | 17 |
| 侵刻：将这张刃加入攻击目标手牌 | `skillChoice.complete(engraving)` | 侵刻：将这张刃加入攻击目标手牌 | 2 | 是否 | 英雄 | 10 |
| 治疗抵挡点数 | `healing.complete` | 使用治疗抵挡伤害 | 2–3 | 值 0/1/2 | 通用→英雄 | 9 |
| 噬灭：额外明弃1张水／火系牌，移除治疗 | `cardChoice.cardSet(devour)` | 噬灭：额外明弃1张水／火系牌，移除治疗 | 2–3 | 放弃；牌 1 张 | 英雄 | 8 |
| 共振：可获得场外的刃 | `numberChoice.complete(resonanceBlades)` | 共振：可获得场外的刃 | 2–4 | 放弃；值 alienBlade-0/alienBlade-1/alienBlade-2/alienBlade-3/alienBlade-4/alienBlade-5/… | 英雄 | 8 |
| 殇灭：额外明弃1张风／雷系牌，移除治疗 | `cardChoice.cardSet(annihilate)` | 殇灭：额外明弃1张风／雷系牌，移除治疗 | 2–3 | 放弃；牌 1 张 | 英雄 | 5 |
| 殇灭：选择攻击目标以外的对手 | `playerChoice.complete(annihilateTarget)` | 殇灭：选择攻击目标以外的对手 | 2 | 一名角色 | 英雄 | 3 |
| 共振：造成1点法术伤害 | `playerChoice.complete(resonanceTarget)` | 共振：造成1点法术伤害 | 6 | 一名角色 | 英雄 | 3 |

## 规则要点

样本覆盖不到的分支以这里和规则源码为准。

- **启动**　御刃（从可取的场外刃选一把）。
- **行动**　启动结束后给普通行动。诸神终焉（宝石），先自伤，按刃的位置处理，两把都移除才选额外法伤敌人。用刃攻击时，噬灭可弃水／火牌去当前目标治疗，殇灭可弃风／雷牌另选敌人，侵刻命中才选是否把刃交给目标。
- **结算中的作答**　应战用刃也按实际刃种提供对应宣告和命中选项。受法伤前共振可选跳过／水晶加两至三张同系牌；结算后才选是否取场外刃、取哪把及后续目标。
- **引擎结算**　渗蚀、同调按刃的实际移动及归属处理。

## 伪代码

```text
回合(噬神者):
  回合开始: 视情况问 虚弱：摸牌或跳过、共振：水晶，明弃2–3张同系牌、五系束缚：摸牌或跳过、共振：可获得场外的刃
  启动根菜单: 问 action.direction ∈ {跳过启动，启动·御刃·demonBlade，启动·御刃·alienBlade，提炼，购买，合成}
  单层行动菜单: 问 action.direction ∈ {攻击，法术，殇灭攻击，噬灭攻击，诸神终焉，提炼，购买，合成}
  启动结算后的菜单: 问 action.direction ∈ {攻击，法术，殇灭攻击，噬灭攻击，诸神终焉}
  启动:
    若 跳过启动: 直接执行 → 启动结算后的菜单
    若 启动·御刃·demonBlade: 选费用牌＊ → 启动结算后的菜单
    若 启动·御刃·alienBlade: 选费用牌＊ → 启动结算后的菜单
  普通行动:
    若 攻击: 选一张攻击牌 → 选目标 → （可能）bladeElement：希望这张牌作为什么系别？ → （可能）侵刻：将这张刃加入攻击目标手牌
    若 法术: 选一张法术牌 → 选目标
    若 殇灭攻击: 选一张攻击牌＊ → 选属性＊ → 选目标 → 选费用牌 → 殇灭：选择攻击目标以外的对手 → （可能）侵刻：将这张刃加入攻击目标手牌
    若 噬灭攻击: 选一张攻击牌＊ → 选属性＊ → 选目标 → 选费用牌 → （可能）侵刻：将这张刃加入攻击目标手牌
    若 诸神终焉: （可能）诸神终焉：对1名对手额外造成2点法术伤害
  特殊行动:
    若 提炼: 选星石组成
    若 购买: 直接执行
    若 合成: 选星石组成＊
  结算中随时可能插入（不属于任何根选项）: 爆牌弃牌（逐张）、治疗抵挡点数、应战、共振：水晶，明弃2–3张同系牌、共振：可获得场外的刃、共振：造成1点法术伤害
  回合外: 应战；爆牌弃牌（逐张）；共振：水晶，明弃2–3张同系牌；侵刻：将这张刃加入攻击目标手牌；治疗抵挡点数；噬灭：额外明弃1张水／火系牌，移除治疗
  # （可能）= 只在部分局面出现
```

## 一次实际输入

构造种子 `17`。选择方向 `attack/devour`后，节点 `action.targets` 有 6 项，下列为第 0 项的编码节选（下标从 0 开始）。

```text
categorical = {"type":"play","skill":"devour","elements":["fire"]}
numbers     = {"selectedCount":1}
refs        = {"cards":[12],"targets":[1],"skill":[18]}
```

<details>
<summary>核对注册技能与结算时点</summary>

下表列本身份挂载在常见时点的规则标识。进入时点后，引擎还要检查发动者、目标、状态与费用。自动结算和需要网络作答的区别见本页操作说明。

| 时点 | 注册规则 |
|---|---|
| 攻击宣告／命中／落空 | 侵刻 `engraving`、噬灭 `devour`、殇灭 `annihilate` |
| 伤害与士气 | 共振 `resonance` |

</details>
