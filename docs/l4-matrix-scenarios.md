# L4 矩阵与动态编排：场景、实现、断言一一对应

本文是 [`orchestration-test-matrix.md`](orchestration-test-matrix.md) 中 **L4-01～L4-13** 的逐条说明。
这里区分两类验证：

- **展开验证**：实际产生了哪些 matrix leg、每个腿收到什么值；
- **运行时验证**：通过 Jobs API 检查 job 的真实结果、开始/结束时间、名称和 runner 标签，而不是只看 YAML。

## 验证入口与覆盖索引

```bash
# L4-01/02/03/05/06/09/10/12
gh workflow run l4-matrix-semantics.yml -f mode=basic

# L4-04/13：坏腿真实失败，但 run 总结论应为 success
gh workflow run l4-matrix-semantics.yml -f mode=failure

# L4-11：真实展开并完成 256 个 job
gh workflow run l4-matrix-semantics.yml -f mode=limit

# L4-07/08：业务动态矩阵与 reusable workflow 链
gh workflow run orchestration-suite.yml -f level=L4 -f change_set=all
```

| ID | 解决的问题 | Workflow / job | 严格断言 | 验证组 |
|---|---|---|---|---|
| L4-01 | 多 OS × 多运行时如何全覆盖 | `l4-matrix-semantics.yml: cartesian` | 恰好产生 2×2=4 个组合 | [basic][run-basic] |
| L4-02 | 如何补充单个特殊组合 | `include` | 原组合被增补、新组合被追加，总计 3 腿 | [basic][run-basic] |
| L4-03 | 如何剔除不支持的组合 | `exclude` | 4 个笛卡尔组合中恰好剔除 ubuntu/20 | [basic][run-basic] |
| L4-04 | 一个测试腿失败时如何保留其它结果 | `failure_matrix` | bad 真失败，good-1/2 仍成功 | [failure][run-failure] |
| L4-05 | 如何限制资源并发 | `parallel` + `runtime_report` | API 时间戳计算最大重叠数 ≤2 | [basic][run-basic] |
| L4-06 | 为什么不能写 job 级 `if: matrix...` | 负向 fixture + `conditional` | actionlint 拒绝；步骤级 enabled/disabled 正确 | [lint][run-lint] / [basic][run-basic] |
| L4-07 | 如何由上游数据决定矩阵，以及空计划怎么办 | `l4-dynamic-matrix.yml: plan/build` | all/contracts/docs/unrelated 分支与空计划输出 | 动态矩阵各 run，见 §7 |
| L4-08 | 如何复用每个矩阵腿的构建契约 | `l4-dynamic-matrix.yml: build` | 矩阵调用 reusable 全成功，三层输出与产物互证 | [dynamic-all][run-dynamic-all] |
| L4-09 | 同一业务资源如何避免矩阵腿互相抢占 | `concurrency` + `runtime_report` | 同 lane 两腿时间不重叠，不同 lane 分组独立 | [basic][run-basic] |
| L4-10 | 大量测试如何分片且不重不漏 | `sharding` | 3 个 shard 合并后恰好覆盖 0～9 | [basic][run-basic] |
| L4-11 | 矩阵最多能展开多少 job | `limit` + `limit_report` | API 中恰好 256 腿，索引 0～255 全成功 | [limit][run-limit] |
| L4-12 | 空格、冒号、中文是否会破坏值/job 名称 | `special` + `runtime_report` | 进程值、API name、runs-on labels 全部保持 | [basic][run-basic] |
| L4-13 | 单腿失败是否阻断其它腿执行 | `failure_matrix` | 两条腿成功、一条腿真实失败，run 仍可控 | [failure][run-failure] |

---

## L4-01 基础笛卡尔积

**业务场景**：项目需要覆盖 Ubuntu/macOS 和 Node 20/22，所有支持组合都要执行。

```yaml
strategy:
  matrix:
    os: [ubuntu, macos]
    node: [20, 22]
```

**落点**：`l4-matrix-semantics.yml` 的 `cartesian`。

