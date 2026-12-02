# 瘟疫法师（plagueMage）

[手册目录](README.md) · [英雄规则](../../2026-11-15-branch-targets/source/src/heroes/plague-mage/index.js) · 专属网络 `plagueMage`

## 一回合的流程

```mermaid
flowchart TD
  S([回合开始])
  S --> TS["可能先问<br/>虚弱：摸牌或跳过<br/>五系束缚：摸牌或跳过"]
  TS --> R_direct{"单层行动菜单"}
  R_direct --> G_normal
  R_direct --> G_special
  E([行动结束])
  subgraph G_normal["普通行动"]
    O_attack["攻击<br/>选一张攻击牌 → 选目标"]
    O_heroSkill_plague["瘟疫<br/>选费用牌 → 不朽：不朽"]
    O_spell["法术<br/>选一张法术牌 → 选目标 → 不朽：不朽"]
    O_heroSkill_toxicNova["剧毒新星<br/>（可能）不朽：不朽"]
    O_heroSkill_deathTouch["死亡之触<br/>选属性＋数值（有差别的项） → 选目标 → 选费用牌"]
    O_attack ~~~ O_heroSkill_plague
    O_heroSkill_plague ~~~ O_spell
    O_spell ~~~ O_heroSkill_toxicNova
    O_heroSkill_toxicNova ~~~ O_heroSkill_deathTouch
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
| 攻击 | 普通行动 | `{direction:"attack"}` | 通用→英雄 | 单层 | 选一张攻击牌 → 选目标 |
| 瘟疫 | 普通行动 | `{direction:"heroSkill", skillId:"plague"}` | 英雄 | 单层 | 选费用牌 → 不朽：不朽 |
| 法术 | 普通行动 | `{direction:"spell"}` | 通用→英雄 | 单层 | 选一张法术牌 → 选目标 → 不朽：不朽 |
| 剧毒新星 | 普通行动 | `{direction:"heroSkill", skillId:"toxicNova"}` | 英雄 | 单层 | （可能）不朽：不朽 |
| 死亡之触 | 普通行动 | `{direction:"heroSkill", skillId:"deathTouch"}` | 英雄 | 单层 | 选属性＋数值（有差别的项） → 选目标 → 选费用牌 |
| 提炼 | 特殊行动 | `{direction:"refine"}` | 英雄 | 单层 | 选星石组成 |
| 购买 | 特殊行动 | `{direction:"purchase"}` | 通用→英雄 | 单层 | 直接执行 |
| 合成 | 特殊行动 | `{direction:"synthesize"}` | 通用→英雄 | 单层 | 选星石组成＊ |

**瘟疫之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选费用牌 | `action.costCards` | — | 2–3 | 费用牌 1 张 | 英雄 | 每次 |
| 不朽：不朽 | `skillChoice.complete(immortality)` | 不朽 | 2 | 是否 | 英雄 | 每次 |

**剧毒新星之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 不朽：不朽 | `skillChoice.complete(immortality)` | 不朽 | 2 | 是否 | 英雄 | 视情况 |

**死亡之触之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选数值 | `action.amount` | — | 2–12 | 数值 fire:2:2/fire:2:3/fire:2:4/fire:2:5/fire:3:2/fire:3:3/… | 英雄 | 每次 |
| 选目标 | `action.targets` | — | 6 | 目标 1 人 | 英雄 | 每次 |
| 选费用牌 | `action.costCards` | — | 2–3 | 费用牌 1/2 张 | 英雄 | 每次 |

样本中实际出现的提问顺序（只问有差别的参数，只有一种取值的步骤标＊）：`action.amount` → `action.targets` → `action.costCards` → `action.costCards`；`action.element+amount` → `action.targets` → `action.costCards`；`action.targets`；`action.targets` → `action.costCards`；`action.amount` → `action.targets` → `action.costCards`。

普通攻击、法术每次都要决定 `action.card`（选一张攻击牌或法术牌，等价牌合并）和 `action.targets`（选该牌可指定的目标）；只有一张可出的牌或只有一个合法目标时由程序直接选。牌候选自带它能指定的目标（`availabletargets`），所以只能打一个人的牌（如多数角色的魔弹）在选牌时已经看得到目标。提炼、合成问 `action.fees`（星石组成）。这些不再逐项列表。

## 回合开始时

本回合第一个根菜单之前由本人回答的题。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 虚弱：摸牌或跳过 | `weakness.complete` | — | 2 | 值 skip/摸牌 | 通用→英雄 | 9 |
| 五系束缚：摸牌或跳过 | `bindingChoice.complete(fivefoldBinding)` | 五系束缚 | 2 | 值 skip/摸牌 | 通用→英雄 | 3 |

## 结算中插入的题

伤害、摸牌、应战窗口等结算中途插入的题，与选了哪个根选项、回合走到哪一步没有固定关系。例如手牌已满时，对方发动自己的技能，插入的结算让本英雄超出手牌上限，就会问爆牌弃牌，不要求本英雄的行动以自己为目标。「出现」为本人回合内的次数，回合外遇到的同类题见下一节。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 治疗抵挡点数 | `healing.complete` | 使用治疗抵挡伤害 | 2–3 | 值 0/1/2 | 通用→英雄 | 15 |
| 爆牌弃牌（逐张） | `overflow.selectCards` | — | 4–9 | 牌 1 张 | 通用→英雄 | 12 |
| 应战 | `response.complete` | — | 1–9 | 放弃；目标 1 人；手牌 1 | 通用→英雄 | 1 |

## 回合外的题

别人回合中由本英雄作答的题。「出现」为次数。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 应战 | `response.complete` | — | 1–9 | 放弃；目标 1 人；手牌 1 | 通用→英雄 | 218 |
| 爆牌弃牌（逐张） | `overflow.selectCards` | — | 4–9 | 牌 1 张 | 通用→英雄 | 115 |
| 治疗抵挡点数 | `healing.complete` | 使用治疗抵挡伤害 | 2–3 | 值 0/1/2 | 通用→英雄 | 12 |

## 规则要点

样本覆盖不到的分支以这里和规则源码为准。

- **行动**　无启动，普通和特殊行动同列。瘟疫（一张地牌，固定群体）／死亡之触（至少两张同系牌、至少两疗、目标）／剧毒新星（宝石，固定群体）。非死亡之触的法术行动结束，不朽给自己加疗；存在获疗代价的局面保留放弃。
- **结算中的作答**　受攻击时圣渎把可抵挡的治疗点数限为零。
- **引擎结算**　圣渎的治疗上限、瘟疫造成士气下降后的回合末补疗、新星的固定伤害及补疗由引擎执行。

## 伪代码

```text
回合(瘟疫法师):
  回合开始: 视情况问 虚弱：摸牌或跳过、五系束缚：摸牌或跳过
  单层行动菜单: 问 action.direction ∈ {攻击，瘟疫，法术，剧毒新星，死亡之触，提炼，购买，合成}
  普通行动:
    若 攻击: 选一张攻击牌 → 选目标
    若 瘟疫: 选费用牌 → 不朽：不朽
    若 法术: 选一张法术牌 → 选目标 → 不朽：不朽
    若 剧毒新星: （可能）不朽：不朽
    若 死亡之触: 选属性＋数值（有差别的项） → 选目标 → 选费用牌
  特殊行动:
    若 提炼: 选星石组成
    若 购买: 直接执行
    若 合成: 选星石组成＊
  结算中随时可能插入（不属于任何根选项）: 治疗抵挡点数、爆牌弃牌（逐张）、应战
  回合外: 应战；爆牌弃牌（逐张）；治疗抵挡点数
  # （可能）= 只在部分局面出现
```

## 一次实际输入

构造种子 `1171`。选择方向 `heroSkill/deathTouch`后，节点 `action.element` 有 2 项，下列为第 0 项的编码节选（下标从 0 开始）。

```text
categorical = {"type":"skill","skill":"deathTouch","mode":"fire:2:2"}
refs        = {"skill":[17]}
```

<details>
<summary>核对注册技能与结算时点</summary>

下表列本身份挂载在常见时点的规则标识。进入时点后，引擎还要检查发动者、目标、状态与费用。自动结算和需要网络作答的区别见本页操作说明。

| 时点 | 注册规则 |
|---|---|
| 回合开始及结束 | 瘟疫 `plague` |
| 行动结算后 | 不朽 `immortality` |

</details>
