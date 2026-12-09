# 作息恢复与设备迁移 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax. 当前仅落盘计划；未经用户另行授权，任何步骤不得执行。

**Goal:** 停止漏记导致的无限清醒累计，支持真实睡眠补录、作息重建、每日缺失查询及安全跨设备接续。

**Architecture:** 保留领域优先模块化单体、Android 原生活动计时权威、TS 历史权威。扩展 schema 4 和共同时间归属规则，用应用队列与原生原子比较、两处存储内的恢复元信息协调重大操作。基于 PR2 统一导出和 PR3 手动入睡，不重造入口。

**Tech Stack:** React/TypeScript/Vite/Capacitor、Java/JDK21、Gradle、JSON/SharedPreferences；Vitest、fast-check、JUnit、Playwright、既有差分与 MuMu harness。

**Spec:** [正式规格](../specs/2026-12-09-cycle-recovery-and-migration-design.md)；[Q1–55 决策](../../outcomes/2026-12-09-cycle-recovery-domain-research.md)；ADR [0007](../../adr/0007-cycle-time-attribution-and-schema4.md)、[0008](../../adr/0008-native-review-boundary.md)、[0009](../../adr/0009-portable-backup-and-restore-intent.md)、[0010](../../adr/0010-cross-store-recovery-protocol.md)。

## Global Constraints

- 基线 `81ec21e`；保留 PR1/2/3 合入的合同与 `8307835` 旧差分基线。重新核对实际 HEAD 后才能开始；不修改旧 PR 或基线实现。
- 离线无账号，不增加第三个独立业务状态 store，不引入 SQLite/云同步或网络权限；保留现有两处权威存储。日志/门禁仅为恢复元信息。
- schema 4 读 1–3，拒绝未来版本；待确认不计睡眠/清醒、不作分类；正常完整记录保持原统计。绝不静默删改旧明确事实或将未知填成 wake-gap/pre-sleep。
- 起床后实际经过 **24h** 拦截、显式有限延长 **12h**、迁移快捷确认上限 **5min（300000ms，含）**；不虚构睡眠、不自动切午夜。跨设备仅携带业务墙钟事实。
- PR2 `exportScope/exportRange/RestoreBackup.partial` 必须演进且保留局部拦截；PR3 手动入睡及 `latestRecordedBoundary` 严格校验保留；补录独立重建。
- 主睡眠有效时长 1–24h；保留旧格式入口、起床日范围含首尾/同日精确周期；全量捕获固定时刻、只读原生业务快照。
- 维护门禁随 `replaceStateIfUnchanged` 原子写入原生 SharedPreferences；数据严格回读通过才解除。未完成操作优先于正常启动/镜像写入。
- AGENTS.md 生效；任何数据相关实现先做隔离备份及恢复验证，不覆盖真实 `data.json`；生产备份只读、仓库外、聚合证据，不触碰真实手机。MuMu、发布、合并需另行明确授权；中间批次不安装为正式版本。
- 每批次由一个实现所有者负责紧耦合接口；独立验收代理持有断言，先红后绿。允许并行独立合成测试/只读 review，不并发改同一存储/状态机；同检查 3 次实质修复仍失败则升级。提交/推送以实际后续授权为准，本计划不授权.

## Review Focus

- 旧闭合无备注长段与新睡眠重叠：保守冲突；新 schema 的明确未知在 TS/Java 自愈/重启后仍未知（任务 1、4）。
- 超限时正在补觉或计次已暂停、设备重启/墙钟变化：冻结在可信边界、不创建未来或负区间；同一规则阻断旧通知（任务 3）。
- 预览后通知动作及原生替换后 WebView 崩溃：CAS 拒绝陈旧数据，维护门禁跨 idle/重启生效（任务 5）。
- 原生 commit false、返回失联、合法陈旧 JSON 回读、门禁清除后已有新计次：按 marker 正确恢复，不能重复覆盖（任务 5）。
- scope/full 与 range 冲突、旧局部重命名/未来捕获时刻、无数据日期：不获得错误迁移资格；缺失报告不能等同完整包（任务 6、7、8）。

## 依赖图与文件职责

