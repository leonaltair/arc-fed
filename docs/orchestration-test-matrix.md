# GitHub Actions 编排能力测试矩阵

本文件是 `arc-fed` 从「ARC 多集群连通性验证」升级为「Actions 编排特性测试床」的设计蓝图。
目标：把社区里从初级到高级的编排用法，变成**可自动断言**的用例，跑在
`cluster-1` / `cluster-2` / `hosted` 三个执行面上，同一套语义、不同 runner，差异即证据。

---

## 1. 现状诊断

### 1.1 文件盘点

| 文件 | 作用 | 状态 |
|---|---|---|
| `.github/workflows/verify-arc.yml.disabled` | 入口，push/dispatch 触发，两个 caller job 分别委派 | **已停用**（`.disabled` 后缀，GitHub 不会加载） |
| `.github/workflows/smoke.yml.disabled` | 被调用的可复用 workflow，跑在集群 label 上 | **已停用** |
| `.github/workflows/test-artifact-cache.yml` | artifact + cache 跨 job 传递 | 启用，但覆盖窄 |
| `.github/workflows/inspect-macos-runner.yml` | hosted macOS 是否 VM 的探针 | 启用，纯信息收集 |
| `deploy/runner-cluster-{1,2}.yaml` | RunnerDeployment（固定 2 副本） | 就绪 |
| `scripts/setup-cluster.sh` | 单集群 ARC 安装（cert-manager + controller + App 凭证） | 就绪 |
| `docs/arc-runner-setup.md` | 集群侧安装手册 | 就绪 |

结论：**仓库当前处于「基础设施就绪、编排验证空白」的状态**。README 描述的入口
`verify-arc.yml` 实际不存在（只剩 `.disabled`），所以现在 push 到 `main` 什么都不会发生。

### 1.2 问题清单

按「会不会导致结论错误」排序。

**P0 — 断言本身是坏的**

1. `smoke.yml.disabled` 的「Verify label routing」读 `${RUNNER_LABELS}`。
   GitHub runner 注入的是 `RUNNER_NAME / RUNNER_OS / RUNNER_ARCH / RUNNER_TEMP /
   RUNNER_TOOL_CACHE / RUNNER_WORKSPACE / RUNNER_ENVIRONMENT / RUNNER_TRACKING_ID`，
   **没有 `RUNNER_LABELS`**。所以这条断言 100% 走 `exit 1`，恢复文件后 smoke 必红。
   替代方案（三选一）：
   - 承认 runner 不暴露 label，改为 `RUNNER_ENVIRONMENT + RUNNER_NAME` 前缀约定；
   - 在 ARC 侧给 pod 打 `cluster` 标签，workflow 里用 k8s API（`kubectl` 或
     `actions/github-script` + ARC 的 `Runner` CR）反查；
   - 由上游 caller job 通过 `with:` 把「我期望哪个 cluster」传进来，与
     `github.job`/`runner.name` 约定名对齐（弱断言，但可自动化）。

2. 两个 workflow 都 `.disabled`，等于没有任何编排验证在跑。

**P1 — 结构上限制了后续扩展**

3. 没有汇总 job。两个 caller job 各自为战，跑完无法在**一个地方**回答
   「cluster-1 和 cluster-2 是否都通过」。补 `report` job：
   `needs: [cluster-1, cluster-2]` + `if: always()` + 读 `needs.*.result`。
4. 可复用 workflow 没有 `outputs`。`smoke.yml` 只打印不返回，导致
   「跨 workflow 输出传递」这条链路完全没被测到。
5. `github.event.inputs.cluster` 与 `inputs.cluster` 混用。choice 类型两者都是
   string，无差异；但一旦加 boolean 输入就会踩坑（见 §5 坑位 3）。
6. 双集群用「两个 caller job」绕过「`matrix` 不能进 job 级 `if`」的限制 —— 这是
   正确做法，但代价是 DAG 手写。矩阵化 + 条件选择的三种正规解法见 §3 L4-06。

**P2 — 覆盖缺口与卫生问题**

7. `test-artifact-cache.yml`
   - 只验「同 run 内精确命中」，没验 `restore-keys` 分层、跨 run、分支隔离、
     `lookup-only`、`actions/cache/restore` + `save` 拆分。
   - artifact 只测单文件；v4 的「名字唯一/不可覆盖」、`pattern`、`merge-multiple`
     都没测。
   - 断言 `cache-hit == 'true'` 依赖 producer 的 post-job 保存成功；在缓存被淘汰
     （7 天未用 / 超 10 GB / 分支策略）时会假红，需要区分「环境退化」与「功能坏」。
8. `inspect-macos-runner.yml` 用 `set +e` 吞掉所有错误，探针可以接受，但没有
   「不确定」的退出码表达；`ImageVersion` / `ImageOS` 只在 hosted runner 存在，
   照搬到 self-hosted 会拿到 `<unset>`。
9. 缺 `actionlint` / 静态校验。像 `RUNNER_LABELS` 这类错误只有跑起来才发现，
   而 `actionlint` 能提前拦语法与表达式错误。
