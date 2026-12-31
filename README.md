<p align="center"><img src="web/app-icon-192.png" width="80" alt="素笺研习 · Verba Folio 图标"></p>
<h1 align="center">素笺研习 · Verba Folio</h1>
<p align="center"><strong>离线优先的四六级 / 考研英语精读备考台 · Web PWA + Windows 原生桌面 + Android 纯原生手机/平板三端互通</strong></p>
<p align="center">
  <a href="https://red2blue.xyz/"><strong>打开在线网页版 ↗</strong></a> · <a href="https://dkvkvk.github.io/verba-folio/">备用站</a>
  · <a href="https://github.com/dkvkvk/verba-folio/releases/latest"><strong>下载 Windows 安装版（最新已发布版）</strong></a>
  · <a href="https://github.com/dkvkvk/verba-folio/releases/latest"><strong>下载 Android 原生版（最新已发布版）</strong></a>
  · <a href="#界面预览">界面预览</a>
</p>

支持**大学英语四级（46 套）**、**六级（76 套）**与**考研英语（46 套）**真题，集**分大题精读作答、写译工坊、三色荧光标注与摘抄本、听力 A–B 复读与逐句听写、离线 SRS 间隔复习词卡、错题重做、AI 研习助教与多端加密同步**于一体。无需登录即可学习，素材缓存后可离线练习。需要换设备时，可用邀请码注册并登录，核对首次合并预览后自动加密保存到服务器。也可以使用自己的同步服务。

![素笺研习案台：听力精听、期刊排版原文与即时判分](docs/screenshots/workbench-light.png)

---

## 三端版本与下载

三端共享同一套 **`PBKDF2-SHA256 + AES-256-GCM`** 加密备份与云端同步协议，学习记录、生词本、错题与外观偏好可在电脑、网页、手机与平板间无缝接力。

