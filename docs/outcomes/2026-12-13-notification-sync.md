# 通知计次后，今日页应直接显示新段

预览版 19（`e3fdea0`）让打开的今日页在收到原生提交信号后重读计时。正常计次一次，收起通知栏即可看到新的「本段从」、增加一段的「已完成」及待补备注。无需合并、编辑、切换页面或重启。这个路径已用原生单测和浏览器合成桥验证，Android 实际通知到可见 WebView 的端到端复验还需另行授权。

## 18 的问题与 17 的区别

17 升级到 18 后，原生与历史记录和升级前逐字段一致。18 首轮观察窗口内没有动作事件，未确认窗口内点击。后续独立观察中，服务记录了两次 `LAP RECEIVED → READY → COMMITTED`，revision 22 → 23、23 → 24。初始快照为 revision 21、3 段；合并后的最终快照为 revision 25、5 段，两个边界分别为 16:45:04.549 和 16:45:08.923，只有一个开放段，原补记与暂停间隔保留。服务提交次数不能反推出手指点击次数。负责人反馈直到合并才刷新，最终镜像一致不能证明操作当时立即刷新。[17 的另一次未见提交](2026-12-13-notification-recovery.md)仍没有足够证据确定原因。

`5d49361` 上复现：模拟原生已经计次，保持页面打开，不发送前后台切换事件。2 秒后仍显示 09:00 起、已完成 0 段。原生服务虽保存状态，却没有通知已打开的 WebView。React 的 500ms 时钟只更新显示时间；通常靠初始化、重新回前台或其他应用操作重读原生。通知栏收起不保证触发 `appStateChange`。这解释了不切换前后台时的缺口，未记录上一次设备操作时的全部生命周期事件。

## 修复和保护

- 服务对实际推进 revision 的计次、结束补觉和结束计时，提交后、刷新通知或停止服务前，向已挂载的插件窗口发出 `wakeTimerNotificationChanged`。不带业务数据，不轮询，不按时间合并动作。拒绝、同一瞬间没有变化、保存结果不确定和普通刷新不会发送成功信号。窗口失效或后续通知失败不能把已提交动作标成拒绝。
- 插件与 React 都在卸载时解除监听。页面通过已有的 `refreshLive` 队列读取原生权威状态，沿用维护门禁和整份历史镜像替换，回前台、冷启动仍补读。没有引入新存储、权限或在线服务。
- 目标段变化后，旧编辑器保留可复制的备注，阻止过期保存；相邻段变化时要求重新选择合并对象。活动段保存、合并携带界面读到的 revision，在应用队列和原生同步写入处分别检查。历史记录编辑与不带 revision 的旧入口保留原合同。

## 复现与交付

在本地保留 `dist/web/` 的工作区中运行。Playwright 使用独立 `--output`，避免清理设备证据。不要从会清理整个 `dist/` 的检出目录构建本机归档。

```powershell
$env:PERSONAL_SERVER_TOOLCHAIN="$pwd/.toolchain"
. .\scripts\env.ps1
$env:WAKETIME_CYCLE_PREVIEW='1'
$env:PW_PORT='4257'
node node_modules/@playwright/test/cli.js test tests/e2e/next-day-overlap.spec.ts tests/e2e/features.spec.ts -g 'notification sync|history navigation, edit, split and merge' --project chromium --output .superpowers/sdd/2026-12-13-notification-sync/replay --reporter=list
npm.cmd test -- --reporter=dot
node --test scripts/mumu-notification-watch.test.mjs
npx.cmd --no-install cap copy android
& "$env:GRADLE_DIST/bin/gradle.bat" -p android :app:testDebugUnitTest :app:assembleDebug --offline --console=plain
```

- Chromium 7 项通过。实际应用和 RecordStore 配合模拟原生状态及事件；360×800 下确认 11:59 新段、已完成 1 段、待补备注与草稿保护。连续两次合法计次、结束补觉、结束计时、前台和冷启动补读、旧合并预览失效及两种屏宽的正常拆合通过。本地 `.superpowers/sdd/2026-12-13-notification-sync/` 的 `red/` 有修复前失败上下文，`intermediate/` 记录刷新已通但旧表单仍可保存，`green/` 内有 `one-lap.png`、`stale-editor.png`。
- Android JUnit 72 项通过，含 15 项服务测试。实际服务分派、仓库及插件装卸配合合成存储，Android 通知显示和 WebView 投递由测试替身隔离。Vitest 340 项通过、1 个私人样本跳过，随后新增的窗口卸载测试独立通过。观察器 3 项假日志测试、类型、变更文件 lint 及严格架构检查通过。未重跑 strict，也未在本轮操作设备。
- `dist/apks/waketime-0.9.2-cycle-preview.5-e3fdea0-debug.apk`，4,488,446 字节，versionCode 19，`com.personal.waketime.offline.cyclepreview`。与 18 验签通过且同证书；7 个 Web 构建文件与包内逐字节一致，DEX 和 Web 均有同名事件，DEX 保留调试观察标签，无嵌套 APK。

## 下一批只验一次真实通知

另行授权后按[受守卫的观察步骤](2026-12-13-notification-recovery.md#下一批设备验收先观察再点一次)核实同包、签名、合成记录与前台，保存 18 → 19 升级前后快照。观察器同时支持 18 和 19。保持今日页打开，确认可计次，先记下原生 revision、段数和开放段，再等 `ARMED`。在有效窗口内只按一次已确认目标通知的「计次」，收起通知栏后先取今日页证据，不通过其他操作刷新。对照 `COMMITTED`、revision +1、旧段 `source=notification`、唯一相接新开放段和持久化历史。遇到未更新或数量不符，先保留界面、快照及观察记录，不补点、不合并。旧包保留作对照；不降级安装或覆盖数据，有问题按更高版本向前修复。