**如何验证**：每个组合写一个唯一 marker artifact；汇总 job 下载后，要求文件集合恰好为：

```text
ubuntu/20  ubuntu/22  macos/20  macos/22
```

不是仅断言 `matrix` 配置存在，也不是只数成功日志。少一个、多一个、名称错误都会失败。
这里的 `os` 是用于验证展开的标签，四个腿统一运行在 Ubuntu 以降低实验成本；真正的 macOS runner
执行面由 [L4-07 的 macOS 动态交付 run][run-dynamic-macos] 验证。

## L4-02 `include`：增补已有组合与追加新组合

**业务场景**：多数组合使用默认配置，但 ubuntu/20 需要 pnpm，另有一个 macOS 特殊构建。

```yaml
matrix:
  os: [ubuntu]
  node: [20, 22]
  include:
    - os: ubuntu
      node: 20
      tool: pnpm   # 能合入原组合：增补 tool
    - os: macos
      node: 22
      tool: npm    # 无法合入原组合：追加一腿
```

**落点与断言**：`include` job；总计 3 腿，并分别断言：

- ubuntu/20 → `tool=pnpm`；
- ubuntu/22 → `tool=`；
- macos/22 → `tool=npm`。

因此这里的“include”不是简单地向数组 push，也不是无条件覆盖原值。

## L4-03 `exclude`：剔除不支持组合

**业务场景**：平台与运行时做笛卡尔积，但 ubuntu/20 不受支持。

```yaml
matrix:
  os: [ubuntu, macos]
  node: [20, 22]
  exclude:
    - os: ubuntu
      node: 20
```

**落点与断言**：`exclude` job；汇总结果必须恰好是 ubuntu/22、macos/20、macos/22。
被剔除的组合没有 marker，也不会被误算成失败。

## L4-04 `fail-fast: false`：保留其它腿的诊断结果

**业务场景**：多平台测试中，一个平台失败时，仍需要其它平台的结果来判断问题是共性还是平台特有。

**落点**：`failure_matrix`，三个腿为 bad、good-1、good-2。

**如何验证**：

- bad 的步骤真实 `exit 1`；
- Jobs API 必须显示 bad=`failure`；
- good-1、good-2 必须都是 `success`，且完成 marker 存在；
- `fail-fast: false` 保证坏腿不会提前取消好腿。

job 级 `continue-on-error: true` 只是为了让这个负向实验的 run 保持绿色；它不改变 API 中 bad 腿的
真实 `failure`。业务流水线是否容忍失败，应按交付风险另行决定。

## L4-05 `max-parallel`：运行时并发上限

**业务场景**：矩阵可以并行，但测试许可证、数据库或自托管 runner 容量最多允许两个任务同时运行。

```yaml
strategy:
  max-parallel: 2
  matrix:
    lane: [1, 2, 3, 4]
```

**落点**：`parallel` 和 `runtime_report`。

**如何验证**：四个腿分别占用一段时间，汇总 job 读取 Jobs API 的 `started_at/completed_at`，计算任意
时刻的最大重叠数，要求 **≤2**。这验证的是上限；GitHub 因调度原因让并发数暂时小于 2 也是合法的，
不能要求永远恰好为 2。

## L4-06 为什么 `matrix` 不能用于 job 级 `if`

**业务场景**：只想执行满足某个 matrix 值的腿。直观写法是在 job 上写 `if: matrix.os == 'ubuntu'`，
但 matrix 展开与 job 条件求值的阶段不同，这个上下文在 job 级 `if` 不可用。

**负向验证**：

- `examples/workflow-fixtures/l4-06-job-if-invalid.yml` 故意保留非法写法；
- 文件放在 `.github/workflows` 外，不会被 GitHub 加载；
- lint job 要求 actionlint **必须拒绝**该文件，若意外通过则 lint 失败。

**三种正规替代方案**：

1. 用 `inputs` / `needs.outputs` 在 matrix 之前做 job 门控，例如动态交付中的
   `if: needs.plan.outputs.count != '0'`；
