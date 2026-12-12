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
- 旧独立 `8307835` 差分，schemaVersion 3→4、零 unknownMs 及 statisticsVersion 2、已明确的备份元数据出现作为精确字段 allowlist；其他字段仍比较，基线自检不豁免。下一轮追加 `cc2c15e` 独立实现对照，见下节。
- 独立只读评审发现数据/时钟/事务重大缺口。已补普通 startCycle 原生 revision 及边界校验、重建有效未知裁剪、原生来源保留、非法原生对象基础拒绝、严格捕获接口和显式历史资料、更多业务字段回读、幂等 marker 取消、安全上限外拒绝直接恢复。已新增 0/300000/300001ms 及 idle 不一致 payload 用例、文件保存失败/完成之后新写入的恢复用例。仍需要如下校验与实现完备化。

## 续轮证据（事项11）

- `811f70d`：明确同 ID running/ended 本机冲突时整周期选择，不拼接段；前状态严格写入 RecordStore 独立检查点 (同一存储)，不接续保护及历史-only 重建/恢复写前检查点。旧捕获不足可人工给定已知截止，超限/异常恢复为 needs-review 而非直接运行。
- `ff75105`、`bab1284`、`8f3ac68`：增加完整文件 DTO 校验、局部/无捕获开放历史候选、运行中确认独立未知空档不重启计时，趋势独立主睡眠/总睡眠/清醒样本字段；保留非重叠本机历史并使用最新原生镜像作为重建检查点。`CI=1 PW_PORT=4199 node scripts/verify.mjs strict` exit 0（280 Vitest、1 私人样本跳过、10 属性、26 旧差分、15 浏览器 E2E、40 JUnit）。独立第二基线 `git archive cc2c15e` + 独立 `npm ci --ignore-scripts`，`node scripts/differential.mjs --main-baseline` 26 组通过（日志 `main-differential-bab1284.json`），未修改旧基线。
- MuMu2 `811f70d` 实际同签名升级前后原生与历史段不变；旧同ID备份默认合并保护 running，取消确认前后两个存储完全相等，明确替换后原生/历史为同 ID 三段、旧本机四段在 `recovery-<operationId>.json` 严格读回，门禁已解除。实际 `full-export.json` 用当前生产解析器验证 complete、running、历史/原生三段一致、无旧 mono；系统 Quick Share 出现后由用户退出，未操作账号。证据 `evidence/round2`。
- MuMu2 `bab1284` 实测运行中明确确认 3h27m 未知空档：原生运行尾段 ID 不变、limit 不变、未知归零，四段；冷重启仍一周期四段。`8f3ac68` 测试包 `waketime-0.9.2-cycle-preview.1-8f3ac68-debug.apk` 已经同签名安装到实例2，前后 native 和历史四段逐字段相等，running；证据 `evidence/round3` 与 `evidence/round4`。此 APK 与最新代码检查点一致、独立测试签名/包名/versionCode15。

## 独立复审与最终代码检查点

`b0534d5` 独立复审仍阻断完整验收；随后 `f4ff55c` 修复短档新预览不直接覆盖旧 revision、开放本机段不按起点误判无交集、重建使用新 native 候选及边界、历史规范化业务回读与 native 事实再核验（回读内容变化时保持门禁，故障测试通过）。最新 `CI=1 PW_PORT=4200 node scripts/verify.mjs strict` exit 0：281 Vitest、1 私人样本跳过、10 属性、26 旧差分、15 E2E、40 原生 JUnit；`node scripts/differential.mjs --main-baseline` 26 组通过。日志 `strict-review2.log`、`main-differential-f4ff55c.json`。

`waketime-0.9.2-cycle-preview.1-f4ff55c-debug.apk` 为此代码对应独立测试签名 APK，已同证书升级实例2并实际再次通过旧同 ID 备份人工选择，历史/native 三段、running、完成 marker 存在、门禁为空；升级前四段一致性及实际提交 UI、双存储快照见 `evidence/round5`。没有清空或覆盖正式离线包。

复审剩余的关键合同：不同 ID 相交事实需要逐段处置而非仅整体选择；重建冲突交互与补录接续仍需完整验证；历史与原生所有出入参数严格等价、复杂时钟/开放补觉意图、自然日跨日覆盖、全部旧样本指标资格和来源仍有未完部分；设备通知计次与 full 最新捕获、短档/ended/partial/PDF及实际进程崩溃故障矩阵欠缺。维持 draft。