10. `permissions` 只在两个文件里收了 `contents: read`；其余 workflow 建议
    按 job 收紧，并**把「收紧是否真的生效」变成用例**（用 `gh api` 断言 403）。
11. 没有 `timeout-minutes` 的统一约定，挂死的 job 会占满 6 小时。
12. 没有负向用例（预期失败）的机制 —— 这恰恰是测 `failure()` / `always()` /
    `needs.*.result` 的前提，见 §2.4。

---

## 2. 测试床设计（harness）

### 2.1 三条铁律

1. **每个用例必须自己判定对错**，不接受「人眼看日志」。判定方式只有两种：
   `exit 1`、或写 `$GITHUB_STEP_SUMMARY` 的 PASS/FAIL 表并由汇总 job 兜底。
2. **用例 ID 与文件/步骤名一一对应**（`L1-03`），这样失败日志能直接定位到矩阵行。
3. **同一份用例跑三个执行面**：`cluster-1`、`cluster-2`、`hosted`。编排语义应当
   三面一致；不一致的地方（env vars、cache 命中、权限）本身就是最有价值的发现。

### 2.2 执行面与编号

| 面 | `runs-on` | 用途 |
|---|---|---|
| `c1` | `["self-hosted","cluster:cluster-1"]` | ARC 集群 1 |
| `c2` | `["self-hosted","cluster:cluster-2"]` | ARC 集群 2 |
| `h` | `ubuntu-latest` / `macos-latest` | hosted 对照组 |

用例 ID 规则：`L<层>-<序号>`（如 `L3-05`）；执行面在用例内部做 matrix，
不写进 ID。

### 2.3 断言基础设施（必须先做）

```
.github/actions/assert/action.yml     # composite: 断言 + 写 summary + 汇总
scripts/lib/assert.sh                 # bash: assert_eq / assert_contains / assert_fail
scripts/lib/report.sh                 # 把各步结果聚合成 markdown 表
```

`assert.sh` 的四个函数（全部在失败时 `exit 1`，并输出 `::error::` 注解）：

```bash
assert_eq      <actual> <expected>  <case-id>
assert_contains <haystack> <needle> <case-id>
assert_match   <actual> <regex>     <case-id>
assert_ends    <case-id>            # 显式失败，用于「本该失败却成功了」
```

断言信息统一格式，便于 grep：

```
[L3-05][FAIL] needs.build.outputs.flag expected 'true' actual ''
```

### 2.4 负向用例（预期失败）怎么测

这是用 CI 测 CI 最反直觉的一点：**想验证 `needs.x.result == 'failure'`，就必须真的
让上游 job 失败，而真失败会让整个 run 变红。**

三个可用解法，按推荐度：

| 方案 | 做法 | 代价 |
|---|---|---|
| A. `continue-on-error` + `outcome` 断言（步骤级） | 步骤上 `continue-on-error: true`，下一步断言 `steps.x.outcome == 'failure'` | 只能测**步骤级**失败语义，job 结果仍是 success |
| B. 独立「负向」workflow + `workflow_run` 反向断言 | 负向 workflow 故意红；第二个 workflow 用 `on.workflow_run` 读 `conclusion == 'failure'`，据此决定自己绿/红 | 需要两次 run；但能测**整条 job/DAG 的失败传播** |
| C. `act` 本地跑 | 本地 `nektos/act` 跑负向用例 | 与真 runner 有偏差，只能做语法级回归 |

建议：**步骤级用 A，job 级失败传播用 B**，且 B 只放 3–5 条核心用例（`needs` 跳过 /
`always()` / `failure()`），避免流水线长期处于「红是正常」的状态而让人麻木。

### 2.5 总入口与汇总

```
orchestration-suite.yml  (workflow_dispatch)
  inputs: surface (c1|c2|h|all) / level (L1..L6|all) / scenario (可选, 单条重跑)
  jobs:
    l1 / l2 / l3 / l4 / l5 / l6   -> uses: ./.github/workflows/l<N>-*.yml  (可复用)
    report                        -> needs: [l1..l6], if: always(), 输出总表 + 失败即 exit 1
```

汇总表样式（写进 `$GITHUB_STEP_SUMMARY`，也可作为 PR comment 的素材）：

| 用例 | 执行面 | 期望 | 实际 | 结果 |
|---|---|---|---|---|
| L1-03 | c1 | `workflow_dispatch` 时为 true | true | PASS |

---

## 3. 能力矩阵

图例：**可测性** = 在本仓库（2×ARC + hosted）能否稳定断言。
`✅` 可稳定断言 / `⚠️` 能测但有外部依赖 / `🔬` 只能记录事实、不宜做门禁。

### L1 触发与内置变量（`if` + `github.*`）

