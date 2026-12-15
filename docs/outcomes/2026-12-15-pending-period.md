# 睡前时间按所选自然日统计，分配时保留原段

单机预览 23（`fe63297`）沿用分类统计的周、月、年范围。「本期」只计入所选日期内已归属的清醒时间。跨期段在两期都能找到，分配会改整段。只想改其中一部分时，在「细分 / 备注」中先拆分。

## 为什么会看起来和主睡眠重叠

以下均为合成记录，时区 Asia/Shanghai。对照版 `8df4128`（预览 22 代码 `9830b1d`）的 `Stats` 从所有周期找待分配段，列表与弹窗又把起床日拼在原段钟点前。两种错误可独立出现。

| 场景                                       | 修复前                                                | 预览 23                                                            |
| ------------------------------------------ | ----------------------------------------------------- | ------------------------------------------------------------------ |
| 周六 11 月 14 日 22:00–23:00，周一查看本周 | 本周 0m 清醒，仍有 1h 待分配                          | 无待分配卡                                                         |
| 周六起床，周日 01:00–02:00，查看同一周     | 列表和弹窗写成周六，恰落在当天 00:00–08:00 的主睡眠内 | 均显示周日，与周日历史相符。周一自动换周后消失，翻回上周可见       |
| 周日 23:40:00.123 至周一 00:40:00.123      | 周一所在周显示整段 1h                                 | 上周 1,199,877ms，本周 2,400,123ms。两侧分别显示 19m、40m，整段 1h |

该例中主睡眠与活动分属不同日期。另有实际区间相交的保护用例，见 `tests/application/activity.test.ts`。重复补记和覆盖主睡眠会被拒绝，主睡眠覆盖独立补记时须先核对，核对前记录不变。没有据此改写历史。

## 统计和编辑使用同一条记录

`buildCalendarDayTotals` 随 `summarizeCycleWindow` 取得每段实际计入分类的毫秒数，共用待确认、补觉、重叠裁剪和计时上限处理。`pendingForPeriod` 只合并所选自然日内同一原段的贡献，按开始时间倒序。合计包括第七段及以后，列表仍显示最多六段。时长沿用整分钟显示，不足一分钟的正值标为 `<1m`。

分配弹窗与编辑器显示整段范围和本期份额，跨期另有提示。保存沿用原周期和段 ID，独立活动沿用原活动入口。跨周分配后本周清醒仍为 40m，重开后的周一时间轴显示新分类，原周期仍只随上周导出。下载 JSON 核对了段 ID、备注、来源和毫秒起止。另一路修改备注再拆分，重开后两段连续且外边界不变。

## 本地验收

- `npm.cmd test -- --reporter=dot` 通过 373 项，私人样本 1 项未启用。`node scripts/verify.mjs strict --areas domain,application,data,contract,native` 通过，含类型、严格 lint 与架构、格式、10 项属性、差分自检、26 组隔离基线差分和 77 项 Android JUnit。
- Chromium 另用隔离工作目录和 `--output` 跑完 54 项，含 `tests/e2e/pending-period.spec.ts` 的 7 项。360×800 覆盖换周、月年翻期、跨年、同日起床两次且段 ID 相同、六行上限，以及纽约夏令时 23 小时的周日。`tests/core/pending-period.test.ts` 覆盖毫秒分摊、恰到零点、已闭合的活动与开放段。旧版原始四例均失败，合成截图在本机 `.superpowers/sdd/2026-12-15-pending/` 下的 `red/` 和 `candidate23/`，可按 `sunday.png`、`cross-week.png`、`whole-dialog.png`、`edit.png`、`after-reopen.png` 查找。
- `node --test scripts/mumu-notification-watch.test.mjs scripts/mumu-preview-lap.test.mjs` 通过 48 项假设备测试。仅增加版本 23，拒绝错配的基线、进程标记、通知行及未知版本 24。

本机保留既有未提交的 `dist/web/` 构建配置。公开分支复验请在无归档包的检出目录运行，避免默认构建清理 `dist/`。使用项目 JDK 21 和 `WAKETIME_CYCLE_PREVIEW=1`，运行 `npx.cmd --no-install cap copy android` 与 Gradle `-p android :app:assembleDebug --offline`。归档 `dist/apks/waketime-0.9.2-cycle-preview.9-fe63297-debug.apk`，4,490,254 字节。与预览 22 同包名 `com.personal.waketime.offline.cyclepreview`、同签名、同权限，无 `INTERNET` 或嵌套 APK，7 个 Web 文件与受测构建逐字节相同。

PR #5 保持草稿。未操作设备，安装升级和实际通知交互待另行授权。回退时以 `8df4128` 为实现对照，沿用更高版本号前向升级并保留记录。
