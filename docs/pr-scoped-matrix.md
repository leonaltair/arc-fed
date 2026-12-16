# PR 按需任务矩阵：1000 个任务，PR 只显示该跑的 job

## 1. 解决什么问题

假设仓库有 1000 个逻辑任务，但一个 PR 通常只影响约 100 个。如果先把 1000 个任务全部展开成
matrix，再用 `if` 跳过未选中的任务，PR Checks 页面会出现约 900 个 skipped jobs。

本示例采用的根本解法是：

> **在 matrix 展开之前完成任务选择和分组；未选中的任务不创建 job。**

同时解决四个工程问题：

1. PR 只显示相关任务；
2. 每组执行多个任务，避免全量 1000 个任务突破 matrix 256-job 上限；
3. 用一个稳定名称的 `pull-request-validation` 作为 Branch Protection required check；
4. 用 artifact 和 Jobs API 验证“该跑的全部跑完，不该跑的没有生成 job”。

## 2. 可直接运行的入口

Workflow：[`.github/workflows/l4-pr-scoped-matrix.yml`](../.github/workflows/l4-pr-scoped-matrix.yml)。

```bash
gh workflow run l4-pr-scoped-matrix.yml -f scenario=pr-impact
gh workflow run l4-pr-scoped-matrix.yml -f scenario=pr-single
gh workflow run l4-pr-scoped-matrix.yml -f scenario=pr-unrelated
gh workflow run l4-pr-scoped-matrix.yml -f scenario=full
```

| 场景 | 变更模型 | 选中任务 | 实际动态 job | 未选中任务产生 job | Run |
|---|---|---:|---:|---:|---|
| `pr-impact` | auth 变更，扩散到 4 个依赖方 | **100** | **10** | **0**（900 个未选中） | [49712534320][run-impact] |
| `pr-single` | payments 单模块变更 | **20** | **2** | **0**（980 个未选中） | [49712669953][run-single] |
| `pr-unrelated` | 只改无关文档 | **0** | **0 个具体任务 job** | **0** | [49712540250][run-unrelated] |
| `full` | 全量任务目录 | **1000** | **100** | 不适用 | [49712675716][run-full] |

这些是可重复的 `workflow_dispatch` 场景，不依赖某个 PR 恰好修改了哪些文件。任务循环是逻辑执行器，
用于验证编排；接入真实项目时，将 `run-task-group.mjs` 的循环体替换成实际测试命令。

## 3. 整体编排

```text
任务目录 + PR changed files + 模块依赖关系
                  │
                  ▼
        plan-scoped-tests（只运行一次）
          ├─ 选中任务
          ├─ 依赖方闭包
          ├─ 每 10 个任务一个 group
          ├─ outputs.matrix / count / fingerprint
          └─ plan.json + Job Summary
                  │
                  ▼
       scoped/<module>--shard-<n>
       只展开 plan 选中的 group
       每个 job 执行自己的任务列表
       上传唯一 result artifact
                  │
                  ▼
      pull-request-validation（稳定名称）
       ├─ 核对任务全集、重复项、plan fingerprint
       ├─ 通过 Jobs API 核对实际 job 集合
       └─ 作为统一 required check
```

## 4. Plan：先选择，再展开

实现：[`plan-scoped-tasks.mjs`](../scripts/plan-scoped-tasks.mjs)、
[`modules.json`](../examples/pr-scoped/modules.json)。

任务目录为：

```text
50 modules × 20 tasks = 1000 tasks
每 10 个任务一个 group
全量：50 × 2 = 100 jobs
```

`auth` 配置了四个依赖方：

```json
{
  "dependents": {
    "auth": ["account", "session", "identity", "audit"]
  }
}
```

所以 auth 变更会选择 5 个模块：

```text
auth + account + session + identity + audit
= 5 × 20 tasks
= 100 tasks
= 10 jobs
```

核心输出：

```yaml
plan:
  outputs:
    matrix: ${{ steps.select.outputs.matrix }}
    count: ${{ steps.select.outputs.count }}
    group_count: ${{ steps.select.outputs.group_count }}
    fingerprint: ${{ steps.select.outputs.fingerprint }}
```

`matrix` 只包含选中的 group；`plan.json` 保存权威选择清单，供最终报告核对。Summary 记录选中数、
未选中数和选择原因，不再用几百个 skipped jobs 表达这些信息。

## 5. Test：一组任务对应一个动态 job

```yaml
test:
  name: scoped/${{ matrix.group }}
  needs: plan
  if: needs.plan.outputs.count != '0'
  strategy:
    fail-fast: false
    max-parallel: 20
    matrix: ${{ fromJSON(needs.plan.outputs.matrix) }}
  steps:
    - run: node scripts/run-task-group.mjs
      env:
        GROUP: ${{ matrix.group }}
        TASKS_JSON: ${{ toJSON(matrix.tasks) }}
        PLAN_FINGERPRINT: ${{ needs.plan.outputs.fingerprint }}
```