| ID | 场景 | 关键写法 | 断言点 | 注意 |
|---|---|---|---|---|
| L1-01 | 分支过滤 | `on.push.branches: [main, 'release/**']` | 非匹配分支不产生 run | 用两次提交验证 |
| L1-02 | 路径过滤 | `on.push.paths` / `paths-ignore` | 只改 docs 不触发 | `paths` 与 `paths-ignore` 不能同时用 |
| L1-03 | dispatch 触发判定 | `if: github.event_name == 'workflow_dispatch'` | 手动触发为 true，push 为 false | |
| L1-04 | 输入类型 | `type: boolean / choice / string / environment` | `inputs.flag` 是 bool，`github.event.inputs.flag` 是 `'true'` 字符串 | **最大坑**，见 §5-03 |
| L1-05 | 输入给 `if` | `if: inputs.deploy == true` | 不加 `${{ }}` 也可，类型守恒 | 写成 `== 'true'` 反而错 |
| L1-06 | tag / 分支类型 | `github.ref_type == 'tag'`、`startsWith(github.ref,'refs/tags/v')` | tag push 为 true | |
| L1-07 | `ref_name` vs `head_ref` | `github.ref_name`（`main`）vs `github.head_ref`（PR 源分支） | PR 事件下两者不同 | `base_ref` 仅 PR 有值 |
| L1-08 | PR 动作 | `github.event.action in ['opened','synchronize']` | 仅预期动作触发 | |
| L1-09 | 草稿跳过 | `github.event.pull_request.draft == false` | draft PR 跳过 job | 需 PR 环境 |
| L1-10 | 标签门禁 | `contains(github.event.pull_request.labels.*.name,'ci:run')` | 无标签时不跑 | `labels.*.name` 是数组展开，经典用法 |
| L1-11 | 触发者 | `github.actor` vs `github.triggering_actor` | rerun 时两者可能不同 | |
| L1-12 | 定时 | `on.schedule: cron`（UTC） | `github.event.schedule` 等于 cron 串 | 最小 5 分钟，最短验证要等 |
| L1-13 | 链式触发 | `on.workflow_run: workflows: [...] types: [completed]` | `github.event.workflow_run.conclusion` | 权限下降，secrets 不可用 |
| L1-14 | 外部事件 | `repository_dispatch` / `workflow_dispatch` via `gh api` | `github.event.client_payload` 可读 | 需 token |
| L1-15 | 合并队列 | `on.merge_group` | 事件名与 `github.ref` 形态 | 需开启 merge queue |
| L1-16 | 事件 `paths` + 变量组合 | `if: github.event_name == 'push' && github.ref == 'refs/heads/main'` | 复合条件 | `&&` 优先级高于 `\|\|` |
| L1-17 | job 级 `if` 的上下文边界 | `if: env.X == 'y'`、`if: secrets.X != ''` | **必然报错/为空** | job 级 `if` 不支持 `env`/`secrets`，要用 `vars` 或前置 job 输出 |
| L1-18 | 空值语义 | `if: github.event.inputs.optional != ''` | 未填为 `''` | 未定义同样求值为 `''` |

### L2 表达式与函数

| ID | 场景 | 关键写法 | 断言点 |
|---|---|---|---|
| L2-01 | 比较运算符 | `== != < > <= >=` | `'10' > '9'` 为 **false**（两侧都像字符串时按字典序）→ 必须 `fromJSON` 转数字 |
| L2-02 | 逻辑与三元 | `cond && 'a' \|\| 'b'` | 三元模拟；注意 `'false'` 是真值 |
| L2-03 | `contains` | 数组 vs 子串两种语义 | `contains(github.event.issue.labels.*.name,'bug')` |
| L2-04 | `startsWith/endsWith` | 路径/分支前缀 | |
| L2-05 | `format` | 拼 `runs-on` JSON（本仓库已用） | `runs-on: ${{ fromJSON(format('["self-hosted","cluster:{0}"]', inputs.cluster)) }}` |
| L2-06 | `join` / `toJSON` / `fromJSON` | 数组 ⇄ 字符串、对象 ⇄ JSON | 动态 matrix 的前置技能 |
| L2-07 | `hashFiles` | `hashFiles('**/package-lock.json')` | 必须先 checkout，否则空串；glob 相对 workspace |
| L2-08 | 状态函数 | `success() failure() always() cancelled()` | job 与 step 两个层级语义不同 |
| L2-09 | 大小写语义（**已实测**） | `'True' == 'true'` 为 **true** | 相等比较**忽略大小写**；关系比较（`>` `<`）才是逐字符比较，`'10' > '9'` 为 false |
| L2-10 | 脚本注入 | `run: echo "${{ github.event.pull_request.title }}"` | **不安全**；应 `env:` 中转后再 `$VAR` |
| L2-11 | `${{ }}` 的位置差异 | `if:` 里不需要、`run:` 里必须；`env`/`with` 里是编译期替换 | 混用会出现字面量未被替换 |
| L2-12 | 多行/引号 | `run: \|` 与 `${{ }}` 并存 | `$` 被 shell 吃掉的情况 |

### L3 依赖与输出（`needs` / `outputs`）—— 用户最关心的核心

