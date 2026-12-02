# 农暴食少女（gluttonousGirl）

[手册目录](README.md) · [英雄规则](../../2026-11-15-branch-targets/source/src/heroes/gluttonous-girl/index.js) · 专属网络 `gluttonousGirl`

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
    O_heroSkill_deliciousFusion["美味融合<br/>选目标＊ → 选费用牌"]
    O_heroSkill_magicBurst["甜点冲击<br/>选目标 → 选费用牌 → 魔爆冲击：弃1张牌"]
    O_spell["法术<br/>选一张法术牌 → 选目标"]
    O_heroSkill_destructionStorm["美食风暴<br/>选目标"]
    O_attack ~~~ O_heroSkill_deliciousFusion
    O_heroSkill_deliciousFusion ~~~ O_heroSkill_magicBurst
    O_heroSkill_magicBurst ~~~ O_spell
    O_spell ~~~ O_heroSkill_destructionStorm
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
| 美味融合 | 普通行动 | `{direction:"heroSkill", skillId:"deliciousFusion"}` | 英雄 | 单层 | 选目标＊ → 选费用牌 |
| 甜点冲击 | 普通行动 | `{direction:"heroSkill", skillId:"magicBurst"}` | 英雄 | 单层 | 选目标 → 选费用牌 → 魔爆冲击：弃1张牌 |
| 法术 | 普通行动 | `{direction:"spell"}` | 通用→英雄 | 单层 | 选一张法术牌 → 选目标 |
| 美食风暴 | 普通行动 | `{direction:"heroSkill", skillId:"destructionStorm"}` | 英雄 | 单层 | 选目标 |
| 提炼 | 特殊行动 | `{direction:"refine"}` | 英雄 | 单层 | 选星石组成 |
| 购买 | 特殊行动 | `{direction:"purchase"}` | 通用→英雄 | 单层 | 直接执行 |
| 合成 | 特殊行动 | `{direction:"synthesize"}` | 通用→英雄 | 单层 | 选星石组成＊ |

**美味融合之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选费用牌 | `action.costCards` | — | 2–4 | 费用牌 1 张 | 英雄 | 每次 |

**甜点冲击之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 6 | 目标 2 人 | 英雄 | 每次 |
| 选费用牌 | `action.costCards` | — | 2–5 | 费用牌 1 张 | 英雄 | 每次 |
| 魔爆冲击：弃1张牌 | `cardChoice.selectCards(magicBurst)` | 魔爆冲击：弃1张牌 | 2–5 | 牌 1 张 | 英雄 | 每次 |

样本中实际出现的提问顺序（只问有差别的参数，只有一种取值的步骤标＊）：`action.targets`；`action.targets` → `action.costCards`。

**美食风暴之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 6 | 目标 2 人 | 英雄 | 每次 |

普通攻击、法术每次都要决定 `action.card`（选一张攻击牌或法术牌，等价牌合并）和 `action.targets`（选该牌可指定的目标）；只有一张可出的牌或只有一个合法目标时由程序直接选。牌候选自带它能指定的目标（`availabletargets`），所以只能打一个人的牌（如多数角色的魔弹）在选牌时已经看得到目标。提炼、合成问 `action.fees`（星石组成）。这些不再逐项列表。

## 回合开始时

本回合第一个根菜单之前由本人回答的题。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 虚弱：摸牌或跳过 | `weakness.complete` | — | 2 | 值 skip/摸牌 | 通用→英雄 | 7 |
| 五系束缚：摸牌或跳过 | `bindingChoice.complete(fivefoldBinding)` | 五系束缚 | 2 | 值 skip/摸牌 | 通用→英雄 | 5 |

## 结算中插入的题

伤害、摸牌、应战窗口等结算中途插入的题，与选了哪个根选项、回合走到哪一步没有固定关系。例如手牌已满时，对方发动自己的技能，插入的结算让本英雄超出手牌上限，就会问爆牌弃牌，不要求本英雄的行动以自己为目标。「出现」为本人回合内的次数，回合外遇到的同类题见下一节。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 爆牌弃牌（逐张） | `overflow.selectCards` | — | 4–9 | 牌 1 张 | 通用→英雄 | 9 |
| 治疗抵挡点数 | `healing.complete` | 使用治疗抵挡伤害 | 2–3 | 值 0/1/2 | 通用→英雄 | 3 |
| 应战 | `response.complete` | — | 1–9 | 放弃；目标 1 人；手牌 1 | 通用→英雄 | 1 |

