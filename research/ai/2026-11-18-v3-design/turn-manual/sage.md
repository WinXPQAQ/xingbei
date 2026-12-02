# 贤者（sage）

[手册目录](README.md) · [英雄规则](../../2026-11-15-branch-targets/source/src/heroes/sage/index.js) · 专属网络 `sage`

## 一回合的流程

```mermaid
flowchart TD
  S([回合开始])
  S --> TS["可能先问<br/>法术反弹：可明弃至少2张同系牌<br/>虚弱：摸牌或跳过<br/>法术反弹：选择伤害目标<br/>五系束缚：摸牌或跳过"]
  TS --> R_direct{"单层行动菜单"}
  R_direct --> G_normal
  R_direct --> G_special
  E([行动结束])
  subgraph G_normal["普通行动"]
    O_attack["攻击<br/>选一张攻击牌 → 选目标"]
    O_spell["法术<br/>选一张法术牌 → 选目标"]
    O_heroSkill_arcaneCodex["魔道法典<br/>选目标 → 选费用牌"]
    O_heroSkill_holyCodex["圣洁法典<br/>选费用牌 → 选目标"]
    O_attack ~~~ O_spell
    O_spell ~~~ O_heroSkill_arcaneCodex
    O_heroSkill_arcaneCodex ~~~ O_heroSkill_holyCodex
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
| 法术 | 普通行动 | `{direction:"spell"}` | 通用→英雄 | 单层 | 选一张法术牌 → 选目标 |
| 魔道法典 | 普通行动 | `{direction:"heroSkill", skillId:"arcaneCodex"}` | 英雄 | 单层 | 选目标 → 选费用牌 |
| 圣洁法典 | 普通行动 | `{direction:"heroSkill", skillId:"holyCodex"}` | 英雄 | 单层 | 选费用牌 → 选目标 |
| 提炼 | 特殊行动 | `{direction:"refine"}` | 英雄 | 单层 | 选星石组成 |
| 购买 | 特殊行动 | `{direction:"purchase"}` | 通用→英雄 | 单层 | 直接执行 |
| 合成 | 特殊行动 | `{direction:"synthesize"}` | 通用→英雄 | 单层 | 选星石组成＊ |

**魔道法典之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 6 | 目标 1 人 | 英雄 | 每次 |
| 选费用牌 | `action.costCards` | — | 2–6 | 费用牌 1/2/3/4/5 张 | 英雄 | 每次 |

样本中实际出现的提问顺序（只问有差别的参数，只有一种取值的步骤标＊）：`action.targets` → `action.costCards` → `action.costCards` → `action.costCards`；`action.targets` → `action.costCards` → `action.costCards` → `action.costCards` → `action.costCards`；`action.targets` → `action.costCards`；`action.targets` → `action.costCards` → `action.costCards`；`action.targets` → `action.costCards` → `action.costCards` → `action.costCards` → `action.costCards` → `action.costCards`。

**圣洁法典之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选费用牌 | `action.costCards` | — | 2–6 | 费用牌 1/2/3/4/5 张 | 英雄 | 每次 |
| 选目标 | `action.targets` | — | 5–6 | 目标 1/2/3 人 | 英雄 | 每次 |

样本中实际出现的提问顺序（只问有差别的参数，只有一种取值的步骤标＊）：`action.costCards` → `action.costCards` → `action.targets`；`action.costCards` → `action.costCards` → `action.costCards` → `action.costCards` → `action.targets`；`action.costCards` → `action.costCards` → `action.costCards` → `action.costCards` → `action.targets` → `action.targets`；`action.costCards` → `action.costCards` → `action.costCards` → `action.costCards` → `action.costCards` → `action.targets` → `action.targets`；`action.costCards` → `action.costCards` → `action.costCards` → `action.costCards` → `action.costCards` → `action.targets` → `action.targets` → `action.targets`。

普通攻击、法术每次都要决定 `action.card`（选一张攻击牌或法术牌，等价牌合并）和 `action.targets`（选该牌可指定的目标）；只有一张可出的牌或只有一个合法目标时由程序直接选。牌候选自带它能指定的目标（`availabletargets`），所以只能打一个人的牌（如多数角色的魔弹）在选牌时已经看得到目标。提炼、合成问 `action.fees`（星石组成）。这些不再逐项列表。

## 回合开始时

本回合第一个根菜单之前由本人回答的题。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 法术反弹：可明弃至少2张同系牌 | `cardChoice.selectCards(spellRebound)` | 法术反弹：可明弃至少2张同系牌 | 2–6 | 放弃；牌 0/1 张 | 英雄 | 15 |
| 虚弱：摸牌或跳过 | `weakness.complete` | — | 2 | 值 skip/摸牌 | 通用→英雄 | 12 |
| 法术反弹：选择伤害目标 | `playerChoice.complete(spellRebound)` | 法术反弹：选择伤害目标 | 6 | 一名角色 | 英雄 | 8 |
| 五系束缚：摸牌或跳过 | `bindingChoice.complete(fivefoldBinding)` | 五系束缚 | 2 | 值 skip/摸牌 | 通用→英雄 | 7 |

## 结算中插入的题

伤害、摸牌、应战窗口等结算中途插入的题，与选了哪个根选项、回合走到哪一步没有固定关系。例如手牌已满时，对方发动自己的技能，插入的结算让本英雄超出手牌上限，就会问爆牌弃牌，不要求本英雄的行动以自己为目标。「出现」为本人回合内的次数，回合外遇到的同类题见下一节。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 爆牌弃牌（逐张） | `overflow.selectCards` | — | 4–11 | 牌 1 张 | 通用→英雄 | 32 |
| 治疗抵挡点数 | `healing.complete` | 使用治疗抵挡伤害 | 2–3 | 值 0/1/2 | 通用→英雄 | 16 |
| 应战 | `response.complete` | — | 1–9 | 放弃；目标 1 人；手牌 1 | 通用→英雄 | 2 |

技能在伤害、士气、摸牌、回合开始或结束等时点触发时提的题，同样不属于某个根选项：

| 题 | 请求编码 | 触发技能 | 触发时点 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|---|
| 法术反弹：可明弃至少2张同系牌 | `cardChoice.selectCards(spellRebound)` | 法术反弹 | 伤害后 | 2–6 | 放弃；牌 0/1 张 | 英雄 | 14 |
| 法术反弹：选择伤害目标 | `playerChoice.complete(spellRebound)` | 法术反弹 | 伤害后 | 6 | 一名角色 | 英雄 | 11 |

## 回合外的题

别人回合中由本英雄作答的题。「出现」为次数。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 应战 | `response.complete` | — | 1–9 | 放弃；目标 1 人；手牌 1 | 通用→英雄 | 184 |
| 爆牌弃牌（逐张） | `overflow.selectCards` | — | 4–11 | 牌 1 张 | 通用→英雄 | 141 |
| 治疗抵挡点数 | `healing.complete` | 使用治疗抵挡伤害 | 2–3 | 值 0/1/2 | 通用→英雄 | 16 |
| 智慧法典：暗弃1张牌 | `cardChoice.selectCards(wisdomCodex)` | 智慧法典：暗弃1张牌 | 5–6 | 牌 1 张 | 英雄 | 6 |
| 法术反弹：可明弃至少2张同系牌 | `cardChoice.selectCards(spellRebound)` | 法术反弹：可明弃至少2张同系牌 | 2–6 | 放弃；牌 0/1 张 | 英雄 | 1 |
| 法术反弹：选择伤害目标 | `playerChoice.complete(spellRebound)` | 法术反弹：选择伤害目标 | 6 | 一名角色 | 英雄 | 1 |

## 规则要点

样本覆盖不到的分支以这里和规则源码为准。

- **自己行动，无启动**　**攻击／法术／魔道法典／圣洁法典／购买／合成／提炼**，只给合法项。两个法典都付一宝石，V3.3 撤销经验缩减与目标侧限制，全部 6 名合法角色均可作为目标。
- **魔道法典**　单一根选项。先选 1 名目标（`action.targets`，6 选 1），再逐张自回归选异系费用牌（`action.costCards`，满 2 张起可选完成，自动过滤已占用的系别，保留全部合法张数 2 至 7，每步不超过手牌去重数加 1）。等价牌合并，不同牌名、类型或跨区牌保持区分。
- **圣洁法典**　因目标人数上限（1 至 X−2）依赖费用张数 X，先逐张自回归选异系费用牌（`action.costCards`，满 3 张起可选完成，保留全部合法张数 3 至 7），再逐人选 1 至 X−2 名不同角色（`action.targets`，满 1 人起可选完成；场无圣庭检察士／铸律者／圣殿骑士时目标无序规范化，有监听者时保留顺序）。
- **治疗抵挡**　先按通常伤害流程选花多少治疗。**法术反弹看抵挡后实际承受的法伤**，自己的法典和他人的法伤都可能触发。
- **实受恰好 1 点法伤且有同系对**　法术反弹改为逐张自回归选同系牌（`cardChoice.selectCards(spellRebound)`，首步可放弃或选首张牌，满 2 张起可选完成，保留全部合法张数 2 至 7，不再截断为仅最大组与 2 张组）。选定牌组后由引擎给出全部 6 名合法角色供选目标，明弃 X 张，先对目标造成 X−1 法伤，再对贤者造成 X 法伤。
- **实受超过 3 点法伤**　智慧法典自动获得两宝石，按能量上限入账。有手牌只问「暗弃哪张」（`cardChoice.selectCards(wisdomCodex)`），空手直接结束。实际 2 或 3 点不触发这两项。

## 伪代码

```text
回合(贤者):
  回合开始: 视情况问 法术反弹：可明弃至少2张同系牌、虚弱：摸牌或跳过、法术反弹：选择伤害目标、五系束缚：摸牌或跳过
  单层行动菜单: 问 action.direction ∈ {攻击，法术，魔道法典，圣洁法典，提炼，购买，合成}
  普通行动:
    若 攻击: 选一张攻击牌 → 选目标
    若 法术: 选一张法术牌 → 选目标
    若 魔道法典: 选目标 → 选费用牌
    若 圣洁法典: 选费用牌 → 选目标
  特殊行动:
    若 提炼: 选星石组成
    若 购买: 直接执行
    若 合成: 选星石组成＊
  结算中随时可能插入（不属于任何根选项）: 爆牌弃牌（逐张）、治疗抵挡点数、应战、法术反弹：可明弃至少2张同系牌、法术反弹：选择伤害目标
  回合外: 应战；爆牌弃牌（逐张）；治疗抵挡点数；智慧法典：暗弃1张牌；法术反弹：可明弃至少2张同系牌；法术反弹：选择伤害目标
  # （可能）= 只在部分局面出现
```

## 一次实际输入

构造种子 `1171`。选择方向 `heroSkill/arcaneCodex`后，节点 `action.targets` 有 6 项，下列为第 0 项的编码节选（下标从 0 开始）。

```text
categorical = {"type":"skill","skill":"arcaneCodex"}
refs        = {"targets":[0],"skill":[16]}
```

[查看回合内流程图](../turn-sketches/sage.svg)

<details>
<summary>核对注册技能与结算时点</summary>

下表列本身份挂载在常见时点的规则标识。进入时点后，引擎还要检查发动者、目标、状态与费用。自动结算和需要网络作答的区别见本页操作说明。

| 时点 | 注册规则 |
|---|---|
| 伤害与士气 | 智慧法典 `wisdomCodex`、法术反弹 `spellRebound` |

</details>
