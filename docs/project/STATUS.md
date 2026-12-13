---
updated: 2026-12-13
status: feat/cycle-recovery 单机预览版 v0.9.2-cycle-preview.6 已通过 MuMu 单次通知计次与今日页即时刷新复验，PR #5 保持草稿
---

# Current status

## Stage

2026-12-13 事项 #11 通知设备复验：单机预览 19 → 20（`ca4d085`）同签名升级前后记录全等。实例 2 一次真实系统通知计次，revision 25 → 26，收起后的首张今日页截图直接显示已完成 4 → 5 段，原生与历史一致。未补点、合并或手动刷新。本批单次预算已使用，下一步为 PR #5 草稿评审。见[脱敏证据、受限路径与边界](../outcomes/2026-12-13-notification-device.md)。

2026-12-13 事项 #11 通知刷新：预览 18 观察到两次原生计次提交，合并后的镜像一致，但负责人反馈今日页未及时刷新。`e3fdea0` 增加提交后的窗口通知与过期编辑保护；预览 19 已归档，原生 72 项及浏览器定向 7 项通过。下一步另行授权，在今日页不切换、不合并的条件下核验一次真实通知计次。见[复现、验收与升级](../outcomes/2026-12-13-notification-sync.md)。

2026-12-13 事项 #11 通知返修：预览 17 在专用实例 2 上通过原位升级、补记更正、暂停接续、后台走时、应用内计次和冷启动。通知可见，但负责人点击后原生与历史未变，未确认投递原因。`3312fdf` 修复另行复现的写入不确定后二次抛错，预览 18 已归档，原生 68 项通过。下一步另行授权升级，先开启限定调试观察，再核验一次真实通知计次。见[失败证据、恢复和设备复验步骤](../outcomes/2026-12-13-notification-recovery.md)。

2026-12-13 事项 #11 复验，`3ae42f4` 修复首次睡眠重复归属、恢复历史后起床计时延迟和旧会话起点倒置。真实暂停与醒后有界缺口仍待确认，跨日活动标明当日时长。预览版 17 已归档，与 16 同包名、同签名。本地 strict 通过，下一步为草稿评审及另行授权的设备覆盖升级、通知和后台计时验证。见[操作区别、复现与交付证据](../outcomes/2026-12-13-sleep-attribution-review.md)。

2026-12-13 事项 #11：`26cfaea` 支持在「历史 → 每日明细」补记、更正和撤销跨日活动，在「今日」用本机已改记录主动接续。未填时段保持未知。预览版 versionCode 16 与上一周期预览包同包名、同签名，已归档。下一步为草稿评审，获设备批次授权后核对覆盖升级、通知及后台行为。见[使用路径、合成复现与交付证据](../outcomes/2026-12-13-activity-recovery.md)。

2026-12-12 事项 #11 复审补修：普通过夜的换周期也先写恢复日志。合成故障测试确认原生提交后、首次历史写入前失败，重开能恢复评分、截图、备注和最新睡前记录，不新增例行永久检查点；见[复审补修证据](../outcomes/2026-12-12-auto-day-sleep.md#复审补修普通换周期的冷启动恢复)。

2026-12-12 事项 #11：PR #5 将原「开启第二天」改为「记录睡眠」，已验证普通过夜及滚动尾段重叠一次保存；今日与分类统计按本地自然日分摊，午夜不重置作息周期。历史、导出仍按起床日。完整本地 strict 通过；独立 debug 包用于体验，不替换正式版。见[行为、证据与升级路径](../outcomes/2026-12-12-auto-day-sleep.md)。

2026-12-09 事项11实施检查点：分支已快进 `cc2c15e`（离线发布 versionCode 14）；schema4、原生24h拦截、CAS 与维护门禁、恢复预览、补录、备份及日期视图已建立纵向链路。授权 MuMu 实例2 中旧 schema3 合成备份经默认历史恢复、人工同ID接续、真实计次及冷重启验证；独立审查仍有合同缺口，通知栏焦点未知停止，GitHub执行环境登录已经恢复，不能宣称完整验收或发布。见 [实现检查点和剩余合同](../outcomes/2026-12-09-cycle-recovery-implementation.md)。下方设计阶段内容保留其历史状态。