批次 1（任务 1、2）→ 批次 2（任务 3）→ 批次 3（任务 4、5）→ 批次 4（任务 6、7）→ 批次 5（任务 8、9）。任务 4 纯领域可与任务 5 协议准备并行，但接口先固定，任务 5 集成依赖任务 4 的计划。任务 6 文件用途/捕获可与任务 7 迁移策略独立测试并行，集成使用同一 DTO，禁止两个代理同时改 createApplication/ports。

建议新文件均置于现有模块：`modules/time-tracking/domain/{attribution,reviewBoundary,reconstruction}.ts`（纯规则）；`modules/analytics/{dailyRecords,coverage}.ts`（只读查询）；`application/{reconstruction,portableBackup,crossStoreRecovery}.ts`（用例与协议）；`infrastructure/recordStore.ts`（既有存储增强）；native timer 包新增 `ReviewPolicy.java`（纯规则），现有 Repository/State/Service/Plugin 统一原生操作；feature 中仅 UI 及局部交互状态。公开模块只由各自 `index.ts` 暴露必要接口。以下接口是拟定合同，任务 1 固定字段并记录测试，后续任务无权改变含义；命名若为复用既有函数而调整须一并更新调用方及契约。

---

## 批次 1：领域模型与 schema 4（Q53.1）

### 任务 1：时间归属、序列化兼容与双端归一化

**Files:** `src/modules/time-tracking/domain/{model,attribution,segments,cycles}.ts`、模块 `index.ts`、`src/application/{recordCodec,records,ports}.ts`、`android/.../timer/{TimerState,TimerRepository,TimerMath}.java`、`contracts/timer-cases.json`；测试 `tests/data/schema4.test.ts`、`tests/property/attribution.test.ts`、`tests/contracts/timer-contract.test.ts`、原生 `SharedTimerContractTest.java`。

**Produces:** `UnconfirmedInterval`、`ReviewBoundary`、`DayResolution`、`Cycle.lifecycle`、`Segment.origin/confirmation`（详见规格 §2）；`normalizeAttribution(cycle: Cycle, unknown: UnconfirmedInterval[], asOfMs: number)` 返回有效互斥区间及异常，不变更输入；`summarizeCycle` 扩展 `unknownMs` 等，已有两参调用的兼容通过归属模型提供；`parseDataText` 保持旧公开入口并读取 1–4。明确 AppData/history 与 live 镜像未知区间唯一归属、native 私有版本和序列化映射。

- [ ] 先加入合成迁移 fixture（正常 1/2/3、旧闭合 72h、旧开放 88h、显式未知/部分已确认 schema4、未来版本）。断言旧 ID/source/note/category/边界不变，旧闭合异常只标提示，正常统计不变；未知 5h 不被 repairWakeGap/closeForNextSleep/原生构造器消掉；重复 load/normalize 等价；旧开放投影视图不无限增长；未来拒绝；备份往返不丢字段。
- [ ] 红灯：`npx vitest run tests/data tests/property/attribution.test.ts tests/contracts`、原生共享契约；记录新增规则失败点，不因旧 fixture 不含字段而删除旧断言。
- [ ] 实现数据类型/兼容解析、双端归一化/镜像字段，固定契约（含 0L 锚点语义）。先保留升级前可恢复检查点再让 schema 4 写出；不在此批次发布。
- [ ] 属性独立 oracle：区间并集/裁剪，sleep+awake+unknown 守恒、分类总和=awake、输入/未受影响记录不变、幂等；明确 legacy 异常保留例外。TS/Java 同 fixture 验证结果一致的公共分支，不偷偷消除既存差异。
- [ ] 绿灯：上述测试、`node scripts/verify.mjs strict --areas domain,data,contract`（包含 scoped differential/native）。独立验收确认兼容变化 allowlist 后交付内部检查点。

### 任务 2：派生自然日、覆盖度与指标可用性

**Files:** `src/modules/analytics/{dailyRecords,coverage,history,trends,categoryStats,index}.ts`；测试 `tests/modules/dailyRecords.test.ts`、`tests/core/{history,trends,categoryStats}.test.ts`（以实际现存文件名绑定）、`tests/property/attribution.test.ts`。

**Consumes:** 任务 1 归属查询。**Produces:** `buildDailyRecords(cycles, unknown, resolutions, range, asOfMs)` 返回自然日状态/覆盖信息；`coverageOf(...)` 返回已归属、未知、完整度或 null；指标 eligible 样本与计数。日期类型复用本地日历 helper，固定 TZ。

