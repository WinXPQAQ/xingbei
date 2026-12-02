# 捣蛋萝莉（mischiefGirl）

[手册目录](README.md) · [英雄规则](../../2026-11-15-branch-targets/source/src/heroes/mischief-girl/index.js) · 专属网络 `mischiefGirl`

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
    O_attack["攻击<br/>选一张攻击牌 → 选目标 → （可能）是否发动·T-r-i-c-k-y! → （可能）选一张牌或放弃·T-r-i-c-k-y! → （可能）选一张牌或放弃·T-r-i-c-k-y!"]
    O_spell["法术<br/>选一张法术牌 → 选目标 → 选数值或模式·神秘伏笔 → 选一名角色·神秘伏笔"]
    O_heroSkill_surprise["Surprise!<br/>选费用牌 → 选一组牌·Surprise! → 选一名角色·神秘伏笔 → （可能）选数值或模式·神秘伏笔"]
    O_heroSkill_angelWall["天使？<br/>选目标 → 选费用牌 → 选数值或模式·神秘伏笔 → 选一名角色·神秘伏笔"]
    O_heroSkill_rebelliousWall["叛逆之墙<br/>选目标 → 选费用牌 → 叛逆之墙：选择1张弃牌 → 选数值或模式·神秘伏笔 → 选一名角色·神秘伏笔"]
    O_attack ~~~ O_spell
    O_spell ~~~ O_heroSkill_surprise
    O_heroSkill_surprise ~~~ O_heroSkill_angelWall
    O_heroSkill_angelWall ~~~ O_heroSkill_rebelliousWall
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
| 攻击 | 普通行动 | `{direction:"attack"}` | 通用→英雄 | 单层 | 选一张攻击牌 → 选目标 → （可能）是否发动·T-r-i-c-k-y! → （可能）选一张牌或放弃·T-r-i-c-k-y! → （可能）选一张牌或放弃·T-r-i-c-k-y! |
| 法术 | 普通行动 | `{direction:"spell"}` | 通用→英雄 | 单层 | 选一张法术牌 → 选目标 → 选数值或模式·神秘伏笔 → 选一名角色·神秘伏笔 |
| Surprise! | 普通行动 | `{direction:"heroSkill", skillId:"surprise"}` | 英雄 | 单层 | 选费用牌 → 选一组牌·Surprise! → 选一名角色·神秘伏笔 → （可能）选数值或模式·神秘伏笔 |
| 天使？ | 普通行动 | `{direction:"heroSkill", skillId:"angelWall"}` | 英雄 | 单层 | 选目标 → 选费用牌 → 选数值或模式·神秘伏笔 → 选一名角色·神秘伏笔 |
| 叛逆之墙 | 普通行动 | `{direction:"heroSkill", skillId:"rebelliousWall"}` | 英雄 | 单层 | 选目标 → 选费用牌 → 叛逆之墙：选择1张弃牌 → 选数值或模式·神秘伏笔 → 选一名角色·神秘伏笔 |
| 提炼 | 特殊行动 | `{direction:"refine"}` | 英雄 | 单层 | 选星石组成 |
| 购买 | 特殊行动 | `{direction:"purchase"}` | 通用→英雄 | 单层 | 直接执行 |
| 合成 | 特殊行动 | `{direction:"synthesize"}` | 通用→英雄 | 单层 | 选星石组成＊ |

**Surprise!之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选费用牌 | `action.costCards` | — | 2–6 | 费用牌 1 张 | 英雄 | 每次 |
| 选一组牌·Surprise! | `cardChoice.cardSet(surpriseCard)` | Surprise：可将一张基础牌盖为Tricky | 2–10 | 放弃；牌 1 张 | 英雄 | 每次 |
| 选一名角色·神秘伏笔 | `playerChoice.complete(trickyTarget)` | 神秘伏笔：选择Tricky目标 | 1–6 | 一名角色 | 英雄 | 每次 |
| 选数值或模式·神秘伏笔 | `numberChoice.complete(foreshadowCount)` | 神秘伏笔：放置多少Tricky | 1–2 | 值 1/2 | 英雄 | 视情况 |

