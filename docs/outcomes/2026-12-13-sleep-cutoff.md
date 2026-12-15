# 先到安全上限，醒后仍从实际起床时刻计时

睡前无需操作手机。醒后打开「今日 → 记录睡眠」，填真实起床时刻，再填入睡时刻或睡眠时长。没有其他醒后事实时，保存一次即从起床时刻计时。旧周期到上限后、入睡前的时间仍可在「历史 → 每日明细」补记。

## 同一晚的前后对照

合成时区 Asia/Shanghai。11 月 16 日 22:00 起床，17 日 21:00 计次，剩下的是未分类段。22:00 到达保护上限。17 日 23:00 入睡，18 日 08:00 起床，08:15 保存。手填 23:00 和按 9 小时反推均使用真实表单。

| 观察项        | 预览 20（`e2bb4c4`）         | 预览 21（`d91252d`）         |
| ------------- | ---------------------------- | ---------------------------- |
| 第一个运行段  | 08:15 起                     | 08:00 起，唯一开放段，未分类 |
| 18 日今日累计 | 清醒 0m、睡眠 8h、待确认 15m | 清醒 15m、睡眠 8h、无待确认  |
| 主睡眠        | 23:00–08:00，9h              | 23:00–08:00，9h              |

17 日清醒 22h，22:00–23:00 待确认 1h，23:00–次日 00:00 主睡眠 1h。旧周期从前一天 22:00 算起，实际清醒 24h，未知 1h。新周期参考截止为 18 日 23:00，安全上限为 19 日 08:00，均未按提交时刻顺延。

## 为什么旧版本多出 15 分钟待确认

`ReviewPolicy.freezeIfDue` 正确地在上限封口，随后生成一条开放的 `missed-recording` 区间。旧版 `cutForNextDay` 只在入睡早于这条区间的起点时排除它。入睡等于或晚于上限时，切日把它在醒后又截出一段，`saveNextCycle` 取最后占用时刻作为 `openAt`，运行起点于是变成 08:15。

现在先把入睡前的未知留给旧周期，再判断醒后是否有其他事实。旧保护产生的开放尾段不自动成为新周期的暂停。补记可能推后 `blockedAtMs`，但不能推后 `limitAtMs`；仅当从原上限到新边界由连续的补记和剩余漏记区间组成，且最后一段是补记时，才认作同一条尾段。中间已有独立事实或来源不明时保留未知。

- 醒后确有闭合活动且没有继续运行的证据时，活动前后的未知保留。例如 08:01:00.001 停止、08:07 才触发旧上限，则后续暂停一直保留到 08:15，不从 08:07 偷跑。
- 明确有界缺口、时钟异常和补觉拦截不按普通自动尾段处理；迁移投影沿用原规则。已有确认边界、分类、原段 ID、备注、睡眠评分及附件引用继续保留。补觉不换周期。只想从当前时刻开始的接续入口不变。
- 保留原生计时权威、revision 校验、跨存储事务与重开恢复。没有改变系统时钟、原生冻结政策或备份格式，也不追溯修改已保存的有界待确认区间。

## 复验与交付

在保留 `dist/web/` 配置的本地工作区执行。Playwright 单独指定输出，避免清理设备证据；会清理整个 `dist/` 的检出目录不应放置 APK 归档。

```powershell
$env:PERSONAL_SERVER_TOOLCHAIN="$pwd/.toolchain"
. .\scripts\env.ps1
$env:WAKETIME_CYCLE_PREVIEW='1'
$env:PW_PORT='4267'
npm.cmd test -- --reporter=dot
node node_modules/@playwright/test/cli.js test tests/e2e/next-day-overlap.spec.ts -g 'sleep after cutoff|cutoff after wake|24h automatic cutoff|post-wake stop|clean overnight|independent record needs review' --project chromium --output .superpowers/sdd/2026-12-13-sleep-cutoff/replay --reporter=list
node --test scripts/mumu-notification-watch.test.mjs scripts/mumu-preview-lap.test.mjs
npx.cmd --no-install cap copy android
& "$env:GRADLE_DIST/bin/gradle.bat" -p android :app:testDebugUnitTest :app:assembleDebug --offline --console=plain
```

- Vitest 360 项通过、1 个私人样本跳过。应用测试用真实 RecordStore、合成内存文件和模拟 TimerPort，覆盖入睡和起床边界前后 1ms、一次及连续补记、保留醒后证据、并发 revision、重复保存、提交后中断恢复、全量导出及恢复。类型、变更文件严格 lint 和架构门通过。
- Chromium 定向 8 项通过。已查看本机 `.superpowers/sdd/2026-12-13-sleep-cutoff/` 下 `red/` 和 `candidate21/` 子目录内的 360×800 截图；`wake-manual.png`、`wake-derived.png` 对照新段和今日累计，`previous-manual.png` 显示睡前可补空档。浏览器用合成时钟和模拟原生桥。
- Android JUnit 74 项通过。`lateMainSleepAfterCutoffReanchorsOneOpenSegmentAtWake` 以真实原生仓库和可控时钟核实：上限前 1ms 仍运行，恰到上限则拦截，保存前旧待确认 10h15m；按切日候选替换并重开后，新周期睡眠 9h、清醒 900,000ms、待确认 0ms，继续计次未改变新上限。原生测试手工提供候选，切日生成逻辑由应用和表单测试覆盖。
- 观察器兼容 18–21，专用通知路径只接受 20、21 且安装版、基线、进程标记与卡片版本必须一致。40 项假设备和合成日志测试通过。本轮未操作设备、未触发真实通知、未重跑完整 strict。

归档 `dist/apks/waketime-0.9.2-cycle-preview.7-d91252d-debug.apk`，4,489,326 字节，versionCode 21。与 20 同为 `com.personal.waketime.offline.cyclepreview`，两包验签通过、证书一致，权限列表不变且无 `INTERNET`。包内 7 个 Web 构建文件与测试构建逐字节一致，无旧 Web 包或嵌套 APK。保留旧包。设备复验另行授权；遇异常先保留记录与证据，以 `e2bb4c4` 为对照，在更高版本修正后前向升级，不降级覆盖。