## 最终集成候选（41423bc）

- 两条独立实施线已合入：原生可信时间轴与 revision、异常/重启门禁、补觉意图、替换 DTO 互斥与确认上限；统计统一旧/新指标资格、自然日覆盖、有效样本、来源与完整度和 TXT/PDF/JSON 展示。主线补录逐段确认、原始检查点、部分未知界面、相交历史逐项整周期选择、full DTO 严格检查、恢复规范化业务等价校验及短档预览保护已集成。
- `CI=1 PW_PORT=4203 node scripts/verify.mjs strict` exit 0：286 Vitest、1 私人样本跳过、10 属性、26 旧差分、15 浏览器 E2E、55 JUnit。`node scripts/differential.mjs --main-baseline` 26 组通过，含 PR2/3 日期快捷、范围及精确日三格式、非法/空范围和入睡边界独立专项对照；检测器 8 项扰动有效。证据 `strict-41423bc.log`、`main-differential-41423bc.json`。
- 对应独立预览 APK `waketime-0.9.2-cycle-preview.1-41423bc-debug.apk`（4,609,419 bytes），versionCode 15，包 `com.personal.waketime.offline.cyclepreview`，Android Debug 证书，aapt/apksigner 通过。PR #5 维持 draft，未合并或发布。
- 最终设备批次已获负责人明确批准。专用实例2当时已停止，经批准仅启动实例2，guard 核实 Android Device-2、127.0.0.1:16448、SDK35，但当前为启动器 `app.lawnchair`，屏幕两款清醒时光图标/名称完全相同（`evidence/final41423bc/001-launcher.png`）。既有 guard 不允许未拥有启动器直接启动/升级，故不点击任一图标，不绕过守卫；随后负责人打开独立 preview，guard 确认其前台后同证书安装 41423bc 成功。最终 APK 实际升级前后 native/历史三段逐字段一致；再用旧 schema3 真实文件明确选择同ID备份，原生 revision 8→10，运行三段，旧段 ID、备注及分类保留，旧两段 mono=0、新段 mono=578220，未知区间 [1796807657132,1796830781945)，完成 marker 存在且维护门禁为空。实际 PDF 通过原生导出生成 `actual-export.pdf`（366328 bytes，%PDF-1.4），已读回；系统分享进入 Quick Share 后停止操作。本机无 PDF 页面渲染工具，未检视觉内容。通知最新计次→full 仍缺证据，因系统分享前台未获安全恢复确认，停止此批次。此前真实同ID替换、取消、检查点、空档确认、冷重启与完整 full 文件证据继续有效。
- 剩余实质合同：异 ID 相交周期提供了逐周期明确选择及保全检查点，但未提供逐段调整双方事实的完整交互；重建的受影响区间跨多周期时仍保守阻断，备注归属调整尚不完整。剩余证据：最终 APK 已实际迁移联调及 PDF 文件生成读回；通知最新计次→full、PDF 视觉检查和真实进程中途恢复仍未完成；设备前台必须由负责人恢复确认。维持 draft，不能对生产数据宣称完整验收。

## 2026-12-10：剩余功能收束（fd06cfa）

