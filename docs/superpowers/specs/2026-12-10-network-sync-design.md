# 清醒时光联网版：个人接收端与单向镜像

2026-12-10 · 事项17 · 已确认 Q1–Q18，授权开发；依赖 PR5 (`fd06cfa` 代码、`b64da90` 证据)，base `feat/cycle-recovery`。上游仍待体验验收，本分支不合并、不发布。

## 正式需求

| 决定 | 实现及验收合同                                                                                                                                                                                                                |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q1   | 本人手机主动向本人指定接收端传记录；LAN、用户自备虚拟 LAN（Tailscale/ZeroTier）、自配公网 HTTPS；明确配对、加密；无官方 VPN/云。                                                                                              |
| Q2   | 业务保存及前台自动同步、手动立即同步、断网补传；非每秒走时。                                                                                                                                                                  |
| Q3   | 周期级增量、目录独立；首次完整，后续所有变化和删除周期（含跨周期重建），失败不丢待传、不重复。                                                                                                                                |
| Q4   | 手机权威的修改/删除镜像；每个数据集一份当前镜像、默认五份历史完整快照，可调；只有业务变化成功提交才生成历史副本。                                                                                                             |
| Q5   | 独立轻量接收程序及 Web 管理：配对码、设备/数据集、同步状态、查看记录、当前与历史完整 JSON 下载、历史保留数量、解除配对/删除数据。无桌面统计编辑。                                                                             |
| Q6   | 同程序本机运行、Docker Compose NAS/家庭服务器/VPS；用户持有数据，无中心账号。                                                                                                                                                 |
| Q7   | SQLite 原子事务存镜像、设备、历史版本；标准 JSON 交换/下载。                                                                                                                                                                  |
| Q8   | 多独立数据集，一数据集同一时刻最多一手机写；显式迁移写权，数据集隔离。                                                                                                                                                        |
| Q9   | 业务镜像包括睡眠、周期、活动段、分类、备注、当前周期已持久事实、待确认区间及来源、睡眠评分；不传截图原图/本地路径、设备偏好、原生运行态/设备时钟；统计共用 PR5 语义；网络非备份/恢复替代，不增加本地计时权威。                |
| Q10  | 有期限一次性接收端配对码；手机确认身份与范围；持续授权、加密、双方解除/撤销、独立管理认证。                                                                                                                                   |
| Q11  | 换机先人工本地恢复/接续；接收端显式选已有数据集并转移，撤旧写权，新机核对后全量，历史保留，无隐式拼接/覆盖（须显式确认整份镜像替代）。                                                                                        |
| Q12  | 持久一致快照+后续增量；接收端完整成功才确认；并发变化下一轮，失败不推进确认，读者只见完整提交。                                                                                                                               |
| Q13  | 历史列时间和记录数，可下载完整标准 JSON，不参与增量；恢复走手机人工备份恢复再同步，无远端回滚手机。                                                                                                                           |
| Q14  | 首次全量；前台/保存触发，通知计次下次纳入；离线记录正常、恢复补传；状态/待传/最后成功、暂停/恢复/立即同步；无常驻网络服务。                                                                                                   |
| Q15  | 全部网络加密、管理与手机授权分离、数据集隔离、配对期限撤销、历史/当前同权；成熟认证、安全存储、无官方中转。                                                                                                                   |
| Q16  | 同仓同领域，离线原身份且无 INTERNET/同步入口；联网独立身份和网络入口、可并存，通过现有全量 JSON/活动恢复迁移。                                                                                                                |
| Q17  | 首版以上完整；排除多机协同写、完整桌面版、中心云、AI/方案下发。                                                                                                                                                               |
| Q18  | 合成数据真实闭环：手机记录→配对→加密→首次/增量→接收→JSON；重建修改删除、离线/重复、隔离撤销换机、历史留存/下载、LAN 与 HTTPS、离线原合同及无 INTERNET。外网仅授权环境；MuMu 每批次先通知并获负责人许可；不操作真实手机/记录。 |

## 技术选择