2. 把 matrix 值通过 `with` 传给 reusable workflow，被调方用 `inputs` 做条件；
3. 在 matrix 的 `include` 对象中加入 `enabled`，把条件下沉到步骤级。

第三种在 `conditional` job 中实测：enabled 腿的步骤 outcome=`success`，disabled 腿=`skipped`。
验证 run：[lint][run-lint]、[basic][run-basic]。

## L4-07 动态矩阵与空计划

**业务场景**：构建目标不是静态写在 YAML 中，而是由变更文件、依赖关系或上游 API 决定。

**落点**：`l4-dynamic-matrix.yml` 的 `plan → build`。

```yaml
plan:
  outputs:
    matrix: ${{ steps.select.outputs.matrix }}

build:
  needs: plan
  if: needs.plan.outputs.count != '0'
  strategy:
    matrix: ${{ fromJSON(needs.plan.outputs.matrix) }}
```

**逐分支验证**：

| 输入 | 预期目标 | Run |
|---|---|---|
| `all` | api、web、docs | [run][run-dynamic-all] |
| `contracts` | 共享契约影响 api、web | [run][run-dynamic-contracts] |
| `contracts` + `surface=macos` | 同一链路在 macOS 执行面复验 | [run][run-dynamic-macos] |
| `docs` | 只选择 docs | [run][run-dynamic-docs] |
| `unrelated` | 0 个业务目标，成功生成空清单 | [run][run-dynamic-empty] |

空计划有单独的防护：实跑发现原始 `include: []` 在本例会使 reusable 调用失败。因此 selector 在空计划时
生成一个 sentinel，build 的 job 级条件再将 sentinel 跳过；plan 的 count/names 仍保持真实的 0/空。

## L4-08 矩阵 × 可复用 workflow

**业务场景**：调用方负责选择目标，每个目标都复用相同的构建、验证与产物契约。

```yaml
build:
  strategy:
    matrix: ${{ fromJSON(needs.plan.outputs.matrix) }}
  uses: ./.github/workflows/l5-build-target.yml
  with:
    target: ${{ matrix.name }}
```

**落点**：`l4-dynamic-matrix.yml: build`。

**如何验证**：每条腿进入 `l5-build-target → l5-build-unit`，digest 穿越嵌套 outputs，并在下载 artifact
后与文件内容互证；最终 fan-in 核对目标全集和 plan fingerprint。验证：[dynamic-all][run-dynamic-all]。

## L4-09 矩阵 × `concurrency`

**业务场景**：矩阵表示多个部署槽位；同一环境的两个操作必须互斥，不同环境可以独立执行。

```yaml
concurrency:
  group: l4-09-${{ github.run_id }}-${{ matrix.lane }}
  cancel-in-progress: false
```

**落点**：`concurrency` job。matrix 生成 a/1、a/2、b/1、b/2 四腿；同 lane 的两腿共享一个并发组。

**如何验证**：Jobs API 分别检查 a 组和 b 组，同组两腿的 `started_at/completed_at` 不得重叠。
不同 lane 使用不同 group，但调度器可以串行执行它们，所以不强制要求跨 lane 一定重叠。
验证：[basic][run-basic]。

## L4-10 `strategy.job-index` / `job-total` 分片

**业务场景**：测试套件过大，需要拆成多个并行分片，同时保证所有用例恰好执行一次。

**落点**：`sharding` 和 `verify-l4-static.mjs`。

```yaml
env:
  INDEX: ${{ strategy.job-index }}
  TOTAL: ${{ strategy.job-total }}
run: node scripts/shard-items.mjs "$INDEX" "$TOTAL" "shard-${INDEX}.json"
```

脚本按 `item % TOTAL === INDEX` 分配逻辑测试项。

**如何验证**：10 个逻辑测试项分给 3 个 shard；每片写自己的 item 列表，汇总后要求：

- 每个 shard 的索引正确；
- 合并后恰好是 0～9；
- 没有重复，也没有遗漏。

验证：[basic][run-basic]。

