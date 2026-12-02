# 原初之弓（primalArcher）

[手册目录](README.md) · [英雄规则](../../2026-11-15-branch-targets/source/src/heroes/primal-archer/index.js) · 专属网络 `primalArcher`

**形态**　`radiant`。评分头输入形态；处在该形态时改用独立的形态评分头（初始复制英雄评分头），无形态时用英雄评分头。

## 一回合的流程

```mermaid
flowchart TD
  S([回合开始])
  S --> TS["可能先问<br/>虚弱：摸牌或跳过<br/>五系束缚：摸牌或跳过<br/>自动填充：选择获得信仰或治疗<br/>自动填充：自动填充（必须发动）"]
  TS --> R_direct{"单层行动菜单"}
  R_direct --> G_normal
  R_direct --> G_special
  E([行动结束])
  subgraph G_normal["普通行动"]
    O_attack["攻击<br/>选一张攻击牌 → 选目标"]
    O_heroSkill_holyHurricane["圣屑飓暴<br/>选目标 → 选费用牌 → （可能）流星圣弹：流星圣弹 → （可能）圣屑飓暴弃牌：移除治疗，让队友弃牌 → （可能）圣屑飓暴：选择弃牌队友"]
    O_spell["法术<br/>选一张法术牌 → 选目标"]
    O_heroSkill_radiantDescent_faith["圣煌降临·信仰<br/>直接执行"]
    O_heroSkill_radiantDescent_healing["圣煌降临·治疗<br/>直接执行"]
    O_attack_meteorHolyShot_faith["流星圣弹攻击·信仰<br/>选一张攻击牌 → 选目标 → 流星圣弹：我方目标+1治疗"]
    O_heroSkill_holyBurst_support["圣光爆裂·支援<br/>（可能）圣光爆裂：2攻击伤害"]
    O_attack_meteorHolyShot_healing["流星圣弹攻击·治疗<br/>选一张攻击牌 → 选目标 → 流星圣弹：我方目标+1治疗"]
    O_heroSkill_holyBurst_attack["圣光爆裂·攻击<br/>选数值＊ → 选目标 → 圣光爆裂：选择1张弃牌"]
    O_heroSkill_radiantCannon["圣煌辉光炮<br/>（可能）圣煌辉光炮：调整手牌至4张 → 圣煌辉光炮：选择调整士气的一方 → 圣煌辉光炮：选择额外行动"]
    O_attack ~~~ O_heroSkill_holyHurricane
    O_heroSkill_holyHurricane ~~~ O_spell
    O_spell ~~~ O_heroSkill_radiantDescent_faith
    O_heroSkill_radiantDescent_faith ~~~ O_heroSkill_radiantDescent_healing
    O_heroSkill_radiantDescent_healing ~~~ O_attack_meteorHolyShot_faith
    O_attack_meteorHolyShot_faith ~~~ O_heroSkill_holyBurst_support
    O_heroSkill_holyBurst_support ~~~ O_attack_meteorHolyShot_healing
    O_attack_meteorHolyShot_healing ~~~ O_heroSkill_holyBurst_attack
    O_heroSkill_holyBurst_attack ~~~ O_heroSkill_radiantCannon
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
| 圣屑飓暴 | 普通行动 | `{direction:"heroSkill", skillId:"holyHurricane"}` | 英雄 | 单层、额外 | 选目标 → 选费用牌 → （可能）流星圣弹：流星圣弹 → （可能）圣屑飓暴弃牌：移除治疗，让队友弃牌 → （可能）圣屑飓暴：选择弃牌队友 → （可能）流星圣弹：我方目标+1治疗 |
| 法术 | 普通行动 | `{direction:"spell"}` | 通用→英雄 | 单层、额外 | 选一张法术牌 → 选目标 |
| 圣煌降临·信仰 | 普通行动 | `{direction:"heroSkill", skillId:"radiantDescent", mode:"faith"}` | 英雄 | 单层 | 直接执行 |
| 圣煌降临·治疗 | 普通行动 | `{direction:"heroSkill", skillId:"radiantDescent", mode:"healing"}` | 英雄 | 单层 | 直接执行 |
| 流星圣弹攻击·信仰 | 普通行动 | `{direction:"attack", skillId:"meteorHolyShot", mode:"faith"}` | 英雄 | 单层 | 选一张攻击牌 → 选目标 → 流星圣弹：我方目标+1治疗 |
| 圣光爆裂·支援 | 普通行动 | `{direction:"heroSkill", skillId:"holyBurst", mode:"support"}` | 英雄 | 单层、额外 | （可能）圣光爆裂：2攻击伤害 |
| 流星圣弹攻击·治疗 | 普通行动 | `{direction:"attack", skillId:"meteorHolyShot", mode:"healing"}` | 英雄 | 单层、额外 | 选一张攻击牌 → 选目标 → 流星圣弹：我方目标+1治疗 |
| 圣光爆裂·攻击 | 普通行动 | `{direction:"heroSkill", skillId:"holyBurst", mode:"attack"}` | 英雄 | 单层、额外 | 选数值＊ → 选目标 → 圣光爆裂：选择1张弃牌 |
| 圣煌辉光炮 | 普通行动 | `{direction:"heroSkill", skillId:"radiantCannon"}` | 英雄 | 单层、额外 | （可能）圣煌辉光炮：调整手牌至4张 → 圣煌辉光炮：选择调整士气的一方 → 圣煌辉光炮：选择额外行动 |
| 提炼 | 特殊行动 | `{direction:"refine"}` | 英雄 | 单层 | 选星石组成 |
| 购买 | 特殊行动 | `{direction:"purchase"}` | 通用→英雄 | 单层 | 直接执行 |
| 合成 | 特殊行动 | `{direction:"synthesize"}` | 通用→英雄 | 单层 | 选星石组成＊ |
| 放弃额外行动 | 放弃 | `{direction:"pass"}` | 通用→英雄 | 额外 | 直接执行 |

**圣屑飓暴之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 3 | 目标 1 人 | 英雄 | 每次 |
| 选费用牌 | `action.costCards` | — | 2–6 | 费用牌 2 张 | 英雄 | 每次 |
| 流星圣弹：流星圣弹 | `numberChoice.complete(meteorHolyShot)` | 流星圣弹 | 2–3 | 值 skip/信仰/治疗 | 英雄 | 视情况 |
| 圣屑飓暴弃牌：移除治疗，让队友弃牌 | `numberChoice.complete(holyHurricaneMiss)` | 移除治疗，让队友弃牌 | 2–3 | 值 0/1/2 | 英雄 | 视情况 |
| 圣屑飓暴：选择弃牌队友 | `playerChoice.complete(holyHurricaneTarget)` | 圣屑飓暴：选择弃牌队友 | 2 | 一名角色 | 英雄 | 视情况 |
| 流星圣弹：我方目标+1治疗 | `playerChoice.complete(meteorHolyTarget)` | 流星圣弹：我方目标+1治疗 | 3 | 一名角色 | 英雄 | 视情况 |

样本中实际出现的提问顺序（只问有差别的参数，只有一种取值的步骤标＊）：`action.targets`；`action.targets` → `action.costCards`。

**流星圣弹攻击·信仰之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选一张手牌 | `action.card` | — | 2–4 | 手牌 1 | 英雄 | 每次 |
| 选目标 | `action.targets` | — | 3 | 目标 1 人 | 英雄 | 每次 |
| 流星圣弹：我方目标+1治疗 | `playerChoice.complete(meteorHolyTarget)` | 流星圣弹：我方目标+1治疗 | 3 | 一名角色 | 英雄 | 每次 |

样本中实际出现的提问顺序（只问有差别的参数，只有一种取值的步骤标＊）：`action.targets`；`action.card` → `action.targets`。

**圣光爆裂·支援之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 圣光爆裂：2攻击伤害 | `playerChoice.complete(primalBurstTarget)` | 圣光爆裂：2攻击伤害 | 1–3 | 一名角色 | 英雄 | 视情况 |

**流星圣弹攻击·治疗之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选一张手牌 | `action.card` | — | 2–4 | 手牌 1 | 英雄 | 每次 |
| 选目标 | `action.targets` | — | 3 | 目标 1 人 | 英雄 | 每次 |
| 流星圣弹：我方目标+1治疗 | `playerChoice.complete(meteorHolyTarget)` | 流星圣弹：我方目标+1治疗 | 3 | 一名角色 | 英雄 | 每次 |

**圣光爆裂·攻击之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 2 | 目标 1 人 | 英雄 | 每次 |
| 圣光爆裂：选择1张弃牌 | `cardChoice.selectCards(holyBurst)` | 选择1张弃牌 | 2–6 | 牌 1 张 | 英雄 | 每次 |

**圣煌辉光炮之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 圣煌辉光炮：调整手牌至4张 | `cardChoice.selectCards(radiantCannon)` | 调整手牌至4张 | 4–5 | 牌 1 张 | 英雄 | 视情况 |
| 圣煌辉光炮：选择调整士气的一方 | `numberChoice.complete(radiantCannonMorale)` | 选择调整士气的一方 | 2 | 值 blue/red | 英雄 | 每次 |
| 圣煌辉光炮：选择额外行动 | `numberChoice.complete(primalCannonExtra)` | 选择额外行动 | 2 | 值 攻击/法术 | 英雄 | 每次 |

普通攻击、法术每次都要决定 `action.card`（选一张攻击牌或法术牌，等价牌合并）和 `action.targets`（选该牌可指定的目标）；只有一张可出的牌或只有一个合法目标时由程序直接选。牌候选自带它能指定的目标（`availabletargets`），所以只能打一个人的牌（如多数角色的魔弹）在选牌时已经看得到目标。提炼、合成问 `action.fees`（星石组成）。这些不再逐项列表。

## 回合开始时

本回合第一个根菜单之前由本人回答的题。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 虚弱：摸牌或跳过 | `weakness.complete` | — | 2 | 值 skip/摸牌 | 通用→英雄 | 13 |
| 五系束缚：摸牌或跳过 | `bindingChoice.complete(fivefoldBinding)` | 五系束缚 | 2 | 值 skip/摸牌 | 通用→英雄 | 8 |
| 自动填充：选择获得信仰或治疗 | `numberChoice.complete(autoFillReward)` | 选择获得信仰或治疗 | 2 | 值 信仰/治疗 | 英雄 | 3 |
| 自动填充：自动填充（必须发动） | `numberChoice.complete(autoFill)` | 自动填充（必须发动） | 1–2 | 值 宝石/水晶 | 英雄 | 2 |

## 结算中插入的题

伤害、摸牌、应战窗口等结算中途插入的题，与选了哪个根选项、回合走到哪一步没有固定关系。例如手牌已满时，对方发动自己的技能，插入的结算让本英雄超出手牌上限，就会问爆牌弃牌，不要求本英雄的行动以自己为目标。「出现」为本人回合内的次数，回合外遇到的同类题见下一节。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 爆牌弃牌（逐张） | `overflow.selectCards` | — | 5–11 | 牌 1 张 | 通用→英雄 | 16 |
| 治疗抵挡点数 | `healing.complete` | 使用治疗抵挡伤害 | 2–4 | 值 0/1/2/3 | 通用→英雄 | 5 |

技能在伤害、士气、摸牌、回合开始或结束等时点触发时提的题，同样不属于某个根选项：

| 题 | 请求编码 | 触发技能 | 触发时点 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|---|
| 自动填充：选择获得信仰或治疗 | `numberChoice.complete(autoFillReward)` | 自动填充 | 回合结束 | 2 | 值 信仰/治疗 | 英雄 | 100 |
| 自动填充：自动填充（必须发动） | `numberChoice.complete(autoFill)` | 自动填充 | 回合结束 | 1–2 | 值 宝石/水晶 | 英雄 | 53 |

## 回合外的题

别人回合中由本英雄作答的题。「出现」为次数。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 应战 | `response.complete` | — | 1–7 | 放弃；目标 1 人；手牌 1 | 通用→英雄 | 216 |
| 爆牌弃牌（逐张） | `overflow.selectCards` | — | 5–11 | 牌 1 张 | 通用→英雄 | 61 |
| 治疗抵挡点数 | `healing.complete` | 使用治疗抵挡伤害 | 2–4 | 值 0/1/2/3 | 通用→英雄 | 51 |

## 规则要点

样本覆盖不到的分支以这里和规则源码为准。

- **行动**　无启动，普通和特殊行动同列。圣屑飓暴（任意两张同系牌、合法敌人）／圣煌降临（两疗或两信仰）／圣光爆裂（支援先付疗摸一，再从手牌比自己少的敌人中选一；攻击模式选费用数和敌方组）／圣煌辉光炮（达标信仰，调手后选士气方向）。
- **结算中的作答**　主动宣告的流星圣弹选支付和受疗人；飓暴落空才选零至两疗及弃牌队友。非特殊回合末自动填充只问能量付法及信仰／治疗奖励。
- **引擎结算**　天之弓修正、飓暴光转暗、特殊行动后圣煌重置给疗、首炮转余辉等按规则结算。

## 伪代码

```text
回合(原初之弓):
  回合开始: 视情况问 虚弱：摸牌或跳过、五系束缚：摸牌或跳过、自动填充：选择获得信仰或治疗、自动填充：自动填充（必须发动）
  单层行动菜单: 问 action.direction ∈ {攻击，圣屑飓暴，法术，圣煌降临·信仰，圣煌降临·治疗，流星圣弹攻击·信仰，圣光爆裂·支援，流星圣弹攻击·治疗，圣光爆裂·攻击，圣煌辉光炮，提炼，购买，合成}
  额外行动菜单: 问 action.direction ∈ {攻击，圣屑飓暴，法术，圣光爆裂·支援，流星圣弹攻击·治疗，圣光爆裂·攻击，圣煌辉光炮，放弃额外行动}
  普通行动:
    若 攻击: 选一张攻击牌 → 选目标
    若 圣屑飓暴: 选目标 → 选费用牌 → （可能）流星圣弹：流星圣弹 → （可能）圣屑飓暴弃牌：移除治疗，让队友弃牌 → （可能）圣屑飓暴：选择弃牌队友 → （可能）流星圣弹：我方目标+1治疗
    若 法术: 选一张法术牌 → 选目标
    若 圣煌降临·信仰: 直接执行
    若 圣煌降临·治疗: 直接执行
    若 流星圣弹攻击·信仰: 选一张攻击牌 → 选目标 → 流星圣弹：我方目标+1治疗
    若 圣光爆裂·支援: （可能）圣光爆裂：2攻击伤害
    若 流星圣弹攻击·治疗: 选一张攻击牌 → 选目标 → 流星圣弹：我方目标+1治疗
    若 圣光爆裂·攻击: 选数值＊ → 选目标 → 圣光爆裂：选择1张弃牌
    若 圣煌辉光炮: （可能）圣煌辉光炮：调整手牌至4张 → 圣煌辉光炮：选择调整士气的一方 → 圣煌辉光炮：选择额外行动
  特殊行动:
    若 提炼: 选星石组成
    若 购买: 直接执行
    若 合成: 选星石组成＊
  结算中随时可能插入（不属于任何根选项）: 爆牌弃牌（逐张）、治疗抵挡点数、自动填充：选择获得信仰或治疗、自动填充：自动填充（必须发动）
  回合外: 应战；爆牌弃牌（逐张）；治疗抵挡点数
  # （可能）= 只在部分局面出现
```

## 一次实际输入

构造种子 `1171`。选择方向 `heroSkill/holyHurricane`后，节点 `action.targets` 有 3 项，下列为第 0 项的编码节选（下标从 0 开始）。

```text
categorical = {"type":"skill","skill":"holyHurricane"}
refs        = {"targets":[1],"skill":[17]}
```

<details>
<summary>核对注册技能与结算时点</summary>

下表列本身份挂载在常见时点的规则标识。进入时点后，引擎还要检查发动者、目标、状态与费用。自动结算和需要网络作答的区别见本页操作说明。

| 时点 | 注册规则 |
|---|---|
| 回合开始及结束 | 自动填充 `autoFill` |
| 攻击宣告／命中／落空 | 天之弓 `heavenBow`、圣屑飓暴弃牌 `holyHurricaneMiss`、流星圣弹 `meteorHolyShot` |

</details>