**天使？之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 4–6 | 目标 1 人 | 英雄 | 每次 |
| 选费用牌 | `action.costCards` | — | 2 | 费用牌 1 张 | 英雄 | 每次 |
| 选数值或模式·神秘伏笔 | `numberChoice.complete(foreshadowCount)` | 神秘伏笔：放置多少Tricky | 1–2 | 值 1/2 | 英雄 | 每次 |
| 选一名角色·神秘伏笔 | `playerChoice.complete(trickyTarget)` | 神秘伏笔：选择Tricky目标 | 1–6 | 一名角色 | 英雄 | 每次 |

样本中实际出现的提问顺序（只问有差别的参数，只有一种取值的步骤标＊，组合超过 96 项时分步问）：`action.targets`；`action.targets` → `action.costCards`。

**叛逆之墙之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 2–4 | 目标 1 人 | 英雄 | 每次 |
| 选费用牌 | `action.costCards` | — | 2 | 费用牌 1 张 | 英雄 | 每次 |
| 叛逆之墙：选择1张弃牌 | `cardChoice.cardSet(rebelliousWall)` | 选择1张弃牌 | 3–6 | 牌 1 张 | 英雄 | 每次 |
| 选数值或模式·神秘伏笔 | `numberChoice.complete(foreshadowCount)` | 神秘伏笔：放置多少Tricky | 1–2 | 值 1/2 | 英雄 | 每次 |
| 选一名角色·神秘伏笔 | `playerChoice.complete(trickyTarget)` | 神秘伏笔：选择Tricky目标 | 1–6 | 一名角色 | 英雄 | 每次 |

样本中实际出现的提问顺序（只问有差别的参数，只有一种取值的步骤标＊，组合超过 96 项时分步问）：`action.targets`；`action.targets` → `action.costCards`。

普通攻击、法术每次都要决定 `action.card`（选一张攻击牌或法术牌，等价牌合并）和 `action.targets`（选该牌可指定的目标）；只有一张可出的牌或只有一个合法目标时由程序直接选。牌候选自带它能指定的目标（`availabletargets`），所以只能打一个人的牌（如多数角色的魔弹）在选牌时已经看得到目标。提炼、合成问 `action.fees`（星石组成）。这些不再逐项列表。

## 回合开始时

本回合第一个根菜单之前由本人回答的题。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 虚弱：摸牌或跳过 | `weakness.complete` | — | 2 | 值 skip/摸牌 | 通用→英雄 | 18 |
| 五系束缚：摸牌或跳过 | `bindingChoice.complete(fivefoldBinding)` | 五系束缚 | 2 | 值 skip/摸牌 | 通用→英雄 | 9 |

## 结算中插入的题

伤害、摸牌、应战窗口等结算中途插入的题，与选了哪个根选项、回合走到哪一步没有固定关系。例如手牌已满时，对方发动自己的技能，插入的结算让本英雄超出手牌上限，就会问爆牌弃牌，不要求本英雄的行动以自己为目标。「出现」为本人回合内的次数，回合外遇到的同类题见下一节。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 爆牌弃牌（逐张） | `overflow.selectCards` | — | 5–10 | 牌 1 张 | 通用→英雄 | 35 |
| 治疗抵挡点数 | `healing.complete` | 使用治疗抵挡伤害 | 2–3 | 值 0/1/2 | 通用→英雄 | 9 |
| 应战 | `response.complete` | — | 1–8 | 放弃；目标 1 人；手牌 1 | 通用→英雄 | 1 |

技能在伤害、士气、摸牌、回合开始或结束等时点触发时提的题，同样不属于某个根选项：

| 题 | 请求编码 | 触发技能 | 触发时点 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|---|
| 选一组牌·Trick or Treat | `cardChoice.cardSet(trickTreatCost)` | Trick or Treat | 行动阶段结束 | 2–4 | 放弃；牌 1 张 | 英雄 | 9 |
| 选数值或模式·Trick or Treat | `numberChoice.complete(trickTreatReward)` | Trick or Treat | 行动阶段结束 | 2 | 值 水晶/额外回合 | 英雄 | 8 |
| Trick or Treat：选择1张弃牌 | `cardChoice.cardSet(trickOrTreat)` | Trick or Treat | 行动阶段结束 | 2–4 | 牌 1 张 | 英雄 | 3 |