## L4-11 256-job 矩阵上限

**业务场景**：根据大量文件或设备动态生成矩阵时，需要知道平台边界，避免部署时才发现超限。

**落点**：`make-limit-matrix.mjs`、`limit`、`limit_report`。

**如何验证**：生成索引 0～255 的 256 个对象；每个 job 只执行极短命令，减少边界测试成本。汇总 job
分页读取 Jobs API，要求：

- 名称前缀为 `L4-11 limit/` 的 job 恰好 256 个；
- 索引完整覆盖 0～255；
- 256 腿全部 `success`。

这是真实的平台上限验证，不是静态生成 256 行 JSON 就宣布成功。验证：[limit][run-limit]。

## L4-12 空格、冒号、中文与动态 `runs-on`

**业务场景**：matrix 值可能来自用户输入、环境名或国际化项目名，不能在表达式传递时悄悄变形。

**落点**：`special` 和 `runtime_report`。

测试值：

```text
hello world
stage: blue
中文 值：✅
```

**如何验证**：

1. 每个值经 `matrix.label → env → Node process` 后与脚本内的独立期望常量比较；
2. job 使用 `runs-on: ${{ matrix.runner }}`；
3. Jobs API 中 job name 必须保留空格、冒号、中文和 emoji；
4. API 的 runner labels 必须包含 `ubuntu-latest`。

验证：[basic][run-basic]。

## L4-13 每腿独立失败

**业务场景**：将 matrix 用作独立测试单元时，需要明确“一个腿失败”与“其它腿是否执行”、以及“整个 run
是否失败”是三个不同问题。

**落点**：与 L4-04 共用 `failure_matrix`，避免为了两个 ID 重复制造无意义故障。

**如何验证**：

- bad 真实失败，证明故障确实发生；
- good-1/2 完成且成功，证明独立腿没有被阻断；
- job 级 `continue-on-error` 只控制该实验对 run 结论的影响，不伪造单腿结果。

验证：[failure][run-failure]。查看此类 run 时应同时看 **run conclusion** 和 **各 matrix leg conclusion**；
`gh run watch --exit-status` 可能因存在红腿返回非零，即使 run conclusion 是 `success`。

---

## 验证运行

| 验证组 | Run | 覆盖 |
|---|---|---|
| basic | [49705201763][run-basic] | L4-01/02/03/05/06/09/10/12 |
| failure | [49705208308][run-failure] | L4-04/13；run success、bad leg failure |
| limit | [49705438290][run-limit] | L4-11 |
| lint | [49705201888][run-lint] | L4-06 非法 job-if fixture 必须被拒绝 |
| dynamic all | [49438097186][run-dynamic-all] | L4-07/08 三目标业务链 |
| dynamic contracts | [49438414140][run-dynamic-contracts] | L4-07 共享依赖扩散 |
| dynamic macOS | [49707964842][run-dynamic-macos] | L4-07/08 macOS 执行面 |
| dynamic docs | [49705347593][run-dynamic-docs] | L4-07 单目标分支 |
| dynamic empty | [49439156784][run-dynamic-empty] | L4-07 空计划与 sentinel |

[run-basic]: https://github.com/leonaltair/arc-fed/actions/runs/49705201763
[run-failure]: https://github.com/leonaltair/arc-fed/actions/runs/49705208308
[run-limit]: https://github.com/leonaltair/arc-fed/actions/runs/49705438290
[run-lint]: https://github.com/leonaltair/arc-fed/actions/runs/49705201888
[run-dynamic-all]: https://github.com/leonaltair/arc-fed/actions/runs/49438097186
[run-dynamic-contracts]: https://github.com/leonaltair/arc-fed/actions/runs/49438414140
[run-dynamic-macos]: https://github.com/leonaltair/arc-fed/actions/runs/49707964842
[run-dynamic-docs]: https://github.com/leonaltair/arc-fed/actions/runs/49705347593
[run-dynamic-empty]: https://github.com/leonaltair/arc-fed/actions/runs/49439156784