| ID | 场景 | 关键写法 | 断言点 |
|---|---|---|---|
| L3-01 | 最简输出传递 | `echo "flag=true" >> $GITHUB_OUTPUT` + `job.outputs` | 下游拿到 `'true'` |
| L3-02 | 输出恒为字符串 | `outputs: { n: ${{ steps.s.outputs.n }} }` | 输出确实是字符串（`toJSON` 带引号）；但 `'1' == 1` 会隐式转换变成 **true**，别把"字符串"误解成"比较必错"；真正的陷阱是真值性（见 L3-03） |
| L3-03 | 用输出控制下游 `if` | `if: needs.build.outputs.flag == 'true'` | 本仓库缺的正是这条 |
| L3-04 | 多上游聚合 | `needs: [a, b]`，`if: needs.a.result=='success' && needs.b.result=='success'` | 结果枚举 `success/failure/cancelled/skipped` |
| L3-05 | 跳过传播 | 上游 `if: false` → 下游默认 skipped | 下游不出现在 run 里（灰）而非失败 |
| L3-06 | 强制下游运行 | `if: always()` | 上游失败**和取消**都会跑 |
| L3-07 | 只在失败时跑 | `if: failure()` | 通知/回滚类 |
| L3-08 | 取消语义 | `if: !cancelled()` | 比 `always()` 更精确（不跑已取消的 run） |
| L3-09 | 步骤级失败但 job 绿 | `continue-on-error: true`，`steps.x.outcome=='failure'`、`steps.x.conclusion=='success'` | `outcome` 与 `conclusion` 必须区分 |
| L3-10 | job 级 `continue-on-error` | 失败 job 的 `needs.x.result` 变 `success` | 与 L3-09 的差异点 |
| L3-11 | 多行输出 | heredoc 写 `$GITHUB_OUTPUT`（`<<EOF`） | 换行丢失是最常见的输出 bug |
| L3-12 | JSON 结构化输出 | `toJSON(...)` → 下游 `fromJSON(...)` | 承载数组/对象、驱动动态 matrix |
| L3-13 | 输出默认值 | `${{ needs.x.outputs.y \|\| 'default' }}` | 空串走兜底 |
| L3-14 | 上游被跳过时的输出 | 未执行步骤无输出 | 空串，非报错 |
| L3-15 | secret 不能经输出传递 | 输出 secret 会变空/被屏蔽 | 需用环境或 OIDC 替代 |
| L3-16 | 输出体积边界 | 大量数据塞 output | 🔬 观察上限，不宜做门禁 |
| L3-17 | 跨 workflow 输出 | `workflow_call.outputs` ← 被调 job 的 `outputs` | 本仓库 `smoke.yml` 未实现 |
| L3-18 | 动态 DAG | setup job 算出 `matrix`，下游 `fromJSON` | 与 L4-07 配合 |

### L4 矩阵与动态编排

> **逐条场景说明、实现落点、断言方式和真实 run 链接统一见
> [`l4-matrix-scenarios.md`](l4-matrix-scenarios.md)。** 下表是能力索引，不再单独代表验证状态。

| ID | 场景 | 关键写法 | 断言点 |
|---|---|---|---|
| L4-01 | 基础笛卡尔积 | `matrix: { os: [...], node: [...] }` | 组合数正确 |
| L4-02 | `include` 追加 | `include: [{os: x, extra: y}]` | 只增不改；增加新键会新增 job |
| L4-03 | `exclude` 剔除 | `exclude: [{os: a, node: b}]` | 组合消失 |
| L4-04 | `fail-fast` | `false` 时其它腿继续 | API 断言 bad=failure、good=success；run 由实验性 COE 保持绿色 |
| L4-05 | `max-parallel` | 并发上限 | Jobs API 时间戳计算实际最大重叠数 ≤2 |
| L4-06 | **`matrix` 不能进 job 级 `if`** | 三种正规解法：①拆 job（本仓库做法）②放进可复用 workflow 内部 ③用 include 的 flag + **步骤级** `if` | 报错文本可作断言 |
| L4-07 | 动态矩阵 | `matrix: ${{ fromJSON(needs.setup.outputs.matrix) }}` | 空数组不创建 leg；本例 reusable 调用实测 run 为 failure，需 sentinel + 条件跳过 |
| L4-08 | 矩阵 × 可复用 workflow | `strategy.matrix` + `uses:` | 合法且常用 |
| L4-09 | 矩阵 × `concurrency` | `concurrency: group: ${{ matrix.os }}` | 同组两腿 API 时间区间不重叠；异组独立 |
| L4-10 | 分片 | `strategy.job-index` / `job-total` | 分片不重不漏 |
| L4-11 | 矩阵上限 | 256 job/run | 真实展开 256 腿；API 断言索引 0～255 全成功 |
| L4-12 | 特殊值 | 含空格/冒号/中文的 matrix 值 | 进程值、API job name、动态 `runs-on` labels 均保持 |
| L4-13 | 每腿独立失败 | 一腿失败不影响其它腿的**执行**（但影响整体结论） | 配合 `fail-fast: false` |
| L4-14 | PR 按需任务矩阵 | plan 先计算变更影响与依赖闭包，再动态展开分组任务 | 1000 中选中 100 仅生成 10 job；900 未选任务 0 skipped job；稳定 required report。详见 [`pr-scoped-matrix.md`](pr-scoped-matrix.md) |
| L4-15 | PR 模块 × reusable 层级 | 外层 matrix 每模块 `uses`，callee 内再动态拆 shard | Jobs API 验证 `scoped/<module> / <shard>` 调用层级与嵌套产物全集。详见 [`pr-scoped-reusable-hierarchy.md`](pr-scoped-reusable-hierarchy.md) |