- [ ] 红灯测试：最早有效起床日之前未开始、无记录只有今日入口、跨午夜不切段、同日多周期、空日/未来/暂不补录/部分记录；迁移后安装时间变化不影响日历；DST 23/25h 日不能硬填 24h；区间 8+1+10+5=24h，分类分母仅 10h；缺失日不作 0，零分母 null，3h 不完整睡眠不进完整总睡眠均值，主睡眠有效可进其均值；下一日缺失不强算周 drift。
- [ ] 实现查询，不为每个日期写记录。保留原起床日/同日 primary 选法、相邻比较规则与完整样本公式；显式标注未结束样本排除等批准差异。
- [ ] 绿灯：`npx vitest run tests/modules tests/core tests/property` 与领域严格门；独立比较 `81ec21e` 正常历史数据，结果含样本数、空值及预期差异。

## 批次 2：原生安全拦截（Q53.2）

### 任务 3：原生生命周期、离线与通知门禁

**Files:** `android/.../timer/{ReviewPolicy,TimerState,TimerRepository,TimerMath,TimerService,TimerNotifications}.java`、`android/.../WakeTimerPlugin.java`、`src/application/{ports,createApplication,records}.ts`、`src/infrastructure/wakeTimer.ts`、`src/modules/time-tracking/domain/reviewBoundary.ts`；`contracts/timer-cases.json`，`TimerRepositoryTest.java`、`SharedTimerContractTest.java`、`tests/application/application.test.ts`。

**Consumes:** 任务 1 schema/归属。**Produces:** `evaluateReviewBoundary(state, asOfMs)` 的双端有效投影；native `confirmAwake({interval, resumeAtMs, expectedRevision})`（桥返回 LiveState），业务 revision + 生命周期；`TimerPort` 扩展捕获所需状态但此时不实现迁移。原生实际时钟由注入 Clock 决定，不信任 UI 传入未来时间。

- [ ] 红灯：固定 Clock 测 24h−1ms、恰 24h、24h+1ms、88h 延迟观察，running/ended/open nap；重启、换 boot、mono=0、墙钟回拨/跳变；闭合旧超限事实保留、unknown 未被启动自愈；确认后 12h 再拦截，未确认部分保留；旧通知 lap/restart/nap 不可绕过，普通 startCycle 不可清除未知。UI 纯显示 tick 不增 revision，业务操作增 revision。
- [ ] 实现 Repository 单一决策点；constructor/getState/服务 tick/命令统一检查；保留原 native 计时模型和合法动作，新增门禁状态文案和点击入 App 的通知动作。`TimerMath.awakeMs` 与 TS summary 按同一归属；原生写入错误明确返回，不能误报状态已持久化。
- [ ] 绿灯：共享 fixture 在 JUnit、TS 双过；`node scripts/verify.mjs strict --areas native,contract,application`。此阶段不做设备安装；记录未运行时离线检查证据而不是声称精确定时器执行。

## 批次 3：补录、重建与持久化协调（Q53.3）

### 任务 4：纯重建方案与冲突解决

**Files:** `src/modules/time-tracking/domain/{reconstruction,cycles,splitSegments}.ts`、`src/application/reconstruction.ts`；`tests/modules/reconstruction.test.ts`、`tests/property/reconstruction.test.ts`、`tests/application/application.test.ts`。

**Consumes:** 任务 1–3 时间归属、revision。**Produces:** `SleepBackfillInput { sleepAtMs, wakeAtMs, kind:'main'|'nap', metrics? }`；`planReconstruction(data, inputs, resolutions, asOfMs)` 返回 `ReconstructionPlan`（候选 AppData、变更摘要、冲突、受影响历史及分类快照、native 预期 revision 由应用捕获附上）。输入规则与 PR3 `validateSleepInput/latestRecordedBoundary` 协同；`previewReconstruction` 只生成方案。

- [ ] 红灯：跨午夜 20:00–10:00 系统推定段补 23:00–07:00 → 3h/8h/3h；后半原 unknown 时仍 unknown；旧闭合无备注段/明确工作备注冲突阻断；单次/批量重叠或非法拒绝；同日 ID 后缀、首保留段 ID 与 splitFromId、backfill 来源；相邻周期不重叠或重复累计，保留未变字段，取消不写数据。补觉不新建周期。含 PR3 手动入睡冲突仍拒绝的回归。
- [ ] 实现纯候选生成与冲突处理、固定时刻/确定性 ID 分配；保留可追溯检查点输入，未解决冲突无可提交候选。普通 startCycle 不降级为重建绕行入口。
- [ ] 绿灯：`npx vitest run tests/modules/reconstruction.test.ts tests/property/reconstruction.test.ts tests/application/application.test.ts`，属性时间分割守恒/ID唯一/输入不变。独立评审候选产生规则后交任务 5。

