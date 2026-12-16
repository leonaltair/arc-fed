# PR 按需任务矩阵：Reusable Workflow + 直接输入 Matrix

## 1. 这个版本对齐哪种结构

本示例对齐 `vllm-project/vllm-ascend` 的 `pr_test.yaml → _selected_tests.yaml` 结构：

```text
caller：矩阵选择调用目标，传入 JSON test_groups
    ↓ job-level uses
callee：单个 job，matrix.group 直接从 inputs.test_groups 展开
```

关键点不是 `group` 这个名字具有文档化的 UI 魔力，而是完整的组合：

1. caller 使用 job 级 `uses`；
2. callee 接收 JSON 数组输入；
3. callee 的**单一 matrix job**直接消费输入，不再经过中间 prepare job；
4. 每个 matrix 元素是包含 group 名称和任务列表的对象。

真实 Jobs API 名称：

```text
scoped/auth / auth--shard-1
scoped/auth / auth--shard-2
scoped/account / account--shard-1
scoped/account / account--shard-2
```

GitHub 是否在页面左侧提供折叠箭头由 UI 决定；本示例提供的是与参考项目一致的编排结构。

## 2. 两个 YAML 的职责

| 文件 | 角色 |
|---|---|
| [`l4-pr-scoped-reusable.yml`](../.github/workflows/l4-pr-scoped-reusable.yml) | caller：选择受影响模块，每个模块调用一次 reusable workflow，最后统一汇总 |
| [`l4-pr-scoped-module.yml`](../.github/workflows/l4-pr-scoped-module.yml) | callee：用 `matrix.group` 直接展开该模块的 `test_groups` |

运行：

```bash
gh workflow run l4-pr-scoped-reusable.yml -f scenario=pr-impact
gh workflow run l4-pr-scoped-reusable.yml -f scenario=pr-single
gh workflow run l4-pr-scoped-reusable.yml -f scenario=pr-unrelated
gh workflow run l4-pr-scoped-reusable.yml -f scenario=full
```

## 3. Caller：传入每个模块的 test_groups

共享 planner 为每个模块生成：

```json
{
  "module": "auth",
  "test_groups": [
    {
      "group": "auth--shard-1",
      "module": "auth",
      "shard": 1,
      "tasks": ["auth--task-001", "auth--task-002"]
    },
    {
      "group": "auth--shard-2",
      "module": "auth",
      "shard": 2,
      "tasks": ["auth--task-011", "auth--task-012"]
    }
  ]
}
```

实际每组有 10 个任务，上面为简化展示。外层通过 job 级 `uses` 调用：

```yaml
test:
  name: scoped/${{ matrix.module }}
  needs: plan
  if: needs.plan.outputs.count != '0'
  strategy:
    fail-fast: false
    max-parallel: 20
    matrix: ${{ fromJSON(needs.plan.outputs.module_matrix) }}
  uses: ./.github/workflows/l4-pr-scoped-module.yml
  with:
    module: ${{ matrix.module }}
    test_groups: ${{ toJSON(matrix.test_groups) }}
    plan_fingerprint: ${{ needs.plan.outputs.fingerprint }}
```

`pr-impact` 只选择 auth、account、session、identity、audit 五个模块，因此只有五个 caller 调用项。

## 4. Callee：`matrix.group` 直接从 inputs 展开

被调 workflow 声明 JSON string 输入：

```yaml
on:
  workflow_call:
    inputs:
      module:
        required: true
        type: string
      test_groups:
        required: true
        type: string
      plan_fingerprint:
        required: true
        type: string
```

然后只有一个执行 matrix groups 的 job：

```yaml
jobs:
  selected-tests:
    name: ${{ matrix.group.group }}
    strategy:
      fail-fast: false
      matrix:
        group: ${{ fromJSON(inputs.test_groups) }}
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: node scripts/run-task-group.mjs
        env:
          GROUP: ${{ matrix.group.group }}
          TASKS_JSON: ${{ toJSON(matrix.group.tasks) }}
          PLAN_FINGERPRINT: ${{ inputs.plan_fingerprint }}
```

访问路径是：

| 表达式 | 含义 |
|---|---|
| `inputs.test_groups` | caller 传入的 JSON 数组 |
| `matrix.group` | 当前 matrix 元素，即一个 shard 对象 |
| `matrix.group.group` | shard 名称，例如 `auth--shard-1` |
| `matrix.group.tasks` | 当前 shard 的任务数组 |

这里有两层都叫 `group`，但含义不同：第一层是 matrix 变量名，第二层是对象里的名称字段。如果改成
`matrix.group.name`，第二处也应相应改成 `matrix.group.name`。

## 5. 与旧写法的关键差异

旧版 callee 多了一段：

```text
inputs.tasks → prepare job → needs.prepare.outputs.matrix → test matrix
```

现在改为参考项目的直接输入形态：

```text
inputs.test_groups → selected-tests matrix.group
```

因此：

- 不再产生 prepare jobs；
- caller 与 matrix legs 之间没有其他 job；
- callee 只有一个 matrix job；
- 任务全集、fingerprint 和 artifact 结果保持不变。

## 6. 平铺版与 Reusable 版对照

| 维度 | 平铺版 `l4-pr-scoped-matrix.yml` | Reusable 版 `l4-pr-scoped-reusable.yml` |
|---|---|---|
| 外层 matrix 单元 | module + shard | module |
| shard 在哪里展开 | 外层 | callee 单 job 内 |
| PR 影响场景的模块数 | 5 | 5 |
| PR 影响场景的 shard jobs | 10 | 10 |
| prepare jobs | 0 | 0 |
| Jobs API 名称 | `scoped/auth--shard-1` | `scoped/auth / auth--shard-1` |
| 主要价值 | 结构简单 | 模块边界和 caller/called 调用层级 |

两个版本执行相同任务；Reusable 版的目的不是减少实际 shard 数，而是把 shard 封装在模块调用边界内。

## 7. 自动验证了什么

[`verify-scoped-results.mjs`](../scripts/verify-scoped-results.mjs) 的 reusable 模式检查：

- 每个模块的 shard 数量与 plan 一致；
- 每个 shard 名称都位于对应 `scoped/<module> / ...` 下；
- callee 不再产生 prepare jobs；
- 未选中的模块没有生成调用项；
- 所有 nested jobs 成功；
- artifact 任务全集不重不漏，fingerprint/run ID 一致；
- `pull-request-validation` 仍是外层唯一稳定 required check。

## 8. 四种真实场景

| 场景 | 模块调用项 | direct-input shard jobs | 任务结果 | Run |
|---|---:|---:|---|---|
| `pr-impact` | 5 | 10 | 100/1000 | [49738971295][run-impact] |
| `pr-single` | 1 | 2 | 20/1000 | [49739091647][run-single] |
| `pr-unrelated` | 0 | 0 | 空计划成功 | [49739096645][run-unrelated] |
| `full` | 50 | 100 | 1000/1000 | [49739101420][run-full] |

[run-impact]: https://github.com/leonaltair/arc-fed/actions/runs/49738971295
[run-single]: https://github.com/leonaltair/arc-fed/actions/runs/49739091647
[run-unrelated]: https://github.com/leonaltair/arc-fed/actions/runs/49739096645
[run-full]: https://github.com/leonaltair/arc-fed/actions/runs/49739101420