这里同时使用了三个重要范式：

- **动态 include**：每个 group 是异构对象，携带自己的任务数组；
- **组内执行**：一个 job 运行 10 个任务，而不是一任务一 job；
- **独立产物**：每个 group 上传唯一 artifact，避免依赖 matrix outputs 聚合全集。

`max-parallel: 20` 限制资源消耗；`fail-fast: false` 保留其它组的诊断结果。

## 6. Report：唯一稳定的 required check

```yaml
report:
  name: pull-request-validation
  needs: [plan, test]
  if: always()
```

Branch Protection 只要求 `pull-request-validation`，不要要求动态变化的 `scoped/*` 名称。

[`verify-scoped-results.mjs`](../scripts/verify-scoped-results.mjs) 做两层验证：

### Artifact 结果验证

- 实际 result 文件数必须等于 plan 的 group 数；
- 每个 group 的任务列表必须与 plan 一致；
- 合并后的任务 ID 必须与选中任务全集完全一致；
- 不允许重复、遗漏或混入未选中任务；
- fingerprint 和 run ID 必须一致，防止混入旧结果。

### Jobs API 验证

- `scoped/*` job 名称集合必须恰好等于 plan 的 group 集合；
- `pr-impact` 必须恰好 10 个，不允许 900 个未选中任务变成 skipped jobs；
- 所有具体 scoped job 必须为 `success`，不能有 `skipped`；
- 空计划不允许出现具体任务 job。

因此，“PR 页面干净了”不是靠肉眼观察，而是自动断言的一部分。

## 7. 空变更为什么有 sentinel

`pr-unrelated` 的真实计划是 0 个任务、0 个 group。如果直接输出 `{"include":[]}`，本仓库此前的
reusable 场景实测会出现调用失败。

本例在 0 个任务时只在 matrix 数据中放入一个 `noop` sentinel，再通过：

```yaml
if: needs.plan.outputs.count != '0'
```

阻止它成为具体任务 job。`pull-request-validation` 始终运行并明确报告 no-op。Jobs API 验证的是
**0 个具体 scoped job**；平台可能保留一个未展开的控制占位项，但它不是 900 个 skipped 任务。

## 8. 接入真实 PR 变更清单

当前示例使用固定场景保证可重复。真实 PR 中，将 scenario 输入替换为 base/head diff：

```bash
git diff --name-only "$BASE_SHA...$HEAD_SHA" > changed.txt
```

然后对每个文件向 planner 传入一次：

```bash
node scripts/plan-scoped-tasks.mjs \
  --catalog examples/pr-scoped/modules.json \
  --changed services/auth/login.ts \
  --changed services/payments/refund.ts \
  --out plan.json
```

实际使用时应：

1. `actions/checkout` 设置 `fetch-depth: 0`，确保 base/head 都存在；
2. PR 使用 `github.event.pull_request.base.sha` 和 `head.sha`，不要猜 merge ref 的父提交；
3. push 处理首个提交 `before` 为全零的情况；
4. 将模块路径和依赖关系换成真实项目配置；
5. 任务参数通过 env/JSON 传递，不要把不可信 PR 内容直接拼进 shell。

## 9. 分组大小怎么选

本例每组 10 个任务只是演示。生产上应综合：

- 单任务平均耗时；
- job 启动与 checkout 成本；
- runner 并发额度；
- 每组结果是否便于排查；
- 全量任务数是否低于 256 个 matrix legs。

一般先从 **每组 10～50 个任务、总并发 10～20** 开始测量。组太小会被 job 启动成本放大，组太大则会
形成长尾。大模块可以进一步拆成多个 shard，本例的 `module--shard-n` 已展示了命名方式。

## 10. 最终验证记录

如果希望 run 左侧形成 `scoped/<module> / prepare` 和 `scoped/<module> / <shard>` 的
caller/called 调用层级，而不是把所有 shard 平铺在外层，请看配套示例：
[Reusable Workflow 模块调用层级](pr-scoped-reusable-hierarchy.md)。

## 11. 运行索引

| 场景 | 断言结果 | Run |
|---|---|---|
| PR 影响分析 | 100/1000 通过，10 个 scoped job，0 个 skipped scoped job | [49712534320][run-impact] |
| 单模块 | 20/1000 通过，2 个 scoped job | [49712669953][run-single] |
| 空变更 | 0 个具体任务 job，稳定 report 成功 | [49712540250][run-unrelated] |
| 全量 | 1000/1000 通过，100 个 scoped job，低于 256 上限 | [49712675716][run-full] |

[run-impact]: https://github.com/leonaltair/arc-fed/actions/runs/49712534320
[run-single]: https://github.com/leonaltair/arc-fed/actions/runs/49712669953
[run-unrelated]: https://github.com/leonaltair/arc-fed/actions/runs/49712540250
[run-full]: https://github.com/leonaltair/arc-fed/actions/runs/49712675716