- 两位独立实施者分别完成跨相邻多周期主睡眠重建及备注归属、异 ID 相交迁移双方事实调整。重建可逐项确认被替代的旧主睡眠及活动段，选择备注保留在前段或后段，展示原新时间轴；不捏造部分残余主睡眠，若新睡眠仅部分覆盖旧主睡眠，提示调整时间后重试。补觉仍属于单一主睡眠周期，不跨主睡眠边界。原始事实进入已有恢复检查点。
- 恢复预览新增双方逐段保留、修正时间及备注、仅保全到原档，支持修正周期主睡眠与历史结束边界、待确认区间；未解决相交、陈旧原事实或非法边界拒绝提交。同 ID 仍整周期选择，不拼接；逐段修正不提供短档快捷确认。沿用原子 CAS、原生维护门禁和严格双存储回读协议。
- 应用集成使用最新原生有效时间轴、原始检查点、冲突与备注选择 DTO、新周期唯一归属，确认后不重复计算全局未知。新增 idle 重建候选及全局未知转归的应用契约。
- 本轮最终 `CI=1 PW_PORT=4204 node scripts/verify.mjs strict` exit 0：303 Vitest、1 私人样本跳过、10 属性、26 旧差分、15 浏览器 E2E、55 JUnit；`node scripts/differential.mjs --main-baseline` exit 0，26 组（含 PR2/3 专项）。重建和迁移新专项分别 14、15 项通过。证据 `strict-fd06cfa.log`、`main-differential-fd06cfa.json`。
- APK `waketime-0.9.2-cycle-preview.1-fd06cfa-debug.apk`（4,615,076 bytes），独立 `.cyclepreview` 包、versionCode 15、Android Debug 证书；构建、aapt、apksigner 通过。代码检查点 `fd06cfa`，同一 Draft PR #5。
- 本轮未发现尚无产品入口的上述三项需求；保守拒绝无法安全判定的重叠及部分主睡眠，符合要求先调整或确认事实，不自动改写。负责人明确批准 fd06cfa 新设备批次，guard 核实实例2/16448/独立包前台，精确同证书 APK 已安装；升级前后 native/历史三段全等。实际合成异ID冲突显示本机/备份事实、逐段处置以及时间和备注输入（`evidence/finalfd06cfa/023-bilateral-editor.png`、`039-segment-edit-fields.png`）。实际明确整周期选择并提交后，运行周期 synthetic-other、原生/历史三段一致、维护门禁为空；原本机三段 ID 全部严格读回于独立恢复检查点 `other-recovery-checkpoint.json`。逐段双边修正的成功提交由合成专项测试证明，本次设备仅抽验 UI、整周期提交及持久。实际补录界面、日期状态、未来时间非法预览已检，关闭后 native 事实及历史段 ID 未变；跨多周期成功提交由专项测试证明，本机未完成其实际设备提交。通知栏展开后 guard 再次报 foreground=null，停止输入；通知最新计次→full、PDF 视觉核验及真实进程中途恢复仍缺证据。未操作其他包、实例、真实数据或账号，未清数据。维持 Draft，未合并或发布。

## 上轮不可标记完整交付的事项（历史记录，以上最终候选更新为准）

- 同 ID 冲突整周期选择、未知/超限复原待确认路径及缺失捕获人工边界已实现。不同周期相交的逐段冲突处置（调整睡眠/段边界及保留事实）仍不足；目前整周期选择并独立保全旧事实，非重叠本机历史保留。异常时间和已暂停备份的完整现场矩阵仍缺。
- 全量 schema4 已增强 DTO 校验，普通写入不确定性阻断、历史-only 检查点、运行期独立确认未知已实现。原生复杂时钟异常、冻结补觉意图、部分未知的精细确认交互、历史冲突细化及全部恢复故障阶段仍不足。已验证 immutable prepared 文件及独立 history-verified 元信息、标记半写故障恢复；未做真实进程故障注入完整矩阵。不能对生产数据使用此预览。
- Q28 现代明确归属记录已具独立趋势资格、无有效样本 null 及样本数；全范围统计覆盖、有效起卧样本筛选、旧无明确归属字段的完整资格迁移、来源展现仍未完成。第二独立基线已跑通现有26组通用查询差分，但 PR2/PR3 的额外专项独立对照及全量审查矩阵仍未达到 Q55。
- 原生测试矩阵：新版 full 已真实生成读回，已有目标 running 同ID冲突与取消已真实验证；最新通知计次、边界短档现场复验、ended 冲突、局部拒绝、物理进程崩溃故障注入与实际 PDF 渲染仍缺设备证据。通知栏焦点不明确按守卫停止。生产备份无本轮明确路径，不运行私人样本。
- GitHub CLI 初次报 keyring token invalid；19:39 正常复核已恢复，监督明确恢复待审 PR 写入授权。[Draft PR #5](https://github.com/Acsaily/waketime/pull/5) 已创建，不合并、不发布。
- 最新代码检查点 `2bc02a8`：保留 no-resume 的实际观察尾段、普通 SharedPreferences 不确定提交阻断后续写入并回归、跨 boot 回拨检测、原生替换 DTO 边界验证、稳定镜像字段比较及不主动封口未确认历史。`CI=1 PW_PORT=4195 node scripts/verify.mjs strict` exit 0（275 Vitest、1 私人样本跳过、10 属性、26 差分、15 E2E、39 JUnit），日志 `strict-2bc02a8.log`。对应可安装测试 APK `waketime-0.9.2-cycle-preview.1-2bc02a8-debug.apk`，此代码检查点经构建及证书核验，设备版本仍为此前通过旧数据主链路的构建。