### L5 复用与并发

| ID | 场景 | 关键写法 | 断言点 |
|---|---|---|---|
| L5-01 | 可复用 workflow 输入 | `workflow_call.inputs` 的 `type/required/default` | 缺省与必填的行为 |
| L5-02 | 可复用 workflow 输出 | `outputs.<name>.value: ${{ jobs.j.outputs.x }}` | 调用方通过 `needs` 拿到 |
| L5-03 | secret 传递 | `secrets: inherit` vs 显式 | 未声明即不可见 |
| L5-04 | 嵌套层级 | 最多 4 层（顶层 + 3 层调用） | 超额报错可断言 |
| L5-05 | 单文件调用上限 | 20 个唯一可复用 workflow | 🔬 |
| L5-06 | 权限传递 | 被调 workflow 的 `permissions` 不能高于调用方 | 越权被拒 |
| L5-07 | composite action | `inputs/outputs/shell` 必填；内部 `if` | 与 reusable workflow 的可测边界差异 |
| L5-08 | composite 拿不到 secret 上下文 | 必须经 `inputs` 传 | 报错/空值 |
| L5-09 | workflow 级并发 | `group: ${{ github.workflow }}-${{ github.ref }}` + `cancel-in-progress` | 旧 run 被执行取消 |
| L5-10 | job 级并发 | `jobs.<id>.concurrency` | 只互斥该 job |
| L5-11 | 并发组排队 | 同组最多 1 running + 1 pending | 🔬 观察 pending 被顶掉 |
| L5-12 | 可复用 workflow 里能否声明 `concurrency` | 官方语义边界**待实测**（社区做法是在 caller job 上设） | 这正是本仓库该回答的问题 |
| L5-13 | `workflow_run` 链 | 上游完成后触发下游 | 权限/secrets 受限 |
| L5-14 | 幂等与重跑 | `github.run_attempt` 递增，`run_id` 不变 | 重跑复用同一 run |
| L5-15 | 动态 `runs-on` | labels 数组、`group:` 跑组、`fromJSON` 构造 | ARC label 路由即在此层 |

### L6 环境 / 权限 / 可观测 / 交付

| ID | 场景 | 关键写法 | 断言点 |
|---|---|---|---|
| L6-01 | environment 保护 | `environment: prod` + required reviewers | job 挂起等审批 |
| L6-02 | environment 专属 secret | 仅在 `environment` 声明后可见 | 无声明则为空 |
| L6-03 | environment URL | `environment.url` | UI 出现链接 |
| L6-04 | 权限最小化 | job 级 `permissions: contents: read` | 用 `gh api` 探测写操作 403 |
| L6-05 | 默认权限收紧 | 仓库级 read-only 默认 | fork PR 只读 |
| L6-06 | OIDC | `id-token: write` + 云 STS | ⚠️ 需云侧资源 |
| L6-07 | `pull_request_target` 风险 | fork 代码 + 写权限 + secrets | 🔬 安全教育用例，别真跑恶意代码 |
| L6-08 | artifact v4 | 名字唯一、不可覆盖、`pattern`/`merge-multiple` | 重复上传应失败 |
| L6-09 | cache 分层 | 主 key + `restore-keys` 前缀 | 部分命中（`cache-hit != 'true'` 但目录非空） |
| L6-10 | cache 分支隔离 | 跨分支同 key 不命中 | 需多分支 |
| L6-11 | restore/save 拆分 | `actions/cache/restore` + `cache/save` + `if:` | 条件保存 |
| L6-12 | job container | `container: image/with/options` | 容器内 runner 环境差异 |
| L6-13 | service containers | DB + health-check | 端口映射 |
| L6-14 | step summary | `>> $GITHUB_STEP_SUMMARY` | markdown 渲染 |
| L6-15 | 注解与掩码 | `::error::` `::warning::` `::notice::` `::add-mask::` `::group::` | UI 呈现 |
| L6-16 | 调试开关 | `ACTIONS_STEP_DEBUG` / `ACTIONS_RUNNER_DEBUG` | 🔬 |
| L6-17 | 超时与重试 | `timeout-minutes`、第三方 `retry` action | 超时确实 kill |
| L6-18 | 重跑一致性 | `run_attempt` 变化对 cache/artifact 的影响 | |

---

## 4. 上下文可用性速查

