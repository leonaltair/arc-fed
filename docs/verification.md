# 真实运行验证记录

首轮验证日期：**2026-12-15**；L4 全场景复核：**2026-12-16**。以下均为 `main` 分支上的真实
GitHub Actions 运行；未特别标注的执行面均为 GitHub-hosted Ubuntu，macOS 单独列出。本地脚本执行不冒充
Actions 验证。

## PR 按需任务矩阵复核

逐节讲解见 [`pr-scoped-matrix.md`](pr-scoped-matrix.md)。以下 run 均同时通过 artifact 全集断言和
Jobs API 实际 job 集合断言。

| 场景 | Run | 结论 |
|---|---|---|
| `pr-impact` | [49712534320](https://github.com/leonaltair/arc-fed/actions/runs/49712534320) | **success**；100/1000 任务、10 个 scoped job、0 个 skipped scoped job，900 个未选任务不生成 job |
| `pr-single` | [49712669953](https://github.com/leonaltair/arc-fed/actions/runs/49712669953) | **success**；20/1000 任务、2 个 scoped job、0 个 skipped scoped job |
| `pr-unrelated` | [49712540250](https://github.com/leonaltair/arc-fed/actions/runs/49712540250) | **success**；0 个具体任务 job，稳定 report 明确处理 no-op |
| `full` | [49712675716](https://github.com/leonaltair/arc-fed/actions/runs/49712675716) | **success**；1000/1000 任务、100 个 scoped job、0 个 skipped scoped job |

## PR 模块 × Reusable 直接输入 Matrix

讲解见 [`pr-scoped-reusable-hierarchy.md`](pr-scoped-reusable-hierarchy.md)。该版本对齐参考项目的
`matrix.group: fromJSON(inputs.test_groups)` 单 job 结构，不再经过中间 prepare job；原平铺版同时回归成功。

| 场景 | Run | 结论 |
|---|---|---|
| 嵌套 `pr-impact` | [49738971295](https://github.com/leonaltair/arc-fed/actions/runs/49738971295) | **success**；5 个模块 caller、10 个 direct-input nested shards、100 个任务 |
| 嵌套 `pr-single` | [49739091647](https://github.com/leonaltair/arc-fed/actions/runs/49739091647) | **success**；1 个模块 caller、2 个 direct-input nested shards |
| 嵌套 `pr-unrelated` | [49739096645](https://github.com/leonaltair/arc-fed/actions/runs/49739096645) | **success**；0 个具体模块调用，稳定 report 处理 no-op |
| 嵌套 `full` | [49739101420](https://github.com/leonaltair/arc-fed/actions/runs/49739101420) | **success**；50 个模块 caller、100 个 direct-input nested shards、1000 个任务 |
| 平铺回归 | [49736029844](https://github.com/leonaltair/arc-fed/actions/runs/49736029844) | **success**；共享 planner 改动后仍为 10 个 flat scoped job、0 skipped |

## L4-01～13 全场景复核

逐条场景目的、workflow 落点和断言见 [`l4-matrix-scenarios.md`](l4-matrix-scenarios.md)。

| 验证组 | Run | 结论与覆盖 |
|---|---|---|
| L4 basic | [49705201763](https://github.com/leonaltair/arc-fed/actions/runs/49705201763) | **success**；L4-01/02/03/05/06/09/10/12，含 Jobs API 运行时断言 |
| L4 failure | [49705208308](https://github.com/leonaltair/arc-fed/actions/runs/49705208308) | run **success**；bad leg **failure**，good-1/2 **success**，覆盖 L4-04/13 |
| L4 256-job limit | [49705438290](https://github.com/leonaltair/arc-fed/actions/runs/49705438290) | **success**；API 确认 256/256，覆盖 L4-11 |
| L4-06 负向 lint | [49705201888](https://github.com/leonaltair/arc-fed/actions/runs/49705201888) | **success**；actionlint 按预期拒绝 job 级 matrix-if fixture |
| 动态 docs 分支 | [49705347593](https://github.com/leonaltair/arc-fed/actions/runs/49705347593) | **success**；只选择 docs，补齐 L4-07 最后一个选择分支 |
| 动态 macOS 面 | [49707964842](https://github.com/leonaltair/arc-fed/actions/runs/49707964842) | **success**；`surface=macos`、`change_set=contracts`，动态矩阵 × 嵌套 reusable × artifact 全链路通过 |

## 首轮业务链路验证

| 范式 | 输入 / 观察点 | 真实 run | 结论 |
|---|---|---|---|
| actionlint + 本地调用接线校验 | 全部 workflow；required inputs、outputs、`needs` | [49439359411](https://github.com/leonaltair/arc-fed/actions/runs/49439359411) | **success** |
| 变更驱动动态矩阵 + 三层 reusable + artifact fan-in | `change_set=all`；api/web/docs 三目标 | [49438097186](https://github.com/leonaltair/arc-fed/actions/runs/49438097186) | **success**；digest 与产物互证，生成发布清单 |
| 全量 L1–L4 + 依赖影响分析 | `change_set=contracts`；只选择 api/web | [49438414140](https://github.com/leonaltair/arc-fed/actions/runs/49438414140) | **success**；L3 有一个按设计容忍的红 job，见下方说明 |
| 空变更计划 | `change_set=unrelated`；0 个业务目标 | [49439156784](https://github.com/leonaltair/arc-fed/actions/runs/49439156784) | **success**；sentinel 被跳过，空清单和 outputs 正常越过 workflow 边界 |
| concurrency 取消与替换 | 同 channel 双 run；先发 90s，再发 1s | [旧 run 49437591236](https://github.com/leonaltair/arc-fed/actions/runs/49437591236) / [新 run 49437613595](https://github.com/leonaltair/arc-fed/actions/runs/49437613595) | 旧 **cancelled**，新 **success**，由 `verify-concurrency.sh` 自动断言 |
| cache cold miss | 新 namespace `proof-final-20261215`，version `a` | [49439164459](https://github.com/leonaltair/arc-fed/actions/runs/49439164459) | **success**；无 matched key，显式保存 |
| cache partial restore | 同 namespace，version 改为 `b` | [49439359614](https://github.com/leonaltair/arc-fed/actions/runs/49439359614) | **success**；`cache-hit=false`，恢复 version `a` 后保存新 key |
| cache exact hit | 同 namespace，version 仍为 `b` | [49439492808](https://github.com/leonaltair/arc-fed/actions/runs/49439492808) | **success**；matched key 等于主 key，保存步骤跳过 |
| job container + service container + OIDC | Node 22 对 Redis 做 SET/GET；校验 OIDC trust claims | [49438419989](https://github.com/leonaltair/arc-fed/actions/runs/49438419989) | **success**；上述三轮 cache run 的 Redis/OIDC 也全部成功 |

> 全量 suite 中 `L3 job-level continue-on-error` 是**故意失败但被容忍**的 job。GitHub run conclusion
> 为 `success`，suite report 也通过；但 `gh run watch --exit-status` 会因为存在红 job 返回非零。
> 自动化判断总套件时应读 run conclusion 和 report，不应只看这个 CLI 退出码。

## 实跑修正过的直觉

1. **空矩阵不等于安全 no-op**：原始 `include: []` 在本例使 reusable 调用失败；改为 sentinel + 条件跳过。
2. **artifact 根目录**：上传 `delivery/` 后，归档内是 `<target>.json`，没有外层 `delivery/`。
3. **容器网络**：job container 通过 `redis:6379` 访问 service，不是 localhost；localhost 首轮实测为
   `ECONNREFUSED`。
4. **OIDC subject**：`sub` 可能包含仓库/所有者数字 ID，不能硬编码旧式完整字符串。
5. **cold cache**：已有 restore 前缀时，换 version 只能制造 partial；miss 需要新 namespace。
6. **Node 版本**：`process.version` 形如 `v22.24.0`，比较时要包含 `v`。

这些边界及业务选型已整理到
[高级 Actions 编排范式](advanced-orchestration-patterns.md) 和
[编排能力测试矩阵](orchestration-test-matrix.md)。