## 回合外的题

别人回合中由本英雄作答的题。「出现」为次数。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 应战 | `response.complete` | — | 1–9 | 放弃；目标 1 人；手牌 1 | 通用→英雄 | 232 |
| 爆牌弃牌（逐张） | `overflow.selectCards` | — | 4–9 | 牌 1 张 | 通用→英雄 | 122 |
| 逐张选牌·食欲的黑洞 | `cardChoice.selectCards(appetiteBlackHole)` | 食欲的黑洞：明弃魔弹，改由你承受此伤害，不降士气 | 2–3 | 放弃；牌 1 张 | 英雄 | 40 |
| 三秒原则：弃1张牌，获得队友明弃的魔弹 | `skillChoice.complete(threeSecondRule)` | 三秒原则：弃1张牌，获得队友明弃的魔弹 | 2 | 是否 | 英雄 | 28 |
| 治疗抵挡点数 | `healing.complete` | 使用治疗抵挡伤害 | 2–3 | 值 0/1/2 | 通用→英雄 | 14 |
| 三秒原则：选择1张弃牌 | `cardChoice.selectCards(threeSecondRule)` | 选择1张弃牌 | 2–6 | 牌 1 张 | 英雄 | 11 |

## 规则要点

样本覆盖不到的分支以这里和规则源码为准。

- **行动**　无启动，普通和特殊行动同列。甜点冲击（法术牌、两名不同敌人）／美食风暴（宝石、两敌）／美味融合（水或火牌、合法魔弹目标）。
- **结算中的作答**　甜点目标各自选明弃法术或受两法伤，受伤分支才轮到施法者暗弃。队友受伤时食欲的黑洞给「跳过／明弃哪张魔弹代受」；队友明弃且魔弹仍在弃区时，三秒原则可选弃一牌取回。
- **引擎结算**　甜点冲击的战绩宝石、黑洞此次不扣士气等按已选分支结算。

## 伪代码

```text
回合(农暴食少女):
  回合开始: 视情况问 虚弱：摸牌或跳过、五系束缚：摸牌或跳过
  单层行动菜单: 问 action.direction ∈ {攻击，美味融合，甜点冲击，法术，美食风暴，提炼，购买，合成}
  普通行动:
    若 攻击: 选一张攻击牌 → 选目标
    若 美味融合: 选目标＊ → 选费用牌
    若 甜点冲击: 选目标 → 选费用牌 → 魔爆冲击：弃1张牌
    若 法术: 选一张法术牌 → 选目标
    若 美食风暴: 选目标
  特殊行动:
    若 提炼: 选星石组成
    若 购买: 直接执行
    若 合成: 选星石组成＊
  结算中随时可能插入（不属于任何根选项）: 爆牌弃牌（逐张）、治疗抵挡点数、应战
  回合外: 应战；爆牌弃牌（逐张）；逐张选牌·食欲的黑洞；三秒原则：弃1张牌，获得队友明弃的魔弹；治疗抵挡点数；三秒原则：选择1张弃牌
  # （可能）= 只在部分局面出现
```

## 一次实际输入

构造种子 `1171`。选择方向 `heroSkill/magicBurst`后，节点 `action.targets` 有 6 项，下列为第 0 项的编码节选（下标从 0 开始）。

```text
categorical = {"type":"skill","skill":"magicBurst"}
numbers     = {"selectedCount":1}
refs        = {"cards":[12],"targets":[1,2],"skill":[14]}
```

<details>
<summary>核对注册技能与结算时点</summary>

下表列本身份挂载在常见时点的规则标识。进入时点后，引擎还要检查发动者、目标、状态与费用。自动结算和需要网络作答的区别见本页操作说明。

| 时点 | 注册规则 |
|---|---|
| 伤害与士气 | 食欲的黑洞 `appetiteBlackHole` |

</details>
