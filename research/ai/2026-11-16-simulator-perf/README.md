# 训练模拟器性能补丁

适用于 2026-11-15-branch-targets 的训练源码。两个补丁可独立应用。已核对 H200 上对应的 12 个源文件与补丁基线逐字节一致。现有训练进程继续使用原版。

- `simulator.patch` 优化 JS Worker。在同一决策请求内复用已编码的公开实体，保留按座位、请求和可见牌隔离的快照。规则对手减少重复复制和评分，技能修正保留原优先级，启动预演批量替换隐藏牌引用。模型、网络输入格式、训练奖励和搜索预算沿用原版。
- `critic-batch.patch` 是可选实验。给 `training/entity/specialists.py` 加 `--value-batch-size 16`，每轮收集完成后、更新权重前，由原 Critic 按批计算轨迹的 `old_value`。默认 0，沿用实时计算。建议在目标机器上比较完整采集耗时后再决定是否启用。

在复制出的独立训练源码根目录（含 `src/`、`training/`、`package.json`）执行。下例使用本机工作树里的补丁路径。

```bash
patch_dir=/Users/winxp/.codex/worktrees/db08/xingbei/research/ai/2026-11-16-simulator-perf
patch --dry-run -p1 < "$patch_dir/simulator.patch"
patch -p1 < "$patch_dir/simulator.patch"
node --test training/*.test.mjs training/entity/*.test.mjs
```

启动新 Worker 后生效。独立副本中的撤销命令为 `patch -R -p1 < "$patch_dir/simulator.patch"`。可选实验用相同方式应用 `critic-batch.patch`，在训练环境运行 `python training/entity/batching_test.py`。

20 核 Linux 容器实测，中位吞吐如下。每个 Worker 完整重放来自三个模型、四类对手的同一组 12 局贤者全队训练配置下的对局，规则对手实时出招，网络使用预先记录的真实选择，计入 Worker 启动、规则、候选、编码、传输和校验耗时。每组含 2,315 次网络请求，比较每个请求头、张量帧和去除计时字段后的终局结果。

| 并发 Worker | 原版 | 优化版 | 增幅 |
|---|---:|---:|---:|
| 6，三轮交叉 | 5.60 局/秒 | 6.93 局/秒 | 23.7% |
| 12，两轮交叉 | 9.80 局/秒 | 11.96 局/秒 | 22.0% |

在 6 Worker 测试中，每个 Worker 完成 12 局的观测编码耗时中位数 1.50→0.69 秒，打包 0.73→0.64 秒，规则对手决策 6.72→5.17 秒。所有重放的 SHA-256 相同。该测试有 12 个不同局面种子，多次重放用于测吞吐。

在本机 Apple GPU 上，对相同 691 个学习席输入、动作批量 3 的四轮交叉测试中，延后计算 Critic 使推理部分的中位时间从 1.27 降到 0.83 秒。真实随机采集的两轮则一快一慢。CPU 推理的完整采集也未显示稳定增益。固定单 Worker 对照 6 局、739 次决策，动作和对数概率完全相同，价值最大绝对差 3.13×10⁻⁷，实际完成 24 次 Actor 和 2 次 Critic 更新。

[实测记录与命令](/Users/winxp/codex_doc/xingbei-ai/simulator-perf/README.md)

一次完整搜索（固定种子，K=2，CPU 推理）两版均完成 17 个搜索决策、82 次续局，除计时外整份 JSON 一致。实际单次耗时 25.8→24.5 秒，不能外推到 K=16 或 H200。

训练快照自带的 35 项 Node 测试全部通过。工作树产品版规则套件 148/148 通过；把同一套件放进训练源码快照时，基线和补丁版都是 143/148，相同的 5 项差异已列在实测记录中。Python 批处理套件 4 项通过，1 项限 CUDA 的检查在本机跳过。