### 任务 5：CAS、维护门禁、检查点与失败恢复

**Files:** `src/application/{crossStoreRecovery,createApplication,ports,records}.ts`、`src/infrastructure/{recordStore,platformStore,wakeTimer}.ts`、`android/.../timer/{TimerRepository,TimerState,TimerEnv,TimerService}.java`、`WakeTimerPlugin.java`；`tests/application/recoveryProtocol.test.ts`、`tests/infrastructure/recordStore.test.ts`、`TimerRepositoryTest.java`。

**Consumes:** `ReconstructionPlan`，任务 3 revision。**Produces:** `TimerPort.replaceStateIfUnchanged({expectedRevision, candidate, operationId}): Promise<LiveState>`、`finishMaintenance(operationId)`、`readOperationMarker()`（门禁与完成 marker）；RecordStorePort 内扩展 `prepareRecovery(operation)`、`loadRecovery()`、`saveVerified(data)`、`completeRecovery(operationId)`，恢复数据是原存储元信息；`commitReconstruction(plan)` 与 `recoverPendingOperation()` 由应用队列调度；具体 DTO 按规格 §6，供任务 7 复用。

- [ ] 红灯：预览后通知 lap、校验后原生 CAS 前 lap、备注修改、无关时钟 tick、不匹配 revision；同 operationId 幂等；commit false/抛出/返回结果不确定；历史回读合法但陈旧；prepare 各阶段或 native marker 损坏。模拟每个阶段重启（原生仍维护、替换为 idle、历史已保存、清门禁后又 lap），断言数据/段未丢、未双写、旧通知立即阻断、无盲回滚、后续新增动作保留。
- [ ] 实现原生原子替换 + marker + 门禁同一 commit，所有有关普通动作先检查门禁；真实 SharedPreferences commit 结果纳入失败语义。验证新生命周期与 native 事务 marker 读取在构造时不被正常自愈破坏。禁止拆成 TS 二次设置门禁。
- [ ] 实现 RecordStore 内检查点/日志回读与明确阶段、历史保存内容比较，初始化先恢复再正常归一化/刷新。无原生变更的历史方案用单存储安全提交；有原生变更的重建使用统一协议；无法确定时只读保全。
- [ ] 绿灯：`npx vitest run tests/application tests/infrastructure`、`node scripts/verify.mjs strict --areas application,data,native,contract`；独立验收逐阶段故障矩阵，原生门禁与崩溃恢复证据须有真实 repository/adapter 边界覆盖（不能仅 mock 一个返回成功）。

## 批次 4：完整备份与设备迁移（Q53.4）

### 任务 6：文件用途、无副作用最新捕获及完整备份

**Files:** `src/application/{portableBackup,exportFormat,periodExport,restore,recordCodec,createApplication,ports}.ts`、`src/infrastructure/wakeTimer.ts`、`WakeTimerPlugin.java`、`TimerRepository.java`；`tests/application/portableBackup.test.ts`、`tests/data/restore.test.ts`、`tests/application/application.test.ts`、`TimerRepositoryTest.java`。

**Consumes:** schema 4、有效投影、维护 marker。**Produces:** `TimerPort.captureBackupState(): Promise<PortableTimerCapture>`（不可变业务状态、revision、capturedAtMs，不含 mono/bootId）；`exportScope` 明确枚举 cycle/range/full/history；`RestoreBackup` 扩展 `partial`/可迁移能力/捕获信息；`exportRecords('backup')`、显式历史降级入口。