2026-12-09 新领域分支 `feat/cycle-recovery`（实际 HEAD 与本地 `origin/main` 同为 `81ec21e`，PR #1、#2、#3 已合入）：用户确认六轮 Q1–Q55 及补充护栏，作息漏记拦截、补录重建、待确认统计、schema 4 向后兼容、完整备份及设备迁移设计已落盘，**尚未实施**。最新基线已核对 PR2 `exportScope/exportRange/partial` 与 PR3 手动入睡/边界验证；原生原子维护门禁和两处存储恢复协议为实施验收前提。参见 [决策及证据边界](../outcomes/2026-12-09-cycle-recovery-domain-research.md)、[设计规格](../superpowers/specs/2026-12-09-cycle-recovery-and-migration-design.md)、[五批次计划](../superpowers/plans/2026-12-09-cycle-recovery-and-migration.md)、[ADR 0007](../adr/0007-cycle-time-attribution-and-schema4.md) 至 [0010](../adr/0010-cross-store-recovery-protocol.md)。下一步：审阅规格和计划，等待实施授权；仅文档更新，未运行新测试、未修改实现/设备或提交推送。

2026-12-07 增量分支 `feat/manual-sleep-start`（基于 `origin/main` / `4d63694`）：在既有“开启第二天”对话框增加可选入睡时间。默认继续按起床时间与睡眠时长反推；用户编辑入睡框后两个时刻成为权威，手动值经应用层校验后原样进入既有原生 `startCycle` 并持久化。手动入睡必须晚于已有记录的最后时间点，冲突在写入前拒绝；原快速/自动路径保持契约。本地严格门通过（255 Vitest / 1 私人样本跳过、9 属性、26 组差分零差异、15 浏览器 E2E、36 原生 JUnit），正在等待独立评审与待审 PR；不改变 schema、版本或已发布数据。详见 [实施与验收记录](../outcomes/2026-12-07-manual-sleep-start.md)。

2026-11-27 增量分支 `feat/period-export-card-spacing`（基于 `refactor/eng` / `7159ce7`）：修复统计面板零间距，历史面板保持 12px；设置新增按起床日、含首尾的日期范围预览与 TXT/PDF/JSON 导出（快捷项填充可编辑日期）；PR #2 体验反馈后改为统一导出卡片，单日按需精确选择作息周期，单周期文件口径保持，全量备份移至独立数据区。源代码、本地严格质量门及浏览器实际下载验证通过；原生 PDF 渲染/系统分享未实测。本轮等待独立 PR 评审，不改变已发布版本或 schema。详见 [增量验收记录](../outcomes/2026-11-27-period-export-card-spacing.md)。

2026-11-26 至 27：`refactor/eng` 从 v0.9.0 (`8307835`) 开始，用户确认 27 项工程决策并启动 Dynamic Workflow；源代码重构已通过独立验收。目标结构和规范见 [架构总览](../architecture/overview.md)、[领域语言](../../GLOSSARY.md)、[计划](../superpowers/plans/2026-11-26-engineering-refactor.md) 与 [调研决策](../outcomes/2026-11-26-engineering-architecture-research.md)。

