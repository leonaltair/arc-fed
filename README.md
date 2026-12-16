# arc-fed

GitHub Actions **编排特性测试床**：把社区里从初级到高级的 pipeline 编排用法，
变成可以自动断言的用例，跑在 GitHub 托管 runner 上，绿=语义符合预期，红=发现差异。

设计蓝图与基础用例矩阵：[`docs/orchestration-test-matrix.md`](docs/orchestration-test-matrix.md)。
业务编排范式与选型指南：[`docs/advanced-orchestration-patterns.md`](docs/advanced-orchestration-patterns.md)。
L4-01～13 逐场景讲解与验证：[`docs/l4-matrix-scenarios.md`](docs/l4-matrix-scenarios.md)。
PR 按需任务矩阵（1000 任务示例）：[`docs/pr-scoped-matrix.md`](docs/pr-scoped-matrix.md)。
Reusable 模块调用层级版：[`docs/pr-scoped-reusable-hierarchy.md`](docs/pr-scoped-reusable-hierarchy.md)。

## 快速开始

```bash
# 全量（L1+L2+L3+L4；L4 内含嵌套 L5 调用），Linux
gh workflow run orchestration-suite.yml -f level=all -f surface=ubuntu

# 只跑一层，便于单条排查
gh workflow run orchestration-suite.yml -f level=L3

# 在 macOS 上重跑同一套语义（bash 3.2 / BSD 工具链，按 10 倍计费）
gh workflow run orchestration-suite.yml -f surface=macos

# 翻转 boolean 输入，覆盖 job 级 if 的另一条分支
gh workflow run orchestration-suite.yml -f flag=false

# 只验证“真实失败沿 needs 传播”：这个 run 的结论预期是 FAILURE
gh workflow run l3-failure-semantics.yml

# L4 全矩阵语义：基础展开 / 真实单腿失败 / 256-job 上限
gh workflow run l4-matrix-semantics.yml -f mode=basic
gh workflow run l4-matrix-semantics.yml -f mode=failure
gh workflow run l4-matrix-semantics.yml -f mode=limit

# PR 按需任务：1000 任务中只选 100 个，10 个 job，900 个未选任务不生成 job
gh workflow run l4-pr-scoped-matrix.yml -f scenario=pr-impact
gh workflow run l4-pr-scoped-matrix.yml -f scenario=full

# 同一场景的 reusable 调用层级版：模块 caller → 模块内部 shards
gh workflow run l4-pr-scoped-reusable.yml -f scenario=pr-impact

# 变更驱动矩阵：共享契约变更只选择 api + web
gh workflow run orchestration-suite.yml -f level=L4 -f change_set=contracts

# 空变更集：sentinel 保证矩阵可展开，build 跳过，仍生成空发布清单
gh workflow run orchestration-suite.yml -f level=L4 -f change_set=unrelated

# 双 run 证明 concurrency：旧 run cancelled，新 run success
bash scripts/verify-concurrency.sh

# cache 三态：冷启动必须使用新 namespace，再在同一 namespace 内换 suffix
gh workflow run l6-runtime-delivery.yml -f cache_namespace=demo-001 -f cache_version=a -f expected_cache=miss
gh workflow run l6-runtime-delivery.yml -f cache_namespace=demo-001 -f cache_version=b -f expected_cache=partial
gh workflow run l6-runtime-delivery.yml -f cache_namespace=demo-001 -f cache_version=b -f expected_cache=hit
```

每次运行的 **Job Summary** 就是报告：每个用例一行 `用例 | 期望 | 实际 | 结果`。

## 分层