「哪个位置能用哪个 context」是 `if` 写错的第一大原因。下表用于自查（以官方文档为准，
本仓库逐条实测）。

| context | job 级 `if` | `runs-on` | `concurrency` | `job.env` | `steps.if` | `run/with` | `matrix` |
|---|---|---|---|---|---|---|---|
| `github` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `needs` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `vars` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `inputs` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `matrix` / `strategy` | ❌ | ✅ | ✅ | ✅ | ✅ | ✅ | — |
| `env` | ❌ | ❌ | ❌ | ⚠️ | ✅ | ✅ | ❌ |
| `secrets` | ❌ | ❌ | ❌ | ✅ | ❌ | ✅ | ❌ |
| `steps` | ❌ | ❌ | ❌ | ❌ | ✅ | ✅ | ❌ |
| `job`(`job.status`) | ❌ | ❌ | ❌ | ❌ | ✅ | ✅ | ❌ |
| `runner` | ❌ | ❌ | ❌ | ❌ | ✅ | ✅ | ❌ |

两个高频结论：

- **job 级 `if` 看不到 `matrix`、`env`、`secrets`** —— 想用它们做条件，必须换成
  `vars`、`needs.<job>.outputs`，或者把条件下沉到步骤级。
- **`runs-on` 看不到 `env`** —— 想按环境切 runner，用 `vars` 或 `inputs`。

---

## 5. 坑位 Top 20（社区高频）

1. **`'false'` 是真值**：`if: needs.x.outputs.enabled` 永远为真，必须 `== 'true'`。
2. **job 级 `if` 的 `env`/`secrets` 不可用**，写了不报错、悄悄变空 → 误判为「条件不成立」。
3. **`inputs` vs `github.event.inputs`**：boolean 输入前者是 bool、后者是字符串 `'true'`；
   `choice` 两者都是 string；`environment` 输入是环境名。
4. **`matrix` 不能进 job 级 `if`**（本仓库 README 已记录）。
5. **上游 skipped → 下游默认 skipped**，这不是失败，重试也不会变绿；要跑就得 `always()`。
6. **`always()` 在 run 被取消时也会跑**，清理类 job 应写 `if: !cancelled()`。
7. **job output 恒为字符串**；但和数字比较时会隐式转换，所以 `'1' == 1` 是 **true** —— 真正该防的是
   把输出直接当条件用（`'false'`、`'0'` 都是真值）。
8. **`continue-on-error` 改动的是 `conclusion`，不是 `outcome`**；步骤级与 job 级效果不同。
9. **缓存跨分支不命中**，`restore-keys` 只做前缀匹配、不做模糊匹配。
10. **cache 会被淘汰**（7 天未用 / 仓库超 10 GB），把「命中」当门禁会间歇性假红。
11. **artifact v4 名字唯一**，矩阵里并发上传同名会冲突；下载要用 `pattern` + `merge-multiple`。
12. **`paths` 与 `paths-ignore` 不能同时写**。
13. **`pull_request_target` + 无脑 checkout PR 代码 = 泄漏 secrets**。
14. **`${{ github.event.* }}` 直接进 `run:` 会被 shell 注入**（标题里塞 `"; rm -rf`）。
15. **`hashFiles` 在没 checkout 时返回空串**，缓存 key 变常量 → 永远命中旧缓存。
16. **表达式弱类型**，`'10' > '9'` 为 false；比较数字先 `fromJSON`。
17. **`workflow_call` 嵌套超 4 层**直接报错；一个文件最多调 20 个唯一可复用 workflow。
18. **被调 workflow 的 `permissions` 不能超过调用方**，否则被静默降级。
19. **`schedule` 是 UTC**，且繁忙时段会延迟；别用它断言「准时」。
20. **self-hosted runner 需要较新版本**才支持 `upload-artifact@v4` / `cache@v4` 的新后端，
    ARC 镜像过旧会报协议不兼容。
21. **状态函数只能出现在 `if:` 里**（实测）：`${{ success() }}` / `failure()` / `always()` /
    `cancelled()` 写进 `env:` 或 `run:` 会让 workflow **解析失败**，dispatch 直接返回
    422 `Unrecognized function: 'success'`，而不是运行时才报错。要观测它们的取值，只能看
    "步骤是否被执行"（见 `l2-expressions.yml` 的 marker 写法）。
22. **`type: environment` 输入的 `default` 会在调度时校验环境是否存在**（实测）：仓库里没有
    该环境时 dispatch 直接 422 `Provided environment 'staging' does not exist`。要么先创建
    环境，要么别给默认值。
23. **dispatch 时 GitHub 会一次性解析整条可复用 workflow 链**：被调 workflow 里任何一处语法/
    表达式错误，都会让**入口** workflow 的 dispatch 失败（错误消息里会带上被调文件的行号），
    所以"入口能跑"等于"整条链路都通过了校验"。
24. **字符串相等比较忽略大小写**（实测）：`'True' == 'true'` 为 **true**；但关系运算符是逐字符
    比较，`'10' > '9'` 为 **false**。这两条方向相反，最容易记混。
