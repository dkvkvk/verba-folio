# Verba Folio 完整 Web/PWA 自托管

本包可由普通 HTTPS 静态服务器直接提供。浏览器完成学习、判分与本机保存，服务器无需 Python、数据库或 GitHub 凭据。GitHub Pages 可继续独立使用。此包不包含新云端服务，上传网页不会自动同步两处的个人档案。

## 拿到包后

1. 先在本机核对 `SHA256SUMS.txt`。在产物目录，Linux 可运行 `sha256sum -c SHA256SUMS.txt`，Windows PowerShell 可用 `Get-FileHash -Algorithm SHA256 -LiteralPath <ZIP文件路径>` 核对 ZIP 的一行。校验文件应从可信渠道取得。
2. 解压唯一的 `VerbaFolio-Web-*-SelfHost.zip` 到全新的版本目录。根层应直接看到 `index.html`、`sw.js`、`manifest.webmanifest`、`content/`、`plugins/`。可以在该目录运行 `sha256sum -c ../site-files.sha256` 逐文件核对，按实际位置调整清单路径。
3. 站点只指向解压后的目录。把原始压缩包、清单、`BUILD.json`、部署说明、用户备份和密钥留在公开目录之外。保留上一版及独立于服务器的副本，预留当前版、待发布版、上一版和解压时所需空间。具体大小见 `BUILD.json` 的 `bytes` 和 `zipBytes`。
4. 访问带结尾斜杠的 HTTPS 入口，如 `https://<站点>/verba-folio/`，也可以挂载在根路径。不要双击 HTML 或用局域网明文 HTTP 验收 PWA。仅在本机快速预览时可在解压目录的上级运行 `python -m http.server 8765 --bind 127.0.0.1`，子目录名为 `verba-folio`。该预览方式不用于生产或音频跳转验收。

## 与现有网站共存

如果原站已经按目录查找静态文件，优先复用现有 HTTPS、端口和规则。仅在目标根目录新增独立的 `verba-folio` 子目录或入口链接，先核对目录归属、读取权限和名称冲突。不要覆盖默认首页、其他站点目录或公共 Nginx 配置。不要把整个根目录作为清空或镜像目标。

- 保留静态文件的真实路径和缺失文件的 404。不要将找不到的 JS、JSON、音频请求改写成首页。无结尾斜杠的请求应回到同一 HTTPS 主机上的正确目录，不能暴露内部主机或端口。
- 服务器需正确提供 JavaScript、CSS、JSON、PNG、JPEG、Web Manifest 和 M4A 类型。音频使用 `audio/mp4` 并支持 Range。对有效字节区间返回 206 和正确的 Content-Range。
- 入口 HTML、Service Worker、配置、清单及未改名的 CSS 和 JS 需允许重新验证。不要对这些路径统一设置长期 immutable 缓存。新包会根据文件内容更新离线版本，题库有独立的内容标识。保持 Service Worker 在应用目录作用域内，不要扩展到站点根目录。
- 目录隔离只限制 Service Worker 的控制范围。同源下其他脚本可以访问浏览器存储。若同一主机托管不受信任的页面，使用独立可信域名后再输入个人信息或凭据。私用素材应部署在访问受控的入口。公开部署前请检查仓库的 `LICENSE-NOTICE.md` 与第三方说明，确认素材使用范围。

## 迁移、更新与回退

原站和自托管站域名不同，浏览器不会共享学习记录。先在原站完成未交卷的模考，保存草稿，在“备份与同步”导出加密 JSON。新站导入后核对变更预览，确认合并，再比较词卡、习作、错题、模考和高亮数量。重复导入前检查目标。离线缓存、临时计时和录音不会随档案搬迁。迁移确认前保留原站和本地备份。

每次更新都要先在全新目录解压并核对摘要。检查本地副本后再切换单独入口，可在允许链接的系统上用同一文件系统内的临时链接原子替换。避免逐文件覆盖在线目录。旧标签页有未完成的答题或输入时先保存并回首页，关闭其他研习页后再确认应用更新。若页面或素材异常，仅将本应用入口切回上一版，重新检查更新并关闭旧标签后重开。保留本机数据，不要清空整站存储。静态包不管理现有 Web 服务的开机自启。

### 每次切换后核对

- 默认首页和同机其他站点的状态与内容不变。无目录串站，无意外公开的配置、备份和源文件。
- 新浏览器在不访问 GitHub 和第三方镜像时可以打开 168 套目录、三类试卷、题图、12 本词书、18 个插件及同源听力。视频外链、在线发音、外部 AI 和第三方云服务仍依赖对应网络。
- 手机上安装后打开一套题，保存一条听力，修改一条学习记录。断网重开，已缓存的试卷、图片和音频可以使用，学习记录仍在。整套资源保存在服务器，手机按需缓存，首次打开不会下载全部听力。

## 从仓库重建

需要 Python 3.12 或更新版本，使用标准库。请在仓库根目录运行。先用现有项目素材，或从 [固定的素材版本](https://github.com/dkvkvk/verba-folio/releases/tag/cet-content-v1.5.0) 获取两个输入压缩包。无需安装桌面端或下载 APK。

```sh
python -B scripts/build-self-host.py --bank /path/to/cet-question-bank-v1.5.0.zip --audio /path/to/cet-listening-v1.5.0.zip --output /path/to/new-bundle
```

- 输出必须是全新目录，放在公开站点和源码树之外。首次构建默认从目录清单固定的上游提交下载词典。传入 `--dicts /path/to/content/dicts` 可从已核对的本地词典完整离线构建。程序核对 `scripts/self-host-inputs.json`、听力清单和插件清单，缺件或摘要不符时中止。修改内容版本须独立复核这些输入。
- 构建使用独立临时目录，完成后逐个读取 ZIP 成员核验。服务器只使用 ZIP 中的文件。构建过程不修改 `web/`、不发布 Release、不写入对象存储或远程站点。
- 本地验收时，先解压静态包，令环境变量 `VERBA_WEB_ROOT` 指向解压根目录。准备 Node 24、Playwright 与 Chrome、Nginx 和 OpenSSL，运行 `node scripts/check-self-host-browser.cjs`。可用 `NGINX_BIN`、`OPENSSL_BIN` 和 `PLAYWRIGHT_CHROMIUM_CHANNEL` 指定测试工具。演练会临时复制两份站点，请额外预留约 2 GiB。测试仅使用回环地址、临时证书和隔离浏览器，覆盖根目录到子路径的加密档案迁移、离线重开、更新和回退。