| 层 | 文件 | 覆盖 |
|---|---|---|
| L1 | `l1-contexts.yml` | 触发类型、`github.*` 内置变量、ref 形态、env 作用域、runner 上下文、复合 action |
| L1 | `l1-event-probe.yml` | 只有 push / PR / tag / schedule 才有的上下文（事件发生时自断言） |
| L2 | `l2-expressions.yml` | 弱类型比较、三元、`contains/startsWith/format/join/toJSON/fromJSON/hashFiles`、状态函数、脚本注入 |
| L3 | `l3-needs-outputs.yml` | `needs` / `outputs` / 跳过传播 / `continue-on-error` / 动态矩阵 |
| L3 | `l3-failure-semantics.yml` | 真实失败的传播（预期红的独立 workflow） |
| L4 | `l4-dynamic-matrix.yml` | 变更影响分析、动态/空矩阵、资源并发、fan-in 发布清单 |
| L4 | `l4-matrix-semantics.yml` | L4-01～13 全场景：展开、失败、运行时并发、互斥、分片、256 上限、特殊值 |
| L4 | `l4-pr-scoped-matrix.yml` | PR 变更驱动任务选择、依赖闭包、任务分组、稳定 required check、零 skipped 任务腿 |
| L4 | `l4-pr-scoped-reusable.yml` / `l4-pr-scoped-module.yml` | 外层模块 caller、内层动态 shard、caller/called 层级与嵌套结果验证 |
| L5 | `l5-build-target.yml` / `l5-build-unit.yml` | 矩阵调用 reusable workflow、三层嵌套 typed inputs/outputs、产物互证 |
| L5 | `l5-concurrency.yml` | 真实双 run 的并发取消验证（由 `verify-concurrency.sh` 驱动） |
| L6 | `l6-runtime-delivery.yml` | cache 三态、restore/save 拆分、job/service containers、OIDC claims |
| — | `orchestration-suite.yml` | 总入口 + 接线断言（哪层该跑、哪层该跳过、输出是否跨界） |
| — | `lint.yml` | actionlint 阻断式静态检查 |

断言基础设施：

```
scripts/lib/assert.sh              # assert_eq / assert_match / assert_contains / record / assert_finish
scripts/validate-workflows.py      # 零依赖离线自检（YAML 结构、uses/with/needs/outputs 接线）
.github/actions/assert/action.yml  # composite 版断言（顺带验证 inputs/outputs 可读）
```

## 高级范式

从“字段语义”走向“业务流水线”时，推荐阅读
[高级 Actions 编排范式](docs/advanced-orchestration-patterns.md)。核心链路是：

```text
变更集 → plan/fingerprint → 动态矩阵 → matrix × workflow_call
       → 每腿唯一 artifact → pattern 合并 → 校验并生成发布清单
```

另外两条独立链路分别验证并发取消，以及 cache / service container / OIDC。真实运行链接与结论记录在
[`docs/verification.md`](docs/verification.md)，便于区分“文档写法”和“已经跑通的语义”。

## 约定

- **用例 ID 与矩阵一一对应**（`L3-05`），失败日志和 summary 都能直接定位到设计文档里的那一行。
- **每个用例自己判定对错**，不靠人眼看日志；失败会打 `::error::` 注解并让 job 变红。
- **`record` 是观测项**：语义有争议（社区说法不一）或依赖 runner 镜像的，先记录、不判定；
  跑几次稳定后再固化成严格断言。
- **不改被测语义**：为了验证"跳过传播"之类的行为，用例会故意让 job 被跳过或让步骤失败；
  这些 job 的红色/灰色是**预期**的，整体结论看 suite 的 `report` job。

## 已知边界

- **自托管 ARC runner 目前不在线**，本套件按 hosted runner 设计；`deploy/` 与
  `docs/arc-runner-setup.md` 保留但未参与流水线，双集群相关的
  `verify-arc.yml.disabled` / `smoke.yml.disabled` 也保持停用（见下方"历史"）。
- macOS 面只覆盖 bash 能跑的部分（断言库刻意写的 bash 3.2 兼容）；Windows 未纳入。
- 分支/路径过滤（L1-01 / L1-02）无法在 workflow 内断言——"不触发"没有 run 可断言。
  `l1-event-probe.yml` 里的 `branches: [main]` 就是被观察对象：往别的分支推一次，确认没有 run 出现。

## 历史（ARC 阶段，已归档）

这个仓库最初用于验证 GitHub Actions → [ARC](https://github.com/actions/actions-runner-controller)
跨两个 k8s 集群按 `cluster:<name>` 标签路由。相关产物仍保留：

- `deploy/runner-cluster-{1,2}.yaml` —— RunnerDeployment（固定 2 副本）
- `scripts/setup-cluster.sh` —— 单集群 ARC 安装
- `docs/arc-runner-setup.md` —— 集群侧安装手册
- `.github/workflows/verify-arc.yml.disabled` / `smoke.yml.disabled` —— 停用状态

> 注意：`smoke.yml.disabled` 里的"label 路由断言"读 `${RUNNER_LABELS}`，而 runner 从不注入该变量，
> 那条断言必然失败。现在的 `l1-contexts.yml` 用 `runner.environment` 做权威判定，并把
> `RUNNER_LABELS` 缺失变成一条显式观测项（L1-20i）。
