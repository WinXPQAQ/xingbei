# 冒险家（adventurer）

[手册目录](README.md) · [英雄规则](../../2026-11-15-branch-targets/source/src/heroes/adventurer/index.js) · 专属网络 `adventurer`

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
    O_heroSkill_deception_basic["欺诈·基础系<br/>选属性＋目标 → 选费用牌"]
    O_spell["法术<br/>选一张法术牌 → 选目标"]
    O_heroSkill_sleightOfHand_convert["偷天换日·转换<br/>偷天换日：选择额外行动"]
    O_heroSkill_sleightOfHand_steal["偷天换日·偷取<br/>偷天换日：选择额外行动"]
    O_heroSkill_deception_dark["欺诈·暗<br/>选属性＊ → 选目标 → 选费用牌"]
    O_attack ~~~ O_heroSkill_deception_basic
    O_heroSkill_deception_basic ~~~ O_spell
    O_spell ~~~ O_heroSkill_sleightOfHand_convert
    O_heroSkill_sleightOfHand_convert ~~~ O_heroSkill_sleightOfHand_steal
    O_heroSkill_sleightOfHand_steal ~~~ O_heroSkill_deception_dark
  end
  G_normal --> E
  subgraph G_special["特殊行动"]
    O_heroSkill_adventurerParadise["冒险者天堂<br/>选星石组成＋目标（有差别的项）"]
    O_refine["提炼<br/>选星石组成"]
    O_purchase["购买<br/>直接执行"]
    O_synthesize["合成<br/>选星石组成＊"]
    O_heroSkill_adventurerParadise ~~~ O_refine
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
| 欺诈·基础系 | 普通行动 | `{direction:"heroSkill", skillId:"deception", mode:"basic"}` | 英雄 | 单层、额外 | 选属性＋目标 → 选费用牌 |
| 法术 | 普通行动 | `{direction:"spell"}` | 通用→英雄 | 单层、额外 | 选一张法术牌 → 选目标 |
| 偷天换日·转换 | 普通行动 | `{direction:"heroSkill", skillId:"sleightOfHand", mode:"convert"}` | 英雄 | 单层 | 偷天换日：选择额外行动 |
| 偷天换日·偷取 | 普通行动 | `{direction:"heroSkill", skillId:"sleightOfHand", mode:"steal"}` | 英雄 | 单层 | 偷天换日：选择额外行动 |
| 欺诈·暗 | 普通行动 | `{direction:"heroSkill", skillId:"deception", mode:"dark"}` | 英雄 | 单层、额外 | 选属性＊ → 选目标 → 选费用牌 |
| 冒险者天堂 | 特殊行动 | `{direction:"heroSkill", skillId:"adventurerParadise"}` | 英雄 | 单层 | 选星石组成＋目标（有差别的项） |
| 提炼 | 特殊行动 | `{direction:"refine"}` | 英雄 | 单层 | 选星石组成 |
| 购买 | 特殊行动 | `{direction:"purchase"}` | 通用→英雄 | 单层 | 直接执行 |
| 合成 | 特殊行动 | `{direction:"synthesize"}` | 通用→英雄 | 单层 | 选星石组成＊ |
| 放弃额外行动 | 放弃 | `{direction:"pass"}` | 通用→英雄 | 额外 | 直接执行 |

**欺诈·基础系之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选属性＋目标 | `action.element+targets` | — | 15 | 属性 地/水/火/雷/风；目标 1 人 | 英雄 | 每次 |
| 选费用牌 | `action.costCards` | — | 2–5 | 费用牌 2 张 | 英雄 | 每次 |

样本中实际出现的提问顺序（只问有差别的参数，只有一种取值的步骤标＊）：`action.element+targets`；`action.element+targets` → `action.costCards`。

**偷天换日·转换之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 偷天换日：选择额外行动 | `numberChoice.complete(sleightOfHand)` | 选择额外行动 | 2 | 值 攻击/法术 | 英雄 | 每次 |

**偷天换日·偷取之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 偷天换日：选择额外行动 | `numberChoice.complete(sleightOfHand)` | 选择额外行动 | 2 | 值 攻击/法术 | 英雄 | 每次 |

**欺诈·暗之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 3 | 目标 1 人 | 英雄 | 每次 |
| 选费用牌 | `action.costCards` | — | 2–3 | 费用牌 1/2 张 | 英雄 | 每次 |

样本中实际出现的提问顺序（只问有差别的参数，只有一种取值的步骤标＊）：`action.targets` → `action.costCards` → `action.costCards`；`action.targets` → `action.costCards`。

**冒险者天堂之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选星石组成＋目标 | `action.fees+targets` | — | 3–10 | 星石 0宝石1水晶/0宝石2水晶/1宝石0水晶/1宝石1水晶/2宝石0水晶；目标 1 人 | 英雄 | 每次 |