- **源码与本地验收通过**：三个领域模块、独立应用状态与队列、平台适配、UI Feature 迁移及旧路径清理。`node scripts/verify.mjs strict` exit 0：229 TS 通过/1 私人样本显式跳过；9 属性测试、26 组合成差分零差异、6 浏览器 E2E、36 JUnit 通过，严格架构零违规并识别 34 个反例，lint/format 通过。26 对新旧画面对照无实质样式或布局差异。
- **生产 JSON 回归通过**：16 周期/140 段，合法记录与分类字段零变化，旧/新结果零差异，原文件未改。
- **原生验收部分通过**：候选 `waketime-0.9.0-eng-debug.apk`（测试证书）在授权 MuMu 实例同签名覆盖安装；启动前完整 JSON/native 相等，启动后仅活动周期 `updatedAtMs` 刷新（旧行为）；计时、计次及备注读回通过。首次前台冲突后用户重新授权，续测补觉开始/结束、停止/继续、前后台和冷重启通过；两次刷新仅活动周期更新时间变动。第二次续测通过历史/统计总览、分类颜色、活动段编辑/拆分/右滑合并、开启第二天（含非法时长拒绝）、结束周期、全量备份生成读回（2 周期/6 段）。第三次续测通过分类新增/改名/折叠/停用、睡前分配、统计下钻、同日重新开启周期、合成备份合并/覆盖/冲突/空覆盖保护与取消，最后确认 3 周期/7 段 running。系统 Photo Picker 焦点未知，门禁停止；剩余单周期导出、截图、通知栏和部分高级分类操作见验收报告。正式签名配置缺失，不发布 release 或安装真实手机。
- 当前完整证据与未验项见 [工程重构验收记录](../outcomes/2026-11-27-engineering-refactor-acceptance.md)。验收脚本已通过 23 组假设备自测与严格 lint；用户 2026-11-27 明确选择先收尾不测，本轮结束，不继续设备操作或追加验证。

v0.6.0（versionCode 8）已把历史页改为「周趋势 / 每日明细」两块面板：周条滑动、平均睡眠与入睡波动、相对参考截止偏移、每日柱状图/睡眠区间、按月日历与当天时间轴；保留原有编辑、拆分、合并入口。已在浏览器 375×812 / 360×800 验证交互，并同签名覆盖安装真机；安装前后逐段比对 0 变化（仅清掉 1 条原有零时长段）。用户已确认新历史页正常（2026-11-11）。

2026-11-14 新增「分类统计」交互预览（**未实施**）：`docs/previews/category-analytics-preview.html`，演示周/月/年堆叠柱状图、合计/分类折线、环形占比、每类总时间，以及分类改名/停用/新增后的联动。只在浏览器用演示数据验证；未改 App 源码、`data.json`、schema 或版本号。待用户确认方案后再决定是否做 v0.7.0。

2026-11-14 方案更新（**未实施**）：按用户决定改为独立「统计」页（今日 / 历史 / 统计 / 设置），导出移入设置，分类管理移到统计页的第二块滑动面板；周/月/年 + 合计/单类两版折线；新增系统分类「睡前时间（待分配）」；分段/合并/计次手感重做。分段交互预览见 `docs/previews/segment-tools-preview.html`，完整方案见 `docs/outcomes/2026-11-14-v070-stats-segment-proposal.md`。

2026-11-14 用户确认实施（**已实现，真机升级已验证**）：独立统计页、导出移入设置、分类管理进统计页、周/月/年、合计/单分类、环形占比；新系统分类「睡前时间（待分配）」在开启第二天时自动标记开放尾段，可改名、可分配、不可删除；拆分改为 1 分钟刻度盘，合并改为右滑确认，计次增加触感/音效但位置和今日页排版不变。版本号 0.7.0 / versionCode 9。实现记录见 `docs/outcomes/2026-11-14-v070-implementation.md`。

2026-11-16 用户提出四项分类改动后确认实施（**已实现，真机升级与数据回读已验证**）：分类颜色可改（12 色板、「自动」回退）、删除标签不删记录（有历史引用只停用）、标签分大类/小类（最多两级，`parentId`）、统计页「大类 / 细分」层级切换与下钻。schema 2 → 3，版本号 0.8.0 / versionCode 10。实现记录见 `docs/outcomes/2026-11-16-v080-category-hierarchy.md`。

2026-11-17 用户要求今日页分类汇总块改为**大类汇总 + 点大类看细分、点整块返回**（**已实现，真机已验证**）：新增 `TodayCategorySummary`，默认只列大类（含小标签时间），带 `›` 的大类可下钻，细分层顶部面包屑，点框内任意处回大类；导出页仍用完整路径汇总。版本号 0.8.1 / versionCode 11，schema 不变。记录见 `docs/outcomes/2026-11-17-v081-today-summary-drilldown.md`。

