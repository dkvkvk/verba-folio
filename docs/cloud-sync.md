# Verba 云同步 · 账号、备份与恢复

[正式网页](https://red2blue.xyz/?page=login)、Windows 和 Android 共用同一套账号和云档案。已有账号直接输入用户名和登录密码，无需选择服务器或填写设备名称。登录和首次合并由你发起。无需登录即可在本机学习。

**账号操作**　从首页进入「登录」，用用户名和密码登录。注册需要一次性邀请码。「忘记密码」使用原用户名、恢复码和新密码。请保存最新的恢复码，密码重置不会更改档案同步口令。

**删除账号**　在「我的账号」选择「删除账号」，输入当前登录密码并确认。服务端删除该账号、云端档案、历史版本和设备授权，保留各设备上的本机学习记录及已有的独立备份。只想退出当前设备时请选择「退出登录」。

**自建服务**　网页自托管副本默认使用同一来源的 /v1/ 接口。桌面版和 Android 新登录默认连接正式服务，登录页不再提供地址设置。已有的自建服务授权仍可使用，退出前请先导出备份。

[GitHub Pages 备用站](https://dkvkvk.github.io/verba-folio/)与正式站的浏览器存储彼此独立。原站有学习记录时，先在原站导出加密 JSON，在正式站预览导入并确认内容，或在两站用同一账号和同步口令分别确认合并。备用站连接正式服务时只保留当前页面的登录。要在关闭浏览器后保持登录，请使用正式站。离线音频需重新缓存。

## 开始使用

1. 先导出一份当前的加密 JSON。若在用其他自动同步渠道，先与旧目标同步，核对内容，再停用它的自动同步。保留原目标和原文件。
2. 在「备份与同步」中打开 Verba 云同步。第一次注册时，向管理员领取一次性邀请码，在「注册」中设置用户名和登录密码。用户名为 3–32 个汉字、英文字母、数字、下划线或短横线，忽略英文字母大小写。登录密码为 15–128 个字符。注册后请单独保管只显示一次的恢复码。其他设备直接选择「登录」即可。
3. **另设档案同步口令**。首次创建空档案需要输入两次。已有云档案会先下载并在本机解密。核对本机、云端、合并后数量和两边的删除提示，再确认合并。取消预览不会写入学习档案。
4. 在另一台设备登录同一账号，用同一同步口令解锁，核对预览并确认。
5. 修改并保存一篇写译，等第一台设备显示已同步，第二台设备回到前台或点立即同步，核对内容。首次确认后默认自动保存到服务端。原有自动渠道已启用或用户已明确关闭时，以原来的选择为准。GitHub、WebDAV 等位于「更多备份方式」。

**退出后本机档案仍在**。同一浏览器配置、Windows 资料目录或 Android 应用中的本机学习记录由该设备保留。切换云账号后，首次预览会把这份本机档案纳入合并。多人共用电脑时请分开系统用户或浏览器配置，不要把他人的本机档案确认到自己的账号。公用设备请取消保持登录。若离线退出，之后用另一台可信设备检查并撤销旧设备。

| 平台 | 保持登录与自动保存 |
| --- | --- |
| Web / PWA | 保持登录使用专用刷新端点与 HttpOnly、SameSite=Strict 的 Cookie，HTTPS 下增加 Secure。登录密码、短期令牌和同步口令不写入网页存储。重新打开页面后仍要用同步口令解锁。仅承诺页面在前台时自动同步。需要同站、可信的网页和 API，浏览器禁止 Cookie 或跨站时可能需要重新登录。[Cookie 属性说明](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie) |
| Windows Qt | 使用当前 Windows 用户的 DPAPI 保护授权，另行勾选才记住同步口令。正在编辑、模态窗口打开或退出时不会主动打断操作。待完成的多文件合并可在题库就绪后重放。 |
| Android 原生 | 使用 Android Keystore 保护设备授权。后台同步需要保持登录、记住口令、开启自动同步和后台选项。WorkManager 在联网且设备可解锁时尝试续传。连续 6 次临时失败后请回前台重试。 |

仅同步标准学习档案中的已保存记录。未保存输入、未交卷的模考、媒体文件、离线缓存和其他服务密钥留在本机。断网时继续保存本机，更改在下次同步时重新读取、合并并上传。续传粒度为一份加密档案。首次同步、本机空档案和任一端会移除记录的操作需人工确认。

## 启动独立服务

在仓库根目录使用 Python 3.11 或更高版本，建议使用独立虚拟环境。下面的示例将数据库与备份放在仓库外。先确认示例路径没有其他用途。请限制目录访问权限，避免将数据库、日志、授权和备份放入任何静态网站目录。

```sh
python -m venv .venv
# Windows PowerShell
.\.venv\Scripts\Activate.ps1
# Linux 或 macOS 改用 source .venv/bin/activate
python -m pip install -r cloud_server/requirements.txt
python -m cloud_server --db ../verba-private/study.sqlite invite
python -m cloud_server --db ../verba-private/study.sqlite serve --origin http://127.0.0.1:8765
```

- 邀请码一小时有效，成功注册或用于独立设备建档后即失效。用新终端可继续生成邀请码。默认不限制档案总数，每份最多 20 台有效设备。每台设备的访问授权有效 15 分钟，刷新授权有效 30 天，刷新成功后轮换。
- 网页多标签共享登录。刷新响应丢失时，原浏览器可以用同一枚 HttpOnly Cookie 和未完成的请求编号重试。新授权首次使用、下次正常轮换或撤销设备后，旧请求即失效。同步口令仍需在新标签页单独输入。
- 进程只监听 `127.0.0.1:8787`。用 `--port` 指定端口，`--origin` 可重复指定，必须写网页实际来源，包含协议和非默认端口，不带路径或结尾斜杠。未指定时保留原生客户端入口，网页请求不会获得跨域许可。可同时传入 `--tls-cert` 和 `--tls-key` 供本地 TLS 验证。
- 按[静态包说明](web-self-host.md)将完整站点解压到单独的目录，例如 `../verba-preview/verba-folio/`。在另一个终端执行 `python -m http.server 8765 --bind 127.0.0.1 --directory ../verba-preview`，打开 [本机网页](http://127.0.0.1:8765/verba-folio/)。不要把仓库根目录直接作为网站。
- Web 和 Qt 本机测试可填 `http://127.0.0.1:8787`。Android 调试包用 `adb reverse tcp:8787 tcp:8787` 后填同一地址，测试后执行 `adb reverse --remove tcp:8787`。Android 正式包要求 HTTPS。其他设备要使用可信、独立的 HTTPS 入口。
- 服务面向小范围邀请使用。自行部署时需核验可信来源、独立域名、代理及日志、TLS、上传限制、备份、容量、重启与回退。网页的不同路径共享来源，同一来源下的可执行代码都必须可信。服务不提供开放注册、邮件或短信找回。

## 数据、失败与恢复

登录密码仅供服务验证，SQLite 保存 Argon2id 哈希。客户端用同步口令处理原有 `verba-folio-sync-1` 和 `verba-folio-encrypted-1`，服务只接收符合既有格式的密文信封。服务可见用户名、设备名、授权摘要、档案和版本标识、时间、大小及操作类别。请妥善保护数据库及其备份。[密码哈希库说明](https://argon2-cffi.readthedocs.io/en/stable/api.html)

| 遇到的情况 | 处理方式 |
| --- | --- |
| 忘记登录密码或丢失设备 | 选「忘记密码」，填原用户名和恢复码。成功后旧密码和所有旧设备授权失效，请保存新的恢复码。若恢复码也已遗失，请联系管理员核实身份。 |
| 忘记同步口令 | 账号恢复无法解密档案。先保留已解锁设备上的内容和可读的本地备份。请勿覆盖原有密文。 |
| 两端同时保存 | 先读当前版，按原有逐条合并规则合并。服务端用强 ETag 检查并发写。遇到 412 最多重算两次，仍冲突则停止并提示重试。上传回执丢失后先重新拉取，内容相同不重复建版。 |
| 需要找回某条记录 | 从「历史版本」选择最近 10 版中的一版，选择单条差异，先保存当前加密备份，再将该条作为新修改合并。网页使用浏览器下载，请检查下载是否成功。已提交作答流水、整个题库和所有本机文件不提供单条回退。 |
| 本机存储不足、无法解密或超过 9 MiB | 暂停写入，先导出本机备份。释放空间、核对服务地址和口令后再预览。普通 404、HTML 页面或异常空响应都不能触发创建档案。 |

### 管理员备份与整库恢复演练

```sh
python -m cloud_server --db ../verba-private/study.sqlite stats
python -m cloud_server --db ../verba-private/study.sqlite backup ../verba-private/copy.sqlite
python -m cloud_server --db ../verba-private/rehearsal.sqlite restore ../verba-private/copy.sqlite
python -m cloud_server --db ../verba-private/rehearsal.sqlite stats
python -m cloud_server --db ../verba-private/rehearsal.sqlite recover ARCHIVE_ID
```

`backup` 可以在线执行。目标文件必须尚不存在并支持硬链接。请在隔离位置保存副本。演练只对可信快照使用 `restore`，恢复到新文件，核对档案数量、最新版本和字节数。恢复会使原有登录密码、会话、邀请码、配对和恢复码失效，并重建版本标识。将 `ARCHIVE_ID` 替换为 `stats` 中对应档案的 `id`，每次执行 `recover` 都会使该档案上一个恢复码失效。仅将新码交给核实过的本人。用原用户名重设密码、用原同步口令解密并核对内容，切换前保留旧库。

### 开发验证

```sh
python -B -m unittest -v cloud_server.test_api cloud_server.test_restart
node --test scripts/check-cloud.cjs
node scripts/check-cloud-browser.cjs
node scripts/v41-interop.cjs
node scripts/v42-interop.cjs
node scripts/cloud-interop.cjs
```

浏览器用例需要 Playwright 和 Chrome。跨端用例还需安装 `qt_desktop/requirements.txt`、JDK 17、Android SDK 36 与项目所需的 Gradle 依赖。用例只在回环端口使用临时账号和数据库。详见[云同步验证工作流](../.github/workflows/cloud-sync.yml)。
