# 开启第二天手动选择入睡时间

基于最新已合并 `origin/main`（`4d63694`），增量分支 `feat/manual-sleep-start`，目标 PR 基线 `main`。设计见 [自问式决策](../superpowers/specs/2026-12-07-manual-sleep-start-design.md)。保留 schema 3、周期模型、原生计时权威、版本号和已发布数据；本轮不合并、不发布、不安装、不操作真实数据/手机/MuMu。

## 变更范围

- `SleepDialog` 在原有“手动选起床时间”下增加同主题 `datetime-local` 入睡框。默认显示由起床时间与 `initialDurationMs`（上一周期时长，缺省 7.5h）推算的入睡值，但处于自动状态；用户不碰它时提交形状与原来一致，只传 `sleepDurationMs`。
- 编辑入睡框后进入手动状态：两个时刻成为权威，睡眠时长改为按起止时间计算并只读显示，提交时同时传 `sleepAtMs` 与计算出的时长；旁边“改为按时长推算”恢复自动模式并回填刚算出的时长。
- 手动模式预览用完整日期 `YYYY-MM-DD HH:mm → YYYY-MM-DD HH:mm`，跨午夜不截断。周期 ID 仍按起床日，持久化仍是绝对毫秒 `sleepAtMs`/`wakeAtMs`。
- `NewSleepInput` 新增可选 `sleepAtMs`。应用层 `startCycle` 在提供时以它为准，先做顺序/时长/重叠校验，再走既有原生 `startCycle({cycleId,sleepAtMs,wakeAtMs})` 与 `applyLiveState` 落盘。原生 Java 协议本来就以这两个时刻为准，本轮未改。
- 新增纯领域函数 `latestRecordedBoundary`：取活动周期（没有活动周期时取全部记录）的起床、关闭时刻和所有段边界（开放段用起点）。新的入睡时刻必须严格晚于它，避免把已记录的清醒包进睡眠或把开放段压成零长度。`App` 顶栏“开启第二天”和今日页入口都传入这个边界。
- 拒绝规则：起床在未来、入睡不早于起床、时长不在 1h~<24h、新的入睡时刻不晚于已有记录最后时间点。手动和推算值都适用；正常快速路径的提交形状不变。手动值启动前若刷新无法读取原生状态，失败关闭，不用陈旧镜像继续。
- 所有拒绝在写入前发生；不修剪、不改写已有记录。新增 `tests/core/cycles.test.ts`；应用、UI、E2E 测试覆盖默认、手动跨午夜、无效顺序、时长越界、重叠（手动与推算）、刷新失败、正确提交、重载、App 传入的上一周期默认值/活动边界、统计口径和原快速路径。

## 验证证据

- 聚焦测试：`tests/core/cycles.test.ts`、`tests/core/time.test.ts`、`tests/application/application.test.ts`、`tests/ui/features.test.tsx` 共 **79 通过**。
- `node scripts/verify.mjs check`：exit 0；类型检查、观察模式 lint/arch 通过；Vitest **255 通过 / 1 个私人样本显式跳过**。
- `node scripts/verify.mjs strict`：exit 0；严格 lint/arch、格式通过；Vitest **255 通过 / 1 跳过**；属性 **9 通过**；差分自检识别 6 类扰动（note/source/endAtMs/category/parentId/now），**26 组合成差分 0 差异**；浏览器 Playwright **15 通过**（含新增用例）；原生 JUnit **36 通过**（34 TimerRepository + 1 SharedTimerContract + 1 工程示例；本轮未改原生输入）。
- 应用层证据：显式入睡时刻原样到达原生并持久化；重载后 `sleepAtMs`/`sleepDurationMs`/`awakeBudgetMs`/`targetAtMs` 保持；`summarizeCycle` 主睡眠与记录时刻一致；旧周期按既有生命周期封口在该入睡时刻；手动/推算重叠、顺序、时长在原生调用前拒绝，持久数据不变；手动值在刷新失败时拒绝启动；只传时长的正常路径仍反推入睡时刻。
- 浏览器 E2E（375×812、`Asia/Shanghai`、固定时钟，合成 `schema-3` 数据）：默认入睡 `2026-11-12 23:30`；手动 `2026-11-12 22:15 → 2026-11-13 07:00`，预览 `8h45m` 并正确关闭；入睡晚于起床显示“起床时间要晚于入睡时间”；手动入睡 `08:30` 早于当前周期最后活动 `09:00` 显示重叠拒绝；原快速按钮仍把入睡更新为 `00:30`。保存只关闭对话框，不改写浏览器本地记录。截图见忽略目录：
  - `test-results/manual-sleep/01-default-derived.png`
  - `test-results/manual-sleep/02-manual-cross-midnight.png`
  - `test-results/manual-sleep/03-invalid-order.png`
  - `test-results/manual-sleep/04-overlap.png`
  - `test-results/manual-sleep/05-submitted-closed.png`

## 独立评审与修订

独立代理按原始需求和增量评审，无阻断项。采纳并修订：

- 推算路径原本可以保存早于活动周期开放段起点的入睡值，`closeForNextSleep` 会把开放段压成零长度，重载清洗时丢失一段清醒时间。现在手动和推算值都做同一重叠校验，UI 即时提示“改短睡眠时长或手动选择入睡时间”；相应把原来的“只改起床/时长”回归测试改为明确拒绝该损坏场景。
- 手动启动前刷新失败时，原实现会拿陈旧镜像通过重叠校验。现在手动值在 `beginNextCycle` 中刷新失败即失败关闭，不开始新周期；按时长推算的既有刷新失败语义保持不变。
- 有活动周期时边界只看该周期（历史异常数据里更晚的关闭时刻不再把新入睡时刻推到未来），并补了领域测试。
- 修正手动模式解析失败时“睡眠时长”回退到隐藏自动时长的问题；补了 `aria-describedby`/`aria-invalid` 和保存前未来起床标记。
- 补测 App 传入的上一周期默认时长与活动周期边界（直接渲染 `SleepDialog`）、`summarizeCycle` 统计口径，以及提交后关闭截图。

未改：DST 无效本地时间（例如 `America/New_York` 春季跳变）仍沿用浏览器 `Date` 归一化；目标环境 `Asia/Shanghai` 无夏令时，本轮不扩张时区模型。

## 证据边界与剩余

浏览器路径不等于 Android 真机 E2E：原生活动计时、通知栏、覆盖安装后的状态恢复仍需设备步骤。当前环境没有 `android/keystore.properties` 正式签名配置，debug APK 只能使用 Android 测试证书（`CN=Android Debug`），不能覆盖已安装的正式签名版本；不生成替代生产 key。

待审 PR 和新 debug APK 见交付说明；本轮不合并、不发布。