2026-11-23 按用户要求做两项交互（**已实现，真机已验证**）：统计页周/月/年「总清醒时间」卡片可点开，展开显示总睡眠时间与「清醒 : 睡眠」比例及分色条，再点收起；分类管理的大类可 `▾/▸` 收起/展开小标签。版本号 0.9.0 / versionCode 12，schema 不变。记录见 `docs/outcomes/2026-11-23-v090-stats-expand-category-collapse.md`。

v0.5.0 的自定义分类与手动补分段仍保留在基线中；v0.5.0 的「用户实际保存一次拆分 + 恢复备份」真机试用仍未单独收尾。

## Verified facts

- v0.9.0 本机（2026-11-23）：Vitest **118 用例 / 12 文件全过**（周视图新增 `sleepMs = 17h` 断言）；`tsc --noEmit` + Vite 构建通过；`:app:assembleDebug` / `:app:assembleRelease` 成功（versionCode 12 / 0.9.0）。交付包 `waketime-0.9.0-release.apk`（3,409,936 字节，SHA256 `cf3419d027155c5cd42b6fd8f46c8eb8d9a7d8acca87e754b2ef383cee9fbc7a`）。
- v0.9.0 真机（2026-11-23，Redmi Note 12 Turbo / `23049RAD8C`，Android 15，无线调试）：升级前备份 `docs/backup-from-phone/pre-v090-20261123/before-data.json`（**27 周期 / 236 段 / 22 分类**，SHA256 `a8fc82c6…`）与 `before-timer-state.xml`（`833e799a…`）；同签名覆盖安装 0.9.0 后逐段 **0 缺失、0 变化、0 新增**，分类完全一致，schema 仍 3；正式包装回后再读仍 27/236、0 变化。真机月视图展开「总清醒 360h27m / 总睡眠 165h1m / 69% : 31%」、再点收起；分类管理「工作」5 个小标签可收起/展开；`logcat -b crash` 无 App 崩溃。截图 `docs/shots/phone-v090-*.png`。
- v0.9.0 浏览器（2026-11-23，隔离演示数据 375×812 / 360×800）：总览卡展开显示「总睡眠 56h / 清醒 : 睡眠 30% : 70%」与分色条，再点收起（`aria-expanded` 回 false）；分类管理收起后子标签行数 3 → 1、再点恢复；360 宽无横向溢出。
- v0.8.1 本机（2026-11-17）：Vitest **118 用例 / 12 文件全过**（新增 3 个今日页汇总层级用例）；`tsc --noEmit` + Vite 构建通过；`:app:assembleDebug` / `:app:assembleRelease` 成功（versionCode 11 / 0.8.1）。交付包 `waketime-0.8.1-release.apk`（3,409,396 字节，SHA256 `d1ef56a6d0be348f314d59a807d7c33277da9dcf3b9bb07053ac4f61ea11d554`）。
- v0.8.1 浏览器块级验证（2026-11-17，隔离演示数据，375×812 / 360×800）：大类层「工作 5h30m / 日常 1h30m / 未分类 0m」，点「工作」进入「工作（未细分）2h、学日语 2h30m、机械 1h」，点框内任意处返回大类层；360 宽无横向溢出。今日页依赖原生 live 状态，浏览器用临时入口单独挂载该组件验证（入口已删除，未入库）。
- v0.8.1 真机（2026-11-17，Redmi Note 12 Turbo / `23049RAD8C`，Android 15，无线调试）：升级前备份 `docs/backup-from-phone/pre-v081-20261117/before-data.json`（22 周期 / 187 段 / 14 分类，SHA256 `4b306cda…`）与 `before-timer-state.xml`（`d6ebc268…`）；同签名覆盖安装 0.8.1（debug 读取 + 正式包）后逐段 **0 缺失、0 变化、0 新增**，仅 `appVersion` 0.8.0 → 0.8.1，schema 仍 3；正式包装回后再读仍 22/187。真机三态截图：大类层「工作 1h10m › / 日常 10m › / 吃饭 1h35m / 未分类 17m」→「工作（未细分）53m、迭代知我 17m」→ 点框内任意处返回；`logcat -b crash` 无 App 崩溃。截图 `docs/shots/phone-v081-*.png`。
- v0.8.0 本机（2026-11-16）：Vitest **115 用例 / 12 文件全过**；`tsc --noEmit` + Vite 构建通过；安卓原生单测 34 + 1 通过；`:app:assembleDebug` / `:app:assembleRelease` 成功（versionCode 10 / 0.8.0）。交付包 `waketime-0.8.0-release.apk`（3,408,672 字节，SHA256 `0e1e4dd1a210b2b43341de773f7a297ddaa5db96837113f2e8ed03d673ccafd6`）；debug 与 release 证书同为 `4fbcc019…`（`CN=Personal Waketime`）。
- v0.8.0 真机（2026-11-16，Redmi Note 12 Turbo / `23049RAD8C`，Android 15，无线调试）：升级前 v0.7.0 release（schema 2）经同签名 v0.8.0 debug 包覆盖后、启动前只读读出 **21 周期 / 180 段**，备份 `docs/backup-from-phone/pre-v080-20261116/before-data.json`（SHA256 `ad2e5138…`）、`before-data.prev.json`（`d7bffacb…`）、`before-timer-state.xml`（`63101c8a…`）；启动迁移后 schema 3 / 0.8.0，**逐段 0 缺失、0 变化、0 新增**，分类 12 个保留并补 `parentId`；覆盖安装正式包后回读仍 **21 周期 / 180 段**、与迁移后逐段一致；最终装回正式包，今日页数据与活动计时连续，统计页「大类/细分」、睡前时间分配卡、分类管理面板正常，`logcat -b crash` 无 App 崩溃。截图 `docs/shots/phone-v080-*.png`。
- v0.8.0 浏览器（2026-11-16，上一会话）：375×812 / 360×800 大类/细分切换、点大类下钻、层级配色、层级选择器贴标签、睡前时间分配正常，360 宽无横向溢出；未读写真机 `data.json`。
- v0.8.0 未在真机新建大类/小标签（避免改动用户当天真实分类目录）；该路径由单测与浏览器演示覆盖。模拟器仍为 v0.7.0，本轮未升级。

