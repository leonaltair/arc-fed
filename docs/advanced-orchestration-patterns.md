# 高级 Actions 编排范式：从语法示例到业务流水线

本文回答的不是“某个字段怎么写”，而是：**什么业务问题值得引入这层编排，数据如何跨 job / workflow
流动，失败时会发生什么，以及仓库里的哪个真实 run 证明了它。** 基础表达式与 `needs/outputs` 见
[编排能力测试矩阵](orchestration-test-matrix.md)。L4-01～13 的逐场景实现与运行时验证见
[L4 矩阵与动态编排](l4-matrix-scenarios.md)。

## 1. 先选数据通道，再写 DAG

| 需求 | 应选 | 不应选 | 原因 |
|---|---|---|---|
| 一个布尔值、短字符串、矩阵 JSON | `$GITHUB_OUTPUT` → `jobs.<id>.outputs` | artifact | 小、可直接参与 `if` / `fromJSON` |
| 构建产物、测试报告、发布清单 | artifact | job output / cache | artifact 是本次 run 的不可变交付物，可下载和审计 |
| 可重建的依赖目录 | cache | artifact | cache 是性能优化，不保证命中，也不是交付物 |
| 下个 step 使用的文件 | workspace | 跨 job 直接读 workspace | 每个 job 是独立机器；跨 job 必须显式传递 |
| 云访问凭证 | OIDC 短期令牌 | 长期云密钥 / job output | 避免仓库长期 secret，信任策略可限定 repo/ref/workflow |

**范式边界**：output 传“计划”，artifact 传“结果”，cache 传“可重建的加速状态”。混用这三者，
通常会把流水线做成难以重放、难以排障的隐式状态机。

## 2. 变更驱动的动态矩阵

**场景**：monorepo 有 API、Web、文档等多个交付单元；共享契约变更需要同时构建依赖方，文档变更不应
触发全部构建。

**落点**：[`l4-dynamic-matrix.yml`](../.github/workflows/l4-dynamic-matrix.yml)、
[`select-targets.mjs`](../scripts/select-targets.mjs)、[`targets.json`](../examples/monorepo/targets.json)。

```text
changed files + target catalog
            │
            ▼
       plan (一次)
       ├─ outputs.matrix = {"include":[...]}
       ├─ outputs.count / names
       └─ outputs.fingerprint
            │
            ▼
 strategy.matrix = fromJSON(needs.plan.outputs.matrix)
```

```yaml
plan:
  outputs:
    matrix: ${{ steps.select.outputs.matrix }}

build:
  needs: plan
  strategy:
    fail-fast: false
    max-parallel: 2
    matrix: ${{ fromJSON(needs.plan.outputs.matrix) }}
```

为什么这样拆：

- **plan 只跑一次**，选择逻辑不会散落到每个 matrix leg；`fingerprint` 把计划和产物绑定，能识别旧产物。
- `include` 中每个对象可以携带 `name`、运行时版本等异构参数，不必强行做笛卡尔积。
- `fail-fast: false` 保留其它目标的诊断信息；`max-parallel` 限制资源消耗，但不改变结果正确性。
- 仓库用 `contracts` 验证“共享文件变更 → api + web”。`unrelated` 则验证空计划：实跑发现原始
  `include: []` 虽然不创建 matrix leg，却仍使本例 reusable-workflow 调用的最终结果为 `failure`，
  顶层 outputs 随之消失。因此生产范式不是直接接受空矩阵，而是**注入一个 sentinel 对象保证矩阵可展开，
  再用 `if: needs.plan.outputs.count != '0'` 跳过 build**；fan-in 仍能成功生成空发布清单。

真实仓库中，用 `git diff --name-only` 生成变更清单即可；PR 要选对 base/head，push 要处理 `before`
为全零的首推情况。不要把分支过滤、路径过滤和依赖影响分析混为一谈：前两者决定 workflow 是否启动，
后者决定启动后做什么。

如果任务目录很大、PR 只运行受影响任务，进一步采用“**先选择并分组，再展开 matrix + 稳定 required
report**”。完整 1000 任务示例和四种真实 run 见
[PR 按需任务矩阵](pr-scoped-matrix.md)。

## 3. 矩阵 × `workflow_call` × 嵌套输出

**场景**：多个目标共用同一套构建契约，但调用方只想负责“选哪些目标”；构建单元需要独立演进、独立
返回结果。