- [ ] 红灯：通知栏 lap 后 TS stale，full 内段与同次原生捕获一致，固定捕获时刻，导出不写 native/主文件；捕获失败历史降级须显式，无 full 标记误报；维护中拒绝完整；旧单/范围标记与重命名文件仍 merge-only；schema4 full 合法不误判 partial；full+range、未知 scope、无捕获状态不得覆盖或接续；空备份不清历史；旧无标记兼容及文件名启发式限制。
- [ ] 实现原生同步只读快照（不触发额外归一化提交），队列内隔离镜像，捕获后释放队列再分享；演进 `buildBackupJson` 与 `readRestoreBackup`（先新版明确分流，后旧版兼容），保留现有单周期与范围标记，用户偏好及分类冲突规则。完整/历史/部分文件不能混淆，明确非法文件拒绝。
- [ ] 绿灯：`npx vitest run tests/application tests/data tests/contracts`、原生捕获测试、数据与应用严格门。回读真实生成的合成文件结构，比较捕获时刻与 fresh segments。

### 任务 7：恢复意图、接续空档和目标时钟

**Files:** `src/application/{restore,portableBackup,crossStoreRecovery,createApplication}.ts`、`src/application/ports.ts`、`android/.../timer/{TimerRepository,TimerState}.java`；`tests/application/migration.test.ts`、`tests/data/restore.test.ts`、`TimerRepositoryTest.java`。

**Consumes:** 任务 5 协议、任务 6 PortableTimerCapture/RestoreBackup。**Produces:** `RestoreIntent { historyMode:'merge'|'overwrite', currentMode:'keep-local'|'no-resume'|'resume-backup' }`；`previewRestore(backup,intent,resolutions)` 返回比较/冲突/空档及候选计划；`commitRestore(plan)` 走统一比较提交。`restore` 既有三参默认保留本机，继续兼容调用方。

- [ ] 红灯：三个当前周期意图与两种历史模式的合法组合；默认保护 ended/running 即使同 ID；partial 禁止非默认原生替换；完整校验/旧版人工接续；0、1、300000、300001ms 空档均默认 unknown；仅合规 running 短档快捷确认，异常/暂停/待确认/旧信息不全/未来捕获不快捷；长档可先保留未知；同 ID 不拼接。不同设备/boot 的 mono 锚清零，目标新段可信锚；旧历史时钟异常保留但不污染新判断。故障复用任务 5 矩阵。
- [ ] 实现对比预览和候选、明确冲突处置，保存本机检查点；非默认迁移使用同一协议/CAS，不直接复制 TimerState；未知空档与新安全边界关联，正常接续建立目标设备锚。
- [ ] 绿灯：`node scripts/verify.mjs strict --areas application,data,native,contract`，独立验证原生替换/历史失败后的重启恢复及数据/ID 保留。

## 批次 5：交互、导出统计与交付（Q53.5）

### 任务 8：交互整合与查询导出

**Files:** `src/features/today/{Today,SleepDialog}.tsx`、`src/app/App.tsx`、`src/features/history/{History,HistoryMonthPanel,HistoryWeekPanel}.tsx`、`src/features/statistics/*`（只涉及统计展示）、`src/features/settings/{Settings,Export,CycleSummary}.tsx`；新 `src/features/history/ReconstructionDialog.tsx`（通过 feature 公共入口或 shared UI 复用，按现有依赖门确定），`src/application/{periodExport,exportFormat,pdfDoc,index}.ts`；`tests/ui/features.test.tsx`、`tests/e2e/{features,period-export,spacing,cycle-recovery}.spec.ts`。

**Consumes:** 前四批次公开查询、preview/commit、backup、restore intent、state。**Produces:** 承接既有 AppApi 的用户操作、统一范围查询及 TXT/PDF/JSON 口径（statisticsVersion 2、unknown、有效样本、日期覆盖）。

- [ ] 红灯：今日超限有具体边界/未知提示，普通计次不可用；确认延长/留未知开始新周期；单/批补录，冲突阻断，预览失效可刷新，取消/保存失败可理解；历史空日可补录/跳过/撤销，跨午夜与同日多周期；无未知的正常 UI 不变。
- [ ] 红灯：PR2 仍一张日期卡、快捷可编辑、精确单周期与原文件命名/趋势范围、全量备份独立；无周期但有缺失可导出，纯未来不导；TXT/JSON 下载及 PDF payload 读回与预览一致，未知不算 awake；全量最新快照失败明确降级；局部合并不可覆盖；PR3 手动入睡输入和重叠拒绝保持。
- [ ] 实现 UI 复用领域投影，不在 React 重写计时/统计；统一日期覆盖信息、补录冲突提示、恢复前对比、5min 快捷确认与长档处理、维护恢复状态。确认前不写。保存路径沿用；避免跨 feature 私有 import。
- [ ] 绿灯：`npx vitest run tests/ui`、`npm run test:e2e:strict`；375×812/360×800 截图、滚动、无横向溢出、真实下载回读；保留 spacing 和既有 UI 测试。独立审阅可访问性、失败反馈与实际渲染。

