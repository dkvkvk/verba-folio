# 素笺研习 · 插件中心与按需扩展体系

`素笺研习 · Verba Folio` 采用**「核心轻量 + 按需装插件」**的扩展设计：主程序安装包（Windows `.exe` / Android `.apk` / Web PWA）只内置约 **7 KiB** 的官方插件目录索引（`plugins-registry.json`），不捆绑全部扩展内容包；用户可在「插件中心」浏览全部官方插件库，只下载自己真正需要的学习工具，随时启用、停用、升级或卸载。

---

## 一、官方插件库总览（10 款 · 5 大分类）

所有官方插件均采用**声明式交互视图（Declarative Native Views）**，在三端 100% 原生渲染：
- **Web 网页端**：原生 HTML/CSS/JS，零外部框架、自动适配 6 套主题配色；
- **Windows 桌面端**：100% 原生 PySide6 Qt Widgets（绝不引入 `QtWebEngine`）；
- **Android 手机/平板端**：100% 原生 Kotlin + Jetpack Compose Material 3（绝不套壳 `WebView`）。

| 分类 | 插件 ID | 插件名称 | 交互类型 | 核心能力 |
| :--- | :--- | :--- | :--- | :--- |
| 词汇突破 | `root-affix-lab` | 词根词缀联想工坊 | `lexicon` | 36 组高频词根与 140+ 派生词拆解，支持发音、一键收入词本与 4 选 1 速测 |
| 词汇突破 | `confusable-words` | 易混形近词辨析库 | `lexicon` | 32 组四六级/考研高频形近近义词区分要点、例句与速测 |
| 阅读精解 | `grammar-clinic` | 长难句与语法诊所 | `grammar` | 纯本地长难句即时拆解高亮实验室 + 12 类考场核心长难句结构模板 |
| 阅读精解 | `reading-strategy` | 阅读题型战术与干扰项手册 | `guide` | 细节/主旨/推理/词义/态度/例证/长篇匹配/新题型定位口诀与排雷 |
| 写作翻译 | `essay-templates` | 高分作文模板与逻辑连接词 | `guide` | 12 套大作文与考研小作文高分框架、逻辑升级词，一键复制 |
| 写作翻译 | `translation-topics` | 汉译英高频热点话题词库 | `lexicon` | 传统文化、数字经济、生态环保、科技教育等 10 大主题核心表达 |
| 听力口语 | `listening-signals` | 听力场景词与信号词雷达 | `lexicon` | 抓准转折/因果/强调/数字陷阱信号词与 4 大高频听力场景词 |
| 听力口语 | `phonetics-coach` | 国际音标与连读弱读教练 | `lexicon` | 24 组易混音标对比与真实语流连读/弱读/失爆规律，即点即听 |
| 备考工具 | `exam-planner` | 倒计时冲刺排期生成器 | `planner` | 按考试类别、距考天数与每日学习时长自动拆解四阶段计划，支持勾选与导出 Markdown |
| 备考工具 | `score-calculator` | 四六级 / 考研分项估分器 | `calculator` | 官方 710 分制与考研英语一/二 100 分制精确估分 + 优先提分项诊断 |

---

## 二、安全校验与按需下载机制

1. **多源容错下载**：
   - Web 网页端优先走同源 GitHub Pages `./plugins/`，失败自动回退 GitHub Raw 与 jsDelivr CDN；
   - Windows 桌面端与 Android 原生端按需从 `raw.githubusercontent.com` / `cdn.jsdelivr.net` 拉取。
2. **严格完整性校验**：
   - 下载每个文件后，安装器会先校验**相对路径合法性**（禁止 `..` 与绝对路径）、**单文件大小上限（≤ 5 MiB）**、**精确字节数**与**小写 SHA-256 摘要**；
   - 任何一处不匹配都会立即中止安装，绝不写入或破坏已安装数据；全部校验通过后才原子切换生效。
3. **精简基础版模式（Web & Windows）**：
   - 在插件中心底部可一键「切换精简基础版」，隐藏非核心扩展栏目，让侧边栏只保留「今日日课、背词、真题、错题与设置」，也可以按需单独开关某个内置模块。

---

## 三、如何新增或更新官方插件

1. 在 `plugins/<plugin-id>/` 下创建：
   - `plugin.json`：清单文件（包含 `id`、`name`、`version`、`category`、`tabTitle`、`tabDesc`、`description`、`view`、`tags`、`guide`、`entry.data`）；
   - `data.json`：对应 `view`（`lexicon` / `guide` / `grammar` / `planner` / `calculator`）的结构化数据。
2. 运行目录构建脚本，自动计算每个文件的字节数与 SHA-256 并同步生成索引：
   ```bash
   node scripts/build-plugins-registry.cjs
   ```
   该脚本会同时更新 `plugins/registry.json` 与 `web/plugins-registry.json`。
3. 运行三端插件回归校验：
   ```bash
   node --test scripts/check-plugins.cjs
   python qt_desktop/check_plugins.py
   ```
4. 推送到 `main` 后，三端用户的「插件中心 → 刷新目录」即可即时看到新插件或新版本并按需升级。
