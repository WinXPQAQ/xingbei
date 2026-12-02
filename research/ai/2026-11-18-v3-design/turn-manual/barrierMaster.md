# 结界师（barrierMaster）

[手册目录](README.md) · [英雄规则](../../2026-11-15-branch-targets/source/src/heroes/barrier-master/index.js) · 专属网络 `barrierMaster`

**形态**　`glassRealm`。评分头输入形态（从零初始化），与无形态共用同一个英雄评分头。

## 一回合的流程

```mermaid
flowchart TD
  S([回合开始])
  S --> TS["可能先问<br/>虚弱：摸牌或跳过<br/>五系束缚：摸牌或跳过<br/>琉璃境：重置、战绩宝石+1，目标明弃1牌"]
  TS --> R_direct{"单层行动菜单"}
  R_direct --> G_normal
  R_direct --> G_special
  E([行动结束])
  subgraph G_normal["普通行动"]
    O_attack["攻击<br/>选一张攻击牌 → 选目标"]
    O_heroSkill_forbiddenRealm["禁魔境<br/>选目标 → （可能）禁魔境：选择1张弃牌"]
    O_spell["法术<br/>选一张法术牌 → 选目标"]
    O_heroSkill_barrierRitual["结界仪式<br/>选费用牌 → （可能）伏魔境：水晶，对手1法伤 → （可能）伏魔境：选择对手"]
    O_attack_wildGodRite["荒神祭仪攻击<br/>选一张攻击牌 → 选目标 → （可能）伏魔境：水晶，对手1法伤 → （可能）是否发动·荒神祭仪 → （可能）伏魔境：选择对手"]
    O_attack ~~~ O_heroSkill_forbiddenRealm
    O_heroSkill_forbiddenRealm ~~~ O_spell
    O_spell ~~~ O_heroSkill_barrierRitual
    O_heroSkill_barrierRitual ~~~ O_attack_wildGodRite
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
| 禁魔境 | 普通行动 | `{direction:"heroSkill", skillId:"forbiddenRealm"}` | 英雄 | 单层 | 选目标 → （可能）禁魔境：选择1张弃牌 |
| 法术 | 普通行动 | `{direction:"spell"}` | 通用→英雄 | 单层 | 选一张法术牌 → 选目标 |
| 结界仪式 | 普通行动 | `{direction:"heroSkill", skillId:"barrierRitual"}` | 英雄 | 单层 | 选费用牌 → （可能）伏魔境：水晶，对手1法伤 → （可能）伏魔境：选择对手 |
| 荒神祭仪攻击 | 普通行动 | `{direction:"attack", skillId:"wildGodRite"}` | 英雄 | 单层 | 选一张攻击牌 → 选目标 → （可能）伏魔境：水晶，对手1法伤 → （可能）是否发动·荒神祭仪 → （可能）伏魔境：选择对手 → （可能）荒神祭仪：选择1张弃牌 |
| 提炼 | 特殊行动 | `{direction:"refine"}` | 英雄 | 单层 | 选星石组成 |
| 购买 | 特殊行动 | `{direction:"purchase"}` | 通用→英雄 | 单层 | 直接执行 |
| 合成 | 特殊行动 | `{direction:"synthesize"}` | 通用→英雄 | 单层 | 选星石组成＊ |

**禁魔境之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 6 | 目标 1 人 | 英雄 | 每次 |
| 禁魔境：选择1张弃牌 | `cardChoice.selectCards(forbiddenRealm)` | 选择1张弃牌 | 2–6 | 牌 1 张 | 英雄 | 视情况 |

**结界仪式之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选费用牌 | `action.costCards` | — | 2–6 | 费用牌 1/2 张 | 英雄 | 每次 |
| 伏魔境：水晶，对手1法伤 | `skillChoice.complete(banishingRealm)` | 伏魔境：水晶，对手1法伤 | 2 | 是否 | 英雄 | 视情况 |
| 伏魔境：选择对手 | `playerChoice.complete(banishingTarget)` | 伏魔境：选择对手 | 3 | 一名角色 | 英雄 | 视情况 |

样本中实际出现的提问顺序（只问有差别的参数，只有一种取值的步骤标＊）：`action.costCards` → `action.costCards`；`action.costCards`。

**荒神祭仪攻击之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选一张手牌 | `action.card` | — | 2 | 手牌 1 | 英雄 | 每次 |
| 选目标 | `action.targets` | — | 3 | 目标 1 人 | 英雄 | 每次 |
| 伏魔境：水晶，对手1法伤 | `skillChoice.complete(banishingRealm)` | 伏魔境：水晶，对手1法伤 | 2 | 是否 | 英雄 | 视情况 |
| 是否发动·荒神祭仪 | `skillChoice.complete(riteRelease)` | 移除3祭、弃1牌并移除1结界，横置 | 2 | 是否 | 英雄 | 视情况 |
| 伏魔境：选择对手 | `playerChoice.complete(banishingTarget)` | 伏魔境：选择对手 | 3 | 一名角色 | 英雄 | 视情况 |
| 荒神祭仪：选择1张弃牌 | `cardChoice.selectCards(wildGodRiteCost)` | 选择1张弃牌 | 2–5 | 牌 1 张 | 英雄 | 视情况 |

样本中实际出现的提问顺序（只问有差别的参数，只有一种取值的步骤标＊）：`action.targets`；`action.card` → `action.targets`。

普通攻击、法术每次都要决定 `action.card`（选一张攻击牌或法术牌，等价牌合并）和 `action.targets`（选该牌可指定的目标）；只有一张可出的牌或只有一个合法目标时由程序直接选。牌候选自带它能指定的目标（`availabletargets`），所以只能打一个人的牌（如多数角色的魔弹）在选牌时已经看得到目标。提炼、合成问 `action.fees`（星石组成）。这些不再逐项列表。

## 回合开始时

本回合第一个根菜单之前由本人回答的题。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 虚弱：摸牌或跳过 | `weakness.complete` | — | 2 | 值 skip/摸牌 | 通用→英雄 | 11 |
| 五系束缚：摸牌或跳过 | `bindingChoice.complete(fivefoldBinding)` | 五系束缚 | 2 | 值 skip/摸牌 | 通用→英雄 | 3 |
| 琉璃境：重置、战绩宝石+1，目标明弃1牌 | `skillChoice.complete(glassRealm)` | 琉璃境：重置、战绩宝石+1，目标明弃1牌 | 2 | 是否 | 英雄 | 3 |

## 结算中插入的题

伤害、摸牌、应战窗口等结算中途插入的题，与选了哪个根选项、回合走到哪一步没有固定关系。例如手牌已满时，对方发动自己的技能，插入的结算让本英雄超出手牌上限，就会问爆牌弃牌，不要求本英雄的行动以自己为目标。「出现」为本人回合内的次数，回合外遇到的同类题见下一节。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 爆牌弃牌（逐张） | `overflow.selectCards` | — | 4–10 | 牌 1 张 | 通用→英雄 | 14 |

技能在伤害、士气、摸牌、回合开始或结束等时点触发时提的题，同样不属于某个根选项：

| 题 | 请求编码 | 触发技能 | 触发时点 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|---|
| 灭界破散：移除1结界 | `effectChoice.complete(removeBarrier)` | 灭界破散 | 回合结束 | 1–2 | 一张牌 | 英雄 | 6 |
| 琉璃境：重置、战绩宝石+1，目标明弃1牌 | `skillChoice.complete(glassRealm)` | 琉璃境 | 士气下降后 | 2 | 是否 | 英雄 | 2 |

## 回合外的题

别人回合中由本英雄作答的题。「出现」为次数。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 应战 | `response.complete` | — | 1–9 | 放弃；目标 1 人；手牌 1 | 通用→英雄 | 237 |
| 是否发动·荒神祭仪 | `skillChoice.complete(wildGodRite)` | 荒神祭仪：祭+1，可消耗3祭移除结界并横置 | 2 | 是否 | 英雄 | 121 |
| 爆牌弃牌（逐张） | `overflow.selectCards` | — | 4–10 | 牌 1 张 | 通用→英雄 | 71 |
| 灭界破散：移除1结界 | `effectChoice.complete(removeBarrier)` | 灭界破散：移除1结界 | 1–2 | 一张牌 | 英雄 | 67 |
| 琉璃境：重置、战绩宝石+1，目标明弃1牌 | `skillChoice.complete(glassRealm)` | 琉璃境：重置、战绩宝石+1，目标明弃1牌 | 2 | 是否 | 英雄 | 55 |
| 伏魔境：水晶，对手1法伤 | `skillChoice.complete(banishingRealm)` | 伏魔境：水晶，对手1法伤 | 2 | 是否 | 英雄 | 36 |
| 琉璃境：弃牌目标 | `playerChoice.complete(glassTarget)` | 琉璃境：弃牌目标 | 6 | 一名角色 | 英雄 | 25 |
| 是否发动·荒神祭仪 | `skillChoice.complete(riteRelease)` | 移除3祭、弃1牌并移除1结界，横置 | 2 | 是否 | 英雄 | 25 |
| 琉璃境：将弃牌作为结界 | `skillChoice.complete(glassKeep)` | 将弃牌作为结界 | 2 | 是否 | 英雄 | 23 |
| 伏魔境：选择对手 | `playerChoice.complete(banishingTarget)` | 伏魔境：选择对手 | 3 | 一名角色 | 英雄 | 15 |
| 治疗抵挡点数 | `healing.complete` | 使用治疗抵挡伤害 | 2–3 | 值 0/1/2 | 通用→英雄 | 13 |
| 荒神祭仪：选择1张弃牌 | `cardChoice.selectCards(wildGodRiteCost)` | 选择1张弃牌 | 2–5 | 牌 1 张 | 英雄 | 9 |
| 琉璃境：选择1张弃牌 | `cardChoice.selectCards(glassDiscard)` | 选择1张弃牌 | 3–4 | 牌 1 张 | 英雄 | 4 |
| 荒神祭仪：选择消耗的战绩星石 | `numberChoice.complete(banishingStone)` | 选择消耗的战绩星石 | 1–2 | 值 0:1/1:0 | 英雄 | 3 |

## 规则要点

样本覆盖不到的分支以这里和规则源码为准。

- **行动**　无启动，普通和特殊行动同列。结界仪式（无结界时选两张手牌明盖）／禁魔境（祭、绝界目标、弃牌）。匹配结界的主动攻击宣告时，荒神祭仪可加祭；够三祭后再选是否付三祭、弃牌和移除哪张结界入琉璃。
- **结算中的作答**　己方掉士气后，琉璃境可退形，选弃牌人；对方自己明弃，再决定是否留下该牌作结界。加祭时伏魔境可付晶选敌，后续星石费用按实际结果选。
- **引擎结算**　荒神之力的同系命中加伤、结界耗尽收回绝界、禁用基础效果由引擎处理。

## 伪代码

```text
回合(结界师):
  回合开始: 视情况问 虚弱：摸牌或跳过、五系束缚：摸牌或跳过、琉璃境：重置、战绩宝石+1，目标明弃1牌
  单层行动菜单: 问 action.direction ∈ {攻击，禁魔境，法术，结界仪式，荒神祭仪攻击，提炼，购买，合成}
  普通行动:
    若 攻击: 选一张攻击牌 → 选目标
    若 禁魔境: 选目标 → （可能）禁魔境：选择1张弃牌
    若 法术: 选一张法术牌 → 选目标
    若 结界仪式: 选费用牌 → （可能）伏魔境：水晶，对手1法伤 → （可能）伏魔境：选择对手
    若 荒神祭仪攻击: 选一张攻击牌 → 选目标 → （可能）伏魔境：水晶，对手1法伤 → （可能）是否发动·荒神祭仪 → （可能）伏魔境：选择对手 → （可能）荒神祭仪：选择1张弃牌
  特殊行动:
    若 提炼: 选星石组成
    若 购买: 直接执行
    若 合成: 选星石组成＊
  结算中随时可能插入（不属于任何根选项）: 爆牌弃牌（逐张）、灭界破散：移除1结界、琉璃境：重置、战绩宝石+1，目标明弃1牌
  回合外: 应战；是否发动·荒神祭仪；爆牌弃牌（逐张）；灭界破散：移除1结界；琉璃境：重置、战绩宝石+1，目标明弃1牌；伏魔境：水晶，对手1法伤
  # （可能）= 只在部分局面出现
```

## 一次实际输入

构造种子 `1171`。选择方向 `heroSkill/barrierRitual`后，节点 `action.costCards` 有 4 项，下列为第 0 项的编码节选（下标从 0 开始）。

```text
categorical = {"type":"skill","skill":"barrierRitual"}
numbers     = {"selectedCount":1}
refs        = {"cards":[8],"skill":[14]}
```

<details>
<summary>核对注册技能与结算时点</summary>

下表列本身份挂载在常见时点的规则标识。进入时点后，引擎还要检查发动者、目标、状态与费用。自动结算和需要网络作答的区别见本页操作说明。

| 时点 | 注册规则 |
|---|---|
| 回合开始及结束 | 灭界破散 `realmDecay` |
| 攻击宣告／命中／落空 | 荒神之力 `wildGodPower`、荒神祭仪 `wildGodRite` |
| 行动结算后 | 白二羯磨 `whiteKarma` |
| 伤害与士气 | 琉璃境 `glassRealm` |

</details>