### 任务 9：全量独立验收与交付准备

**Files:** `scripts/{require-baseline,differential,differential-baseline,differential-candidate,differential-worker,verify}.mjs/ts`（按实际扩展名，仅必要适配）、`contracts/`、`tests/`、`docs/architecture/`、`docs/outcomes/`、`docs/project/STATUS.md`；不变更既有基线源码或用户数据。设备批准后才在既有 harness 增加必要场景。

- [ ] 独立验收代理在候选前固定判定：`8307835` 原对照保持；另用 `git archive 81ec21e` 到本地忽略隔离目录、独立依赖，验证 PR2/PR3 新基线。以同一合成输入、now、TZ 比较完整周期模型和统计与原操作；区分新增字段、已批准的未知/24h/指标排除/scope 变化，按 case+字段+条件列明预期差异，除此皆失败。六类扰动及与新归属有关的负控制可检出。
- [ ] 运行 `node scripts/verify.mjs strict` 完整门，JUnit shared cases、属性 seed/path、完整差分、浏览器 E2E；若工具链缺失明确失败/补齐，不静默跳过。记录实际命令、数量、退出码、故障和修复。对已迁移数据模拟恢复与拒绝降级；原始备份不变。
- [ ] 生产只读回归（另行明确路径/授权）：沿用 `node scripts/verify.mjs private --backup <仓库外绝对路径> --now <ms> --tz <zone>`，扩展 schema4 对照和异常识别，输出聚合，不打印/复制记录；旧事实无损、变化符合规则、原文件不变；不能把生产文件导入测试设备作为默认操作。
- [ ] 经授权后构建 debug APK，验证包名/版本/签名、资源来自确切提交；MuMu 明确测试实例/serial、前台守卫、同签名覆盖前后读回。用合成数据在虚拟经过时间和实际通知/WebView/离线重启观察触发；不得改真实设备时钟或以等待 24h 代替确定性单测。设备迁移、短长档、补录重建、陈旧预览、失败恢复、范围文件/PDF/分享实际场景，记录已验与未验。不能只看安装成功或网页截图。禁止卸载/清用户数据/绕过签名；遇不明前台停止。
- [ ] 总体独立 code review 与验收矩阵核对；完成实现后的架构/迁移/恢复使用说明和 outcome，阶段状态如实更新。经用户授权按实际基线交付独立分支/PR，保留旧 PR；正式发布、签名、物理手机安装单独决策，缺签名仅测试 APK。当前仅计划，不执行 git 边效应。

## Q55 验收矩阵（所有条目均待执行）

| 验证维度           | 最低证据                                                          | 所属任务 |
| ------------------ | ----------------------------------------------------------------- | -------- |
| 单元 / 共享契约    | schema1–4、归属、24h/12h、5min、旧闭合/开放、双端归一化           | 1–3、6–7 |
| 属性               | 独立 oracle：互斥守恒、ID、迁移/重建/日志幂等，seed/path 可重放   | 1–5      |
| 差分               | 旧独立基线自检 + 最新合入对照；完整记录不变，批准差异逐项判定     | 1–2、9   |
| 故障注入           | 每个协议阶段的失败/重启、陈旧回读、commit false、清门禁后新增动作 | 5、7     |
| 并发               | TS 队列内校验、原生 CAS、通知新计次和旧 PendingIntent、捕获线性化 | 3、5–7   |
| 真实备份只读       | 原字段保留、未知/异常识别报告、原文件未改变                       | 9        |
| 浏览器/Android E2E | 今日、补录、空日、迁移、原生连续性、导出实际回读、窄屏            | 8–9      |
| 独立评审           | 每批次验收人独立维护预期，最终分支审查、缺口有明确影响            | 全部     |

## 实施授权与阶段止点

本计划及 ADR 是设计记录。五批次完成前没有 schema 4 正式交付；各批次记录已测试范围，不把计划勾选当执行证据。下一步由用户审阅规格/计划并明确授权启动实施。当前阶段仅允许文档落盘与静态核对。