单向上传而不是双向冲突合并：保留原生计时/TS 历史权威；接收端 SQLite 是副本不是新业务权威。复用私有版的显式配对、保存/前台触发、确认后推进以及 HTTPS 连接思路，独立实现公开通用协议，不迁移私有端点/业务/配置。用 Node 22.22.2+ 的 SQLite、HTTPS 和 Express 成熟 HTTP 框架，接收端独立 package/lock；使用现有 TS 领域导出函数（tsx 执行）而非复制统计算法。管理页面同源、普通 HTML/JS，便携轻量。公网也使用 HTTPS，默认不开放公网；直接 TLS 证书由用户配置。LAN 可用用户自己生成的含对应 DNS/IP SAN 的证书，配对码携带 PEM 信任锚，Android 原生 TLS 使用单独 trust store 加标准 hostname 验证；公网 CA 使用平台正常校验，不接受明文、不关闭校验。管理浏览器保留标准证书校验（私有 CA 需人工信任）。无自动发现/端口开放。

## 共同契约 v1

JSON wire payload 不含统计、设备设置、原生状态、截图；`Mirror` = `{schemaVersion:4, categories:CategoryDefinition[], cycles:Cycle[], unknownIntervals:UnconfirmedInterval[], dayResolutions:DayResolution[]}`，Cycle 的 `screenshotPath` 固定 null，所有 schema4 业务字段保留；时间戳为 epoch ms；传输不随走时改变，保留事实更新时间但排除纯刷新导致的更新（比较内容时忽略 `updatedAtMs`）。已持久活动周期保留开放段 `endAtMs=0`，统计只在下载时用提交时刻按现有逻辑派生，明确不是接收方持续计时。无 `timerState`；JSON 下载使用 schema4 `exportScope:'history'`（完整业务资料，人工合并而非本机完整备份），`settings` 仅有 categories，`statisticsVersion:2`，附完整 unknownIntervals/dayResolutions，调用共享 `buildBackupJson` 后移除其他默认 settings。手机与接收端共用 `src/application/syncProjection.ts` 的 `Mirror`、`projectMirror(data:AppData):Mirror`、`validateMirror(input:unknown):Mirror`（无静默清洗或丢弃；非法抛错）、`serializeMirror(mirror:Mirror,at:number):string`、`cycleContent(cycle:Cycle):string`（稳定排序 JSON，忽略更新时间）以及 `canonicalJson(value:unknown):string`。

### 手机端点

所有端点同一明确 HTTPS origin（无路径前缀），`Content-Type: application/json`，错误 `{error:string}`，错误内容不含秘密或记录。Pair code 为 base64url UTF-8 JSON `{version:1,url:string,code:string,datasetId:string,datasetName:string,mode:'new'|'transfer',certificatePem?:string}`；随机一次性 code 有效 10 分钟；码内证书仅用于该 origin 的可信配对（可信通道交付码）。显示目标 URL/数据集、范围与 transfer 警告，确认后 `POST /api/v1/pair` body `{code,deviceName}` → `{datasetId,datasetName,token:string,revision:number,requiresFull:true}`。服务端事务消耗码并撤旧写权；码上不放长期密钥。Phone bearer token 随机、DB 只存摘要；同一会话绑定该数据集，不接受客户端指定其它 dataset。`GET /api/v1/sync` → `{revision,requiresFull,lastSuccessAt:number|null}`。`POST /api/v1/sync` bearer body `{requestId:string,baseRevision:number,full:boolean,upserts:Cycle[],deletedIds:string[],categories?:CategoryDefinition[],unknownIntervals?:UnconfirmedInterval[],dayResolutions?:DayResolution[]}`；full 必须包含三个独立目录/事实集合，不带删除列表；否则仅变化字段，完整周期替换。响应 `{revision,changed:boolean,lastSuccessAt:number}`。服务端按 writer+requestId 记录最近一次完整回执，重复同请求返回原回执且不新建历史；其它旧 revision 返回 409，不修改。空提交可更新最后成功，不增长 revision/历史。首次写（包括转移）必须 full，成功后 `requiresFull=false`；已有镜像与新的完整快照不同则先存旧镜像。新建空数据集首次提交前无镜像，首次不创建空历史。事务提交后才响应；读者仅见提交结果。`POST /api/v1/unpair` bearer，撤销当前设备，保留数据；离线解除需等连通，用户也可在管理端撤销。