## 回合外的题

别人回合中由本英雄作答的题。「出现」为次数。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 应战 | `response.complete` | — | 1–8 | 放弃；目标 1 人；手牌 1 | 通用→英雄 | 239 |
| 爆牌弃牌（逐张） | `overflow.selectCards` | — | 5–10 | 牌 1 张 | 通用→英雄 | 89 |
| 治疗抵挡点数 | `healing.complete` | 使用治疗抵挡伤害 | 2–3 | 值 0/1/2 | 通用→英雄 | 21 |

## 规则要点

样本覆盖不到的分支以这里和规则源码为准。

- **行动**　无启动，普通和特殊行动同列。天使？（独有牌、可挂圣盾者）／叛逆之墙（圣盾与基础效果的持有人、可换效果）／Surprise!（水晶、一张暗弃）。Surprise! 收回伏笔后，逐次选停止或基础牌和仍空的目标。法术结束神秘伏笔只列一至两个不同空位。
- **结算中的作答**　主动落空时 T-r-i-c-k-y! 先选查看哪个伏笔，只有本人看到后才选停止／弃同系牌触发。Trick or Treat 揭示后，各角色自行选同系弃牌或受伤，达成奖励时由萝莉选水晶／弃牌换额外回合。
- **引擎结算**　伏笔的未揭示牌面保持隐藏，Surprise结束恢复手限。

## 伪代码

```text
回合(捣蛋萝莉):
  回合开始: 视情况问 虚弱：摸牌或跳过、五系束缚：摸牌或跳过
  单层行动菜单: 问 action.direction ∈ {攻击，法术，Surprise!，天使？，叛逆之墙，提炼，购买，合成}
  普通行动:
    若 攻击: 选一张攻击牌 → 选目标 → （可能）是否发动·T-r-i-c-k-y! → （可能）选一张牌或放弃·T-r-i-c-k-y! → （可能）选一张牌或放弃·T-r-i-c-k-y!
    若 法术: 选一张法术牌 → 选目标 → 选数值或模式·神秘伏笔 → 选一名角色·神秘伏笔
    若 Surprise!: 选费用牌 → 选一组牌·Surprise! → 选一名角色·神秘伏笔 → （可能）选数值或模式·神秘伏笔
    若 天使？: 选目标 → 选费用牌 → 选数值或模式·神秘伏笔 → 选一名角色·神秘伏笔
    若 叛逆之墙: 选目标 → 选费用牌 → 叛逆之墙：选择1张弃牌 → 选数值或模式·神秘伏笔 → 选一名角色·神秘伏笔
  特殊行动:
    若 提炼: 选星石组成
    若 购买: 直接执行
    若 合成: 选星石组成＊
  结算中随时可能插入（不属于任何根选项）: 爆牌弃牌（逐张）、治疗抵挡点数、应战、选一组牌·Trick or Treat、选数值或模式·Trick or Treat、Trick or Treat：选择1张弃牌
  回合外: 应战；爆牌弃牌（逐张）；治疗抵挡点数
  # （可能）= 只在部分局面出现
```

## 一次实际输入

构造种子 `1171`。选择方向 `heroSkill/angelWall`后，节点 `action.targets` 有 6 项，下列为第 0 项的编码节选（下标从 0 开始）。

```text
categorical = {"type":"skill","skill":"angelWall"}
numbers     = {"selectedCount":1}
refs        = {"cards":[12],"targets":[0],"skill":[17]}
```

<details>
<summary>核对注册技能与结算时点</summary>

下表列本身份挂载在常见时点的规则标识。进入时点后，引擎还要检查发动者、目标、状态与费用。自动结算和需要网络作答的区别见本页操作说明。

| 时点 | 注册规则 |
|---|---|
| 回合开始及结束 | Surprise结束 `surpriseEnd` |
| 攻击宣告／命中／落空 | T-r-i-c-k-y! `trickyShot` |
| 行动结算后 | 神秘伏笔 `mysteriousForeshadow` |

</details>
