# 见习制片（apprenticeProducer）

[手册目录](README.md) · [英雄规则](../../2026-11-15-branch-targets/source/src/heroes/apprentice-producer/index.js) · 专属网络 `apprenticeProducer`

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
    O_spell["法术<br/>选一张法术牌 → 选目标"]
    O_heroSkill_moonlight["月陨<br/>选目标"]
    O_heroSkill_atomRestructure["元子重塑<br/>选费用牌"]
    O_heroSkill_meteor["陨石<br/>选费用牌＊ → 选目标 → （可能）陨石：可明弃1张同系牌，伤害+1"]
    O_heroSkill_fireball["火球<br/>选费用牌＊ → 选目标 → （可能）火球：可明弃1张同系牌，伤害+1"]
    O_heroSkill_freeze["冰冻<br/>选费用牌＊ → 选目标 → （可能）冰冻：可明弃1张同系牌，伤害+1 → 冰冻：选择治疗目标"]
    O_heroSkill_windBlade["风刃<br/>选费用牌＊ → 选目标 → （可能）风刃：可明弃1张同系牌，伤害+1"]
    O_heroSkill_lightning["雷击<br/>选费用牌＊ → 选目标 → （可能）雷击：可明弃1张同系牌，伤害+1"]
    O_attack ~~~ O_spell
    O_spell ~~~ O_heroSkill_moonlight
    O_heroSkill_moonlight ~~~ O_heroSkill_atomRestructure
    O_heroSkill_atomRestructure ~~~ O_heroSkill_meteor
    O_heroSkill_meteor ~~~ O_heroSkill_fireball
    O_heroSkill_fireball ~~~ O_heroSkill_freeze
    O_heroSkill_freeze ~~~ O_heroSkill_windBlade
    O_heroSkill_windBlade ~~~ O_heroSkill_lightning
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
| 法术 | 普通行动 | `{direction:"spell"}` | 通用→英雄 | 单层、额外 | 选一张法术牌 → 选目标 |
| 月陨 | 普通行动 | `{direction:"heroSkill", skillId:"moonlight"}` | 英雄 | 单层、额外 | 选目标 |
| 元子重塑 | 普通行动 | `{direction:"heroSkill", skillId:"atomRestructure"}` | 英雄 | 单层、额外 | 选费用牌 |
| 陨石 | 普通行动 | `{direction:"heroSkill", skillId:"meteor"}` | 英雄 | 单层、额外 | 选费用牌＊ → 选目标 → （可能）陨石：可明弃1张同系牌，伤害+1 |
| 火球 | 普通行动 | `{direction:"heroSkill", skillId:"fireball"}` | 英雄 | 单层、额外 | 选费用牌＊ → 选目标 → （可能）火球：可明弃1张同系牌，伤害+1 |
| 冰冻 | 普通行动 | `{direction:"heroSkill", skillId:"freeze"}` | 英雄 | 单层、额外 | 选费用牌＊ → 选目标 → （可能）冰冻：可明弃1张同系牌，伤害+1 → 冰冻：选择治疗目标 |
| 风刃 | 普通行动 | `{direction:"heroSkill", skillId:"windBlade"}` | 英雄 | 单层 | 选费用牌＊ → 选目标 → （可能）风刃：可明弃1张同系牌，伤害+1 |
| 雷击 | 普通行动 | `{direction:"heroSkill", skillId:"lightning"}` | 英雄 | 单层、额外 | 选费用牌＊ → 选目标 → （可能）雷击：可明弃1张同系牌，伤害+1 |
| 提炼 | 特殊行动 | `{direction:"refine"}` | 英雄 | 单层 | 选星石组成 |
| 购买 | 特殊行动 | `{direction:"purchase"}` | 通用→英雄 | 单层 | 直接执行 |
| 合成 | 特殊行动 | `{direction:"synthesize"}` | 通用→英雄 | 单层 | 选星石组成＊ |
| 放弃额外行动 | 放弃 | `{direction:"pass"}` | 通用→英雄 | 额外 | 直接执行 |

**月陨之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 6 | 目标 1 人 | 英雄 | 每次 |

**元子重塑之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选费用牌 | `action.costCards` | — | 2–7 | 费用牌 1/2/3 张 | 英雄 | 每次 |

样本中实际出现的提问顺序（只问有差别的参数，只有一种取值的步骤标＊）：`action.costCards` → `action.costCards` → `action.costCards`；`action.costCards` → `action.costCards`；`action.costCards`。

**陨石之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 6 | 目标 1 人 | 英雄 | 每次 |
| 陨石：可明弃1张同系牌，伤害+1 | `cardChoice.selectCards(meteor)` | 陨石：可明弃1张同系牌，伤害+1 | 2 | 放弃；牌 1 张 | 英雄 | 视情况 |

**火球之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 6 | 目标 1 人 | 英雄 | 每次 |
| 火球：可明弃1张同系牌，伤害+1 | `cardChoice.selectCards(fireball)` | 火球：可明弃1张同系牌，伤害+1 | 2 | 放弃；牌 1 张 | 英雄 | 视情况 |

**冰冻之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 6 | 目标 1 人 | 英雄 | 每次 |
| 冰冻：可明弃1张同系牌，伤害+1 | `cardChoice.selectCards(freeze)` | 冰冻：可明弃1张同系牌，伤害+1 | 2 | 放弃；牌 1 张 | 英雄 | 视情况 |
| 冰冻：选择治疗目标 | `playerChoice.complete(freeze)` | 冰冻：选择治疗目标 | 6 | 一名角色 | 英雄 | 每次 |