25. **未提供的输入，`toJSON()` 出来是字面量 `null`**（实测）：不是空串、也不是 `""`，所以
    `assert_match '^".*"$'` 会失配；未提供的 `environment` 输入就是这种情况。
26. **`success()` / `failure()` 是"这个 job 截至目前"的状态**：同一个 job 里只要前面有一条断言
    失败，`success()` 立刻变假。所以测状态函数要单独开一个 job，否则断言失败会互相污染。
27. **静态检查与运行时不一致的两处**（实测）：`github.event.inputs.<未声明的键>` 运行时求值为
    空串，但 actionlint 会报 `property ... is not defined`；`if: false` 运行时就是"永远跳过"，
    但 actionlint 的 `if-cond` 判它无用。想同时让两边满意，前者改用 `toJSON(...)` 断言键不存在，
    后者用一个引用 `inputs` 的恒假条件。
28. **artifact 的归档根由 path 的 least common ancestor 决定**（实测）：上传 `delivery/` 后归档内是
    `api.json`，不是 `delivery/api.json`；单个下载和 `merge-multiple` 都遵循这个结构。
29. **job container 与 service container 用服务名通信**（实测）：job 在 container 中时通过
    `redis:6379`，不是 `127.0.0.1:6379`；后者是 job 直接跑在 runner、显式映射端口时的方式。
    service 健康检查通过不代表 localhost 地址也可用。
30. **OIDC `sub` 不应假设永远是旧式 `repo:owner/name:...`**（实测）：也可能包含仓库/所有者数字
    ID。信任策略优先使用结构化的 `repository`、`repository_id`、`ref`、`job_workflow_ref` 等 claims，
    或明确配置 subject claim 模板。
31. **matrix reusable workflow 的 outputs 不是可靠的聚合通道**：每条腿独立执行，不能把“最后完成的
    那条腿”当作汇总者。需要全集结果时，每腿写唯一 artifact，再由单一 fan-in job 校验与归并。
32. **空矩阵不等于安全的 no-op**（实测）：`include: []` 不创建 build leg，fan-in 也能成功，但本例
    被调 reusable workflow 的最终结果仍为 `failure`，caller 收到的 outputs 全为空。空计划应注入
    sentinel 保证矩阵可展开，再用 `if: needs.plan.outputs.count != '0'` 跳过 build。
33. **restore-keys 存在时，换 key suffix 不能制造 cold miss**（实测）：只要前缀下已有 cache，结果就是
    partial。验证 miss 必须换 restore 前缀 namespace；partial / hit 则在同一 namespace 内重放。

---

## 6. 路线图（含当前状态）

| 阶段 | 内容 | 状态 |
|---|---|---|
| **P0 修复** | 断掉错误的 `RUNNER_LABELS` 断言、补汇总/接线断言、加离线结构自检 + actionlint | ✅ 已完成（ARC 按实际情况下线，见 §7） |
| **P1 核心** | L1 + L2 + L3（`if` 与 `needs/outputs` 全量） | ✅ 已完成 |
| **P2 编排** | L4 + L5（矩阵、动态矩阵、复用、并发） | ✅ 核心业务链路已落地：变更驱动矩阵、矩阵 × 嵌套 reusable、双 run 并发取消 |
| **P3 交付** | L6（environment/permissions/artifact/cache/container） | ✅ 部分：artifact fan-in、cache 三态、job/service containers、OIDC；environment 审批与云端角色映射需外部资源 |
| **P4 常驻** | `schedule` 每日回归 + PR 触发 + 结果写 issue | ⏳ 待做 |

已落地目录：

```
.github/workflows/
  orchestration-suite.yml       # 总入口 + 接线断言（level / surface / flag）
  l1-contexts.yml               # L1 可复用
  l1-event-probe.yml            # 事件发生时自断言（push / PR / tag / schedule）
  l2-expressions.yml            # L2 可复用
  l3-needs-outputs.yml          # L3 可复用（DAG + 输出 + 跳过传播 + 动态矩阵）
  l3-failure-semantics.yml      # L3 负向（预期红的独立 workflow）
  l4-dynamic-matrix.yml         # 变更驱动矩阵 + artifact fan-in + 发布清单
  l4-matrix-semantics.yml       # L4-01～13：静态展开、失败、互斥、分片、上限、特殊值
  l4-pr-scoped-matrix.yml       # L4-14：PR 按需选择、依赖闭包、任务分组、稳定 required check
  l4-pr-scoped-reusable.yml     # L4-15 caller：模块矩阵 × workflow_call
  l4-pr-scoped-module.yml       # L4-15 callee：模块内 prepare → 动态 shards
  l5-build-target.yml           # 中层 reusable：嵌套输出与产物互证
  l5-build-unit.yml             # 底层 reusable：typed contract + 唯一 artifact
  l5-concurrency.yml            # 独立双 run 并发实验
  l6-runtime-delivery.yml       # cache 三态、服务容器、OIDC
  lint.yml                      # actionlint
.github/actions/assert/action.yml
scripts/lib/assert.sh
scripts/validate-workflows.py
```

