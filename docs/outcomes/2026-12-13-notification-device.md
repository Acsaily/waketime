# 通知计次后今日页直接更新：单机预览 20 设备结果

在授权的 MuMu 实例 2（Android SDK 35）上，今日页保持打开。程序从预览前台展开 Android 系统通知，只点一次目标「计次」，再收起仍由同一会话接管的通知栏。**返回后的首张截图已经显示「已完成 5 段、本段从 18:28 起」**，操作前为「已完成 4 段、本段从 16:45 起」。没有再点、编辑、合并、切页、重启或主动刷新，也没有通过 Windows 鼠标或调用业务接口代替点击。

## 计次与持久化

- 观察器先记录 `ARMED`，随后只出现一次 `LAP RECEIVED rev=-1 → LAP READY rev=25 → LAP COMMITTED rev=26`，以 `DONE` 结束，没有 `GAP`。当前周期 5 → 6 段。原开放段按 `source=notification` 封口，与唯一新开放段在 18:28:41.062 精确相接。原生和历史的持久段字段一致，旧周期逐字段不变，109.275 秒补记和 74.031 秒暂停均保留。
- 主机记录的命令完成时刻：计次 18:28:45.421，收起 18:28:46.216，首张返回截图 18:28:47.403。截图采样距收起命令完成 1.187 秒，这是观察时刻，不是精确绘制耗时。原生边界使用既有单调时钟锚点；操作前后设备墙钟与时间轴均相差 3.823 秒，不能将主机截图时刻减原生边界当成刷新耗时。
- 本地忽略目录 `test-results/mumu-e2e/preview20-automatic-lap/`：脱敏 `before-today.png`、`returned-today.png`、`acceptance.json`，以及 `preview-actions.txt`、`before-snapshot.json`、`after-snapshot.json`、`result.json`。升级对照在 `test-results/mumu-e2e/issue11-e474/upgrade/upgrade-report.json`。不要在保留设备证据的工作区启动会清理默认输出目录的 Playwright 命令。

## 如何证明点的是这张通知

普通前台守卫只认组件式焦点。这里的系统通知栏是非组件式窗口，而且隐藏时也会存在。专用路径 `scripts/mumu-preview-lap.mjs` 只适用显式实例 2、已核验 serial、独立预览包、版本 20、合成基线和 `--execute`。它不改变通用输入、前台判定、生命周期命令或 shell 白名单。

1. 既有系统树中的应用名和两个 `android:id/action0` 都属于 SystemUI，无法单凭控件或名称确定发布包。因此只在独立 debug 预览通知标题增加进程级随机标记，通过目标包私有缓存核验标记和进程。标记不含业务数据，不写入计时或历史；release 源集直接返回原标题。没有新增权限。
2. 在同一份窗口查询中，将唯一当前焦点关联到实际窗口，核验用户、显示屏、窗口类型、包和 UID，并与状态栏进程及会话对照。先证明目标应用前台且通知栏不可见，再由同一守卫会话展开。窗口令牌或所属进程变化、遮挡、真正空焦点均停止。
3. 两次独立读取完整层级，核对同一通知行内的进程标记、应用名、计时状态、动作位置与可见可点性。两次 UIAutomator 均返回 139，但都在唯一新路径留下了完整、可解析且相互印证的层级；空树、截断、歧义或过期均拒绝。窗口及通知树在内存检查，不存整机转储。
4. 最后重检前台所有权、进程、原生与历史基线、观察窗口和几何稳定性。在发出计次前独占记录尝试，结果不明也不补点。只有确认仍是同一通知栏才收起。首次命令入口因模块顶层等待而在设备调用前退出，证据目录为空；修正入口并经假工具拒绝测试后，实际设备只展开一次、点击一次。本批预算已使用，**不可重复执行**。

## 版本与验证边界

`dist/apks/waketime-0.9.2-cycle-preview.6-ca4d085-debug.apk` 为 4,489,166 字节，`com.personal.waketime.offline.cyclepreview` versionCode 20。与 19 同签名，升级前、覆盖安装后、重开和点击前的合成原生及历史数据全等。包内 9 个 Web 资产与 19 逐字节一致，未改计次或页面刷新逻辑。页面同步沿用[预览 19 的实现](2026-12-13-notification-sync.md)。自动验收命令入口修正不改变 APK。

- `node --test scripts/mumu-preview-lap.test.mjs scripts/mumu-notification-watch.test.mjs`：33 项受限路径测试和 3 项观察器测试通过，含失焦、其他同名卡、同名按钮、遮挡、移动、禁用、重复调用及结果不确定。观察器仍支持 18 和 19。`node scripts/mumu-cli.mjs selftest` 原 23 组通过；变更脚本严格 lint 通过。
- JDK 21、`WAKETIME_CYCLE_PREVIEW=1` 下 `:app:testDebugUnitTest :app:compileReleaseJavaWithJavac :app:assembleDebug` 离线通过。原生 73 项测试通过，release 编译产物不含标记内容和缓存路径。
- 本次只证实上述模拟器、预览包和一次真实系统通知操作。未操作手机或正式包，未复验其他 Android 实现。若需撤回，可停止使用专用入口，以 `772282d` 为对照移除预览标记和验收脚本，用更高版本前向升级；不要降级或清数据。
