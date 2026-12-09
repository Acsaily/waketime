# 周期恢复与迁移：实现检查点及待验收项

- 基线：`cc2c15e564f52bba39df6f78f7fd670f6ad96fb7`，包含已发布离线版 versionCode 14。
- 分支：`feat/cycle-recovery`。本轮测试包 versionCode 15，`0.9.2-cycle-preview.1`，独立包名 `com.personal.waketime.offline.cyclepreview`，Android Debug 证书。不能覆盖正式离线包；不合并、不发布。
- 目标合同：[规格](../superpowers/specs/2026-12-09-cycle-recovery-and-migration-design.md)、[Q1–55](2026-12-09-cycle-recovery-domain-research.md)、ADR 0007–0010。当前为实施检查点，仍有合同缺口，不能视为完整验收。

## 已实现的纵向流程及证据

| 范围           | 当前实现                                                                                                            | 证据边界                                                                         |
| -------------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Q1–10、Q25–39  | schema 4 向后读 1–3，独立待确认区间，超过 24h 的有效投影，自然日派生查询、历史/今日提示                             | TS 合成用例、旧基线差分；完整的指标资格仍待完成                                  |
| Q7–10、Q39–45  | 原生 24h 冻结、普通写入拦截、revision、显式有限确认清醒、通知修复引导；目标机重设时钟                               | JUnit 边界、重启、CAS 及设备接续；复杂异常时钟矩阵未全部覆盖                     |
| Q17–24、Q48–52 | 单次/批量补录预览、推定段裁剪、明确闭合段冲突阻断、同现有两存储的原生 CAS/原子门禁/历史日志；检查点包含前状态和候选 | 原生 idle 门禁重启、实际文件适配器故障注入；日志写中断与全部恢复阶段尚待完备验证 |
| Q11–16、Q44–47 | 历史和当前意图分开；原生捕获 full；局部拒绝迁移/覆盖；旧备份人工同周期接续；短档阈值测试                            | MuMu 旧 schema3 真实路径通过；新版 full 最新通知计次及设备端短档矩阵尚未实测     |
| Q32–34         | TXT/PDF 待确认提示，JSON statisticsVersion 2，范围记录覆盖信息                                                      | 本地 payload、浏览器下载验证；完整指标样本与仅缺失范围导出有待完成               |

## MuMu 实测（合成数据）

监督确认实例 2 Android Device-2 为专用测试实例；管理器和守卫确认 `127.0.0.1:16448`、SDK 35、前台启动器，独立包此前不存在。aapt/apksigner 验证包名和测试证书，使用无 `-r` 的首次安装；后续只对同证书的独立预览包执行升级。已发布版本 14 与既有其他数据未覆盖，实例 1 未操作。

合成旧 schema3 全量文件含 8h 主睡眠、两个 1h 已观察活动段（第二段原开放）、工作/日常分类和不同备注。捕获时刻 1796807657132 ms。实际通过 Android DocumentsUI 导入：默认合并只写历史，今日仍 idle 并明确提示未接续。再次打开同一文件，选原 ID、预览 1h 以上未知空档并显式接续；首次 JNI 桥返回“缺少恢复方案”，定位为 Capacitor `PluginCall.getLong` 不接收 Integer revision，修正为 JSON 整数校验后，同签名升级保持原历史并重新操作，成功接续。

持久化读回与 UI：原生 `running`，周期 ID `synthetic-cycle-resume`、旧段 ID `closed-fact` 和 `open-fact` 保留；段备注分别 `Synthetic work` / `Synthetic open`，分类 `work` / `daily`。前两段目标 mono 均 0，接续新段 mono 951775，目标 bootId `2`。待确认区间 `[1796807657132,1796811940256)`（4,283,124ms）并不计入清醒；屏幕显示距起床 3h13m、实际清醒 2h02m。实际 App 计次后，使用守卫只停止/重开预览包，原生与历史均一周期四段，完成 marker 存在、维护门禁已解除，无重复。

通知权限通过该预览包自己的 Android 权限对话框授予，通知实际显示已清醒 2h06m、距起床 3h17m 与计次操作。展开通知栏后 guard 报 `foreground=null`，停止后续输入，故通知计次和从其导出最新计次未验。未修改系统时钟、未卸载或清空任何包。该实例留在通知栏。

