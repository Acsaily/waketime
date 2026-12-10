# 清醒时光 · 个人接收端

接收端在自己的电脑、NAS 或服务器上保留手机同步来的业务记录。每个数据集独立，手机是唯一写入者；浏览器管理配对、查看、下载和历史留存。手机的本地计时与备份功能不依赖此服务。

## 本机启动

需要 Node.js 22.22.2+（与项目根目录 `package.json` 的版本范围一致）和与访问地址匹配的 HTTPS 证书/私钥。默认只监听回环地址，不向外网开放端口。从仓库根目录执行：

```powershell
Set-Location receiver
npm.cmd ci
$env:WAKETIME_ORIGIN = 'https://localhost:8443'
$env:WAKETIME_TLS_CERT = 'C:/private-tls/server.pem'
$env:WAKETIME_TLS_KEY = 'C:/private-tls/server-key.pem'
$env:WAKETIME_PAIR_CA = 'C:/private-tls/ca.pem' # 私有 CA；公有 CA 时不设
# 从自己管理的安全环境提供 WAKETIME_ADMIN_PASSWORD，勿写进仓库或命令历史。
npm.cmd start
```

在浏览器访问配置的 HTTPS origin，按浏览器规定信任该证书的颁发者（私有 CA 需人工安装信任锚），使用管理密码登录。点击“创建数据集”，生成一次性配对码，通过可信渠道在十分钟内交给自己的手机。换机应先在新手机上人工恢复/核对本地记录，再选择原数据集的转移配对；新机成功兑换配对码后旧机失去写权，新机须确认后全量上传，差异会保留旧镜像为历史。

| 运行变量                                 | 内容                                                                                                                            |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `WAKETIME_ORIGIN`                        | 必填：手机和浏览器实际访问的 HTTPS origin（没有路径、查询或片段），例如 `https://192.168.1.20:8443`。                           |
| `WAKETIME_ADMIN_PASSWORD`                | 必填：独立的管理密码。使用足够长的随机密码，安全保管；不是手机令牌。                                                            |
| `WAKETIME_TLS_CERT` / `WAKETIME_TLS_KEY` | 必填：PEM 证书链与私钥文件路径；私钥不能分享。                                                                                  |
| `WAKETIME_PAIR_CA`                       | 可选：私有 CA PEM 信任锚路径；自签名服务器证书则为该证书的公开 PEM。该 PEM 随配对码交付，绝不填写私钥。公网 CA 证书通常不需要。 |
| `WAKETIME_HOST`                          | 监听地址，默认 `127.0.0.1`；需要局域网访问才设为局域网接口 IP 或 `0.0.0.0` 并配置防火墙。                                       |
| `WAKETIME_PORT`                          | 监听端口，默认 origin 的端口（未指定为 443）。                                                                                  |
| `WAKETIME_DB`                            | SQLite 文件路径，默认 `data/receiver.sqlite`（相对启动目录）；只存放在自己的持久目录中。                                        |

LAN / 虚拟 LAN 的 HTTPS 证书必须在 SAN 中包含手机使用的 IP 或 DNS 名。公网仅使用用户自行配置、可由平台正常验证的 HTTPS 证书和明确开放的服务；本程序不会配置公网端口、代理、VPN 或中转。浏览器与手机使用同一个配置 origin。不需要为手机公开管理凭据。

## Docker Compose

同一份接收程序使用仓库中的共享业务导出代码。在 `receiver/` 下配置环境（可使用仓库忽略的本地 `.env`，妥善限制读取权限）：

- `WAKETIME_ORIGIN`、`WAKETIME_ADMIN_PASSWORD`：与上表相同。
- `WAKETIME_TLS_DIRECTORY`：容器宿主机的证书目录，文件为 `server.pem`（完整链）、`server-key.pem`（私钥），由容器内非 root Node 用户可读；限制其他人读取。
- `WAKETIME_PAIR_CA`：私有 CA 时填容器内路径（如 `/tls/ca.pem`），公网 CA 留空。
- `WAKETIME_BIND_ADDRESS`、`WAKETIME_PUBLISHED_PORT`：宿主监听地址（默认 `127.0.0.1`）和端口（默认 `8443`）；若开启 LAN 访问，origin、证书、监听地址和防火墙应匹配。

```sh
docker compose up -d --build
```

SQLite 保存在 Compose 命名卷 `mirror-data` 中；`docker compose stop` 停止服务，卷保留。不要使用 `down -v` 来升级程序。更新/备份前先停止服务，备份整个持久目录/卷（含 SQLite 的 WAL、SHM 文件）；恢复时在服务停止状态下恢复同一份完整备份。不要把真实数据、环境变量文件、TLS 私钥交给 Git 或构建上下文。管理会话在重启后失效；数据集、手机授权、配对码、最近请求回执和历史均持久化。

## 镜像与历史

- 一次业务变更成功提交后，当前镜像原子更新；旧镜像成为一份完整历史。默认保留最近五份，可按数据集调整至 0–100；降低上限会立即移除超出的历史。
- 无变化提交可更新同步成功时间，但不创建新版本。重试最近已提交的请求返回原回执，避免再生成历史。
- 下载当前或历史得到标准 schema4 `exportScope: history` JSON（包含业务目录、周期与待确认时间，排除设备设置、原生状态和截图）。统计按该版本提交时间通过共享原算法计算，而非接收端实时走时；`analysisTimeZone` 为最新周期记录时区（无周期或不支持的时区时使用 UTC），不受接收端系统时区影响。
- 解除配对保留记录；删除数据集同时删除当前镜像、历史、授权和待配对码。历史下载供人工备份恢复使用，没有远程写入手机的接口。

## 本地测试

从 `receiver/` 执行 `npm ci`、`npm run typecheck`、`npm test`。HTTPS 测试用 OpenSSL 临时生成仅对 `127.0.0.1` 有效的合成证书，受信任 TLS 客户端使用真实 HTTPS 请求；若 OpenSSL 不在 PATH，可用 `OPENSSL_BIN` 指向可执行文件（Windows Git 附带 OpenSSL 也可）。测试独立 SQLite 临时目录，退出时删除，不使用个人记录或网络部署环境。

完整仓库开发环境另安装根目录依赖及 Playwright Chromium 后，从根目录执行 `npm --prefix receiver run test:integration`（实际手机同步协调器、HTTPS、SQLite、浏览器管理与 JSON 下载）；`node --test receiver/public/management.test.mjs` 独立检查管理界面。测试中的手机传输适配器是 Node HTTPS，不替代 Android 设备验收。
