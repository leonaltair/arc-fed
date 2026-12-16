# PR 按需任务矩阵：用 Reusable Workflow 形成调用层级

## 1. 这个示例解决什么问题

平铺版本中，一个模块的两个 shard 会直接出现在 run 的 Jobs 列表：

```text
scoped/auth--shard-1
scoped/auth--shard-2
scoped/account--shard-1
scoped/account--shard-2
...
```

本示例改为：**外层每个受影响模块调用一次 reusable workflow，模块的 shards 在被调 workflow 内展开。**

真实 Jobs API 返回的名称变为：

```text
scoped/auth / prepare
scoped/auth / auth--shard-1
scoped/auth / auth--shard-2

scoped/account / prepare
scoped/account / account--shard-1
scoped/account / account--shard-2
```

这就是 caller/called 调用层级。GitHub 是否在具体页面提供折叠箭头由 UI 决定；PR Checks 列表仍可能平铺，
但 workflow run 中的调用关系已经由编排本身建立，而不是靠名称模拟目录。

## 2. 为什么需要两个 YAML

Composite Action 只能封装步骤，不能包含 jobs。要形成 caller/called job 层级，需要：

| 文件 | 角色 |
|---|---|
| [`l4-pr-scoped-reusable.yml`](../.github/workflows/l4-pr-scoped-reusable.yml) | caller：选择受影响模块，每个模块调用一次 reusable workflow，最后统一汇总 |
| [`l4-pr-scoped-module.yml`](../.github/workflows/l4-pr-scoped-module.yml) | callee：把一个模块的任务拆成 shard matrix，并执行这些 shard jobs |

运行：

```bash
gh workflow run l4-pr-scoped-reusable.yml -f scenario=pr-impact
gh workflow run l4-pr-scoped-reusable.yml -f scenario=pr-single
gh workflow run l4-pr-scoped-reusable.yml -f scenario=pr-unrelated
gh workflow run l4-pr-scoped-reusable.yml -f scenario=full
```

## 3. 外层：从“任务组矩阵”改为“模块矩阵”

共享 planner 现在同时输出：

- `matrix`：供原来的平铺版本使用；
- `module_matrix`：供本嵌套版本使用；
- `count / module_count / group_count / fingerprint`。

`pr-impact` 的模块矩阵只有 5 项：

```text
auth, account, session, identity, audit
```

外层通过 **job 级 `uses`** 调用：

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
    tasks: ${{ toJSON(matrix.tasks) }}
    plan_fingerprint: ${{ needs.plan.outputs.fingerprint }}
```

这里不能再写 `runs-on` 或 `steps`：这是 reusable-workflow caller job，实际执行细节由被调文件负责。

## 4. 内层：每个模块独立拆 shard

被调 workflow 声明 typed inputs：

```yaml
on:
  workflow_call:
    inputs:
      module:
        required: true
        type: string
      tasks:
        required: true
        type: string
      plan_fingerprint:
        required: true
        type: string
```

然后形成自己的两段 DAG：

```text
prepare：TASKS_JSON → 本模块 shard matrix
    ↓
test：matrix.fromJSON(prepare.outputs.matrix)
    ↓
每个 shard 执行 10 个任务并上传唯一 artifact
```

关键配置：

```yaml
prepare:
  outputs:
    matrix: ${{ steps.shards.outputs.matrix }}

test:
  name: ${{ matrix.group }}
  needs: prepare
  strategy:
    fail-fast: false
    matrix: ${{ fromJSON(needs.prepare.outputs.matrix) }}
```

拆分脚本为 [`prepare-module-shards.mjs`](../scripts/prepare-module-shards.mjs)。外层选择模块和内层拆分 shard
都是动态 matrix，但发生在不同调用层级，不能合并成 Composite Action。

## 5. 平铺版与嵌套版对照

| 维度 | 平铺版 `l4-pr-scoped-matrix.yml` | 嵌套版 `l4-pr-scoped-reusable.yml` |
|---|---|---|
| 外层 matrix 单元 | module + shard | module |
| shard 在哪里展开 | 外层 | reusable callee |
| PR 影响场景的外层调用项 | 10 个任务组 | 5 个模块 |
| 实际任务数 | 100 | 100 |
| shard jobs | 10 | 10 |
| 额外 prepare jobs | 0 | 5 |
| Jobs API 名称 | `scoped/auth--shard-1` | `scoped/auth / auth--shard-1` |
| 主要价值 | 简单、job 总数更少 | 模块边界清晰、形成 caller/called 层级 |

嵌套版不是减少实际 job 总数的方案：它增加了每模块一个 prepare job。它解决的是**模块封装和调用层级**，
如果唯一目标是最少 job，平铺分组或更大 chunk 更合适。

## 6. 自动验证了什么

两种版本共用 [`verify-scoped-results.mjs`](../scripts/verify-scoped-results.mjs)，嵌套模式额外检查：

- 每个选中模块恰好有一个 caller 下的 `prepare`；
- 每个模块的 shard 数量与 plan 一致；
- 每个 shard 名称都位于对应 `scoped/<module> / ...` 下；
- 未选中的模块没有生成调用项；
- 所有 nested jobs 成功；
- artifact 中的任务全集仍不重不漏，fingerprint/run ID 一致；
- `pull-request-validation` 仍是外层唯一稳定 required check。

因此验证的不只是“任务跑完”，还包括**调用层级确实按模块形成**。

## 7. 四种真实场景

| 场景 | 模块调用项 | nested shard jobs | prepare jobs | 任务结果 | Run |
|---|---:|---:|---:|---|---|
| `pr-impact` | 5 | 10 | 5 | 100/1000 | [49735878909][run-impact] |
| `pr-single` | 1 | 2 | 1 | 20/1000 | [49736014148][run-single] |
| `pr-unrelated` | 0 | 0 | 0 | 空计划成功 | [49736019635][run-unrelated] |
| `full` | 50 | 100 | 50 | 1000/1000 | [49736024753][run-full] |

原平铺版本也在共享 planner 改动后重新回归：
[49736029844](https://github.com/leonaltair/arc-fed/actions/runs/49736029844)。

[run-impact]: https://github.com/leonaltair/arc-fed/actions/runs/49735878909
[run-single]: https://github.com/leonaltair/arc-fed/actions/runs/49736014148
[run-unrelated]: https://github.com/leonaltair/arc-fed/actions/runs/49736019635
[run-full]: https://github.com/leonaltair/arc-fed/actions/runs/49736024753