---

## 7. 决策记录（原「待确认」已定）

| 问题 | 决定 | 影响 |
|---|---|---|
| 双集群 ARC 是否在线 | **不在线**，按"自定义 runner 不存在"处理 | 套件只跑 hosted（`ubuntu` 默认，`macos` 可选）；`deploy/` 与 ARC 文档保留但不参与流水线；`verify-arc.yml.disabled` / `smoke.yml.disabled` 保持停用 |
| 执行面 | 用 **OS 面**替代集群面（ubuntu / macos） | 同一套语义换镜像跑，仍能暴露环境差异；Windows 因断言库是 bash 而排除 |
| 断言口径 | **混合**：L1–L4 严格断言，L6 与语义有争议项用 `record` | `record` 结果稳定后再固化为断言 |
| 失败传播怎么测 | `continue-on-error` 只能测步骤级；真实失败用独立 workflow `l3-failure-semantics.yml` | 该 workflow 的 run 结论预期为 FAILURE，不进 suite |
| 矩阵结果是否回写 PR | 暂不做 | P4 再议，需要 `pull-requests: write` |

---

## 8. 实施状态：用例 ID → 落点

| 用例段 | 落点 | 说明 |
|---|---|---|
| L1-01 / 02 | `l1-event-probe.yml` 的触发器 + 文档 | 「不触发」没有 run 可断言，只能人工确认一次 |
| L1-03 / 06 / 07 / 11 / 16 / 17 / 18 | `l1-contexts.yml: contexts` / `orchestration-suite.yml: dispatch_inputs` | dispatch 下可观测的 `github.*` 与空值语义 |
| L1-04 / 05 | `orchestration-suite.yml: dispatch_inputs` + `flag_true` / `flag_false` | 输入类型守恒 + job 级布尔门控（报告断言哪条分支该跑） |
| L1-08 / 09 / 10 / 12 | `l1-event-probe.yml` | 只在 PR / schedule 事件下有值 |
| L1-19 / 20 / 21 / 23 | `l1-contexts.yml: env_scope` / `runner_facts` / `composite_probe` | 新增编号：env 作用域、runner 上下文、reusable 里的怪癖、复合 action |
| L1-24 / 25 / 26 | `l1-contexts.yml: contexts` | 新增编号：`workflow_call` 输入类型、原始 dispatch 载荷可见性、`env` 上下文不含进程环境变量 |
| L2-01 … L2-13 | `l2-expressions.yml` | 全部落为 env 中转 + 字符串比较 |
| L3-01 … L3-14 / L3-18 | `l3-needs-outputs.yml` | 含「跳过传播」「`continue-on-error` 两层语义」「动态矩阵」 |
| L3-15 / 16 | 未实现 | secret 不能经输出传递、输出体积上限：需要额外资源，留到 P3 |
| L3-17 | `orchestration-suite.yml: report` | 跨 workflow 输出（`flag` / `multi` / `json` / `empty`） |
| L3-N01 … N06 | `l3-failure-semantics.yml` | 真实失败传播，预期红 |
| L4-07 | `l3-needs-outputs.yml: setup_matrix → fanout` + `l4-dynamic-matrix.yml` | 最小动态矩阵之外，新增变更影响分析、依赖扩散、异构 include 和空矩阵 |
| L4-01 … L4-13 | `l4-matrix-semantics.yml` + `l4-dynamic-matrix.yml` | 全量落点与真实 run 逐条见 [`l4-matrix-scenarios.md`](l4-matrix-scenarios.md) |
| L4-04 / 05 / 08 | `l4-dynamic-matrix.yml: build` | `fail-fast: false`、`max-parallel: 2`、矩阵调用 reusable workflow |
| L5-01 / 02 / 04 | `l5-build-target.yml` / `l5-build-unit.yml` | typed inputs、跨三层 outputs，digest 与 artifact 内容互证 |
| L5-09 | `orchestration-suite.yml` + `l5-concurrency.yml` | 前者演示入口互斥；后者由 `verify-concurrency.sh` 严格断言旧取消、新成功 |
| L6-08 | `l5-build-unit.yml` + `l4-dynamic-matrix.yml: report` | 唯一 artifact 名、`pattern` / `merge-multiple`、fan-in 完整性校验 |
| L6-09 / 11 | `l6-runtime-delivery.yml: cache` | miss / partial / hit 三态与 restore/save 条件保存 |
| L6-12 / 13 | `l6-runtime-delivery.yml: integration` | Node job container 对 Redis service 做真实 SET/GET |
| L6-06 | `l6-runtime-delivery.yml: oidc` | 请求真实 OIDC token 并断言云信任所需 claims；不宣称已验证云角色映射 |

业务侧“为什么这样用”与反模式见 [`advanced-orchestration-patterns.md`](advanced-orchestration-patterns.md)，
真实 run 链接见 [`verification.md`](verification.md)。

