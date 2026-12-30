# 素笺研习管理台

管理台独立运行，默认只监听本机 127.0.0.1 的 8788 端口。普通网页、三端账号和公开同步 API 都不提供管理入口。首次使用需绑定 WebAuthn 通行密钥。可选用管理员密码和 Google Authenticator 动态码两步登录。每次登录有效 20 分钟。退出登录或重启管理进程后，会话立即失效。每个登录步骤单进程每分钟最多受理 6 次尝试。

## 添加密码和动态码

1. 使用 Windows Hello 登录。在「账号与邀请」底部点「设置密码和两步验证」，设置独立的管理员密码（12–128 个字符），用已绑定的通行密钥再次确认。
2. 在 Google Authenticator 中选「+」，扫描管理台显示的二维码，或手动录入密钥并选「基于时间」。二维码由管理进程本地生成。输入当前 6 位动态码，确认启用。绑定页面 5 分钟后过期。请勿分享、截图或将密钥存进仓库。
3. 下次输入密码后点「下一步」，在 2 分钟内输入新的动态码。每次挑战最多尝试 5 次。校验成功后该时间段的码失效，重新登录时请等下一组数字。也可以直接点「使用通行密钥登录」。

动态码采用 [RFC 6238](https://www.rfc-editor.org/rfc/rfc6238) 的 30 秒步长，允许前后各一个时间段的时差。管理员密码用 Argon2id 散列保存。凭据文件旁的同名 `.admin-auth` 文件保存密码散列、验证器共享密钥和最近使用的时间段，绑定当前域名和公钥文件。此文件与数据库分开，需限制为仅服务账号可读写，备份要加密。若验证器遗失，使用 Windows Hello 登录。要重设两步验证，先停管理进程，将此文件移至受保护的备份位置，再启动并用通行密钥重新设置。请保留原通行密钥。若更换原凭据文件，应同时停用对应的两步验证文件。

## 日常操作

- 点击「生成邀请码」，选择 15 分钟、1 小时、1 天或 7 天，一次可生成 1、5 或 10 个独立的一次性码。默认生成一个，有效期一小时。关闭后只显示编号，无法再查看完整码。若遗失，请撤销后重新生成。
- 点击对应编号的「撤销」并确认。注册和撤销共用数据库事务锁，已注册账号不会因撤销受到影响。其他人用码后可点「刷新」查看最新列表。
- 按用户名搜索，每页 20 条。最近上传指最近一次写入云端版本的时间。时间按浏览器所在时区显示。
- 加密档案占用是全库保留版本的密文字节总数，包含未绑定用户名的旧档案。数据库文件大小还包含索引、元数据、可复用的空页等，不含日志和备份。搜索仅筛选账号表。
- 管理台不提供用户删除、密码修改、下载学习记录或查询恢复码的功能。

## 绑定独立域名之前

以下是部署示例。将 `admin.example.invalid` 替换为实际管理域名。先确认 HTTPS 可用、平台强制 HTTPS 或拒绝 HTTP，且只允许管理域名路由到该进程。不要将管理进程挂到主站路径、学习站、通配域名或默认站点。

1. 核对现有同步服务使用的数据库绝对路径、文件权限和端口，使用[同步服务的在线备份](cloud-sync.md)留存一份新的可用快照，同时备份 Nginx 配置。不要在不存在的路径运行同步服务初始化命令。
2. 使用单独的程序目录和已有云服务依赖，包含 `cloud_server/admin_ui/`。管理台只打开已有库，路径或必需表有误时拒绝启动。无需修改数据库结构。进程须能读写 SQLite 文件及其日志目录。不要向公网暴露这些目录。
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