- v0.7.0 本机（2026-11-14）：Vitest **105 用例 / 12 文件全过**；`tsc --noEmit` + Vite 构建通过；安卓原生单测 34 + 1 通过；`:app:assembleRelease` 成功（versionCode 9 / 0.7.0，`VIBRATE` 已合并）。发布包 `waketime-0.7.0-release.apk`（3,404,412 字节，SHA256 `fe3442bf307b7913aabc5bf72998a91a5b132bb6d939aba1e8775e3869d08e6a`），签名证书与 v0.6.0 相同。
- v0.7.0 模拟器升级验证（2026-11-14，`product:ali`，Android 15，**非用户手机**）：v0.6.0 旧数据（周期 `2026-11-14`、开放段 `9c6fd63d…`）在同签名覆盖安装最终包后逐项不变；设置补齐反馈开关、分类补齐 `pre-sleep`；「开启第二天」生成新 ID `2026-11-14-2`，旧周期尾段 07:00–10:04 标为 `pre-sleep`；统计页分配回「工作」后起止/备注/总时长不变；拆分（08:44 分界）与右滑合并往返后恢复为原单段、原 ID；计次与反馈开关在设备上正常，`logcat -b crash` 无 App 崩溃。触感/音效体感模拟器无法确认。
- v0.7.0 数据安全修复（2026-11-14）：设备测试中发现同一天从「开启新的一天」重复录入会用相同周期 id 覆盖旧周期；已在 `startCycle` 统一走 `uniqueCycleId`，并加 2 个单测。v0.6.0 仍有这个旧风险，升级后不再出现。
- v0.7.0 浏览器隔离演示数据 375×812 / 360×800：统计页周/月/年、合计/单分类、环形占比、周期翻页正常，360 宽无横向溢出；睡前时间分配、分类改名、刻度拆分保存、滑条合并均写入隔离 `localStorage` 并正确回读。未读写真机 `data.json`。
- v0.7.0 真机（2026-11-14，Redmi Note 12 Turbo / `23049RAD8C`，Android 15）：升级前用可调试 v0.6.0 包只读读出 **19 周期 / 163 段**，备份 `docs/backup-from-phone/pre-v070-20261114/data-before-install.json`（SHA256 `8b9dba4b…`）与 `timer-state-before-install.xml`（`bd9418a2…`）；同签名覆盖安装 v0.7.0 后读回仍为 **19 周期 / 163 段，逐段 0 缺失、0 变化**；分类补 `pre-sleep`、反馈开关默认开；活动计时跨安装继续。真机长屏发现统计图表盖住底栏，补 `.tabbar{z-index:20}` 后重打包（最终 SHA256 `fe3442bf…`）并安装，导航恢复正常。截图 `docs/shots/phone-v070-*.png`。
- v0.7.0 真机未执行（避免改动当天真实记录）：开启第二天触发睡前时间、真实拆分/合并；这些由单测与模拟器覆盖。触感/音效体感待日常使用确认。

