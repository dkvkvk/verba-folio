# 素笺研习管理台

管理台独立运行，默认只监听本机 127.0.0.1 的 8788 端口。普通网页、三端账号和公开同步 API 都不提供管理入口。首次使用需绑定 WebAuthn 通行密钥。可选用管理员密码和 Google Authenticator 动态码两步登录。每次登录有效 20 分钟。退出登录或重启管理进程后，会话立即失效。每个登录步骤单进程每分钟最多受理 6 次尝试。

## 添加密码和动态码

1. 使用 Windows Hello 登录。在「账号与邀请」底部点「设置密码和两步验证」，设置独立的管理员密码（12–128 个字符），用已绑定的通行密钥再次确认。
2. 在 Google Authenticator 中选「+」，扫描管理台显示的二维码，或手动录入密钥并选「基于时间」。二维码由管理进程本地生成。输入当前 6 位动态码，确认启用。绑定页面 5 分钟后过期。请勿分享、截图或将密钥存进仓库。
3. 下次输入密码后点「下一步」，在 2 分钟内输入新的动态码。每次挑战最多尝试 5 次。校验成功后该时间段的码失效，重新登录时请等下一组数字。也可以直接点「使用通行密钥登录」。

动态码采用 [RFC 6238](https://www.rfc-editor.org/rfc/rfc6238) 的 30 秒步长，允许前后各一个时间段的时差。管理员密码用 Argon2id 散列保存。凭据文件旁的同名 `.admin-auth` 文件保存密码散列、验证器共享密钥和最近使用的时间段，绑定当前域名和公钥文件。此文件与数据库分开，需限制为仅服务账号可读写，备份要加密。若验证器遗失，使用 Windows Hello 登录。要重设两步验证，先停管理进程，将此文件移至受保护的备份位置，再启动并用通行密钥重新设置。请保留原通行密钥。若更换原凭据文件，应同时停用对应的两步验证文件。

## 日常操作

- 点击「生成邀请码」，可用常用选项或自填数量和有效期。每次生成 1–100 个独立的一次性码，有效期为 1 分钟到 30 天，按整分钟计算。默认生成一个，有效期一小时。完整码仅显示一次，若遗失请撤销后重新生成。
- 同一批可填写最多 64 个字符的用途备注，管理员可按编号或备注查找尚有效的邀请码。请勿在备注里保存口令、密钥或个人信息。升级时先启动新版同步服务，让它在现有库中补建备注表，再启动管理台。
- 点击对应编号的「撤销」并确认。注册和撤销共用数据库事务锁，已注册账号不会因撤销受到影响。其他人用码后可点「刷新」查看最新列表。
- 按用户名搜索，每页 20 条。最近上传指最近一次写入云端版本的时间。时间按浏览器所在时区显示。
- 加密档案占用是全库保留版本的密文字节总数，包含未绑定用户名的旧档案。数据库文件大小还包含索引、元数据、可复用的空页等，不含日志和备份。搜索仅筛选账号表。
- 管理台不提供用户删除、密码修改、下载学习记录或查询恢复码的功能。

## 邮箱管理

登录管理台后切到「邮箱管理」。六个服务都提供「接入」「管理」「测试发送」，列表按优先级显示发件邮箱、发信状态和用量。管理页保留当前登录会话，保存发信配置无需再次验证。请勿将已登录的管理台交给他人使用。

### 发信记录与额度预警

点「发信记录」可按渠道、调用应用或用途、结果和时间范围筛选，支持最近 24 小时、7 天及 31 天。每页 15 条。记录只展示时间、渠道、来源和结果，不展示收件人、验证码或密钥。「已受理」表示服务商接收了发送请求，实际送达请以收件箱为准。缺少结果的旧记录会显示「结果未知」。

已启用的渠道或调用应用在近 24 小时或 31 天用量达到阈值时，页面会显示剩余额度和管理入口。阈值默认 80%，可设置为 1%–100% 的整数，保存在当前浏览器。改变预警阈值不会更改发信上限，也不会发送通知邮件。

### 接入验证码邮件

1. 在目标服务旁点「接入」，填写已验证的发件邮箱和发信密钥。Postmark 使用 Server API Token，Mailjet 需要同时填写 API Key 和 Secret Key。
2. 点击「保存」。新接入的服务默认不参与注册发信。确认平台审核通过且有免费额度，再点「测试发送」并检查收件箱。
3. 到「管理」勾选「参与验证码发信」。可以调整优先级，系统会保留最后一个可用渠道。多个窗口同时修改配置时，后提交的窗口需先刷新。
4. 如需更新已有服务，点「接入」，输入完整的新凭据，点「保存并替换」。已启用服务的下一封邮件会使用新凭据，原有开关、顺序和额度保留。管理台配置优先于服务器环境中的同渠道发信地址和密钥。保存只写入本服务的独立配置文件，不修改旧环境配置。

新增配置保存在数据库同目录的 `verba-mail-<服务标识>.env` 私有文件中，由发信进程以 `0600` 权限原子写入。浏览器不缓存密钥，服务端没有查询已存密钥的接口。SQLite 只记录非敏感的状态、发件人、限额和随机版本标识。迁移时请单独保护这些文件，不能放入公开目录、学习档案或代码仓库。管理台和反向代理禁止记录请求体。

以下环境变量只供服务器直接配置时使用。通过管理台接入时不需要操作环境变量。

| 服务 | 同步服务环境变量 | 默认发信人 | 本站默认 24 小时 / 31 天上限 |
| --- | --- | --- | --- |
| Resend | `VERBA_RESEND_API_KEY` 和 `VERBA_MAIL_FROM` | 沿用已有配置 | 90 / 2700 |
| [Sender](https://api.sender.net/transactional-campaigns/send-transactional/) | `VERBA_SENDER_API_KEY` | `noreply@red2blue.xyz` | 20 / 200 |
| [Mailtrap](https://mailtrap.io/email-api/) | `VERBA_MAILTRAP_API_TOKEN` | `verify@notify.red2blue.xyz` | 20 / 200 |

### 单独测试发信

进入「邮箱管理」，在对应渠道点「测试发送」，填写自己的收件地址，点「发送测试邮件」。邮件标题标明服务商。页面只报告服务商是否受理，请到收件箱和垃圾邮件中确认实际送达。超时或限流时不会重试，也不会改用其他服务。测试不会创建邀请码、验证码或用户，不会启用该渠道。收件人只随本次请求传递。

同步服务在 Linux 上还支持读取数据库同目录下的 `verba-mail-extra.env`。文件须由运行同步服务的用户所有，权限为 `0600`。每行写一个 `名称=值`，不用引号或 `export`。进程环境优先。此文件不接受 Resend 的配置项，既有 Resend 凭据保持独立。保存后重启同步服务，刷新管理台即可。管理台与同步服务须在同一台 Linux 主机、同一网络命名空间内，以同一用户访问同一份数据库。测试请求通过双方核验系统用户的本机 Unix 套接字传递，公网同步 API 没有试发接口。

以下三个渠道默认的近 24 小时和近 31 天上限分别是 5 次和 20 次。

| 服务 | 服务器凭据变量名 | 发件人变量名 |
| --- | --- | --- |
| [Postmark](https://postmarkapp.com/developer/api/email-api) | `VERBA_POSTMARK_SERVER_TOKEN` | `VERBA_POSTMARK_FROM` |
| [Mailjet](https://dev.mailjet.com/docs/email-api/send-api-v31/send-basic-email) | `VERBA_MAILJET_API_KEY` 和 `VERBA_MAILJET_SECRET_KEY` | `VERBA_MAILJET_FROM` |
| [Elastic Email](https://docs.elasticemail.com/docs/api-reference/v5/emails/send-transactional-email) | `VERBA_ELASTIC_API_KEY` | `VERBA_ELASTIC_FROM` |

每个渠道的两次测试至少间隔 60 秒，近 24 小时最多 5 次。所有尝试都计入本站用量，并为已启用的验证码渠道保留最后一个名额。管理台不会显示服务商的原始响应，但会按拒绝原因区分账号审核/临时风控限制、发件域名或发件人未激活、密钥校验失败、明确拒收与网络状态未知。

### 调整发信额度

在「邮箱管理」点击任一用量数字，或点该渠道的「管理」。可在接入前预设额度，也可以在接入后随时调高、调低。两项均为 1 至 1,000,000 的整数，近 31 天上限不得低于近 24 小时上限。点「恢复默认」可预览默认值，点「保存设置」后才生效。调整额度不会清零滚动用量、修改密钥或自动启用渠道。已用次数达到上限时暂停使用该渠道，系统会阻止会使最后一个可用渠道停发的更改。

本站按滚动时间窗口统计发信尝试。平台的免费额度、账单周期和其他网站用量可能不同，填写时请预留余量。管理员设置即时生效，重启和更换密钥后仍保留。服务器侧的 `VERBA_<服务标识>_DAILY_LIMIT` 和 `VERBA_<服务标识>_MONTHLY_LIMIT` 提供该服务的默认值，例如 `VERBA_SENDER_DAILY_LIMIT` 和 `VERBA_SENDER_MONTHLY_LIMIT`。未接入时使用表中默认值。

独立管理台的 `POST /api/mail` 返回各渠道的 `daily`、`monthly`、`defaultDay`、`defaultMonth`、`usedDay`、`usedMonth`，以及区分来源的 `codeDay`、`codeMonth`、`cloudMailDay`、`cloudMailMonth`、`codeAccepted` 和 `cloudMailAccepted`。在已登录的同源管理会话中，`POST /api/mail/update` 只传 `id`、`revision`、`daily`、`monthly` 即可调整额度，使用最新的 `revision` 防止覆盖其他窗口的新设置。若同时修改顺序和启用状态，再一并提供 `position` 与 `enabled`。

### 接入应用与对外发信接口

同步服务对外提供统一多渠道发信接口，并在管理台「邮箱管理」页面下方提供**「接入应用与发信接口」**配对管理，参考两步验证的绑定方式：

1. 点击「接入新应用」，填写应用名称（如 `cloud-mail` 或其他自建项目），可选设置该应用独立的近 24 小时 / 近 31 天发信上限（留空或填 `0` 则跟随渠道总额度）。
2. 系统生成 `vfmail_` 前缀的高熵密钥，**仅在弹窗中展示一次**（含接口地址、请求头 `X-Verba-Mail-Key`、JSON 配对配置与 cURL 示例）。关闭窗口后不可再次查看，数据库仅保存不可逆的 SHA-256 摘要与短前缀。
3. 接入后可在列表中查看每个应用的近 24 小时 / 近 31 天用量、最近命中渠道，并随时执行「管理」（改名、调限额、启停）、「轮换密钥」（生成新密钥并使旧密钥立即失效）或「撤销」。
4. 服务端若通过环境变量或 `0600` 私有文件配置了 `VERBA_INTERNAL_MAIL_KEY`，继续向下兼容有效。

接口清单（均需在请求头携带 `X-Verba-Mail-Key`）：

- `POST /v1/internal/mail-send`：支持 `from`、`to`、`cc`、`bcc`、`subject`、`html`、`text`、`attachments`（base64，含内嵌 `contentId`）、`reply_to` 与 `headers`。复用管理台渠道顺序、额度与自动切换逻辑，自动跳过未接入、未启用、超额、限流、审核未通过及不兼容附件/抄送的渠道，返回 `{"ok": true, "provider": "...", "channel": "...", "id": "...", "app": "..."}`。
- `GET /v1/internal/mail-status`：不发送邮件、不消耗额度，返回当前配对应用的用量限额以及可用渠道数量与各已启用渠道剩余额度，便于接入方做健康检查与连通性探测。

调用记录只写入应用标识、渠道与结果，不落库收件人或邮件正文，并在管理台「邮箱管理」中区分验证码与外部应用调用量。

每次申请先按邀请码和收件人限流。渠道本机额度耗尽时跳过，明确返回限流（HTTP 429）或在受理前明确拒收时尝试下一家。超时或响应不明时停止重发，避免多封邮件。各渠道按发送尝试分别计数，用户申请仍只算一次。受理仅代表发信接口确认接收。后台不显示收件人、验证码、邀请码内容及服务商原始响应。

## 绑定独立域名之前

以下是部署示例。将 `admin.example.invalid` 替换为实际管理域名。先确认 HTTPS 可用、平台强制 HTTPS 或拒绝 HTTP，且只允许管理域名路由到该进程。不要将管理进程挂到主站路径、学习站、通配域名或默认站点。

1. 核对现有同步服务使用的数据库绝对路径、文件权限和端口，使用[同步服务的在线备份](cloud-sync.md)留存一份新的可用快照，同时备份 Nginx 配置。不要在不存在的路径运行同步服务初始化命令。
2. 使用单独的程序目录和已有云服务依赖，包含 `cloud_server/admin_ui/`。管理台只打开已有库，路径或必需表有误时拒绝启动。先启动同一版本的同步服务。同步服务会自动创建邮件配置和投递统计表，保留原有账号及发信记录。进程须能读写 SQLite 文件及其日志目录。不要向公网暴露这些目录。
3. 使用单独依赖目录安装 `cloud_server/requirements.txt` 中的依赖。首次设置在可信本机用 `secrets.token_urlsafe(32)` 生成随机设置码。只将该码的 SHA-256 十六进制摘要传给初始化命令。原码仅在 HTTPS 管理域名的首次绑定页输入，不要放入 URL、命令行、仓库、日志或聊天。
4. 以受限文件权限创建凭据文件。首次设置码有效 15 分钟，成功绑定后自动替换为公钥凭据。公开网页访问者无权自行注册管理员。

```sh
umask 077
python -B -m cloud_server.admin --key-file /root/data/admin-key.json init --setup-hash "$SETUP_HASH"
python -B -m cloud_server.admin --key-file /root/data/admin-key.json serve \
  --db /root/data/cloud.db --origin https://admin.example.invalid --port 8788
```

使用新版 Edge 或 Chrome 点击「使用通行密钥登录」，首次按提示输入设置码并使用 Windows Hello 或手机验证。此后只需使用这把通行密钥。在设备管理器中删除唯一的密钥会失去管理入口。若设备丢失或设置码过期，须由服务器所有者通过受信任的控制台停用独立管理进程，备份旧凭据文件，以**新文件名**初始化并重启管理进程。不要动学习库。管理台使用一个进程，不开启多 worker。

## 同一入口端口反向代理

下面的例子假设平台在边缘终止 TLS 并保留 Host，容器内 Nginx 入口为 8080。部署时核实实际端口，保留原有默认站点和其他域名的配置。不要在公网开放 8788。

```nginx
server {
    listen 8080;
    server_name admin.example.invalid;
    client_max_body_size 32k;
    access_log off;
    gzip off;
    add_header Strict-Transport-Security "max-age=86400" always;
    location / {
        proxy_pass http://127.0.0.1:8788;
        proxy_set_header Host $host;
        proxy_cache off;
        proxy_buffering off;
    }
}
```

代理保留浏览器发来的 Origin，切勿重写成允许的域名。禁用中间层缓存和请求体日志。配置检查通过后再平滑重载。首次上线先验证以下各项。

- 正常域名能通过 HTTPS 打开登录页。未登录查询返回 401，跨域请求返回 403。普通站点和同步服务无法访问管理接口。
- 使用通行密钥登录。只生成一个专用测试邀请并撤销，刷新后核对编号已消失。退出后刷新应要求重新登录。
- 核实普通站点和原同步服务状态。若有异常，仅撤回新增的管理域名配置并停止管理进程。已生成的邀请码需显式撤销或等待到期，勿回滚生产数据库。

### Altare 重写 Host 时

如果 Altare 将 `Host` 改为节点地址，并将原始域名保留在 `X-Forwarded-Host`，只配置 `server_name` 会让两个域名都进入默认学习站。部署前分别从两个域名发送无凭据请求，核对入口端口、节点域名及转发字段，确认边缘代理会覆盖客户端自带的同名字段。迁移节点后需重新检查。如果入口不能保证转发字段可信，请改用独立管理入口。

在接收节点请求的默认 `server` 内使用精确匹配。保留主站原有所有 location，另保留管理域名的直连配置。以下节点、域名和端口均为示例，请按实际环境替换。

```nginx
set $vf_route "$server_port|$host|$http_x_forwarded_host";
error_page 418 = @vf_admin;
if ($vf_route = "8080|node.example.invalid|admin.example.invalid") { return 418; }
location @vf_admin {
    client_max_body_size 32k;
    access_log off;
    gzip off;
    add_header Strict-Transport-Security "max-age=86400" always;
    add_header X-Robots-Tag "noindex, nofollow" always;
    add_header Cache-Control "no-store, no-transform" always;
    proxy_hide_header Cache-Control;
    rewrite ^/(manage/?|index[.]html)$ / break;
    proxy_pass http://127.0.0.1:8788;
    proxy_set_header Host admin.example.invalid;
    proxy_set_header X-Forwarded-Host "";
    proxy_set_header Connection "";
    proxy_http_version 1.1;
    proxy_cache off;
    proxy_buffering off;
    proxy_connect_timeout 3s;
    proxy_read_timeout 20s;
}
```

命名 location 保留 POST 方法和请求体。只在管理分支向后端传递固定的 Host，管理 API 仍校验 Origin、通行密钥和会话。改动需要同时保存到正在使用的配置与启动时复制的配置源，不能只改运行目录。用公网地址比对入口 HTML、CSS 和 JS，测试未登录的概览请求返回 401，使用主站 Origin 的请求返回 403。

若该域名曾误载学习站，首次访问可以打开 [管理专用入口](https://admin.example.invalid/manage) 绕开旧导航缓存。也可在管理域名的 `/sw.js` 返回清理脚本，只注销该域名的错误注册并清理对应的学习站外壳缓存，不删除本地学习记录。主域名继续使用原有 PWA。切勿将清理脚本部署到主站。

## 本地验证

在仓库根目录使用 `cloud_server/requirements.txt` 中的依赖以及 Playwright 和 Chromium。以下测试只使用临时数据库。

```sh
python -B -m unittest cloud_server.test_admin
node scripts/check-cloud-admin-browser.cjs
```

可通过 `PLAYWRIGHT_CHROMIUM_CHANNEL` 选择已安装的浏览器，通过 `VERBA_ADMIN_PREVIEW` 指定演示截图目录。
