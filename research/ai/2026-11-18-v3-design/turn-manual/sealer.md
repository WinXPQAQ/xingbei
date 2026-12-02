# 封印师（sealer）

[手册目录](README.md) · [英雄规则](../../2026-11-15-branch-targets/source/src/heroes/sealer/index.js) · 专属网络 `sealer`

## 一回合的流程

```mermaid
flowchart TD
  S([回合开始])
  S --> TS["可能先问<br/>虚弱：摸牌或跳过"]
  TS --> R_direct{"单层行动菜单"}
  R_direct --> G_normal
  R_direct --> G_special
  E([行动结束])
  subgraph G_normal["普通行动"]
    O_attack["攻击<br/>选一张攻击牌 → 选目标"]
    O_spell["法术<br/>选一张法术牌 → 选目标 → 法术激荡：法术激荡"]
    O_heroSkill_fivefoldBinding["五系束缚<br/>选目标 → 法术激荡：法术激荡"]
    O_heroSkill_sealBreaking["封印破碎<br/>选目标 → （可能）封印破碎：选择收入手中的基础效果 → 法术激荡：法术激荡"]
    O_heroSkill_thunderSeal["海神御巫·雷之封印<br/>选费用牌＊ → 选目标 → 法术激荡：法术激荡"]
    O_heroSkill_fireSeal["海神御巫·火之封印<br/>选费用牌＊ → 选目标 → 法术激荡：法术激荡"]
    O_heroSkill_waterSeal["海神御巫·水之封印<br/>选费用牌＊ → 选目标 → 法术激荡：法术激荡"]
    O_heroSkill_windSeal["海神御巫·风之封印<br/>选费用牌＊ → 选目标 → 法术激荡：法术激荡"]
    O_heroSkill_earthSeal["海神御巫·地之封印<br/>选费用牌＊ → 选目标 → 法术激荡：法术激荡"]
    O_attack ~~~ O_spell
    O_spell ~~~ O_heroSkill_fivefoldBinding
    O_heroSkill_fivefoldBinding ~~~ O_heroSkill_sealBreaking
    O_heroSkill_sealBreaking ~~~ O_heroSkill_thunderSeal
    O_heroSkill_thunderSeal ~~~ O_heroSkill_fireSeal
    O_heroSkill_fireSeal ~~~ O_heroSkill_waterSeal
    O_heroSkill_waterSeal ~~~ O_heroSkill_windSeal
    O_heroSkill_windSeal ~~~ O_heroSkill_earthSeal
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
| 法术 | 普通行动 | `{direction:"spell"}` | 通用→英雄 | 单层 | 选一张法术牌 → 选目标 → 法术激荡：法术激荡 |
| 五系束缚 | 普通行动 | `{direction:"heroSkill", skillId:"fivefoldBinding"}` | 英雄 | 单层 | 选目标 → 法术激荡：法术激荡 |
| 封印破碎 | 普通行动 | `{direction:"heroSkill", skillId:"sealBreaking"}` | 英雄 | 单层 | 选目标 → （可能）封印破碎：选择收入手中的基础效果 → 法术激荡：法术激荡 |
| 海神御巫·雷之封印 | 普通行动 | `{direction:"heroSkill", skillId:"thunderSeal"}` | 英雄 | 单层 | 选费用牌＊ → 选目标 → 法术激荡：法术激荡 |
| 海神御巫·火之封印 | 普通行动 | `{direction:"heroSkill", skillId:"fireSeal"}` | 英雄 | 单层 | 选费用牌＊ → 选目标 → 法术激荡：法术激荡 |
| 海神御巫·水之封印 | 普通行动 | `{direction:"heroSkill", skillId:"waterSeal"}` | 英雄 | 单层 | 选费用牌＊ → 选目标 → 法术激荡：法术激荡 |
| 海神御巫·风之封印 | 普通行动 | `{direction:"heroSkill", skillId:"windSeal"}` | 英雄 | 单层 | 选费用牌＊ → 选目标 → 法术激荡：法术激荡 |
| 海神御巫·地之封印 | 普通行动 | `{direction:"heroSkill", skillId:"earthSeal"}` | 英雄 | 单层 | 选费用牌＊ → 选目标 → 法术激荡：法术激荡 |
| 提炼 | 特殊行动 | `{direction:"refine"}` | 英雄 | 单层 | 选星石组成 |
| 购买 | 特殊行动 | `{direction:"purchase"}` | 通用→英雄 | 单层 | 直接执行 |
| 合成 | 特殊行动 | `{direction:"synthesize"}` | 通用→英雄 | 单层 | 选星石组成＊ |
| 放弃额外行动 | 放弃 | `{direction:"pass"}` | 通用→英雄 | 额外 | 直接执行 |

**五系束缚之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 3 | 目标 1 人 | 英雄 | 每次 |
| 法术激荡：法术激荡 | `skillChoice.complete(spellExcitation)` | 法术激荡 | 2 | 是否 | 英雄 | 每次 |

**封印破碎之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 2–5 | 目标 1 人 | 英雄 | 每次 |
| 封印破碎：选择收入手中的基础效果 | `effectChoice.complete(sealBreaking)` | 封印破碎：选择收入手中的基础效果 | 1–2 | 一张牌 | 英雄 | 视情况 |
| 法术激荡：法术激荡 | `skillChoice.complete(spellExcitation)` | 法术激荡 | 2 | 是否 | 英雄 | 每次 |

**海神御巫·雷之封印之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 3 | 目标 1 人 | 英雄 | 每次 |
| 法术激荡：法术激荡 | `skillChoice.complete(spellExcitation)` | 法术激荡 | 2 | 是否 | 英雄 | 每次 |

**海神御巫·火之封印之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 3 | 目标 1 人 | 英雄 | 每次 |
| 法术激荡：法术激荡 | `skillChoice.complete(spellExcitation)` | 法术激荡 | 2 | 是否 | 英雄 | 每次 |

**海神御巫·水之封印之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 3 | 目标 1 人 | 英雄 | 每次 |
| 法术激荡：法术激荡 | `skillChoice.complete(spellExcitation)` | 法术激荡 | 2 | 是否 | 英雄 | 每次 |

**海神御巫·风之封印之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 2–3 | 目标 1 人 | 英雄 | 每次 |
| 法术激荡：法术激荡 | `skillChoice.complete(spellExcitation)` | 法术激荡 | 2 | 是否 | 英雄 | 每次 |

**海神御巫·地之封印之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 3 | 目标 1 人 | 英雄 | 每次 |
| 法术激荡：法术激荡 | `skillChoice.complete(spellExcitation)` | 法术激荡 | 2 | 是否 | 英雄 | 每次 |

普通攻击、法术每次都要决定 `action.card`（选一张攻击牌或法术牌，等价牌合并）和 `action.targets`（选该牌可指定的目标）；只有一张可出的牌或只有一个合法目标时由程序直接选。牌候选自带它能指定的目标（`availabletargets`），所以只能打一个人的牌（如多数角色的魔弹）在选牌时已经看得到目标。提炼、合成问 `action.fees`（星石组成）。这些不再逐项列表。

## 回合开始时

本回合第一个根菜单之前由本人回答的题。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 虚弱：摸牌或跳过 | `weakness.complete` | — | 2 | 值 skip/摸牌 | 通用→英雄 | 12 |

## 结算中插入的题

伤害、摸牌、应战窗口等结算中途插入的题，与选了哪个根选项、回合走到哪一步没有固定关系。例如手牌已满时，对方发动自己的技能，插入的结算让本英雄超出手牌上限，就会问爆牌弃牌，不要求本英雄的行动以自己为目标。「出现」为本人回合内的次数，回合外遇到的同类题见下一节。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 爆牌弃牌（逐张） | `overflow.selectCards` | — | 5–12 | 牌 1 张 | 通用→英雄 | 13 |

## 回合外的题

别人回合中由本英雄作答的题。「出现」为次数。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 应战 | `response.complete` | — | 1–8 | 放弃；目标 1 人；手牌 1 | 通用→英雄 | 184 |
| 爆牌弃牌（逐张） | `overflow.selectCards` | — | 5–12 | 牌 1 张 | 通用→英雄 | 113 |
| 治疗抵挡点数 | `healing.complete` | 使用治疗抵挡伤害 | 2–3 | 值 0/1/2 | 通用→英雄 | 25 |

## 规则要点

样本覆盖不到的分支以这里和规则源码为准。

- **行动**　无启动，普通和特殊行动同列。地／水／火／风／雷之封印（对应独有牌、可附着的敌人）／五系束缚（水晶、敌人）／封印破碎（水晶、有基础效果的角色、收取哪张）。法术行动结束，法术激荡可接额外攻击。
- **结算中的作答**　本回合公开露出匹配牌触发封印时，引擎直接引爆。五系束缚在施放时由封印师选目标，其后轮到目标自己的行动阶段才会产生摸牌或跳过的请求。
- **引擎结算**　各封印的触发、移除和法伤按公开事件自动结算。

## 伪代码

```text
回合(封印师):
  回合开始: 视情况问 虚弱：摸牌或跳过
  单层行动菜单: 问 action.direction ∈ {攻击，法术，五系束缚，封印破碎，海神御巫·雷之封印，海神御巫·火之封印，海神御巫·水之封印，海神御巫·风之封印，海神御巫·地之封印，提炼，购买，合成}
  额外行动菜单: 问 action.direction ∈ {攻击，放弃额外行动}
  普通行动:
    若 攻击: 选一张攻击牌 → 选目标
    若 法术: 选一张法术牌 → 选目标 → 法术激荡：法术激荡
    若 五系束缚: 选目标 → 法术激荡：法术激荡
    若 封印破碎: 选目标 → （可能）封印破碎：选择收入手中的基础效果 → 法术激荡：法术激荡
    若 海神御巫·雷之封印: 选费用牌＊ → 选目标 → 法术激荡：法术激荡
    若 海神御巫·火之封印: 选费用牌＊ → 选目标 → 法术激荡：法术激荡
    若 海神御巫·水之封印: 选费用牌＊ → 选目标 → 法术激荡：法术激荡
    若 海神御巫·风之封印: 选费用牌＊ → 选目标 → 法术激荡：法术激荡
    若 海神御巫·地之封印: 选费用牌＊ → 选目标 → 法术激荡：法术激荡
  特殊行动:
    若 提炼: 选星石组成
    若 购买: 直接执行
    若 合成: 选星石组成＊
  结算中随时可能插入（不属于任何根选项）: 爆牌弃牌（逐张）
  回合外: 应战；爆牌弃牌（逐张）；治疗抵挡点数
  # （可能）= 只在部分局面出现
```

## 一次实际输入

构造种子 `1171`。选择方向 `heroSkill/earthSeal`后，节点 `action.targets` 有 3 项，下列为第 0 项的编码节选（下标从 0 开始）。

```text
categorical = {"type":"skill","skill":"earthSeal"}
numbers     = {"selectedCount":1}
refs        = {"cards":[12],"targets":[1],"skill":[21]}
```

[查看回合内流程图](../turn-sketches/sealer.svg)

<details>
<summary>核对注册技能与结算时点</summary>

下表列本身份挂载在常见时点的规则标识。进入时点后，引擎还要检查发动者、目标、状态与费用。自动结算和需要网络作答的区别见本页操作说明。

| 时点 | 注册规则 |
|---|---|
| 行动结算后 | 法术激荡 `spellExcitation` |

</details>
