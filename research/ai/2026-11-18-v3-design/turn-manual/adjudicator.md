# 仲裁者（adjudicator）

[手册目录](README.md) · [英雄规则](../../2026-11-15-branch-targets/source/src/heroes/adjudicator/index.js) · 专属网络 `adjudicator`

**形态**　`审判`。评分头输入形态；处在该形态时改用独立的形态评分头（初始复制英雄评分头），无形态时用英雄评分头。

## 一回合的流程

```mermaid
flowchart TD
  S([回合开始])
  S --> TS["可能先问<br/>虚弱：摸牌或跳过<br/>五系束缚：摸牌或跳过"]
  TS -->|"有可用启动"| R_act{"启动根菜单"}
  TS -->|"无可用启动"| R_direct{"单层行动菜单"}
  R_after{"启动结算后的菜单<br/>按结算后的手牌和形态重建"}
  R_act -->|"跳过启动"| R_after
  R_act -->|"启动·仲裁仪式"| R_after
  R_act -->|"启动·仪式中断"| R_after
  R_after --> G_normal
  R_direct --> G_normal
  R_direct --> G_special
  R_act --> G_special
  E([行动结束])
  subgraph G_normal["普通行动"]
    O_attack["攻击<br/>选一张攻击牌 → 选目标"]
    O_heroSkill_finalJudgment["末日审判<br/>选目标"]
    O_heroSkill_judgmentBalance_discard["判决天平·弃牌<br/>直接执行"]
    O_heroSkill_judgmentBalance_refill["判决天平·补满<br/>直接执行"]
    O_spell["法术<br/>选一张法术牌 → 选目标"]
    O_attack ~~~ O_heroSkill_finalJudgment
    O_heroSkill_finalJudgment ~~~ O_heroSkill_judgmentBalance_discard
    O_heroSkill_judgmentBalance_discard ~~~ O_heroSkill_judgmentBalance_refill
    O_heroSkill_judgmentBalance_refill ~~~ O_spell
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
| 跳过启动 | 启动 | `{direction:"activate", mode:"skip"}` | 通用→英雄 | 启动 | 直接执行 |
| 启动·仲裁仪式 | 启动 | `{direction:"activate", skillId:"judgmentRitual"}` | 英雄 | 启动 | 直接执行 |
| 启动·仪式中断 | 启动 | `{direction:"activate", skillId:"ritualBreak"}` | 英雄 | 启动 | 直接执行 |
| 攻击 | 普通行动 | `{direction:"attack"}` | 通用→英雄 | 单层、启动后 | 选一张攻击牌 → 选目标 |
| 末日审判 | 普通行动 | `{direction:"heroSkill", skillId:"finalJudgment"}` | 英雄 | 单层、启动后 | 选目标 |
| 判决天平·弃牌 | 普通行动 | `{direction:"heroSkill", skillId:"judgmentBalance", mode:"discard"}` | 英雄 | 单层、启动后 | 直接执行 |
| 判决天平·补满 | 普通行动 | `{direction:"heroSkill", skillId:"judgmentBalance", mode:"refill"}` | 英雄 | 单层、启动后 | 直接执行 |
| 法术 | 普通行动 | `{direction:"spell"}` | 通用→英雄 | 单层、启动后 | 选一张法术牌 → 选目标 |
| 提炼 | 特殊行动 | `{direction:"refine"}` | 英雄 | 启动、单层 | 选星石组成 |
| 购买 | 特殊行动 | `{direction:"purchase"}` | 通用→英雄 | 启动、单层 | 直接执行 |
| 合成 | 特殊行动 | `{direction:"synthesize"}` | 通用→英雄 | 启动、单层 | 选星石组成＊ |

**末日审判之后**

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 选目标 | `action.targets` | — | 6 | 目标 1 人 | 英雄 | 每次 |

普通攻击、法术每次都要决定 `action.card`（选一张攻击牌或法术牌，等价牌合并）和 `action.targets`（选该牌可指定的目标）；只有一张可出的牌或只有一个合法目标时由程序直接选。牌候选自带它能指定的目标（`availabletargets`），所以只能打一个人的牌（如多数角色的魔弹）在选牌时已经看得到目标。提炼、合成问 `action.fees`（星石组成）。这些不再逐项列表。

## 回合开始时

本回合第一个根菜单之前由本人回答的题。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 虚弱：摸牌或跳过 | `weakness.complete` | — | 2 | 值 skip/摸牌 | 通用→英雄 | 10 |
| 五系束缚：摸牌或跳过 | `bindingChoice.complete(fivefoldBinding)` | 五系束缚 | 2 | 值 skip/摸牌 | 通用→英雄 | 5 |

## 结算中插入的题

伤害、摸牌、应战窗口等结算中途插入的题，与选了哪个根选项、回合走到哪一步没有固定关系。例如手牌已满时，对方发动自己的技能，插入的结算让本英雄超出手牌上限，就会问爆牌弃牌，不要求本英雄的行动以自己为目标。「出现」为本人回合内的次数，回合外遇到的同类题见下一节。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 爆牌弃牌（逐张） | `overflow.selectCards` | 爆牌：弃1张牌 | 4–10 | 牌 1 张 | 通用→英雄 | 33 |
| 治疗抵挡点数 | `healing.complete` | 使用治疗抵挡伤害 | 2–3 | 值 0/1/2 | 通用→英雄 | 3 |
| 应战 | `response.complete` | — | 1–9 | 放弃；目标 1 人；手牌 1 | 通用→英雄 | 1 |

## 回合外的题

别人回合中由本英雄作答的题。「出现」为次数。

| 题 | 请求编码 | 引擎提示 | 候选数 | 候选样例 | 评分 | 出现 |
|---|---|---|---|---|---|---|
| 应战 | `response.complete` | — | 1–9 | 放弃；目标 1 人；手牌 1 | 通用→英雄 | 205 |
| 爆牌弃牌（逐张） | `overflow.selectCards` | 爆牌：弃1张牌 | 4–10 | 牌 1 张 | 通用→英雄 | 107 |
| 治疗抵挡点数 | `healing.complete` | 使用治疗抵挡伤害 | 2–3 | 值 0/1/2 | 通用→英雄 | 25 |

## 规则要点

样本覆盖不到的分支以这里和规则源码为准。

- **启动**　仲裁仪式（形态外，付一宝石入形）／仪式中断（形态内，退形）；两者互斥。
- **行动**　启动结束后给普通行动。末日审判（目标，自动耗尽审判）／判决天平（付一水晶，暗弃全手或补满并加战绩宝石）。行动阶段开始时已满四审判，直接进入末日审判选目标。
- **结算中的作答**　受伤时照常选治疗点数；实际受伤以后没有加灯请求。
- **引擎结算**　仲裁法则开局给两水晶。审判浪潮实受伤后加一审判，审判形态回合初加一，上限四。

## 伪代码

```text
回合(仲裁者):
  回合开始: 视情况问 虚弱：摸牌或跳过、五系束缚：摸牌或跳过
  启动根菜单: 问 action.direction ∈ {跳过启动，启动·仲裁仪式，启动·仪式中断，提炼，购买，合成}
  单层行动菜单: 问 action.direction ∈ {攻击，末日审判，判决天平·弃牌，判决天平·补满，法术，提炼，购买，合成}
  启动结算后的菜单: 问 action.direction ∈ {攻击，末日审判，判决天平·弃牌，判决天平·补满，法术}
  启动:
    若 跳过启动: 直接执行 → 启动结算后的菜单
    若 启动·仲裁仪式: 直接执行 → 启动结算后的菜单
    若 启动·仪式中断: 直接执行 → 启动结算后的菜单
  普通行动:
    若 攻击: 选一张攻击牌 → 选目标
    若 末日审判: 选目标
    若 判决天平·弃牌: 直接执行
    若 判决天平·补满: 直接执行
    若 法术: 选一张法术牌 → 选目标
  特殊行动:
    若 提炼: 选星石组成
    若 购买: 直接执行
    若 合成: 选星石组成＊
  结算中随时可能插入（不属于任何根选项）: 爆牌弃牌（逐张）、治疗抵挡点数、应战
  回合外: 应战；爆牌弃牌（逐张）；治疗抵挡点数
  # （可能）= 只在部分局面出现
```

## 一次实际输入

构造种子 `1261`。选择方向 `heroSkill/finalJudgment`后，节点 `action.targets` 有 6 项，下列为第 0 项的编码节选（下标从 0 开始）。

```text
categorical = {"type":"skill","skill":"finalJudgment"}
refs        = {"targets":[0],"skill":[16]}
```

[查看回合内流程图](../turn-sketches/adjudicator.svg)

<details>
<summary>核对注册技能与结算时点</summary>

下表列本身份挂载在常见时点的规则标识。进入时点后，引擎还要检查发动者、目标、状态与费用。自动结算和需要网络作答的区别见本页操作说明。

| 时点 | 注册规则 |
|---|---|
| 回合开始及结束 | 末日审判 `finalJudgment`、仲裁仪式 `judgmentRitual` |
| 伤害与士气 | 审判浪潮 `judgmentWave` |

</details>
