# 苍炎魔女（azureFlameWitch）

[手册目录](README.md) · [英雄规则](../../2026-11-15-branch-targets/source/src/heroes/azure-flame-witch/index.js) · 专属网络 `azureFlameWitch`

**形态**　`flame`。评分头输入形态（从零初始化），与无形态共用同一个英雄评分头。

## 一回合的流程

```mermaid
flowchart TD
  S([回合开始])
  S --> TS["可能先问<br/>虚弱：摸牌或跳过<br/>五系束缚：摸牌或跳过<br/>魔能反转：可明弃至少2张法术牌<br/>魔能反转：选择法伤目标"]
  TS -->|"有可用启动"| R_act{"启动根菜单"}
  TS -->|"无可用启动"| R_direct{"单层行动菜单"}
  R_after{"启动结算后的菜单<br/>按结算后的手牌和形态重建"}
  R_act -->|"启动·魔女之怒"| A_activate_witchWrath["选数值＊"] --> R_after
  R_act -->|"跳过启动"| R_after
  R_after --> G_normal
  R_direct --> G_normal
  R_direct --> G_special
  R_act --> G_special
  E([行动结束])
  subgraph G_normal["普通行动"]
    O_attack["攻击<br/>选一张攻击牌 → 选目标"]
    O_spell["法术<br/>选一张法术牌 → 选目标"]
    O_heroSkill_azureCodex["苍炎法典<br/>选目标 → 选费用牌"]
    O_heroSkill_painLink["痛苦链接<br/>选目标 → 痛苦链接：暗弃到3张牌"]
    O_heroSkill_skyfireRift["天火断空<br/>选目标 → 选费用牌"]
    O_attack ~~~ O_spell
    O_spell ~~~ O_heroSkill_azureCodex
    O_heroSkill_azureCodex ~~~ O_heroSkill_painLink
    O_heroSkill_painLink ~~~ O_heroSkill_skyfireRift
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
| 启动·魔女之怒 | 启动 | `{direction:"activate", skillId:"witchWrath"}` | 英雄 | 启动 | 选数值＊ |
| 跳过启动 | 启动 | `{direction:"activate", mode:"skip"}` | 通用→英雄 | 启动 | 直接执行 |
| 攻击 | 普通行动 | `{direction:"attack"}` | 通用→英雄 | 单层、启动后 | 选一张攻击牌 → 选目标 |
| 法术 | 普通行动 | `{direction:"spell"}` | 通用→英雄 | 单层、启动后 | 选一张法术牌 → 选目标 |
| 苍炎法典 | 普通行动 | `{direction:"heroSkill", skillId:"azureCodex"}` | 英雄 | 单层、启动后 | 选目标 → 选费用牌 |
| 痛苦链接 | 普通行动 | `{direction:"heroSkill", skillId:"painLink"}` | 英雄 | 单层、启动后 | 选目标 → 痛苦链接：暗弃到3张牌 |
| 天火断空 | 普通行动 | `{direction:"heroSkill", skillId:"skyfireRift"}` | 英雄 | 单层、启动后 | 选目标 → 选费用牌 |
| 提炼 | 特殊行动 | `{direction:"refine"}` | 英雄 | 启动、单层 | 选星石组成 |
| 购买 | 特殊行动 | `{direction:"purchase"}` | 通用→英雄 | 启动 | 直接执行 |
| 合成 | 特殊行动 | `{direction:"synthesize"}` | 通用→英雄 | 启动 | 选星石组成＊ |

**启动·魔女之怒之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|

**苍炎法典之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 6 | 目标 1 人 | 英雄 | 每次 |
| 选费用牌 | `action.costCards` | — | 2–4 | 费用牌 1 张 | 英雄 | 每次 |

样本中实际出现的提问顺序（只问有差别的参数，只有一种取值的步骤标＊）：`action.targets`；`action.targets` → `action.costCards`。

**痛苦链接之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 3 | 目标 1 人 | 英雄 | 每次 |
| 痛苦链接：暗弃到3张牌 | `cardChoice.selectCards(painLink)` | 痛苦链接：暗弃到3张牌 | 3–6 | 牌 1 张 | 英雄 | 每次 |

**天火断空之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 6 | 目标 1 人 | 英雄 | 每次 |
| 选费用牌 | `action.costCards` | — | 2–4 | 费用牌 1/2 张 | 英雄 | 每次 |

样本中实际出现的提问顺序（只问有差别的参数，只有一种取值的步骤标＊）：`action.targets` → `action.costCards`；`action.targets` → `action.costCards` → `action.costCards`；`action.targets`。

普通攻击、法术每次都要决定 `action.card`（选一张攻击牌或法术牌，等价牌合并）和 `action.targets`（选该牌可指定的目标）；只有一张可出的牌或只有一个合法目标时由程序直接选。牌候选自带它能指定的目标（`availabletargets`），所以只能打一个人的牌（如多数角色的魔弹）在选牌时已经看得到目标。提炼、合成问 `action.fees`（星石组成）。这些不再逐项列表。

## 回合开始时

本回合第一个根菜单之前由本人回答的题。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 虚弱：摸牌或跳过 | `weakness.complete` | — | 2 | 值 skip/摸牌 | 通用→英雄 | 6 |
| 五系束缚：摸牌或跳过 | `bindingChoice.complete(fivefoldBinding)` | 五系束缚 | 2 | 值 skip/摸牌 | 通用→英雄 | 6 |
| 魔能反转：可明弃至少2张法术牌 | `cardChoice.selectCards(manaInversion)` | 魔能反转：可明弃至少2张法术牌 | 2–4 | 放弃；牌 0/1 张 | 英雄 | 4 |
| 魔能反转：选择法伤目标 | `playerChoice.complete(manaInversion)` | 魔能反转：选择法伤目标 | 3 | 一名角色 | 英雄 | 2 |

## 结算中插入的题

伤害、摸牌、应战窗口等结算中途插入的题，与选了哪个根选项、回合走到哪一步没有固定关系。例如手牌已满时，对方发动自己的技能，插入的结算让本英雄超出手牌上限，就会问爆牌弃牌，不要求本英雄的行动以自己为目标。「出现」为本人回合内的次数，回合外遇到的同类题见下一节。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 爆牌弃牌（逐张） | `overflow.selectCards` | 爆牌：弃1张牌 | 4–11 | 牌 1 张 | 通用→英雄 | 84 |
| 治疗抵挡点数 | `healing.complete` | 使用治疗抵挡伤害 | 2–3 | 值 0/1/2 | 通用→英雄 | 13 |

技能在伤害、士气、摸牌、回合开始或结束等时点触发时提的题，同样不属于某个根选项：

| 题 | 请求编码 | 触发技能 | 触发时点 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|---|
| 魔能反转：可明弃至少2张法术牌 | `cardChoice.selectCards(manaInversion)` | 魔能反转 | 伤害前 | 2–4 | 放弃；牌 0/1 张 | 英雄 | 13 |
| 魔能反转：选择法伤目标 | `playerChoice.complete(manaInversion)` | 魔能反转 | 伤害前 | 3 | 一名角色 | 英雄 | 6 |

## 回合外的题

别人回合中由本英雄作答的题。「出现」为次数。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 应战 | `response.complete` | — | 1–9 | 放弃；目标 1 人；手牌 1 | 通用→英雄 | 213 |
| 爆牌弃牌（逐张） | `overflow.selectCards` | 爆牌：弃1张牌 | 4–11 | 牌 1 张 | 通用→英雄 | 109 |
| 替身玩偶：可明弃1张法术牌 | `cardChoice.selectCards(substituteDoll)` | 替身玩偶：可明弃1张法术牌 | 2–5 | 放弃；牌 1 张 | 英雄 | 85 |
| 替身玩偶：选择摸1张牌的队友 | `playerChoice.complete(substituteDoll)` | 替身玩偶：选择摸1张牌的队友 | 2 | 一名角色 | 英雄 | 41 |
| 治疗抵挡点数 | `healing.complete` | 使用治疗抵挡伤害 | 2–3 | 值 0/1/2 | 通用→英雄 | 14 |
| 魔能反转：可明弃至少2张法术牌 | `cardChoice.selectCards(manaInversion)` | 魔能反转：可明弃至少2张法术牌 | 2–4 | 放弃；牌 0/1 张 | 英雄 | 4 |
| 魔能反转：选择法伤目标 | `playerChoice.complete(manaInversion)` | 魔能反转：选择法伤目标 | 3 | 一名角色 | 英雄 | 2 |

## 规则要点

样本覆盖不到的分支以这里和规则源码为准。

- **启动**　魔女之怒（形态外少于四手，按能否续行动给摸零至二的合法数值）。
- **行动**　启动结束后给普通行动。苍炎法典（一火、目标）／天火断空（两火、目标）／痛苦链接（水晶、敌人）。链接打完敌我双方后，从当时手牌选暗弃至三。
- **结算中的作答**　受攻击前给「跳过／替身玩偶（法术牌、摸牌队友）」；受法伤前给「跳过／魔能反转（水晶、至少两张法术、敌人）」。
- **引擎结算**　法典的自伤、烈焰形态的属性和手限、烈焰形态结束、永生银时计加重生均自动结算。

## 伪代码

```text
回合(苍炎魔女):
  回合开始: 视情况问 虚弱：摸牌或跳过、五系束缚：摸牌或跳过、魔能反转：可明弃至少2张法术牌、魔能反转：选择法伤目标
  启动根菜单: 问 action.direction ∈ {启动·魔女之怒，跳过启动，提炼，购买，合成}
  单层行动菜单: 问 action.direction ∈ {攻击，法术，苍炎法典，痛苦链接，天火断空，提炼}
  启动结算后的菜单: 问 action.direction ∈ {攻击，法术，苍炎法典，痛苦链接，天火断空}
  启动:
    若 启动·魔女之怒: 选数值＊ → 启动结算后的菜单
    若 跳过启动: 直接执行 → 启动结算后的菜单
  普通行动:
    若 攻击: 选一张攻击牌 → 选目标
    若 法术: 选一张法术牌 → 选目标
    若 苍炎法典: 选目标 → 选费用牌
    若 痛苦链接: 选目标 → 痛苦链接：暗弃到3张牌
    若 天火断空: 选目标 → 选费用牌
  特殊行动:
    若 提炼: 选星石组成
    若 购买: 直接执行
    若 合成: 选星石组成＊
  结算中随时可能插入（不属于任何根选项）: 爆牌弃牌（逐张）、治疗抵挡点数、魔能反转：可明弃至少2张法术牌、魔能反转：选择法伤目标
  回合外: 应战；爆牌弃牌（逐张）；替身玩偶：可明弃1张法术牌；替身玩偶：选择摸1张牌的队友；治疗抵挡点数；魔能反转：可明弃至少2张法术牌
  # （可能）= 只在部分局面出现
```

## 一次实际输入

构造种子 `1171`。选择方向 `heroSkill/azureCodex`后，节点 `action.targets` 有 6 项，下列为第 0 项的编码节选（下标从 0 开始）。

```text
categorical = {"type":"skill","skill":"azureCodex"}
numbers     = {"selectedCount":1}
refs        = {"cards":[12],"targets":[0],"skill":[14]}
```

<details>
<summary>核对注册技能与结算时点</summary>

下表列本身份挂载在常见时点的规则标识。进入时点后，引擎还要检查发动者、目标、状态与费用。自动结算和需要网络作答的区别见本页操作说明。

| 时点 | 注册规则 |
|---|---|
| 伤害与士气 | 替身玩偶 `substituteDoll`、永生银时计 `immortalClock`、魔能反转 `manaInversion` |

</details>
