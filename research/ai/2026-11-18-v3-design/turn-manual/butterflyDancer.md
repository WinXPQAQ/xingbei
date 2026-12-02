# 蝶舞者（butterflyDancer）

[手册目录](README.md) · [英雄规则](../../2026-11-15-branch-targets/source/src/heroes/butterfly-dancer/index.js) · 专属网络 `butterflyDancer`

## 一回合的流程

```mermaid
flowchart TD
  S([回合开始])
  S --> TS["可能先问<br/>虚弱：摸牌或跳过<br/>毒粉：选择盖牌<br/>朝圣：选择盖牌<br/>是否发动·凋零"]
  TS --> R_direct{"单层行动菜单"}
  R_direct --> G_normal
  R_direct --> G_special
  E([行动结束])
  subgraph G_normal["普通行动"]
    O_heroSkill_butterflyDance["舞动<br/>选费用牌"]
    O_attack["攻击<br/>选一张攻击牌 → 选目标"]
    O_spell["法术<br/>选一张法术牌 → 选目标"]
    O_heroSkill_reverseButterfly_damage["倒逆之蝶·伤害<br/>选目标 → （可能）倒逆之蝶：选择2张弃牌"]
    O_heroSkill_pupation["蛹化<br/>直接执行"]
    O_heroSkill_reverseButterfly_shed["倒逆之蝶·蜕皮<br/>（可能）倒逆之蝶：选择2张弃牌 → （可能）蝶舞者：选择盖牌"]
    O_heroSkill_butterflyDance ~~~ O_attack
    O_attack ~~~ O_spell
    O_spell ~~~ O_heroSkill_reverseButterfly_damage
    O_heroSkill_reverseButterfly_damage ~~~ O_heroSkill_pupation
    O_heroSkill_pupation ~~~ O_heroSkill_reverseButterfly_shed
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
| 舞动 | 普通行动 | `{direction:"heroSkill", skillId:"butterflyDance"}` | 英雄 | 单层 | 选费用牌 |
| 攻击 | 普通行动 | `{direction:"attack"}` | 通用→英雄 | 单层 | 选一张攻击牌 → 选目标 |
| 法术 | 普通行动 | `{direction:"spell"}` | 通用→英雄 | 单层 | 选一张法术牌 → 选目标 |
| 倒逆之蝶·伤害 | 普通行动 | `{direction:"heroSkill", skillId:"reverseButterfly", mode:"damage"}` | 英雄 | 单层 | 选目标 → （可能）倒逆之蝶：选择2张弃牌 |
| 蛹化 | 普通行动 | `{direction:"heroSkill", skillId:"pupation"}` | 英雄 | 单层 | 直接执行 |
| 倒逆之蝶·蜕皮 | 普通行动 | `{direction:"heroSkill", skillId:"reverseButterfly", mode:"shed"}` | 英雄 | 单层 | （可能）倒逆之蝶：选择2张弃牌 → （可能）蝶舞者：选择盖牌 |
| 提炼 | 特殊行动 | `{direction:"refine"}` | 英雄 | 单层 | 选星石组成 |
| 购买 | 特殊行动 | `{direction:"purchase"}` | 通用→英雄 | 单层 | 直接执行 |
| 合成 | 特殊行动 | `{direction:"synthesize"}` | 通用→英雄 | 单层 | 选星石组成＊ |

**舞动之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选费用牌 | `action.costCards` | — | 2–7 | 费用牌 1 张 | 英雄 | 每次 |

**倒逆之蝶·伤害之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 6 | 目标 1 人 | 英雄 | 每次 |
| 倒逆之蝶：选择2张弃牌 | `cardChoice.cardSet(reverseButterfly)` | 选择2张弃牌 | 1–15 | 牌 1/2 张 | 英雄 | 视情况 |

**倒逆之蝶·蜕皮之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 倒逆之蝶：选择2张弃牌 | `cardChoice.cardSet(reverseButterfly)` | 选择2张弃牌 | 1–15 | 牌 1/2 张 | 英雄 | 视情况 |
| 蝶舞者：选择盖牌 | `effectChoice.complete(reverseButterflyCost)` | 蝶舞者：选择盖牌 | 3–5 | 放弃；一张牌 | 英雄 | 视情况 |

普通攻击、法术每次都要决定 `action.card`（选一张攻击牌或法术牌，等价牌合并）和 `action.targets`（选该牌可指定的目标）；只有一张可出的牌或只有一个合法目标时由程序直接选。牌候选自带它能指定的目标（`availabletargets`），所以只能打一个人的牌（如多数角色的魔弹）在选牌时已经看得到目标。提炼、合成问 `action.fees`（星石组成）。这些不再逐项列表。

## 回合开始时

本回合第一个根菜单之前由本人回答的题。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 虚弱：摸牌或跳过 | `weakness.complete` | — | 2 | 值 skip/摸牌 | 通用→英雄 | 17 |
| 毒粉：选择盖牌 | `effectChoice.complete(poisonPowder)` | 毒粉：选择盖牌 | 2–7 | 放弃；一张牌 | 英雄 | 10 |
| 朝圣：选择盖牌 | `effectChoice.complete(pilgrimage)` | 朝圣：选择盖牌 | 2–6 | 放弃；一张牌 | 英雄 | 5 |
| 是否发动·凋零 | `skillChoice.complete(withering)` | 凋零：展示法术茧，目标1法伤后自身2法伤，敌方… | 2 | 是否 | 英雄 | 3 |
| 五系束缚：摸牌或跳过 | `bindingChoice.complete(fivefoldBinding)` | 五系束缚 | 2 | 值 skip/摸牌 | 通用→英雄 | 3 |

## 结算中插入的题

伤害、摸牌、应战窗口等结算中途插入的题，与选了哪个根选项、回合走到哪一步没有固定关系。例如手牌已满时，对方发动自己的技能，插入的结算让本英雄超出手牌上限，就会问爆牌弃牌，不要求本英雄的行动以自己为目标。「出现」为本人回合内的次数，回合外遇到的同类题见下一节。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 爆牌弃牌（逐张） | `overflow.selectCards` | — | 4–11 | 牌 1 张 | 通用→英雄 | 41 |
| 治疗抵挡点数 | `healing.complete` | 使用治疗抵挡伤害 | 2–3 | 值 0/1/2 | 通用→英雄 | 5 |

技能在伤害、士气、摸牌、回合开始或结束等时点触发时提的题，同样不属于某个根选项：

| 题 | 请求编码 | 触发技能 | 触发时点 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|---|
| 毒粉：选择盖牌 | `effectChoice.complete(poisonPowder)` | 毒粉 | 实际受伤前 | 2–7 | 放弃；一张牌 | 英雄 | 17 |
| 是否发动·凋零 | `skillChoice.complete(withering)` | 毒粉 | 实际受伤前 | 2 | 是否 | 英雄 | 6 |
| 朝圣：选择盖牌 | `effectChoice.complete(pilgrimage)` | 朝圣 | 实际受伤 | 2–6 | 放弃；一张牌 | 英雄 | 4 |
| 凋零：选择1法伤目标 | `playerChoice.complete(witheringTarget)` | 毒粉 | 实际受伤前 | 6 | 一名角色 | 英雄 | 3 |
| 镜花水月：选择盖牌 | `effectChoice.complete(mirrorMoon)` | 镜花水月 | 实际受伤前 | 1–5 | 放弃；一张牌 | 英雄 | 2 |

## 回合外的题

别人回合中由本英雄作答的题。「出现」为次数。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 应战 | `response.complete` | — | 1–7 | 放弃；目标 1 人；手牌 1 | 通用→英雄 | 229 |
| 爆牌弃牌（逐张） | `overflow.selectCards` | — | 4–11 | 牌 1 张 | 通用→英雄 | 108 |
| 毒粉：选择盖牌 | `effectChoice.complete(poisonPowder)` | 毒粉：选择盖牌 | 2–7 | 放弃；一张牌 | 英雄 | 87 |
| 朝圣：选择盖牌 | `effectChoice.complete(pilgrimage)` | 朝圣：选择盖牌 | 2–6 | 放弃；一张牌 | 英雄 | 86 |
| 是否发动·凋零 | `skillChoice.complete(withering)` | 凋零：展示法术茧，目标1法伤后自身2法伤，敌方… | 2 | 是否 | 英雄 | 31 |
| 治疗抵挡点数 | `healing.complete` | 使用治疗抵挡伤害 | 2–3 | 值 0/1/2 | 通用→英雄 | 24 |
| 凋零：选择1法伤目标 | `playerChoice.complete(witheringTarget)` | 凋零：选择1法伤目标 | 6 | 一名角色 | 英雄 | 14 |
| 镜花水月：选择盖牌 | `effectChoice.complete(mirrorMoon)` | 镜花水月：选择盖牌 | 1–5 | 放弃；一张牌 | 英雄 | 14 |

## 规则要点

样本覆盖不到的分支以这里和规则源码为准。

- **行动**　无启动，普通和特殊行动同列。舞动（弃哪张／摸一）／蛹化（宝石）／倒逆之蝶（水晶、两张弃牌，伤害分支选一名不能用治疗抵挡的法伤目标，退蛹分支选移两茧或自受四法伤）。
- **结算中的作答**　毒粉可移一茧将一点法伤变两点；镜花水月可移两张同系茧把两点法伤拆成两次一点；承伤时朝圣可去一茧减一。移去法术茧才给凋零的跳过／展示并选目标。
- **引擎结算**　生命之火按蛹数改手限；凋零期限、士气下限及各段伤害由引擎维护。

## 伪代码

```text
回合(蝶舞者):
  回合开始: 视情况问 虚弱：摸牌或跳过、毒粉：选择盖牌、朝圣：选择盖牌、是否发动·凋零、五系束缚：摸牌或跳过
  单层行动菜单: 问 action.direction ∈ {舞动，攻击，法术，倒逆之蝶·伤害，蛹化，倒逆之蝶·蜕皮，提炼，购买，合成}
  普通行动:
    若 舞动: 选费用牌
    若 攻击: 选一张攻击牌 → 选目标
    若 法术: 选一张法术牌 → 选目标
    若 倒逆之蝶·伤害: 选目标 → （可能）倒逆之蝶：选择2张弃牌
    若 蛹化: 直接执行
    若 倒逆之蝶·蜕皮: （可能）倒逆之蝶：选择2张弃牌 → （可能）蝶舞者：选择盖牌
  特殊行动:
    若 提炼: 选星石组成
    若 购买: 直接执行
    若 合成: 选星石组成＊
  结算中随时可能插入（不属于任何根选项）: 爆牌弃牌（逐张）、治疗抵挡点数、毒粉：选择盖牌、是否发动·凋零、朝圣：选择盖牌、凋零：选择1法伤目标、镜花水月：选择盖牌
  回合外: 应战；爆牌弃牌（逐张）；毒粉：选择盖牌；朝圣：选择盖牌；是否发动·凋零；治疗抵挡点数
  # （可能）= 只在部分局面出现
```

## 一次实际输入

构造种子 `1171`。选择方向 `heroSkill/butterflyDance`后，节点 `action.costCards` 有 7 项，下列为第 0 项的编码节选（下标从 0 开始）。

```text
categorical = {"type":"skill","skill":"butterflyDance"}
refs        = {"skill":[16]}
```

<details>
<summary>核对注册技能与结算时点</summary>

下表列本身份挂载在常见时点的规则标识。进入时点后，引擎还要检查发动者、目标、状态与费用。自动结算和需要网络作答的区别见本页操作说明。

| 时点 | 注册规则 |
|---|---|
| 回合开始及结束 | 凋零期限 `witherEnd` |
| 伤害与士气 | 朝圣 `pilgrimage` |

</details>