**落点**：[`l5-build-target.yml`](../.github/workflows/l5-build-target.yml)、
[`l5-build-unit.yml`](../.github/workflows/l5-build-unit.yml)。

```text
orchestration-suite
  └─ l4-dynamic-matrix
       └─ matrix: l5-build-target
            ├─ l5-build-unit  → digest + immutable artifact
            └─ verify         → 下载 artifact，核对 needs.package.outputs.digest
```

```yaml
build:
  strategy:
    matrix: ${{ fromJSON(needs.plan.outputs.matrix) }}
  uses: ./.github/workflows/l5-build-target.yml
  with:
    target: ${{ matrix.name }}
    plan_fingerprint: ${{ needs.plan.outputs.fingerprint }}
```

这个范式解决的是**契约复用**，不是简单减少 YAML 行数：

- 被调 workflow 用 `workflow_call.inputs` 声明类型与必填项；调用方不能传未声明参数。
- 被调 job 的 `outputs` 先映射到 `workflow_call.outputs`，调用方再经 `needs.<caller>.outputs` 读取。
- 本例三层调用让 digest 穿越嵌套边界，并在下一 job 与 artifact 内容互证；不是只断言“输出非空”。
- reusable workflow 仍使用当前 run 的 `github.run_id`，因此产物名可在整条调用链中稳定关联。

注意：matrix 中的 reusable workflow 每条腿是独立调用；不要依赖“某个 matrix 腿最后写出的 output”
聚合所有结果。聚合应走 fan-in artifact（下一节），或让每个腿写独立结果后显式归并。

## 4. Artifact fan-out / fan-in 与发布清单

**场景**：并行构建多个目标，最终必须确认“应到多少个、实际到多少个、是否来自同一计划”，再发布或部署。

**落点**：L5 的上传步骤、L4 的 `report` job、[`verify-delivery.mjs`](../scripts/verify-delivery.mjs)。

```yaml
# 每个 matrix leg：名字必须唯一
- uses: actions/upload-artifact@v4
  with:
    name: l4-${{ github.run_id }}-${{ inputs.target }}
    path: delivery/
    if-no-files-found: error

# 唯一的 fan-in 点
- uses: actions/download-artifact@v4
  with:
    pattern: l4-${{ github.run_id }}-*
    path: artifacts
    merge-multiple: true
```

artifact v4 不可覆盖，所以“矩阵里同名上传”不是追加，而是冲突。`pattern + merge-multiple` 把多个
独立产物合并到同一目录；随后脚本严格核对目标集合、重复项、run id 和 plan fingerprint，最后生成
`release-manifest.json` 与 Job Summary。**汇总文件来自实际产物，而不是重新根据输入猜一遍结果。**
另一个实测细节：上传 `delivery/` 时，least-common-ancestor 是 `delivery` 本身，所以归档内是
`<target>.json`，不是 `delivery/<target>.json`；下载路径必须按归档根目录计算。

## 5. Concurrency：取消过期工作，还是串行化危险工作

**场景**：同一 PR 连续 push 时，旧预览已没有价值；生产部署则通常只允许一个一个执行，不能取消到一半。

**落点**：[`l5-concurrency.yml`](../.github/workflows/l5-concurrency.yml)、
[`verify-concurrency.sh`](../scripts/verify-concurrency.sh)。

```yaml
concurrency:
  group: l5-concurrency-${{ inputs.channel }}
  cancel-in-progress: true
```

- **预览 / CI**：常用 `group = workflow + ref` 且 `cancel-in-progress: true`，新提交取消旧提交。
- **生产部署**：常用固定 environment group 且 `cancel-in-progress: false`，保证排队而非中断。
- group 是业务互斥键，不只是展示名称；本例故意不含 ref，使不同 ref 在同一 channel 也竞争。
- 同组只保留一个 running 和一个 pending；连续新 run 可能取代尚未开始的 pending run。

验证脚本不是读配置就宣布成功：它先等第一个 run 进入 `in_progress`，再发第二个，通过 API 严格断言
**旧 run = `cancelled`，新 run = `success`**。执行：`bash scripts/verify-concurrency.sh`。

## 6. Cache restore/save 拆分与三态验证

**场景**：构建失败或中途跳过时仍希望控制“何时保存”；新 lockfile 需要恢复最近依赖，再保存新 key。