### 管理端点（仅独立浏览器会话）

`POST /admin/login` JSON `{password}`，`POST /admin/logout`；登录成功 cookie HttpOnly Secure SameSite=Strict，管理写请求验证同源 Origin（浏览器必带）及 session，管理账号密码由运行环境提供，采用成熟密码摘要/验证和有界登录尝试；所有 `/admin/api/*` 均需管理认证，不接受手机 bearer。`GET /admin/api/datasets` → `{datasets:[{id,name,revision,cycleCount,lastSuccessAt,historyLimit,writer:{id,name}|null,hasMirror}]}`；`POST /admin/api/datasets` `{name}` → `{id}`；`PATCH /admin/api/datasets/:id` `{historyLimit}` 允许 0–100；`DELETE /admin/api/datasets/:id` 显式确认后删除数据集/历史/授权；`POST /admin/api/datasets/:id/pair` `{mode:'new'|'transfer'}` → `{pairingCode,expiresAt}`（new 仅未有当前镜像且无 writer；已有镜像或 writer 必须 transfer）；`POST /admin/api/datasets/:id/revoke` 撤当前 writer、失效待配对码；`GET /admin/api/datasets/:id/current` → 标准 JSON（无镜像 404）；`GET /admin/api/datasets/:id/history` → `{versions:[{revision,createdAt,cycleCount}]}`；`GET /admin/api/datasets/:id/history/:revision` → 标准 JSON；下载通过同 URL `?download=1` 响应附件。页面可查看周期、睡眠与段摘要/备注、选择历史并下载；管理变更有清晰确认。

### 手机一致性与发行

在 `createApplication` 队列中新增 `readSyncSnapshot():Promise<Mirror>`：ready/writable、恢复候选未人工确认时拒传（联网变体在将候选落为主文件前独立持久标记，跨重启保留）；比较已发布和持久业务事实，不上传未成功保存的变更。原生用 `getState` 在锁内提交到期安全审查/时钟异常并读取最新已持久事实（含通知动作），拒维护门禁；有事实变化才合并 live 镜像并持久保存，再返回投影。`captureBackupState` 仍专用于人工备份的只读投影，不用于同步写盘；无远端写本地业务。数据加载/原生读取失败拒传不伪装空快照。同步协调器独占队列；已确认完整镜像（或逐周期内容签名）、pending 请求及 revision 存于独立状态，不进入 `data.json`；密钥 Android Keystore 加密存储；确认前不推进，失败保留 pending，后续读取新快照再差分；重启亦可重放。首次/transfer 显式全量。应用前台/业务变更去抖触发；失败时前台逐步退避至每60秒重试，仅待传或待解除状态保持重试，清洁/暂停/后台时停止，无逐秒轮询网络。暂停不撤销，解除不删除远端历史。设备侧独立联网预览 `com.personal.waketime.network.syncpreview`，离线预览仍 `com.personal.waketime.offline.cyclepreview`；正式联网身份预留 `com.personal.waketime.network`。环境构建开关以 offline 为默认，同一开关驱动 Vite、Capacitor、Gradle；离线无 INTERNET/桥注册/入口，网络仅 HTTPS。测试 APK 只装预览身份；正式签名不擅用。Vite/Capacitor 输出 `dist/web/`，APK 归档 `dist/apks/`，不得覆盖同名旧包或进 Git。

## 验收及责任

接收端事务/API、管理 UI、手机客户端/变体三独立 owner，共享投影/应用队列由集成 owner 负责。各自测试先完成；综合本地 HTTPS 合成记录闭环，再跑一次既有 strict、接收端测试、两 APK 构建和 manifest/asset 核对；独立审查数据安全与原合同，不做攻击复现。MuMu 须另获许可；真实公网须有获准环境，否则列为缺口，不把本地 TLS 当公网证据。PR base 为 PR5，正式发布须等待 PR5 合入及独立验收。
