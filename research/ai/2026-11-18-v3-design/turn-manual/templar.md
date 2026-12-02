# 圣殿骑士（templar）

[手册目录](README.md) · [英雄规则](../../2026-11-15-branch-targets/source/src/heroes/templar/index.js) · 专属网络 `templar`

**形态**　`holyFlame`。评分头输入形态（从零初始化），与无形态共用同一个英雄评分头。

## 一回合的流程

```mermaid
flowchart TD
  S([回合开始])
  S --> TS["可能先问<br/>虚弱：摸牌或跳过<br/>五系束缚：摸牌或跳过<br/>神之子：选择1法伤目标"]
  TS --> R_direct{"单层行动菜单"}
  R_direct --> G_normal
  R_direct --> G_special
  E([行动结束])
  subgraph G_normal["普通行动"]
    O_attack["攻击<br/>选一张攻击牌 → 选目标"]
    O_spell["法术<br/>选一张法术牌 → 选目标"]
    O_attack_holyJudgment["圣裁攻击<br/>选一张攻击牌 → 选目标 → 选数值"]
    O_heroSkill_divineDescent["神临圣启<br/>直接执行"]
    O_heroSkill_holyOracle["圣愈<br/>选数值＋目标（有差别的项） → 圣愈：选择1张弃牌"]
    O_attack_divineMight["神威攻击<br/>选一张攻击牌 → 选目标"]
    O_attack ~~~ O_spell
    O_spell ~~~ O_attack_holyJudgment
    O_attack_holyJudgment ~~~ O_heroSkill_divineDescent
    O_heroSkill_divineDescent ~~~ O_heroSkill_holyOracle
    O_heroSkill_holyOracle ~~~ O_attack_divineMight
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
| 攻击 | 普通行动 | `{direction:"attack"}` | 通用→英雄 | 单层、额外 | 选一张攻击牌 → 选目标 |
| 法术 | 普通行动 | `{direction:"spell"}` | 通用→英雄 | 单层 | 选一张法术牌 → 选目标 |
| 圣裁攻击 | 普通行动 | `{direction:"attack", skillId:"holyJudgment"}` | 英雄 | 单层、额外 | 选一张攻击牌 → 选目标 → 选数值 |
| 神临圣启 | 普通行动 | `{direction:"heroSkill", skillId:"divineDescent"}` | 英雄 | 单层 | 直接执行 |
| 圣愈 | 普通行动 | `{direction:"heroSkill", skillId:"holyOracle"}` | 英雄 | 单层 | 选数值＋目标（有差别的项） → 圣愈：选择1张弃牌 |
| 神威攻击 | 普通行动 | `{direction:"attack", skillId:"divineMight"}` | 英雄 | 单层 | 选一张攻击牌 → 选目标 |
| 提炼 | 特殊行动 | `{direction:"refine"}` | 英雄 | 单层 | 选星石组成 |
| 购买 | 特殊行动 | `{direction:"purchase"}` | 通用→英雄 | 单层 | 直接执行 |
| 合成 | 特殊行动 | `{direction:"synthesize"}` | 通用→英雄 | 单层 | 选星石组成＊ |
| 放弃额外行动 | 放弃 | `{direction:"pass"}` | 通用→英雄 | 额外 | 直接执行 |

**圣裁攻击之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选一张手牌 | `action.card` | — | 2–6 | 手牌 1 | 英雄 | 每次 |
| 选目标 | `action.targets` | — | 3 | 目标 1 人 | 英雄 | 每次 |
| 选数值 | `action.amount` | — | 2–4 | 数量 1/2/3/4 | 英雄 | 每次 |

样本中实际出现的提问顺序（只问有差别的参数，只有一种取值的步骤标＊）：`action.card` → `action.targets` → `action.amount`；`action.card` → `action.targets`；`action.targets`；`action.targets` → `action.amount`。

**圣愈之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 2 | 目标 1 人 | 英雄 | 每次 |
| 圣愈：选择1张弃牌 | `cardChoice.selectCards(holyOracle)` | 选择1张弃牌 | 2–6 | 牌 1 张 | 英雄 | 每次 |

样本中实际出现的提问顺序（只问有差别的参数，只有一种取值的步骤标＊）：`action.targets`；`action.amount+targets`。

**神威攻击之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选一张手牌 | `action.card` | — | 2–4 | 手牌 1 | 英雄 | 每次 |
| 选目标 | `action.targets` | — | 3 | 目标 1 人 | 英雄 | 每次 |

普通攻击、法术每次都要决定 `action.card`（选一张攻击牌或法术牌，等价牌合并）和 `action.targets`（选该牌可指定的目标）；只有一张可出的牌或只有一个合法目标时由程序直接选。牌候选自带它能指定的目标（`availabletargets`），所以只能打一个人的牌（如多数角色的魔弹）在选牌时已经看得到目标。提炼、合成问 `action.fees`（星石组成）。这些不再逐项列表。

## 回合开始时

本回合第一个根菜单之前由本人回答的题。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 虚弱：摸牌或跳过 | `weakness.complete` | — | 2 | 值 skip/摸牌 | 通用→英雄 | 19 |
| 五系束缚：摸牌或跳过 | `bindingChoice.complete(fivefoldBinding)` | 五系束缚 | 2 | 值 skip/摸牌 | 通用→英雄 | 4 |
| 神之子：选择1法伤目标 | `playerChoice.complete(divineChildTarget)` | 神之子：选择1法伤目标 | 3 | 一名角色 | 英雄 | 2 |

## 结算中插入的题

伤害、摸牌、应战窗口等结算中途插入的题，与选了哪个根选项、回合走到哪一步没有固定关系。例如手牌已满时，对方发动自己的技能，插入的结算让本英雄超出手牌上限，就会问爆牌弃牌，不要求本英雄的行动以自己为目标。「出现」为本人回合内的次数，回合外遇到的同类题见下一节。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 爆牌弃牌（逐张） | `overflow.selectCards` | — | 4–11 | 牌 1 张 | 通用→英雄 | 16 |
| 治疗抵挡点数 | `healing.complete` | 使用治疗抵挡伤害 | 2 | 值 0/1 | 通用→英雄 | 3 |

技能在伤害、士气、摸牌、回合开始或结束等时点触发时提的题，同样不属于某个根选项：

| 题 | 请求编码 | 触发技能 | 触发时点 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|---|
| 神之子：选择1法伤目标 | `playerChoice.complete(divineChildTarget)` | 圣炎期限 | 回合开始前、回合结束 | 3 | 一名角色 | 英雄 | 38 |
| 圣炎祈愿：1水晶，目标+2治疗 | `skillChoice.complete(flamePrayer)` | 圣炎期限 | 回合开始前、回合结束 | 2 | 是否 | 英雄 | 16 |
| 圣炎祈愿：选择治疗目标 | `playerChoice.complete(flamePrayer)` | 圣炎期限 | 回合开始前、回合结束 | 6 | 一名角色 | 英雄 | 10 |

## 回合外的题

别人回合中由本英雄作答的题。「出现」为次数。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 应战 | `response.complete` | — | 1–8 | 放弃；目标 1 人；手牌 1 | 通用→英雄 | 217 |
| 爆牌弃牌（逐张） | `overflow.selectCards` | — | 4–11 | 牌 1 张 | 通用→英雄 | 102 |
| 治疗抵挡点数 | `healing.complete` | 使用治疗抵挡伤害 | 2 | 值 0/1 | 通用→英雄 | 51 |
| 圣炎祈愿：1水晶，目标+2治疗 | `skillChoice.complete(flamePrayer)` | 圣炎祈愿：1水晶，目标+2治疗 | 2 | 是否 | 英雄 | 6 |
| 圣炎祈愿：选择治疗目标 | `playerChoice.complete(flamePrayer)` | 圣炎祈愿：选择治疗目标 | 6 | 一名角色 | 英雄 | 2 |

## 规则要点

样本覆盖不到的分支以这里和规则源码为准。

- **行动**　无启动，普通和特殊行动同列。圣愈（圣印数、队友；再暗弃一牌）／神临圣启（水晶）。主动宣告可用神威（两圣印）或按条件用圣裁（零至现有圣印数），列出本次攻伤、法伤的变化。
- **结算中的作答**　圣炎内受伤时神之子自动替换伤害并退形；仅在圣炎祈愿可付晶时给跳过／付晶与受疗者。圣炎期限触发法伤时只选敌方。
- **引擎结算**　神选者命中得疗、治疗溢出转换圣印、圣炎期限、神临圣启封锁神威都由引擎处理。

## 伪代码

```text
回合(圣殿骑士):
  回合开始: 视情况问 虚弱：摸牌或跳过、五系束缚：摸牌或跳过、神之子：选择1法伤目标
  单层行动菜单: 问 action.direction ∈ {攻击，法术，圣裁攻击，神临圣启，圣愈，神威攻击，提炼，购买，合成}
  额外行动菜单: 问 action.direction ∈ {攻击，圣裁攻击，放弃额外行动}
  普通行动:
    若 攻击: 选一张攻击牌 → 选目标
    若 法术: 选一张法术牌 → 选目标
    若 圣裁攻击: 选一张攻击牌 → 选目标 → 选数值
    若 神临圣启: 直接执行
    若 圣愈: 选数值＋目标（有差别的项） → 圣愈：选择1张弃牌
    若 神威攻击: 选一张攻击牌 → 选目标
  特殊行动:
    若 提炼: 选星石组成
    若 购买: 直接执行
    若 合成: 选星石组成＊
  结算中随时可能插入（不属于任何根选项）: 爆牌弃牌（逐张）、治疗抵挡点数、神之子：选择1法伤目标、圣炎祈愿：1水晶，目标+2治疗、圣炎祈愿：选择治疗目标
  回合外: 应战；爆牌弃牌（逐张）；治疗抵挡点数；圣炎祈愿：1水晶，目标+2治疗；圣炎祈愿：选择治疗目标
  # （可能）= 只在部分局面出现
```

## 一次实际输入

构造种子 `1171`。选择方向 `attack/divineMight`后，节点 `action.card` 有 4 项，下列为第 0 项的编码节选（下标从 0 开始）。

```text
categorical = {"type":"play","skill":"divineMight"}
numbers     = {"selectedCount":1}
refs        = {"cards":[8],"skill":[17]}
```

<details>
<summary>核对注册技能与结算时点</summary>

下表列本身份挂载在常见时点的规则标识。进入时点后，引擎还要检查发动者、目标、状态与费用。自动结算和需要网络作答的区别见本页操作说明。

| 时点 | 注册规则 |
|---|---|
| 回合开始及结束 | 圣炎期限 `templarTurn` |
| 攻击宣告／命中／落空 | 神选者 `chosenOne`、神威 `divineMight`、圣裁 `holyJudgment` |
| 伤害与士气 | 神之子 `divineChild` |

</details>