**落点**：[`l6-runtime-delivery.yml`](../.github/workflows/l6-runtime-delivery.yml) 的 `cache` job。

```yaml
- id: restore
  uses: actions/cache/restore@v4
  with:
    path: .l6-cache
    key: l6-split-cache-v1-${{ inputs.cache_namespace }}-${{ inputs.cache_version }}
    restore-keys: l6-split-cache-v1-${{ inputs.cache_namespace }}-

# 中间步骤负责判断、生成或刷新内容

- if: steps.restore.outputs.cache-hit != 'true'
  uses: actions/cache/save@v4
  with:
    path: .l6-cache
    key: l6-split-cache-v1-${{ inputs.cache_namespace }}-${{ inputs.cache_version }}
```

本仓库把语义固定为三种可重放输入：

| 输入 | 期望 | 意义 |
|---|---|---|
| 新 namespace + 新 key + `expected_cache=miss` | 无匹配 | 冷启动，创建并显式保存 |
| 同 namespace、另一 key + `expected_cache=partial` | `cache-hit=false`，matched key 是前缀旧 key | 可复用旧依赖，但不能声称精确命中 |
| 原 key + `expected_cache=hit` | `cache-hit=true`，matched key 等于主 key | 不重复保存 |

不要把“缓存必中”作为业务正确性门禁；缓存可能因淘汰策略消失。锁文件 hash 应进入生产 key。
示例显式分离 namespace 和 version：**同一 restore 前缀下只要已有任何 cache，换 version 就必然是
partial，不再能验证 miss；冷启动必须换 restore 前缀 namespace。**

## 7. Job container + service container 集成测试

**场景**：测试需要固定运行时和真实数据库/缓存，而不是 mock；又希望 runner 镜像升级不影响工具版本。

**落点**：L6 的 `integration` job 与 [`verify-redis.mjs`](../scripts/verify-redis.mjs)。

```yaml
container: node:22-bookworm
services:
  redis:
    image: redis:7-alpine
    options: >-
      --health-cmd "redis-cli ping"
      --health-interval 10s --health-timeout 5s --health-retries 5
env:
  REDIS_HOST: redis
  REDIS_PORT: 6379
```

健康检查保证 Redis 可用后 job 才开始；Node 22 job container 通过服务名 `redis:6379` 完成真实 SET/GET。
这比打印 `docker ps` 更接近业务集成测试。**job 在 container 中时，服务位于同一 Docker bridge 网络，
应使用 service label 作为主机名；job 直接跑在 runner 上时，才通过 `ports` 映射后的 localhost 访问。**
首轮实验曾把两者混用，健康检查虽然通过，`127.0.0.1:6379` 仍返回 `ECONNREFUSED`。

## 8. OIDC：把“我是谁”交给云信任策略

**场景**：CD 要访问云资源，但不想在仓库保存长期 Access Key。

**落点**：L6 的 `oidc` job 与 [`verify-oidc.mjs`](../scripts/verify-oidc.mjs)。

```yaml
permissions:
  contents: read
  id-token: write
```

job 请求 audience 为 `arc-fed-orchestration` 的 GitHub OIDC JWT，验证 `iss / aud / repository / ref /
event_name / job_workflow_ref / sub`，令牌本身不打印。云侧可用这些 claims 限制“哪个仓库、哪个分支、
哪个 workflow”能扮演角色。实跑还发现 `sub` 可能插入仓库和所有者数字 ID；云信任策略应优先使用
结构化 claims 或明确配置的 subject claim 模板，不要无条件硬编码旧式 `repo:owner/name:...` 全串。

本例验证到**令牌签发和 trust claims**；签名验证及云端角色扮演应由云 provider 完成，没有云资源时不
假装已验证。`id-token: write` 只表示可请求 OIDC token，不会自动获得任何云权限。

## 9. 推荐落地顺序

1. 先把单元构建做成有 typed inputs/outputs 的 reusable workflow。
2. 用 plan job 产生动态矩阵，给计划加 fingerprint。
3. 每个 matrix leg 上传唯一 artifact；唯一 fan-in job 校验并生成 manifest。
4. 按业务风险选择 concurrency：预览取消旧的，生产串行。
5. cache 只做加速；最后用 OIDC 替换长期云密钥。

真实验证记录见 [`verification.md`](verification.md)。