- 分段手感预览（2026-11-14）：独立 HTML，演示数据；375×812 / 360×800 验证拆分刻度（1 分钟格、5/15 分钟节拍、滚动/±1 分/保存）、合并滑动确认、计次反馈；无横向溢出、控制台无 JS 错误。预览不读写真实记录；未改 `src/`、`android/`、`data.json`、schema 或版本号。截图 `docs/shots/segment-tools-*.jpg`。
- 分类统计预览（2026-11-14）：独立 HTML，脚本内演示数据；375×812 / 360×800 下验证周/月/年切换、周期翻页、环形图例与折线联动、点柱看构成、分类改名/停用/新增联动，均无横向溢出、控制台无页面错误。预览不读取或写入真实记录；未改 `src/`、`android/`、`data.json`、schema 或版本号。截图 `docs/shots/category-analytics-*.jpg`。
- 公开发布（2026-11-11）：GitHub 公开仓库 <https://github.com/Acsaily/waketime>，v0.6.0 Release <https://github.com/Acsaily/waketime/releases/tag/v0.6.0>；仓库不包含个人备份、真机截图、`docs/gpt-ds/`、`out/`、`tools/` 与签名 key。
- 用户确认（2026-11-11）：v0.6.0 新历史页正常，可以收尾。
- 真机（2026-11-11，Redmi Note 12 Turbo）：`waketime-0.6.0-release.apk` 同签名覆盖安装成功（0.6.0 / versionCode 8，证书 SHA-256 与历史一致）。安装前备份 15 周期 / 125 段（`docs/backup-from-phone/pre-v060-20261111/data-before-install.json`，SHA256 `d4adad05…`）；新版读回 15 周期 / 124 段，逐段比较 **0 处边界/备注/类别变化**，少的 1 段是原有 `sanitizeSegments` 清理的零时长段（start=end、空备注），不是记录丢失。装正式包后再次读回仍为 15/124、0 变化（`data-after-release.json`，SHA256 `d72f953e…`），最终正式包已装回。
- 本机（2026-11-11）：Vitest **91 用例 / 10 文件全过**；`tsc --noEmit` + Vite 构建通过；原生 `:app:testDebugUnitTest` 通过（`TimerRepositoryTest` 34 + 工程示例 1）；`:app:assembleDebug`/`:app:assembleRelease` 成功。
- 浏览器 375×812 / 360×800 隔离演示数据：周条切换、横向滑动切面板、月份选择器、点日期滚动到详情、时间轴打开编辑器均通过，360 宽度无横向溢出；截图 `docs/shots/app-history-*.png`。
- 升级前真机备份（2026-11-06）：11 周期 / 75 段，SHA256 `96010da1dc93d46072372bdc04d63abbeaea8298c4eb5c90a9db7b611b759fcb`；安装前再次只读备份到 `docs/backup-from-phone/pre-v050-20261107/data-before-install.json`（11 周期 / 78 段，SHA256 `0fb204f6c27f0fc6ccdbfb7430f2c34fbfecf4da88ec474e10962d917855ca8e`），并保存源码快照（不含签名）。
- 本机（2026-11-07）：Vitest **80 用例 / 9 文件全过**；`tsc --noEmit` + Vite 构建通过；原生 `TimerRepositoryTest` **34 用例全过**（另有 1 个工程示例用例）；`:app:assembleDebug` 与 `:app:assembleRelease` 成功，versionName 0.5.0 / versionCode 7。
- 真机备份在隔离副本上完成 schema 1→2 迁移：周期、段 ID、毫秒边界、备注、类别、来源全部保留；备份 JSON 恢复往返一致，原备份文件未改写。
- 浏览器 375×812 隔离数据交互：新增/改名/停用分类，历史汇总与时间轴同步；1 小时跨午夜段补 23:20 分界后总毫秒精确不变、原 ID 保留；拆后改自定义分类、再合并，总时长不变。
- 既有 v0.4.0 真机证据保留：v0.4.0 覆盖安装记录完整，补觉/分类/合并冒烟与状态栏显示正常（`docs/shots/phone-v040-*.png`）。
- 真机（2026-11-07，Redmi Note 12 Turbo）：`waketime-0.5.0-release.apk` 同签名覆盖安装成功（0.5.0 / versionCode 7，证书 SHA-256 与历史一致）；读回 `data.json` 为 schema 2、11 周期 / 78 段，与升级前逐段比较 0 缺失、0 变化；设置分类管理、历史动态汇总、编辑器拆分入口正常；打开拆分界面后取消，记录签名未变。证据 `docs/shots/phone-v050-*.png`。