| 平台 | 技术栈（均为纯原生，无套壳） | 源码版本 | 特点与获取方式 |
| :--- | :--- | :--- | :--- |
| **Web 网页版 / PWA** | 零依赖原生 HTML/CSS/ES Modules | `v5.0.3` | 打开即用，全新现代配色与聚光箭头导览、今日智能一轮、全真模考、熟词僻义词块精读、错因定向组卷与写译工坊 → [打开在线版 ↗](https://red2blue.xyz/) |
| **Windows 桌面版** | Python + PySide6 (Qt Widgets) + SQLite | `v5.0.3` | 独立安装包，自带运行时，支持现代三套明暗配色、聚光箭头引导、刷题/背词/写译精修、全真模考、原生 PDF 与内置更新 → [下载 Windows x64 `.exe`](https://github.com/dkvkvk/verba-folio/releases/latest) · [桌面说明](qt_desktop/README.md) |
| **Android 手机 / 平板** | Kotlin + Jetpack Compose + Media3 + Room | `v5.0.3` | **纯原生 APK（零 WebView · API 36）**；现代三套明暗配色、Compose 聚光箭头引导、刷题/背词/写译精修、全真模考与免限流更新 → [下载 Android `.apk`](https://github.com/dkvkvk/verba-folio/releases/latest) · [安卓说明](android_native/README.md) |

---

## 今日智能一轮与档案保护

- **继续学习**　从「今日」回到上次的题目、听力时间点或未完成的写译草稿。网页版还可以从主页点「继续学习」。听力需要本机已有录音或能联网读取音频，恢复时保持暂停。
- **登录设备**　在「同步与账号设置」查看本账号的登录记录，选中其他设备并确认即可让它退出。学习资料保留在原设备上，详见[账号与设备管理](docs/cloud-sync.md)。

- 三端首页可直接选 **10 / 15 / 20 分钟**。每轮最多温故 5 / 10 / 15 个到期词，暂无到期词时练熟词僻义。接着重练 2 / 3 / 4 道待攻克错题，优先选高频错因和久未复习的题。没有可练内容时会跳过该步。
- 点「继续下一项」即可接着写上次的草稿、做完未交卷的篇目，或读一篇推荐材料。时长用于控制任务量，超时不会自动交卷。结束后显示实际用时、词数和客观题正确率，没有判分题时显示「—」。
- 「备份与同步」可查看本机词卡、待攻克错题、错因标注、习作、模考、视频绑定、高亮摘抄、估算体积和最近同步时间。明文或加密 JSON 通过校验后先显示变更，点「确认合并」才会写入。如果预览期间本机记录已变，请重新选择文件。
- 三端继续使用 `verba-folio-sync-1` 和 `verba-folio-encrypted-1`。练习结果沿用现有记录与合并规则，本轮小结仅保存在本机。Web 在离线或弱网时显示状态，未缓存的听力可改用本地音频，离线也能查看已保存的模考成绩单。

## v4.1 功能分支说明

- 交卷后精读可开启 **熟词僻义 / 搭配**，对照释义并带原句收进生词本；背词区可单独练习词块。
- 在错题上标记错因，用分布和 Top 3 回看薄弱点，按错因定向组卷。错因通过原有明文/加密备份及云同步传递。
- **快速导入英文短文** 可阅读个人材料，可选保存参考译文。短文独立于模考，不生成虚假试题。
- Web 设置显示运行版本；新版离线壳等待用户确认，不自动打断当前学习。
- [三端数据兼容约定与同步测试](docs/v41-study-upgrade.md)。功能分支不改变现有发行版本号。

## 界面预览

### Web · 研习案台与写译工坊

| 分大题阅读 · 原文与共享词库 | 写译专项 · 题目、进度和表达抽屉 |
| --- | --- |
| ![六级选词填空双栏练习](docs/screenshots/web-reading-section.png) | ![四级写作与高分表达](docs/screenshots/web-writing-studio.png) |

<details>
<summary>查看学情析微与写译统计</summary>

![学习统计与七天复习负荷](docs/screenshots/web-vocab-analytics.png)

</details>

### Windows · 原生 Qt 桌面版

| 阅读练习与题号定位 | 写译工坊与多稿修订 |
| --- | --- |
| ![Windows 仔细阅读](docs/screenshots/windows-reading.png) | ![Windows 写作工作台](docs/screenshots/windows-writing-studio.png) |

### Android · 手机与平板

<table>
  <tr>
    <td width="25%" valign="top"><img src="docs/screenshots/android-phone-reading.png" alt="原文常驻和可拖动答题卡"><br>手机 · 左右滑动切题</td>
    <td width="25%" valign="top"><img src="docs/screenshots/android-phone-writing.png" alt="原生 Compose 写译工坊"><br>手机 · 计时写作</td>
    <td width="50%" valign="top"><img src="docs/screenshots/android-tablet-split.png" alt="平板独立滚动双栏"><br>平板 · 左侧精读，右侧作答</td>
  </tr>
</table>

截图使用独立的演示档案。Web 由 Playwright 在 1440 × 900 窗口采集，Windows 使用 Qt 窗口截图，Android 使用 Robolectric 原生图形模式渲染。预览展示本分支功能，已发布版本可能有所不同。

---

## 精读、跟读与离线使用

- **判分后再精读**：在原文上方打开「句子结构」。网页自由研习须答完当前大题（旧格式为全卷），模拟计时须交卷。下划线提示从句词，加粗表示逻辑连接，斜体表示括号、成对破折号内的插入语或分号。仅用本地英文规则，不是完整语法分析；默认关闭，不改原文、标注或同步记录。
- **跟读**：录音时显示麦克风输入电平，不存储电平数据。无授权或系统不支持时仍可听原声。网页与 Windows 在非输入区按空格播放/暂停，`[`、`]` 设置 A/B，`R` 重听本段，`,`、`.` 后退/前进 3 秒。
- **已绑定讲解**：在错题列表筛选自己给本题、本大题或整卷绑定的讲解。可跨试卷筛选，不包含公共索引、已删除的绑定或搜索结果。Android 优先尝试 B 站应用，打不开时改用官方移动网页。分 P 和起播位置是否生效取决于接收端。
- **网页离线**：听力需手动缓存，最多 24 套 / 256 MiB；按需试卷与题图最多 320 项 / 96 MiB。任一上限先到即按最近使用顺序淘汰最久未用的素材，不清除答题记录、写译草稿、个人词本或导入的词书。出行前请断网试开所需内容。新版等待当前标签页退出；先结束作答和专注计时、确认草稿已保存，再关闭全部研习标签页或在单一首页点「现在更新」。
- **兼容性回归**：三端共用 [离线测试档案](android_native/app/src/test/resources/polish-load.json)，其中 BV 号均为测试数据。内含 1,200 词、50 篇写译、105 条讲解、210 条错题作答和 210 条标注，另有冲突增量。各端按 `fields` 提取字段，以 `|` 分隔、按行排序、用换行连接后核对 UTF-8 SHA-256，覆盖正反次序、重复合并、同秒删除及加密往返。该摘要比较业务字段，不比较加密随机盐或设备元数据。旧版样本独立回归，`verba-folio-sync-1`、`verba-folio-encrypted-1` 均不变。

网页验证：`node --test scripts/check-polish.cjs scripts/check-video-guides.cjs scripts/check-writing.cjs scripts/check-web-state.cjs scripts/check-web-learning.cjs scripts/check-vocab-web.cjs`。装有 Playwright 和 Chromium 时另跑 `node scripts/check-video-guides-browser.cjs`，包含双标签页等待更新、离线重开和模拟音频操作。

## 冲刺强化与习惯闭环

- 在「错题拾遗」（Android 为「复习」）打开「智能错题组卷」。可按四级、六级、考研和题型筛选，优先抽高频、久未复习或待攻克错题，选 5 / 10 / 15 / 20 题，不限时或限 10 / 20 分钟。请先在设备上缓存原卷。题量不足时按实际数量开考。
- 交卷后按题号查看原文、正解和分区用时。小测正确率以全卷为分母，未答不改变掌握状态。攻克数只计本轮由待攻克转为答对的题目。答错会重新进入复习池并增加错次。
- 在精听中用 A–B 圈定当前句，再录制、回放或依次播放原声和跟读。浏览器录音需 HTTPS 或 localhost，并需允许麦克风。拒绝授权仍能听原声。单次最长 3 分钟，切换音频或离开精听会清理录音，录音不参与备份或同步。
- 在「学情析微」（Android 为「复习」）点选近 90 天热力图查看每日明细，导出或分享近 7 天备考周报。按本地日期合并背词、已答客观题、写译非空白字符和专注分钟。薄弱题型按错次排序，写译按每个任务最近保存的非空稿计一次，仅有自评分的稿件参与均分。
- Android 桌面可添加「今日研习」小组件，在「我的」设置每日提醒。提醒时间与权限仅保存在本机。

同步继续使用 `verba-folio-sync-1` 和 `verba-folio-encrypted-1`。小测沿用原题 UID、作答记录和按时间合并的掌握记录。词卡可选字段 `added_at` 和 `mastered_at` 记录新增、进入阶段 3 的时间（Unix 秒）。周报仅统计有时间记录的新增词和仍处于阶段 3 及以上的本周掌握词，旧档案缺失的日期不作推算。

## 核心功能一览

### 写作与翻译专项 · 写译工坊

在 Web 或 Windows 侧栏点「写译专项」，在 Android 打开「真题 → 写译专项」。内置 **207 道写作、284 道翻译**，可按考试、题型、年份和进度筛选，也可随机抽题或自拟题目。

1. **起草**　按需开启 30 分钟计时，查看词数进度。七类离线表达支持中英文搜索，点击即可插入光标位置。草稿与原卷对应题目共用。
2. **自检**　点「完成与复盘」，对照范文或参考译文，检查段落、句长、实词重复、标点和大写。选中参考作答中的英文可查本地词义、加入词本。提示采用离线规则，不代表考试评分。
3. **修订**　从审题、结构、词汇、句式、语法五方面各评 0–3 分，保存反思和历次评分。在每次修改前后点「保存稿件」，即可任选两版查看词级增删。Web 和 Qt 可调用已配置的 AI 助教，Android 可复制含题目与习作的批改提示词。
4. **回顾**　学情或复习页汇总已练题数、最近十篇已评分习作的均分和当前稿累计词数。同题多次修订按一篇计算。

写译记录仍由 `web_records.compositions` 承载，使用 `paper_key` 与 `uid` 识别同一题。原有同步和加密格式不变。建议参与写译同步的设备均更新到包含工坊的版本，旧客户端重新保存档案时可能忽略新增字段。

### 1. 真题精读、全真模考与分大题作答
- **题库覆盖**：四级 46 套（最新至 2026 年 6 月）、六级 76 套（最新至 2026 年 6 月）、考研英语 46 套（含英语一/二与早年统考）。
- **全真模考**从真题入口开始。四级按写作 30、听力 25、阅读与翻译 70 分钟推进，六级听力为 30 分钟，考研整卷 180 分钟。提前换阶段须确认，不能回退。听力只播一遍。交卷前隐藏解析、原文讲解和助教，最后 5 分钟提示检查，离开页面仍计时。Web 和 Windows 可选本地听力文件，Android 需先缓存试卷与录音。
- **适用试卷**共 141 套，包括四级 46 套、六级 49 套、考研 46 套。另有 27 套六级缺少听力等题型，可自由研习。7 套早年考研卷客观题不齐，仅按已收录题目计分。
- **成绩单与提分曲线**在交卷后显示各阶段实际用时、参考用时和错题复盘。四六级听力和阅读各 248.5 分，写作和翻译各 106.5 分。考研英语一写作与翻译分别占 30、10 分，英语二占 25、15 分。写译分别按五维各 0–3 分自评。未完成自评时只画客观分，补评后再画总分。可在学情页按考试筛选，估分仅供练习参考。网页在其他设备同步成绩后，即使原卷尚未缓存，也可查看草稿并补自评。
- **分大题沉浸排版**：按「写作 / 听力 / 选词填空 / 段落匹配 / 仔细阅读 / 翻译」分段切换并实时显示完成进度；宽屏/平板横屏采用左栏原文固定独立滚动 + 右栏作答，选词填空（A–O）采用紧凑多列词片网格并自动标记已用词与题号。
- **考前速记册**在学情或复习页按考试和近 7 天、近 30 天、全部记录筛选，可勾选待攻克错题、三色长难句与札记、生词和高频词、自评至少 10/15 的写译稿。刷题版留空，复盘版附答案、解析与五维笔记。Web 可打印或另存 PDF，Windows 保存本地 PDF，Android 通过系统分享 PDF。三端也支持 Markdown。
- **自定义试卷与 [B 站视频讲解](docs/video-guides.md)**：支持导入/制作自定义试卷 JSON（[Schema](web/paper.schema.json)）或 ESQ 1.0/1.1 题库；交卷后可在解析区、模考复盘或错题详情中打开 B 站讲解或绑定自定义链接。

### 2. 听力精听与离线播放
- **开箱即听**：网页版与 Android 原生端均可直接流式播放 76 套真题听力（支持倍速、快退/快进、A–B 区间复读、逐句听写核对、跟读对比与句段跳转），并支持一键缓存单套听力供断网精听。
- **原生后台播放（Android）**：基于 AndroidX Media3 (ExoPlayer)，支持锁屏/通知栏控播与断点续传离线下载队列。

### 3. 拾词温故、真题词频与学情复盘
- **真题高频词**按考试、近 3 年、近 5 年或全部年份及最低考频筛选。窗口包含当前自然年，次数按窗口重新合计。勾选「仅看我未掌握的词」会排除手动掌握或 SRS 阶段达到 3 的词。生成前 50、100 或 200 词的本地词书即可练习，也可批量收入个人生词本，保留原句、出处和已有复习进度。
- `web/exam-freq.json` 从全部 168 套真题提取，按考试各保留 1,500 词。Web 首次打开时按需缓存，Windows 和 Android 随包携带。
- **内置词表 + 12 本扩展词书**：每章 20 词，支持闪卡自评、拼写/默写（含全隐/隐元音/隐辅音/随机隐藏）、选义速刷、形近词辨析与美英双音朗读。
- **增强 Anki TSV**可分别勾选真题原句、考频标签和个人笔记。导出会处理制表符、换行和可能被表格软件解释为公式的开头。
- **SRS 间隔复习与学情析微**：四阶段记忆分布、未来 7 天到期负荷预测、90 天研习热力图、历次模考成绩曲线与近 7/30 天复盘周报。

### 4. 多端加密同步与数据主权
- **模考同步**沿用 `verba-folio-sync-1` 和 `verba-folio-encrypted-1`。未交卷的断点只在本机保存。交卷后，`web_records.examSims` 按场次 `id` 合并，`updated_at` 较新的自评优先，时间相同按固定顺序决胜。未自评时省略 `total`，旧档案可不含此列表。批量入本的高频词、例句、标签和进度走已有词卡同步。旧客户端可能忽略新增字段，建议在支持模考的客户端间同步成绩。
- **本地加密备份**：三端均支持导出/导入明文或 **`PBKDF2-SHA256 + AES-256-GCM`** 加密备份 JSON，文件跨端完全互通。
- **[Verba 云同步](docs/cloud-sync.md)** 在[正式网页](https://red2blue.xyz/?page=login)、Windows 和 Android 直接用用户名和密码登录，无需填写服务器地址。新用户凭邀请码注册。启用邮件验证后还需输入邮箱验证码，可用邮箱或用户名登录。管理员可使用[通行密钥或密码加动态码](docs/admin.md)。新档案登录后自动合并，返回前台或联网后自动检查进度，无需点击同步。新档案的密钥由服务器管理，旧加密档案继续使用原同步口令。断网时先保存在本机，恢复连接后重试。可查看最近 10 版并找回单条记录。「忘记密码」使用恢复码。「我的账号」可退出登录，展开「同步与账号设置」可验证当前密码并删除账号。删除云端记录时保留本机学习记录。
- **内置安全检查更新**：Windows 桌面端与 Android 原生端均支持在设置页一键「检查更新」，下载前强制校验官方发布域、文件体积与 `SHA256SUMS.txt` 后覆盖升级，保留全部学习记录。

---

## 近期版本演进

- **全端 v5.0.3（续学与设备管理）** 从「今日」继续答题、听力或写译草稿。在「同步与账号设置」可查看登录设备并让指定设备退出。管理台支持自定义邀请码、发信记录与用量预警。
- **全端 v5.0.2（邮箱注册与账号同步）** 正式站注册需邀请码和邮箱验证码，已验证邮箱的账号可用邮箱或用户名登录。新档案由服务器管理同步密钥，旧加密档案继续使用原口令。管理台支持 Windows Hello 或管理员密码加动态码。
- **全端 v5.0.1（登录与断网恢复）** 三端首页或侧栏可直接登录。网页多标签刷新登录时遇到断网，恢复联网后可继续自动同步。自托管服务默认不再限制档案总数，注册仍需邀请码。
- **全端 v5.0.0（2026-12，账号与加密同步）** 正式网页与两端原生客户端接入同一服务。离线仍可学习，联网后继续合并，历史版本支持单条找回。另提供[完整静态包构建和部署方法](docs/web-self-host.md)。
- **全端 v4.5.0（2026-12，阅读与作答体验优化）** 手机网页支持原文与试题分栏、独立滚动和返回定位，词本按需显示批量操作。Windows 优化窄窗口下的写译和错题复习。Android 改善键盘避让、答题面板拖动和词卡滑动体验。
- **全端 v4.4.0（2026-12，学习布局优化）**：手机网页真题文库优先展示试卷，首页直达写译草稿；Windows 优化窄窗口作答与沉浸背词，Android 将年份和进度筛选整合到底部面板。
- **全端 v4.3.0（2026-12，视觉体系革新与核心页面深度打磨）**：三端全面升级为高对比度现代配色体系（瓷白靛蓝 / 午夜墨蓝、晴空碧青、温润暖纸，全主题 WCAG ≥ 4.5:1），上线原生「聚光镂空 + 方向箭头」6 步交互新手引导；同步精修首页层级与桌面/手机端三大高频页面（真题刷题选项徽章与答题卡状态着色、拾词温故居中闪卡与拼写纠错卡、写译专项工作台双卡布局与五维自评）。
- **全端 v4.2.0（2026-12，收口加固与精品体验打磨）**：三端上线「今日智能一轮（10/15/20 分钟）」连续学习流、本机学习档案健康体检与导入前变更预览摘要、全真模考分项加权估分与离线复盘加固；Android 目标升级至 API 36 并清零全部编译与 Lint 警告，新增可选轻触觉反馈与软键盘避让优化。
- **全端 v4.1.0（2026-12，精读升维与定向提分）**：三端上线 485 条离线「熟词僻义与核心固定搭配」词块精读高亮与专项闪卡、错题归因标签（`web_records.mistakeTags` 跨端 E2EE 同步 + 高频错因统计 + 按错因定向组卷 + 汇入周报与速记册）、外刊/自定义英文短文一键导入精读，以及 Web 端版本号可见与离线壳无打扰刷新提示。
- **全端 v4.0.0（2026-12，全真冲刺里程碑）**：三端同步上线**全真考场模拟模式 + 710/100 分制提分曲线**（严格考场阶段锁、听力单次不可回拖、中断续考与 `web_records.examSims` 跨端同步）、**168 套真题词频引擎 + 一键生成高频未掌握词书**、**考前速记册双模式原生 PDF/打印导出 + 增强 Anki 牌组**，并合并了全端长难句离线结构标示、精听跟读电平与快捷键、Android B 站 App 深链及离线存储空间预检等深度优化。
- **全端 v3.10.0（2026-12）**：三端新增「交卷后 B 站视频讲解」（严格防剧透、三层兜底查找、Web 懒加载官方播放器、Windows/Android 直达官方链接与精确分 P/秒数，用户自定义绑定随 E2EE 同步三端互通），并修复 Windows 写译专项窗口布局与导航暂停问题。
- **全端 v3.9.0（2026-12）** 新增智能错题组卷、精听跟读、90 天热力图和备考周报，Android 新增桌面小组件与每日提醒。
- **全端 v3.8.0（2026-12）**：Web / Windows / Android 三端同步上线独立「写译专项（写译工坊）」（历年真题写作与翻译筛选、自定义题目、30 分钟计时与目标词数进度条、离线高分表达抽屉、离线自检、范文对照、五维 15 分制自评、多稿 Diff 与跨端同步）；Android 应用内检查更新改用无 API 限流的 `releases.atom` 主通道并保留 API 自动降级，彻底消除移动网络 HTTP 403。
- **Android v3.7.1（2026-12）**：新增 Android 应用内「检查更新」（SHA-256 校验 + `FileProvider` 一键覆盖安装）与 Room `JournalMode.TRUNCATE` 并发写入加固。
- **Android v3.7.0（2026-12）**：离线断点续传下载队列、Media3 持久化听力精听与句段导航、完整手机背词/复习/错题重做、真题附图缩放与固定正式证书签名。
- **全端 v3.6.0（2026-12）**：首发纯原生 Android 手机/平板端、全端统一新品牌图标、网页版分大题切换 + 左栏固定原文 + 选词紧凑网格、真题与 76 套听力开箱即用。

<details>
<summary><strong>查看历史版本更新（v3.0.0 – v3.5.1）</strong></summary>

- **v3.5.1**：仓库更名为 `dkvkvk/verba-folio`，同步迁移更新器与 Pages 地址。
- **v3.5.0**：双端 AES-256-GCM 加密本地备份、记忆曲线四档分布与 7 天负荷预测、Web 跨卷精读摘抄本。
- **v3.4.0**：研习案台制作试卷、形近词联想辨析、近 7/30 天复盘 Markdown 导出、五通道同步全面启用 E2EE。
- **v3.3.0**：逐句听写词级核对、云端同步变更预览与自动静默同步、生词本标签与 Anki TSV 导出。
- **v3.2.0**：五通道云端同步（Gist / GitHub / WebDAV / Gitee / 自定义 HTTP）、沉浸书斋（`Ctrl+Shift+Z`）与打印导出 PDF。
- **v3.1.0**：番茄专注钟、选义/闪卡速刷、Web 三色荧光标注与随堂札记。
- **v3.0.0**：今日日课三步清单、`Ctrl+K` 全局命令面板、实时合成专注白噪音、AI 研习助教与写译工坊。

</details>

---

## 进阶配置（可选）

「备份与同步」优先显示账号登录。开发者可在本机启动 [独立同步服务](docs/cloud-sync.md)，与[完整 Web/PWA 静态包](docs/web-self-host.md) 分开运行。已启用其他自动同步渠道时，请先备份并确认切换目标。GitHub、WebDAV 等选项收在「更多备份方式」中。

<details>
<summary><strong>更多备份方式与自定义 HTTP 示例</strong></summary>

各端配置同一同步目标与相同「同步口令」即可双向合并 `verba-folio-sync.json`：

| 通道 | 配置说明 |
| :--- | :--- |
| **GitHub 私密 Gist** | 填写带 `gist` 权限的 Token，Gist ID 可留空自动创建（[生成 Token](https://github.com/settings/tokens/new?scopes=gist&description=Verba%20Folio%20Sync)）。 |
| **WebDAV** | 填写 HTTPS 目录（如 Alist / Nextcloud / 坚果云）、用户名与应用密码。 |
| **GitHub / Gitee 私有仓库** | 填写仓库 Token、`owner/repo`、分支与文件路径。 |
| **自定义 HTTP** | 填写 HTTPS 端点与可选 Bearer Token（支持 `ETag` / `If-Match` 冲突检测）。 |

> 网页版跨域同步需要服务端允许 `https://dkvkvk.github.io` 的 `GET / PUT / OPTIONS` CORS 请求。

```js
// Cloudflare Worker + KV 极简同步端点示例（绑定 KV: SYNC，Secret: TOKEN）
export default { async fetch(req, env) {
  const headers = { "Access-Control-Allow-Origin": "https://dkvkvk.github.io",
    "Access-Control-Allow-Methods": "GET, PUT, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, If-Match",
    "Access-Control-Expose-Headers": "ETag", "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store" };
  const reply = (status, body = null) => new Response(body, { status, headers });
  if (req.method === "OPTIONS") return reply(204);
  if (!env.TOKEN || req.headers.get("Authorization") !== `Bearer ${env.TOKEN}`) return reply(401);
  const { value, metadata } = await env.SYNC.getWithMetadata("folio");
  if (metadata?.etag) headers.ETag = metadata.etag;
  if (req.method === "GET") return value === null ? reply(404) : reply(200, value);
  if (req.method !== "PUT") return reply(405);
  if (req.headers.get("If-Match") && req.headers.get("If-Match") !== headers.ETag) return reply(412);
  const bytes = await req.arrayBuffer();
  if (bytes.byteLength > 9 * 1024 * 1024) return reply(413);
  const format = JSON.parse(new TextDecoder().decode(bytes))?.format;
  if (!["verba-folio-sync-1", "verba-folio-encrypted-1"].includes(format)) return reply(400);
  headers.ETag = `"${crypto.randomUUID()}"`;
  await env.SYNC.put("folio", bytes, { metadata: { etag: headers.ETag } });
  return reply(204);
} };
```

</details>

<details>
<summary><strong>站长部署：Cloudflare R2 音频加速与离线素材包</strong></summary>

- 网页版与 Android 默认开箱即播；站长如需全站国内满速音频，可在仓库 Secrets 配置 `AUDIO_PUBLIC_BASE_URL`（及可选的 `R2_ENDPOINT` / `R2_BUCKET` / `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY`），详见 [R2 加速配置计划](docs/web-direct-assets-and-r2-plan.md)。
- 离线手工素材包备份：[题库 ZIP（28 MiB）](https://github.com/dkvkvk/verba-folio/releases/download/cet-content-v1.5.0/cet-question-bank-v1.5.0.zip) · [听力 ZIP（743 MiB）](https://github.com/dkvkvk/verba-folio/releases/download/cet-content-v1.5.0/cet-listening-v1.5.0.zip)。

</details>

---

## 构建与自动化流水线

**Web/PWA 自托管**支持把完整静态包放在 HTTPS 站点根目录或 `/verba-folio/` 子目录。包内包含 168 套试卷、题图、76 条同源听力、12 本词书和 18 个插件，无需运行后端。详见[打包、部署、离线验收和回退说明](docs/web-self-host.md)。不同域名的浏览器档案相互独立，换站前请先导出加密备份。

在已安装 Qt 依赖、JDK 17 和 Android SDK 36 的环境中，从仓库根目录执行 `node scripts/v41-interop.cjs` 和 `node scripts/v42-interop.cjs`，可复核旧版档案、三端明文与加密往返、导入预览和双向合并。脚本使用临时测试数据。

- [Web 预览验收](.github/workflows/web-preview.yml)运行脚本单测与 Playwright 桌面、移动端及离线场景。部署由 [Pages](.github/workflows/pages.yml) 单独执行。
- [词频索引验收](.github/workflows/exam-freq.yml)用 `scripts/build-web-content.py` 的 `--include-dicts` 准备题库和词典后，运行 `python scripts/build-exam-freq.py` 离线生成索引，核对体积、摘要和仓库文件。
- **Windows x64**：[.github/workflows/qt-desktop.yml](.github/workflows/qt-desktop.yml)（PyInstaller + Inno Setup 打包 + 真机实装启动验收）
- **Android 原生**：[.github/workflows/android-native.yml](.github/workflows/android-native.yml)（JVM/Compose 回归测试 + Android Lint + 正式证书签名与校验）

## 来源与致谢

- 题库与听力素材来自 [CET Practice v1.5.0](https://github.com/o-Sakurajimamai-o/cet-practice)，原始权利归相应权利人，详见 [素材权利说明](LICENSE-NOTICE.md)。
- 随机篇目与移动端练习交互参考了 [英语刷题机 Android](https://github.com/wssfk12138/android-english-multiple-choice-practice-machine)。
- 第三方依赖许可证见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

---

<sub>属于 <b>素笺工坊 · Folio Suite</b> 离线优先工具系列 · 同系列：<a href="https://github.com/dkvkvk/clear-ledger">素账 ClearLedger</a> · <a href="https://github.com/dkvkvk/paper-folio">研笺 PaperFolio</a> · <a href="https://github.com/dkvkvk/quiet-desk">静案 QuietDesk</a> · <a href="https://github.com/dkvkvk/prompt-forge">码坊 PromptForge</a></sub>