样本中实际出现的提问顺序（只问有差别的参数，只有一种取值的步骤标＊）：`action.fees+targets`；`action.targets`；`action.fees`。

普通攻击、法术每次都要决定 `action.card`（选一张攻击牌或法术牌，等价牌合并）和 `action.targets`（选该牌可指定的目标）；只有一张可出的牌或只有一个合法目标时由程序直接选。牌候选自带它能指定的目标（`availabletargets`），所以只能打一个人的牌（如多数角色的魔弹）在选牌时已经看得到目标。提炼、合成问 `action.fees`（星石组成）。这些不再逐项列表。

## 回合开始时

本回合第一个根菜单之前由本人回答的题。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 虚弱：摸牌或跳过 | `weakness.complete` | — | 2 | 值 skip/摸牌 | 通用→英雄 | 10 |
| 五系束缚：摸牌或跳过 | `bindingChoice.complete(fivefoldBinding)` | 五系束缚 | 2 | 值 skip/摸牌 | 通用→英雄 | 4 |

## 结算中插入的题

伤害、摸牌、应战窗口等结算中途插入的题，与选了哪个根选项、回合走到哪一步没有固定关系。例如手牌已满时，对方发动自己的技能，插入的结算让本英雄超出手牌上限，就会问爆牌弃牌，不要求本英雄的行动以自己为目标。「出现」为本人回合内的次数，回合外遇到的同类题见下一节。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 爆牌弃牌（逐张） | `overflow.selectCards` | — | 4–9 | 牌 1 张 | 通用→英雄 | 14 |
| 应战 | `response.complete` | — | 1–8 | 放弃；目标 1 人；手牌 1 | 通用→英雄 | 2 |
| 治疗抵挡点数 | `healing.complete` | 使用治疗抵挡伤害 | 2–3 | 值 0/1/2 | 通用→英雄 | 2 |

## 回合外的题

别人回合中由本英雄作答的题。「出现」为次数。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 应战 | `response.complete` | — | 1–8 | 放弃；目标 1 人；手牌 1 | 通用→英雄 | 237 |
| 爆牌弃牌（逐张） | `overflow.selectCards` | — | 4–9 | 牌 1 张 | 通用→英雄 | 82 |
| 治疗抵挡点数 | `healing.complete` | 使用治疗抵挡伤害 | 2–3 | 值 0/1/2 | 通用→英雄 | 19 |

## 规则要点

样本覆盖不到的分支以这里和规则源码为准。

- **行动**　无启动，普通和特殊行动同列。欺诈分两个根选项：欺诈·基础系先问宣告的属性（五系之一）和攻击目标，再问弃哪两张同系牌；欺诈·暗要三张同系牌，只问目标（费用多于一种时再问弃牌）／偷天换日（付晶，翻己方战绩水晶或偷敌方一宝石）。特殊层另给冒险者天堂（取一至两颗战绩星石的组成、容量足够的队友）。
- **结算中的作答**　无专属受击选项。偷天换日给的额外行动单独选。
- **引擎结算**　强运在欺诈时给水晶；地下法则将购买产出改为两宝石。

## 伪代码

```text
回合(冒险家):
  回合开始: 视情况问 虚弱：摸牌或跳过、五系束缚：摸牌或跳过
  单层行动菜单: 问 action.direction ∈ {攻击，欺诈·基础系，法术，偷天换日·转换，偷天换日·偷取，欺诈·暗，冒险者天堂，提炼，购买，合成}
  额外行动菜单: 问 action.direction ∈ {攻击，欺诈·基础系，法术，欺诈·暗，放弃额外行动}
  普通行动:
    若 攻击: 选一张攻击牌 → 选目标
    若 欺诈·基础系: 选属性＋目标 → 选费用牌
    若 法术: 选一张法术牌 → 选目标
    若 偷天换日·转换: 偷天换日：选择额外行动
    若 偷天换日·偷取: 偷天换日：选择额外行动
    若 欺诈·暗: 选属性＊ → 选目标 → 选费用牌
  特殊行动:
    若 冒险者天堂: 选星石组成＋目标（有差别的项）
    若 提炼: 选星石组成
    若 购买: 直接执行
    若 合成: 选星石组成＊
  结算中随时可能插入（不属于任何根选项）: 爆牌弃牌（逐张）、应战、治疗抵挡点数
  回合外: 应战；爆牌弃牌（逐张）；治疗抵挡点数
  # （可能）= 只在部分局面出现
```

## 一次实际输入

构造种子 `1171`。选择方向 `heroSkill/deception=basic`后，节点 `action.element+targets` 有 15 项，下列为第 0 项的编码节选（下标从 0 开始）。

```text
categorical = {"type":"skill","skill":"deception","mode":"water"}
refs        = {"targets":[1],"skill":[14]}
```