## Completed outcomes

- [首次落地（minimal landing）](../outcomes/2026-10-29-initial-landing.md)
- [真机现状检查](../outcomes/2026-10-29-phone-baseline.md)
- [v0.4.0 补觉、分类与合并](../outcomes/2026-10-30-v040-nap-merge-categories.md)
- [v0.5.0 自定义分类与手动补分段](../outcomes/2026-11-07-v050-custom-categories-and-split.md)
- [历史页改版预览（设计稿）](../outcomes/2026-11-10-history-redesign-preview.md)
- [v0.6.0 历史页周趋势 + 每日明细](../outcomes/2026-11-11-v060-history-week-month.md)
- [分类统计预览（设计稿，未实施）](../outcomes/2026-11-14-category-analytics-preview.md)
- [v0.7 方案：统计页 + 睡前时间 + 分段手感（未实施）](../outcomes/2026-11-14-v070-stats-segment-proposal.md)
- [v0.7.0 实施记录：统计页 + 睡前时间 + 分段手感](../outcomes/2026-11-14-v070-implementation.md)
- [v0.8.0 实施记录：分类颜色 + 大小类层级 + 分层统计](../outcomes/2026-11-16-v080-category-hierarchy.md)
- [v0.8.1：今日页汇总大类/细分下钻](../outcomes/2026-11-17-v081-today-summary-drilldown.md)
- [v0.9.0：统计总览展开睡眠比例 + 分类管理折叠](../outcomes/2026-11-23-v090-stats-expand-category-collapse.md)
- [开启第二天手动选择入睡时间](../outcomes/2026-12-07-manual-sleep-start.md)

## Adopted decisions

- 分类：稳定 ID + 设置目录；未分类与补觉保留系统语义；有历史引用的删除改为停用，改名同步历史显示；不根据备注猜类别。旧 schema 1 自动补默认目录，未知引用保留为停用占位。
- 补分段：只补原段内部边界，不修改外侧起止；支持多个分界点、跨午夜、进行中清醒段；原备注复制到子段；原生一次原子提交并校验目标段快照与并发。
- 恢复：整目录版本化备份；冲突逐项确认，不按同名自动合并；覆盖空周期拒绝；保留本机通知/常用备注与当前活动周期。
- 补觉：沿用 v0.4.0 口径（总睡眠含补觉、实际清醒排除补觉、参考截止固定、补觉中禁计次）。
- 历史：按起床日归档，周从周一开始；偏移只与恰好下一天比较，缺一天显示「—」，不跨日硬算；入睡/起床统一到同一夜轴（午后起床用入睡+主睡眠时长计算）；同一天多条周期保留，图表主睡眠取总睡眠最长的一条。

