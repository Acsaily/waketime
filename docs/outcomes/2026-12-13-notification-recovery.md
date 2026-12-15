# 通知计次：预览版 17 的设备结果与 18 的复验方法

预览版 17 的通知计次**未通过**。负责人确认点了一次，但回到应用后，原生和历史都没有新增段。预览版 18 修正了可单独复现的服务异常，并加了调试观察入口。17 那一次是否送达服务仍未知，18 尚未安装到设备。

## 实例 2 上已经证实的结果

同签名 15 → 17 后，安装前、安装后和启动后的历史与原生记录逐字段相同。三个合成周期、79 和 83 分与备注保留。12 日的 20:43:00–20:44:49.275 按原边界补记为日常，再更正备注；清醒 2h15m → 2h17m，待确认 18h44m → 18h43m，原运行段 ID、21:49 起点和当日的 2h11m 未变。13 日暂停再接续，74.031 秒保留为未知。切后台 12.387 秒，两张截图相隔 26.992 秒，秒表前进 27 秒。应用内计次一次，当前周期 2 → 3 段、仅一段开放，冷启动后读回一致。

通知显示已完成 2 段和「计次」。展开时窗口名为 `NotificationShade`，项目守卫未能解析出焦点包，停止自动输入。13:55 的通知前基线、负责人操作后 14:24 的快照和 14:26 经 `exec-out` 独立重读的原生 XML 与历史一致，revision 21、3 段，开放段仍从 13:53:21.157 开始。上次没有覆盖点击全程的投递记录，事后短日志不足以区分未送达、拒绝或写入失败。证据在本地 `test-results/mumu-e2e/issue11-17/continued/acceptance.json`、`continued/target-notification.png`、`continued/postnotification-snapshot.json` 与 `owner-lap-e427/returned-snapshot.json`（后面三项相对同一 `issue11-17/`）。

## 18 修了什么

`35eaa46` 上模拟不确定写入后，服务入口和 ticker 都在 `TimerRepository.requireCertain()` 抛错。只隔离 Android 通知和提示界面后，真实服务的 `ACTION_LAP → repo.lap` 也复现：捕获写入异常后，仍经 `pushNotification → getState` 再次抛错。原始失败栈保存在本地 `.superpowers/sdd/2026-12-13-preview18/dispatch-red.xml`。

`3312fdf` 在读取状态或写入结果不确定时撤掉定时刷新、停止服务，不再重试动作，不解除仓库写保护；冷启动无法提供有效计时状态时先用无动作通知履行前台服务要求。Android 偏好提交或读回抛异常时也进入写保护。若收到恢复提示，先强行停止应用，重新打开核对记录，不要再次按计次、清数据或覆盖恢复。已经写入但结果不确定的操作可能在重开后出现。

通知使用显式 `PendingIntent.getForegroundService`，计次、结束计时、结束补觉分别使用请求码 21、22、23。17 的 APK 服务声明、动作常量和服务分派对应，没有证据证明这次投递失败源于请求码或动作绑定，故未改按钮语义。

## 下一批设备验收：先观察，再点一次

只在另行批准的专用实例、合成数据、同包同签名并完成升级快照核对后进行。守卫重新确认实例名、serial、预览包版本 18 与前台；若正处于补觉、已暂停、待确认拦截或维护状态，停止这一项。上一批的 revision、段数和端口不作为下一批的前提。

```powershell
# $adb 和 $serial 使用本次确认的 MuMu 工具路径和实例 2 实际地址。
$target = @('--adb', $adb, '--instance', '2', '--instance-name', 'Android Device-2', '--serial', $serial, '--package', 'com.personal.waketime.offline.cyclepreview', '--execute')
node scripts/mumu-cli.mjs identity @target
node scripts/mumu-cli.mjs snapshot @target --label before --allow-raw-data synthetic
node scripts/mumu-notification-watch.mjs @target --seconds 180
```

同一位操作者看到 `ARMED` 后，在观察窗口内通过真实系统通知**只点一次**目标「计次」，回到应用，记录界面。守卫无法确定焦点时不得自动输入；由已获批准的操作者在界面操作。等待观察完成，再用 `node scripts/mumu-cli.mjs snapshot @target --label after --allow-raw-data synthetic` 读回。不要同时启动会清理 `test-results/` 的浏览器测试。

观察器只读，先丢弃基线，再约每秒用既有守卫核对实例并读取最多 500 行，窗口重叠去重。仅预览 debug 包发出 `WakePreviewAction`；观察器仅将匹配的有限动作、结果码和 revision 写到它打印的 `test-results/mumu-e2e/<run>/preview-actions.txt`，不保存原始日志。正常刷新不输出事件。`-1` 表示没有可信 revision。

- `LAP RECEIVED` 表示已进服务；`READY` 表示已读取状态并进入前台，随后 `COMMITTED` 表示仓库已返回新 revision。若另有 `NOTIFY_FAILED` 或 `READ_FAILED`，按提交后的独立失败处理，不重复点。
- `REJECTED` 或 `UNCHANGED` 表示动作拒绝或未推进；`WRITE_UNCERTAIN` 表示提交结果不确定。保留两侧快照，停止后续写入。
- `GAP`、异常退出、未出现 `DONE` 或窗口内无 `RECEIVED`，均不能独自证明系统没有送达。日志是排查线索，不替代持久记录。
- 普通运行且无并发修改时，验收需 revision +1、刚关闭的旧段 `source=notification`、只新增一个开放段，前后边界相接，历史与原生一致，旧补记和暂停区间保留。未达到就停下分析，不连续补点。

## 本地验证与交付

```powershell
$env:PERSONAL_SERVER_TOOLCHAIN="$pwd/.toolchain"
. .\scripts\env.ps1
$env:WAKETIME_CYCLE_PREVIEW='1'
& "$env:GRADLE_DIST/bin/gradle.bat" -p android :app:testDebugUnitTest :app:compileReleaseJavaWithJavac :app:assembleDebug --offline --console=plain
node --test scripts/mumu-notification-watch.test.mjs
node scripts/mumu-cli.mjs selftest
npm.cmd test -- --reporter=dot
```

原生 JUnit 68 项通过，其中 11 项服务专项。真实服务分派、仓库、合成时钟与存储，Android 通知界面和框架生命周期开销由本地桩替代。观察器 2 项假日志用例、守卫 23 组假设备检查、脚本 ESLint 通过。Vitest 339 通过、1 个私人样本跳过。沿用上一轮 Web 验证，未重跑 strict 或设备步骤。release Java 编译输出不含调试标签，debug APK 的 DEX 含该标签。未生成发布包。

归档 `dist/apks/waketime-0.9.2-cycle-preview.4-3312fdf-debug.apk`，4,487,218 字节，versionCode 18，与 17 同包 `com.personal.waketime.offline.cyclepreview`、验签通过且证书一致。9 个 `assets/public/` 条目与 17 逐字节一致，含 7 个 Web 构建文件和 2 个 Cordova 桥文件，无嵌套 APK。旧包保留；遇异常保留数据及证据，不降级安装。代码以 `35eaa46` 为对照，在更高版本修复后前向升级。
