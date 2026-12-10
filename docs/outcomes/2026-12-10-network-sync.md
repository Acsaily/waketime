# 事项17：独立联网预览交付与验收边界

2026-12-10 · REUSE + NEW · 基线 `b64da90`（PR5 draft，代码 `fd06cfa`），public main `cc2c15e`。本轮独立分支叠加，不合并、不发布、不改原工作区。正式交付须等待上游体验验收。

## 交付内容

- [Q1–Q18 正式需求与设计](../superpowers/specs/2026-12-10-network-sync-design.md)、[实施计划](../superpowers/plans/2026-12-10-network-sync.md)。手机权威、周期增量、独立分类目录、受控单写权与迁移、持久待传和幂等回执、SQLite 历史（默认5份，可调）、标准 schema4 历史 JSON、HTTPS 配对与撤销、持久恢复核对门。
- [接收端使用手册](../../receiver/README.md)：同一程序本机直接运行或 Compose。默认仅回环监听，用户自配置 LAN/虚拟 LAN/公网 HTTPS，管理员认证独立。管理界面支持数据集、设备、历史、下载与保留设置，不反向修改手机。
- 同领域代码；独立网络桥和设置入口。传输排除截图路径/原图、设备设置、原生时钟状态；下载 `exportScope: history` 供人工合并，不能作为原生活动接续的完整备份。统计按快照提交时间、最新周期记录时区（无/不支持时区用 UTC）通过共享算法计算，标记 `analysisTimeZone`，不受接收端进程时区影响。离线默认统计语义不变。

## 本地验证（最终评审修复候选）

| 检查                                                                 | 结果                                                                                                                                                                                                                                                                                                                                 |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `node scripts/verify.mjs strict`（先 build/cap sync）                | exit 0，typecheck、严格 lint/arch/format、335 Vitest 通过、1 私人样本跳过、10 属性、差分自检及26组合成差分通过、15 Chromium E2E、57 原生 JUnit 通过。                                                                                                                                                                                |
| `npm --prefix receiver run typecheck` / `npm --prefix receiver test` | exit 0，2 个真实本地 HTTPS + SQLite 套件：首次、增量修改删除、目录、历史5→2、重复回执、SQLite 重启、隔离、转移/撤销、过期、恢复解析。                                                                                                                                                                                                |
| `npm --prefix receiver run test:integration`                         | exit 0，真实浏览器登录创建数据集、生成配对码，实际手机同步协调器使用 Node HTTPS 标准证书/主机校验连接真实 SQLite 服务；合成首次上传、断网暂存、提交后回执丢失、客户端重启重放，再提交新改动，revision 1→2→3、空同步不增版；浏览器读当前、选历史2并下载，由现有恢复解析器读回，解除配对。浏览器仅接受临时测试证书公钥，不改系统信任。 |
| `node --test receiver/public/management.test.mjs`                    | exit 0，管理 UI 合成响应下记录/动作、确认、下载、会话过期；独立 UI owner 检查了360/1120 px 画面，无窄屏横向溢出。                                                                                                                                                                                                                    |
| 两变体 `npm run build`、`cap sync android`、`:app:assembleDebug`     | 两者 exit 0；最终包签名、manifest 权限和 ZIP 实测见下。                                                                                                                                                                                                                                                                              |

首轮 strict 的原生步骤因新工作树尚无 Capacitor 生成的 Cordova 配置失败；按正常 build/cap sync 后原生成功，最终 strict 整体 exit 0。根目录 `npm ci` 返回已有依赖告警（5 moderate、1 high、1 critical），未擅自升级基线依赖；接收端依赖独立。Node 22 SQLite 仍有实验性提示。

### 独立评审与修复

审查分开源码实现与运行证据。4 项 P1 和 1 项 P2 均已落入修复：

1. 本地先发布后写盘的旧操作可能留下未持久睡眠评分/备注，读取持久事实时发现不一致即拒传，不用原生缺字段覆盖它；回归测试验证保存失败后记录仍在。
2. fallback 恢复时网络变体先写独立 Keystore 保护的核对标记，再落主文件；重启仍阻止同步，批准按钮明确要求核对历史；标记失败阻止相应写入，旧待传仅在安全读取后重放。
3. 原生 `captureBackupState` 是只读投影，保留人工备份用途；同步改用提交后 `getState` 快照，拒维护，持久变更后才上传。
4. 统计按明确 IANA 时区，跨进程时区同份 JSON 一致（含 DST 半开日区间测试），离线原默认不改。
5. 镜像严格字段白名单及现有解析器规范化比对，拒绝会静默修复的分类/段结构；服务端事务失败不变更现镜像。

## 最终测试 APK（本工作区）

| dist/apks 文件                                                    | package                                      |      字节 | INTERNET | Web 条目 |
| ----------------------------------------------------------------- | -------------------------------------------- | --------: | -------- | -------: |
| `waketime-0.9.2-cycle-preview.1-network-review-debug.apk`         | `com.personal.waketime.network.syncpreview`  | 4,489,950 | 有       |       11 |
| `waketime-0.9.2-cycle-preview.1-offline-network-review-debug.apk` | `com.personal.waketime.offline.cyclepreview` | 4,483,205 | 无       |        9 |

均为 versionCode 15、versionName `0.9.2-cycle-preview.1`、Android Debug 测试签名（`apksigner verify` 通过），不是正式发布签名。离线包不含联网 JS 入口/桥标记，联网包包含；均无内嵌 APK。与已发布 `.offline` 包身份不同，不用于覆盖正式记录；如同名预览既有签名不符，不卸载或清空原数据，先另行确认迁移。早一轮 `*-overlay-debug.apk` 保留原档，仅最终 `*-review-debug.apk` 用于待验收。

归档规范来自 2026-12-10 用户决定，已核对原公共工作区的 `AGENTS.md` 和构建配置，Vite/Capacitor 使用 dist/web，dist/apks 独立、同名不覆盖、不进 Git；候选再次构建前后旧归档仍在。回滚时先安全迁出归档，再恢复旧 dist 输出路径，避免旧 Vite 清理 APK。原工作区未改。

## 验收缺口和下一步

- Q18 的真实本地 TLS 闭环已验证的是实际 TS 同步协调器和服务/管理浏览器，**不是 Android 实机**。MuMu 批次向监督会话申请后没有获得明确开始许可，未启动/操作任何设备；待指定获准独立实例复验 Android TLS（LAN/IP SAN）、Keystore 落盘及冷启、真实通知计次/重建/迁移，离线包设备回归。
- 无获准公网 HTTPS 环境；无公网部署、端口开放、防火墙改动，虚拟 LAN 与公网连接待实际验证。Docker 本机不可用，Compose 配置及 Dockerfile 已交付，容器运行证据仍缺。
- PR5 仍 OPEN draft，需先验收合并，之后对齐上游变化并独立评估正式签名、包名和发布；本轮不自动合并、不发布。未读取/传输私人备份、凭据或真实手机数据。
