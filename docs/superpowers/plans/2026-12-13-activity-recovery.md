# 补记活动与本机接续 Implementation Plan

**Goal:** 已导入过历史的人能直接计时、补昨天任意几段，两种先后次序等价。

**Architecture:** CONTINUE `98a4c5c`，REUSE 跨存储日志与原生修订号。时间轴采用左闭右开区间；本地日界只裁展示与计量，不改变段和起床日归档。

**Tech Stack:** TypeScript、React、Capacitor、Java，Vitest、Playwright、JUnit。

**Spec:** 此处合并设计与计划，依据 2026-12-13 委托。

## Global Constraints

- 只有主动开始才能生成开放计时段。运行中不重开；暂停或未接续只使用本机事实，封存到点击前的未知，保留原限额与确认。无真实起床、已关闭、时钟不可信、已达限额不凭空建立周期；仍可按时段记录或录入真实睡眠。
- 活动由已有段、主睡眠和时刻边界约束；补记从未知扣除，更正先释放原范围，撤销归还未知。无周期时使用同一个 RecordStore 的独立段，不合成零睡眠，不作为趋势样本。已有段保持原编辑路径。合并同 ID 保留本机。拒绝重新导入作为接续手段，避免回滚本机修改。
- 每次写重新读取 native；涉及活动周期走比较提交与日志，冲突不覆盖，已提交中断由重开恢复。历史写成功才更新界面。仅合成数据，不操作设备；仅交付独立预览。

## Review Focus

- 分钟控件未变时保留毫秒；邻接允许，相交显示具体时间。
- 午夜、空白日期、跨月与开放尾段均可定位；不把未填部分计为清醒。
- 24h 后补记不延长门禁；再次启动不得重复开段。
- 跨睡眠的旧尾段可裁，独立补记、拆分与补觉不能静默消失。
- 同 ID 编辑、通知计次和候选落盘中断后仍能恢复。

### Task 1: 本地时间轴与接续

- [x] `tests/application/activity.test.ts` 用 full → 历史/接续复现 10:00、12:15:27.123、次日 01:20，覆盖补记、冲突、更正、撤销、同 ID 和重开。
- [x] `time-tracking/domain`、`application` 实现 `saveActivity`、`resumeLocal`，更新 codec、恢复及自然日统计；补录睡眠时接纳无归属事实；`beginNextCycle` 支持 idle 旧尾。运行 `npm test -- tests/application/activity.test.ts` 先红后绿。

### Task 2: 日历与交付

- [x] `tests/e2e/next-day-overlap.spec.ts` 复用桥模拟，先复现缺入口，再接 `History`、`Today`、`SleepEntry`，360px 实图检查。
- [x] 原生重开和竞争测试、`node scripts/verify.mjs strict`、自审，按路径提交；对比旧预览包名和签名后归档，推送同一草稿分支。若验收失败保留旧 APK 和本机原记录，修复后向前升级，不降级改写新记录。