本地证据目录 `.superpowers/sdd/2026-12-09-cycle-recovery-and-migration/evidence/`：保留真实 `snapshot-snapshot.json`（合成 native+TS）、`snapshot-data.json`、`snapshot-native.xml`、`001-current-notification.png`、guard 记录及严格门日志。早期路径 `test-results/mumu-e2e/cycle-recovery/` 的过程截图在 Playwright 启动时被默认 outputDir 清理，无法作为可交付文件；上述过程截图曾实际观察，最终持久状态已独立重新取证。避免将 MuMu 证据与 Playwright 输出共用目录。

## 本地验证及审查

- 初始基线 `verify check`：255 通过、1 私人备份跳过。第一次整体 strict 通过；后续审查修订后，独立 strict 非 UI 门通过（232 单测、1 私人样本跳过、9 属性、差分自检与 26 组基线差分、原生 JUnit）。最近完整 `CI=1 PW_PORT=4192 node scripts/verify.mjs strict` exit 0，Vitest 273 通过/1 跳过、10 属性、26 差分、15 浏览器、38 原生 JUnit；日志 `strict-metrics.log`。一次默认并行浏览器运行在 15 分钟后仍无测试输出，已停止本次专属进程；限制并行及新端口后复测通过。
- 旧独立 `8307835` 差分，schemaVersion 3→4、零 unknownMs 及 statisticsVersion 2、已明确的备份元数据出现作为精确字段 allowlist；其他字段仍比较，基线自检不豁免。未完成第二份 `cc2c15e` 独立实现对照。
- 独立只读评审发现数据/时钟/事务重大缺口。已补普通 startCycle 原生 revision 及边界校验、重建有效未知裁剪、原生来源保留、非法原生对象基础拒绝、严格捕获接口和显式历史资料、更多业务字段回读、幂等 marker 取消、安全上限外拒绝直接恢复。已新增 0/300000/300001ms 及 idle 不一致 payload 用例、文件保存失败/完成之后新写入的恢复用例。仍需要如下校验与实现完备化。

## 不可标记完整交付的事项

- 现有运行或 ended 本机周期的显式替换冲突还不支持逐项决议，当前保守拒绝；旧信息不足、超限/异常候选的完整人工重建接续，以及局部/无捕获时刻开放记录的归属持久化须继续完成。
- 全量 schema4 严格快照验证、原生 clock-uncertain 及补觉意图、普通写入失败不确定性、历史-only 重建独立可靠检查点、所有状态下确认部分未知、历史冲突细化还未满足完整合同。日志本轮追加 immutable prepared 文件与独立 history-verified 恢复元信息，在阶段标记半写故障注入下成功恢复；仍未覆盖全部矩阵。不能对生产数据使用此预览。
- Q28 逐指标样本、无样本 null、全范围统计覆盖和来源展现未完整实现；本轮追加 schema4 明确部分记录的周/月总睡眠均值排除与缺失范围 TXT/PDF/JSON 报告（含日期覆盖），旧无明确归属字段的样本仍沿旧算法。全量审查矩阵及第二基线差分还未达到 Q55。
- 原生测试矩阵：新版 full 最新通知计次、边界短档现场复验、已有目标活动冲突、取消、局部拒绝、物理进程崩溃故障注入与实际 PDF 渲染仍缺设备证据。通知栏焦点不明确按守卫停止。生产备份无本轮明确路径，不运行私人样本。
- GitHub CLI 初次报 keyring token invalid；19:39 正常复核已恢复，监督明确恢复待审 PR 写入授权。[Draft PR #5](https://github.com/Acsaily/waketime/pull/5) 已创建，不合并、不发布。
- 最新代码检查点 `2bc02a8`：保留 no-resume 的实际观察尾段、普通 SharedPreferences 不确定提交阻断后续写入并回归、跨 boot 回拨检测、原生替换 DTO 边界验证、稳定镜像字段比较及不主动封口未确认历史。`CI=1 PW_PORT=4195 node scripts/verify.mjs strict` exit 0（275 Vitest、1 私人样本跳过、10 属性、26 差分、15 E2E、39 JUnit），日志 `strict-2bc02a8.log`。对应可安装测试 APK `waketime-0.9.2-cycle-preview.1-2bc02a8-debug.apk`，此代码检查点经构建及证书核验，设备版本仍为此前通过旧数据主链路的构建。
