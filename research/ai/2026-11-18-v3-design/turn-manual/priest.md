# 神官（priest）

[手册目录](README.md) · [英雄规则](../../2026-11-15-branch-targets/source/src/heroes/priest/index.js) · 专属网络 `priest`

## 一回合的流程

```mermaid
flowchart TD
  S([回合开始])
  S --> TS["可能先问<br/>虚弱：摸牌或跳过<br/>五系束缚：摸牌或跳过"]
  TS -->|"有可用启动"| R_act{"启动根菜单"}
  TS -->|"无可用启动"| R_direct{"单层行动菜单"}
  R_after{"启动结算后的菜单<br/>按结算后的手牌和形态重建"}
  R_act -->|"启动·神圣契约"| A_activate_holyContract["选数值＋目标（有差别的项）"] --> R_after
  R_act -->|"跳过启动"| R_after
  R_after --> G_normal
  R_direct --> G_normal
  R_direct --> G_special
  R_act --> G_special
  E([行动结束])
  subgraph G_normal["普通行动"]
    O_attack["攻击<br/>选一张攻击牌 → 选目标"]
    O_heroSkill_waterPower["水之神力<br/>选目标 → 选费用牌 → 水之神力：交给队友1张牌"]
    O_spell["法术<br/>选一张法术牌 → 选目标"]
    O_heroSkill_sacredDomain_heal["神圣领域·治疗<br/>选目标 → 选费用牌"]
    O_heroSkill_prayer["祈祷<br/>选费用牌"]
    O_heroSkill_sacredDomain_damage["神圣领域·伤害<br/>选目标 → 选费用牌"]
    O_attack ~~~ O_heroSkill_waterPower
    O_heroSkill_waterPower ~~~ O_spell
    O_spell ~~~ O_heroSkill_sacredDomain_heal
    O_heroSkill_sacredDomain_heal ~~~ O_heroSkill_prayer
    O_heroSkill_prayer ~~~ O_heroSkill_sacredDomain_damage
  end
  G_normal --> E
  subgraph G_special["特殊行动"]
    O_refine["提炼<br/>选星石组成 → 启示：神圣启示"]
    O_purchase["购买<br/>启示：神圣启示"]
    O_synthesize["合成<br/>选星石组成＊ → 启示：神圣启示"]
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
| 启动·神圣契约 | 启动 | `{direction:"activate", skillId:"holyContract"}` | 英雄 | 启动 | 选数值＋目标（有差别的项） |
| 跳过启动 | 启动 | `{direction:"activate", mode:"skip"}` | 通用→英雄 | 启动 | 直接执行 |
| 攻击 | 普通行动 | `{direction:"attack"}` | 通用→英雄 | 单层、启动后 | 选一张攻击牌 → 选目标 |
| 水之神力 | 普通行动 | `{direction:"heroSkill", skillId:"waterPower"}` | 英雄 | 单层、启动后 | 选目标 → 选费用牌 → 水之神力：交给队友1张牌 |
| 法术 | 普通行动 | `{direction:"spell"}` | 通用→英雄 | 单层、启动后 | 选一张法术牌 → 选目标 |
| 神圣领域·治疗 | 普通行动 | `{direction:"heroSkill", skillId:"sacredDomain", mode:"heal"}` | 英雄 | 单层、启动后 | 选目标 → 选费用牌 |
| 祈祷 | 普通行动 | `{direction:"heroSkill", skillId:"prayer"}` | 英雄 | 单层、启动后 | 选费用牌 |
| 神圣领域·伤害 | 普通行动 | `{direction:"heroSkill", skillId:"sacredDomain", mode:"damage"}` | 英雄 | 启动后 | 选目标 → 选费用牌 |
| 提炼 | 特殊行动 | `{direction:"refine"}` | 英雄 | 启动、单层 | 选星石组成 → 启示：神圣启示 |
| 购买 | 特殊行动 | `{direction:"purchase"}` | 通用→英雄 | 启动、单层 | 启示：神圣启示 |
| 合成 | 特殊行动 | `{direction:"synthesize"}` | 通用→英雄 | 启动、单层 | 选星石组成＊ → 启示：神圣启示 |

**启动·神圣契约之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选数值＋目标 | `action.amount+targets` | — | 4–10 | 数量 1/2/3/4/5；目标 1 人 | 英雄 | 每次 |

样本中实际出现的提问顺序（只问有差别的参数，只有一种取值的步骤标＊）：`action.amount+targets`；`action.targets`。

**水之神力之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 2 | 目标 1 人 | 英雄 | 每次 |
| 选费用牌 | `action.costCards` | — | 2 | 费用牌 1 张 | 英雄 | 每次 |
| 水之神力：交给队友1张牌 | `cardChoice.selectCards(waterPower)` | 水之神力：交给队友1张牌 | 2–5 | 牌 1 张 | 英雄 | 每次 |

样本中实际出现的提问顺序（只问有差别的参数，只有一种取值的步骤标＊）：`action.targets`；`action.targets` → `action.costCards`。

**神圣领域·治疗之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 2 | 目标 1 人 | 英雄 | 每次 |
| 选费用牌 | `action.costCards` | — | 2–6 | 费用牌 1/2 张 | 英雄 | 每次 |

样本中实际出现的提问顺序（只问有差别的参数，只有一种取值的步骤标＊）：`action.targets` → `action.costCards` → `action.costCards`；`action.targets` → `action.costCards`。

**祈祷之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选费用牌 | `action.costCards` | — | 2–3 | 费用牌 1/2 张 | 英雄 | 每次 |

样本中实际出现的提问顺序（只问有差别的参数，只有一种取值的步骤标＊）：`action.costCards`；`action.costCards` → `action.costCards`。

**神圣领域·伤害之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 6 | 目标 1 人 | 英雄 | 每次 |
| 选费用牌 | `action.costCards` | — | 2–6 | 费用牌 1/2 张 | 英雄 | 每次 |

普通攻击、法术每次都要决定 `action.card`（选一张攻击牌或法术牌，等价牌合并）和 `action.targets`（选该牌可指定的目标）；只有一张可出的牌或只有一个合法目标时由程序直接选。牌候选自带它能指定的目标（`availabletargets`），所以只能打一个人的牌（如多数角色的魔弹）在选牌时已经看得到目标。提炼、合成问 `action.fees`（星石组成）。这些不再逐项列表。

## 回合开始时

本回合第一个根菜单之前由本人回答的题。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 虚弱：摸牌或跳过 | `weakness.complete` | — | 2 | 值 skip/摸牌 | 通用→英雄 | 12 |
| 五系束缚：摸牌或跳过 | `bindingChoice.complete(fivefoldBinding)` | 五系束缚 | 2 | 值 skip/摸牌 | 通用→英雄 | 4 |

## 结算中插入的题

伤害、摸牌、应战窗口等结算中途插入的题，与选了哪个根选项、回合走到哪一步没有固定关系。例如手牌已满时，对方发动自己的技能，插入的结算让本英雄超出手牌上限，就会问爆牌弃牌，不要求本英雄的行动以自己为目标。「出现」为本人回合内的次数，回合外遇到的同类题见下一节。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 爆牌弃牌（逐张） | `overflow.selectCards` | — | 5–10 | 牌 1 张 | 通用→英雄 | 11 |
| 治疗抵挡点数 | `healing.complete` | 使用治疗抵挡伤害 | 2 | 值 0/1 | 通用→英雄 | 6 |

## 回合外的题

别人回合中由本英雄作答的题。「出现」为次数。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 应战 | `response.complete` | — | 1–8 | 放弃；目标 1 人；手牌 1 | 通用→英雄 | 206 |
| 治疗抵挡点数 | `healing.complete` | 使用治疗抵挡伤害 | 2 | 值 0/1 | 通用→英雄 | 100 |
| 爆牌弃牌（逐张） | `overflow.selectCards` | — | 5–10 | 牌 1 张 | 通用→英雄 | 91 |

## 规则要点

样本覆盖不到的分支以这里和规则源码为准。

- **启动**　神圣契约（水晶、队友、移出的治疗数，给出对方实际上可得的数量）。
- **行动**　启动结束后给普通行动。神圣祈福（两张法术）／水之神力（水牌、队友；付费后有余牌再选赠牌）／神圣领域（水晶、两张暗弃，治疗或耗一疗打法伤、相应目标）。特殊行动结束时神圣启示可自疗，若获疗会触发其他代价则保留选择。
- **结算中的作答**　受伤时抵挡菜单至多一疗。
- **引擎结算**　圣使守护直接修改治疗上限和单次可用量；契约实际受疗上限由引擎计算。

## 伪代码

```text
回合(神官):
  回合开始: 视情况问 虚弱：摸牌或跳过、五系束缚：摸牌或跳过
  启动根菜单: 问 action.direction ∈ {启动·神圣契约，跳过启动，提炼，购买，合成}
  单层行动菜单: 问 action.direction ∈ {攻击，水之神力，法术，神圣领域·治疗，祈祷，提炼，购买，合成}
  启动结算后的菜单: 问 action.direction ∈ {攻击，水之神力，法术，神圣领域·治疗，祈祷，神圣领域·伤害}
  启动:
    若 启动·神圣契约: 选数值＋目标（有差别的项） → 启动结算后的菜单
    若 跳过启动: 直接执行 → 启动结算后的菜单
  普通行动:
    若 攻击: 选一张攻击牌 → 选目标
    若 水之神力: 选目标 → 选费用牌 → 水之神力：交给队友1张牌
    若 法术: 选一张法术牌 → 选目标
    若 神圣领域·治疗: 选目标 → 选费用牌
    若 祈祷: 选费用牌
    若 神圣领域·伤害: 选目标 → 选费用牌
  特殊行动:
    若 提炼: 选星石组成 → 启示：神圣启示
    若 购买: 启示：神圣启示
    若 合成: 选星石组成＊ → 启示：神圣启示
  结算中随时可能插入（不属于任何根选项）: 爆牌弃牌（逐张）、治疗抵挡点数
  回合外: 应战；治疗抵挡点数；爆牌弃牌（逐张）
  # （可能）= 只在部分局面出现
```

## 一次实际输入

构造种子 `1171`。选择方向 `activate/holyContract`后，节点 `action.amount+targets` 有 4 项，下列为第 0 项的编码节选（下标从 0 开始）。

```text
categorical = {"type":"activate","skill":"holyContract"}
numbers     = {"count":1,"actual":1}
refs        = {"targets":[3],"skill":[18]}
```

[查看回合内流程图](../turn-sketches/priest.svg)

<details>
<summary>核对注册技能与结算时点</summary>

下表列本身份挂载在常见时点的规则标识。进入时点后，引擎还要检查发动者、目标、状态与费用。自动结算和需要网络作答的区别见本页操作说明。

| 时点 | 注册规则 |
|---|---|
| 行动结算后 | 神圣启示 `revelation` |

</details>
