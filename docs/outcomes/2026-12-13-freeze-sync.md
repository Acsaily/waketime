# 今日页自然到限后，先同步冻结记录再等用户填睡眠

单机预览 22（`9830b1d`）修正保存睡眠**之前**的今日累计和历史镜像。保持今日页打开，原生到限后即可看到已记录的清醒时间、保留的暂停和新增待确认时间，不需要先编辑、切页、记录睡眠或重启。

## 保存前的复现

11 月 18 日，Asia/Shanghai，合成记录。安全上限 21:49:00，最后一个开放段从 19:14:12.246 起，另有 74.031 秒真实暂停。墙钟抵达上限时，原生时间轴还差 3,823ms。23:12 查看今日页，尚未录入睡眠。

| 读数                   | 预览 21 对照 `05407be` | 预览 22                  |
| ---------------------- | ---------------------- | ------------------------ |
| 页面显示清醒           | 19h12m                 | 21h47m                   |
| 页面显示待确认         | 3h59m                  | 1h24m                    |
| 按页面归属计算的清醒   | 69,178,215ms           | 78,465,969ms             |
| 按页面归属计算的待确认 | 14,341,785ms           | 5,054,031ms              |
| 服务已冻结时的历史会话 | running，旧段未闭合    | ended，旧段止于 21:49:00 |

差额 9,287,754ms 恰好是最后一段起点至上限。正确的待确认为上限后 83 分钟加原暂停 74.031 秒。对照版历史仍为运行态，单独用历史算自然日可以得到正确总数，但今日页把「按钮暂停」误当成「原生会话已停止」：状态改为 ended，却保留了 endAtMs 为 0 的段。归属函数因而从开放段起点算成暂停。

此前预览 21 的设备批次证实：原生冻结而历史仍为 running，随后真实表单一次保存和冷启动均通过。早读的具体调用时序来自本轮合成重现，设备当时没有记录逐次桥调用。设备证据保留在本地 `test-results/mumu-e2e/issue11-21-e485/after-limit/`，本轮没有操作设备。

## 修复与反例

- 原生服务在读取中触发冻结时，仓库先完成持久化，再在锁外通过已有窗口信号通知应用。普通刷新、已冻结状态和不确定写入不发成功事件。补觉到限保留补觉标记，即使随后通知显示失败也不会漏掉已提交的冻结。
- 原先页面只在墙钟首次越限时读一次。现在以 `observedAtMs + (limitAtMs - effectiveAtMs)` 计算下一次读取的墙钟时刻。首次读取过早时，新时间样本会调整下一次读取；未取得样本且没有时钟异常时，使用原安全上限。关闭通知也能生效，不依赖固定补偿值或定时刷写历史。
- 前台恢复和原生事件仍走 `refreshLive` 的写入队列。切换周期、版本变动、进入维护或冻结时，取消旧预约；已经入队的回调也会检查周期与 revision。两条路径交错抵达同一冻结状态时不重复落盘，保存失败后仍可重新同步。
- 今日页把按钮门禁和会话事实分开。在等待原生读回的短暂窗口内，未闭合的运行段仍按原计时状态归属，上限后的时间由已有统计规则计入未知；用户明确暂停的区间和补觉不会改作清醒。

## 复验方法与证据

```powershell
$env:PERSONAL_SERVER_TOOLCHAIN="$pwd/.toolchain"
. .\scripts\env.ps1
$env:WAKETIME_CYCLE_PREVIEW='1'
$env:PW_PORT='4271'
npm.cmd test -- --reporter=dot
node node_modules/@playwright/test/cli.js test tests/e2e/next-day-overlap.spec.ts -g 'visible safety boundary|sleep after cutoff|post-wake stop|resuming and cold start|end nap and end timer' --project chromium --output .superpowers/sdd/2026-12-13-freeze-sync/replay --reporter=list
node --test scripts/mumu-notification-watch.test.mjs scripts/mumu-preview-lap.test.mjs
npx.cmd --no-install cap copy android
& "$env:GRADLE_DIST/bin/gradle.bat" -p android :app:testDebugUnitTest :app:compileReleaseJavaWithJavac :app:assembleDebug --offline --console=plain
```

- 本机 `.superpowers/sdd/2026-12-13-freeze-sync/review.json` 索引修复前 `red/` 和修复后 `candidate22/` 的合成 `before-sleep.json` 与同目录 360×800 截图 `before-sleep.png`。JSON 包含时钟读数、模拟原生、刚到限与 23:12 的实际历史、自然日统计和页面文字。旧版原生窗口未收到信号的测试栈在 `red/native-freeze.xml`。
- Chromium 定向 9 项通过：真实界面、应用及 RecordStore，模拟 Android 桥和时钟。无服务时首次到限仍运行，3,823ms 后第二次读取完成冻结，至 23:12 再无读操作。独立服务信号及回前台也分别验证。继续填入 22:10–23:10 主睡眠，保存一次从 23:10 计时，重开后睡前 21:49–22:10 可补，原活动与暂停保留。
- Android JUnit 77 项通过，其中真实仓库与服务配合可控时间验证：首次状态 running，单调上限前 1ms 不发信号，抵达时仅一次，后续刷新不重复。Vitest 367 项通过、1 个私人样本跳过，观察器与受限路径 43 项假设备测试通过。类型、架构门、变更文件严格 lint 通过。未重跑完整 strict 或设备验收。

归档 `dist/apks/waketime-0.9.2-cycle-preview.8-9830b1d-debug.apk`，4,489,846 字节，versionCode 22，与 21 同为 `com.personal.waketime.offline.cyclepreview`，签名证书一致、权限不变且无 `INTERNET`，7 个 Web 文件与受测构建逐字节相同，无嵌套 APK。保留旧包和原受限验收版本；如需回退实现，以 `05407be` 为对照，仅向更高版本前向升级，不清数据或降级写入。设备复验须另行授权。