## Blockers

- 剩余原生验证已由用户决定暂缓：单日导出、截图、通知栏和少数高级分类操作；系统窗口焦点识别受限。后续如需执行，先确认专用实例与前台，不自动恢复设备操作。
- 原生验证工具的 idle 快照镜像误报已记录；不影响已独立核对的实际记录、源码验收和生产 JSON 差分。
- 当前工作区没有原生产签名配置；只能交付模拟器测试签名 debug 候选，正式 release 需要恢复原签名。
- 无其他已知源码验收阻塞，真实手机未操作。

## Next action

- 本轮已按用户决定收尾，保留分支、测试 APK 和全部证据；不自动继续验证、提交或发布。
- 后续如需完整原生验收，按 [未验项与已知工具缺口](../outcomes/2026-11-27-engineering-refactor-acceptance.md) 选择验证，确认专用设备权限，不重复已通过的项目。
- 恢复原生产签名配置后，再构建正式 release；不得使用默认 debug key 替代。以下为历史版本遗留日常事项。

1. ~~v0.9.0 真机安装与数据回读~~ 已完成（2026-11-23）：27 周期 / 236 段逐段 0 变化，截图 `docs/shots/phone-v090-*.png`。
2. ~~v0.8.1 真机安装与数据回读~~ 已完成（2026-11-17）：22 周期 / 187 段逐段 0 变化，三态截图见 `docs/shots/phone-v081-*.png`。
3. v0.9.0 日常使用时顺带确认：统计页周/月/年各展开一次看睡眠比例；分类管理收起常看的大类后仍能正常加/改小标签。
4. v0.8.0 遗留：新建一个大类、挂一个小标签、改一次分类颜色，并在统计页点大类下钻看细分；删除一个已用标签应只停用。
5. 若使用中发现异常，用 `docs/backup-from-phone/pre-v090-20261123/before-data.json`（schema 3）与 `before-timer-state.xml` 回退，并更新本文件与实现记录。
6. ~~v0.7.0 真机覆盖安装与数据读回~~ 已完成（2026-11-14）：19 周期 / 163 段 0 变化。
7. v0.7.0 遗留：日常使用时顺带确认睡前时间分配、拆分刻度与合并滑条、触感/音效开关（真机未专门执行这些会改动当天记录的步骤）。
8. 可选：在真机点一个时间段打开编辑器，确认可编辑/拆分/合并（沿用 v0.5.0 路径）。
9. 若还需要补做 v0.5.0 的「保存一次拆分 + 恢复一次备份」试用，再按 `docs/outcomes/2026-11-07-v050-custom-categories-and-split.md` 的步骤确认。
10. 保留历史发布包与升级前备份，直到下一次全量导出验证。

## 更新方案状态

- 用户已于 2026-11-07 确认按推荐方案实施 v0.5.0；方案文档保留为历史依据：`docs/outcomes/2026-11-06-custom-categories-and-segment-split-proposal.md`。
- v0.5.0 实施结果与验证证据见 `docs/outcomes/2026-11-07-v050-custom-categories-and-split.md`。
- 2026-11-10 用户确认历史页改版预览方向；2026-11-11 按预览实施 v0.6.0，结果见 `docs/outcomes/2026-11-11-v060-history-week-month.md`。
- 2026-11-14 交付分类统计交互预览（未实施），方案与待确认项见 `docs/outcomes/2026-11-14-category-analytics-preview.md`。
- 2026-11-14 按用户决定更新为 v0.7 方案（独立统计页、导出迁移、睡前时间（待分配）、分段手感），见 `docs/outcomes/2026-11-14-v070-stats-segment-proposal.md`；分段交互预览 `docs/previews/segment-tools-preview.html`。