**风刃之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 6 | 目标 1 人 | 英雄 | 每次 |
| 风刃：可明弃1张同系牌，伤害+1 | `cardChoice.selectCards(windBlade)` | 风刃：可明弃1张同系牌，伤害+1 | 2–3 | 放弃；牌 1 张 | 英雄 | 视情况 |

**雷击之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 6 | 目标 1 人 | 英雄 | 每次 |
| 雷击：可明弃1张同系牌，伤害+1 | `cardChoice.selectCards(lightning)` | 雷击：可明弃1张同系牌，伤害+1 | 2–3 | 放弃；牌 1 张 | 英雄 | 视情况 |

普通攻击、法术每次都要决定 `action.card`（选一张攻击牌或法术牌，等价牌合并）和 `action.targets`（选该牌可指定的目标）；只有一张可出的牌或只有一个合法目标时由程序直接选。牌候选自带它能指定的目标（`availabletargets`），所以只能打一个人的牌（如多数角色的魔弹）在选牌时已经看得到目标。提炼、合成问 `action.fees`（星石组成）。这些不再逐项列表。

## 回合开始时

本回合第一个根菜单之前由本人回答的题。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 虚弱：摸牌或跳过 | `weakness.complete` | — | 2 | 值 skip/摸牌 | 通用→英雄 | 14 |
| 五系束缚：摸牌或跳过 | `bindingChoice.complete(fivefoldBinding)` | 五系束缚 | 2 | 值 skip/摸牌 | 通用→英雄 | 6 |

## 结算中插入的题

伤害、摸牌、应战窗口等结算中途插入的题，与选了哪个根选项、回合走到哪一步没有固定关系。例如手牌已满时，对方发动自己的技能，插入的结算让本英雄超出手牌上限，就会问爆牌弃牌，不要求本英雄的行动以自己为目标。「出现」为本人回合内的次数，回合外遇到的同类题见下一节。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 爆牌弃牌（逐张） | `overflow.selectCards` | — | 5–12 | 牌 1 张 | 通用→英雄 | 24 |
| 应战 | `response.complete` | — | 1–7 | 放弃；目标 1 人；手牌 1 | 通用→英雄 | 3 |
| 治疗抵挡点数 | `healing.complete` | 使用治疗抵挡伤害 | 2–3 | 值 0/1/2 | 通用→英雄 | 3 |

## 回合外的题

别人回合中由本英雄作答的题。「出现」为次数。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 应战 | `response.complete` | — | 1–7 | 放弃；目标 1 人；手牌 1 | 通用→英雄 | 217 |
| 爆牌弃牌（逐张） | `overflow.selectCards` | — | 5–12 | 牌 1 张 | 通用→英雄 | 125 |
| 治疗抵挡点数 | `healing.complete` | 使用治疗抵挡伤害 | 2–3 | 值 0/1/2 | 通用→英雄 | 11 |

## 规则要点

样本覆盖不到的分支以这里和规则源码为准。

- **行动**　无启动，普通和特殊行动同列。陨石／冰冻／火球／风刃／雷击（相应独有牌、伤害目标，可额外明弃同系牌）；冰冻另选受疗者。月陨（宝石、目标）／元子重塑（两元子、暗弃零至三张）。后者等量摸牌后再选额外法术。
- **结算中的作答**　没有元子吸收确认。
- **引擎结算**　造成法伤时自动加元子至多三，雷击变异的奖励也直接入账。

## 伪代码

```text
回合(见习制片):
  回合开始: 视情况问 虚弱：摸牌或跳过、五系束缚：摸牌或跳过
  单层行动菜单: 问 action.direction ∈ {攻击，法术，月陨，元子重塑，陨石，火球，冰冻，风刃，雷击，提炼，购买，合成}
  额外行动菜单: 问 action.direction ∈ {攻击，法术，月陨，元子重塑，陨石，火球，冰冻，雷击，放弃额外行动}
  普通行动:
    若 攻击: 选一张攻击牌 → 选目标
    若 法术: 选一张法术牌 → 选目标
    若 月陨: 选目标
    若 元子重塑: 选费用牌
    若 陨石: 选费用牌＊ → 选目标 → （可能）陨石：可明弃1张同系牌，伤害+1
    若 火球: 选费用牌＊ → 选目标 → （可能）火球：可明弃1张同系牌，伤害+1
    若 冰冻: 选费用牌＊ → 选目标 → （可能）冰冻：可明弃1张同系牌，伤害+1 → 冰冻：选择治疗目标
    若 风刃: 选费用牌＊ → 选目标 → （可能）风刃：可明弃1张同系牌，伤害+1
    若 雷击: 选费用牌＊ → 选目标 → （可能）雷击：可明弃1张同系牌，伤害+1
  特殊行动:
    若 提炼: 选星石组成
    若 购买: 直接执行
    若 合成: 选星石组成＊
  结算中随时可能插入（不属于任何根选项）: 爆牌弃牌（逐张）、应战、治疗抵挡点数
  回合外: 应战；爆牌弃牌（逐张）；治疗抵挡点数
  # （可能）= 只在部分局面出现
```

## 一次实际输入

构造种子 `1171`。选择方向 `heroSkill/meteor`后，节点 `action.targets` 有 6 项，下列为第 0 项的编码节选（下标从 0 开始）。

```text
categorical = {"type":"skill","skill":"meteor"}
numbers     = {"selectedCount":1}
refs        = {"cards":[8],"targets":[0],"skill":[19]}
```

<details>
<summary>核对注册技能与结算时点</summary>

下表列本身份挂载在常见时点的规则标识。进入时点后，引擎还要检查发动者、目标、状态与费用。自动结算和需要网络作答的区别见本页操作说明。

| 时点 | 注册规则 |
|---|---|
| 伤害与士气 | 元子吸收 `atomAbsorption` |

</details>
