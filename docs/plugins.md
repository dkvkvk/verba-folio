# 素笺研习 · 插件中心与按需扩展体系

`素笺研习 · Verba Folio` 参考「声轨工坊」的模块化思路，采用**「核心轻量 + 按需装插件」**的扩展设计：主程序安装包（Windows `.exe` / Android `.apk` / Web PWA）只内置约 **27 KiB**（gzip 后约 6 KiB）的官方插件目录索引（`plugins-registry.json`），不捆绑全部扩展内容包；用户可在「插件中心」浏览全部 **18 款官方插件库**，只下载自己真正需要的学习工具，随时启用、停用、升级、导出离线包或卸载。

---

## 一、官方插件库总览（18 款 · 5 大分类）

所有官方插件均采用**声明式交互视图（Declarative Native Views）**，在三端 100% 原生渲染：
- **Web 网页端**：原生 HTML/CSS/JS，零外部框架、自动适配 6 套主题配色；
- **Windows 桌面端**：100% 原生 PySide6 Qt Widgets（绝不引入 `QtWebEngine`）；
- **Android 手机/平板端**：100% 原生 Kotlin + Jetpack Compose Material 3（绝不套壳 `WebView`）。

| 分类 | 插件 ID | 插件名称 | 交互类型 | 核心能力 |
| :--- | :--- | :--- | :--- | :--- |
| 词汇突破 | `root-affix-lab` | 词根词缀解码馆 | `lexicon` | 36 组高频词根与 140+ 派生词拆解，支持发音、批量收入词本与 4 选 1 速测 |
| 词汇突破 | `confusable-words` | 易混形近词辨析库 | `lexicon` | 32 组四六级/考研高频形近近义词区分要点、例句与速测 |
| 词汇突破 | `paraphrase-radar` | 阅读同义替换雷达 | `lexicon` | 30 组题干 ↔ 原文高频同义改写对照（因果/态度/程度/学术动词/对策） |
| 词汇突破 | `phrasal-verbs-bank` | 高频短语动词与介词搭配库 | `lexicon` | 30 组完形阅读高频短语动词辨析与一词多义，一键批量收入词本 |
| 阅读精解 | `grammar-clinic` | 长难句与语法诊所 | `grammar` | 纯本地长难句即时拆解高亮实验室 + 12 类考场核心结构模板 + 仿写直达写译工坊 |
| 阅读精解 | `reading-strategy` | 阅读题型战术与干扰项手册 | `guide` | 细节/主旨/推理/词义/态度/例证/长篇匹配/新题型定位口诀与排雷 |
| 阅读精解 | `academic-vocabulary-pack` | 学术阅读态度词与论证动词库 | `lexicon` | 30 个作者态度题高频核心词（正向/负向/客观/干扰项排雷） |
| 阅读精解 | `cloze-logic-guide` | 完形与选词填空逻辑战术手册 | `guide` | 10 套四六级 15 选 10 词性速判与考研完形逻辑/复现/配速策略 |
| 写作翻译 | `essay-templates` | 高分作文模板与逻辑连接词 | `guide` | 12 套大作文与考研小作文高分框架、逻辑升级词，一键发送到写译工坊 |
| 写作翻译 | `translation-topics` | 汉译英高频热点话题词库 | `lexicon` | 传统文化、数字经济、生态环保、科技教育等 10 大主题核心表达 |
| 写作翻译 | `chart-cartoon-writing` | 图表漫画与书信应用文语料库 | `guide` | 12 套折线柱状饼图趋势描写、漫画破题及书信告示语料，一键发送到写译工坊 |
| 写作翻译 | `translation-techniques` | 汉译英六大拆句与高分转换技法 | `guide` | 10 套无主句/流水句拆分/无灵主语/四字格与中国特色词转换对照 |
| 听力口语 | `listening-signals` | 听力场景词与信号词雷达 | `lexicon` | 抓准转折/因果/强调/数字陷阱信号词与 4 大高频听力场景词 |
| 听力口语 | `phonetics-coach` | 国际音标与连读弱读教练 | `lexicon` | 24 组易混音标对比与真实语流连读/弱读/失爆规律，即点即听 |
| 听力口语 | `uk-us-accent-lab` | 英美音高频差异与听辨实验室 | `lexicon` | 28 组元音卷舌、重音移位、t 音浊化与英美高频用词听辨对照 |
| 备考工具 | `exam-planner` | 倒计时冲刺排期生成器 | `planner` | 按考试类别、距考天数与每日时长自动拆解四阶段计划，支持勾选与导出 Markdown |
| 备考工具 | `score-calculator` | 四六级 / 考研分项估分器 | `calculator` | 官方 710 分制与考研英语一/二 100 分制精确估分 + 优先提分项诊断 |
| 备考工具 | `sprint-7day-kit` | 考前 7 天考场急救包 | `planner` | 考前最后一周高 ROI 止损、全真卡点、骨架保温与考场证件核对清单 |

---

## 二、安全校验、离线包与主工作台互通

1. **多源容错下载 + 自定义镜像源**：
   - Web 网页端默认按「同源 GitHub Pages `./plugins/` → GitHub Raw → jsDelivr CDN」依次回退；
   - Windows 桌面端与 Android 原生端默认按「GitHub Raw → jsDelivr CDN」回退；
   - 三端均支持在「插件中心 → 插件镜像源与离线导入」配置自定义 HTTPS 镜像基地址（自动拒绝非 HTTPS、含凭证或路径穿越地址），命中后优先走自定义镜像。
2. **严格完整性校验**：
   - 下载每个文件后，安装器会先校验**相对路径合法性**（禁止 `..` 与绝对路径）、**单文件大小上限（≤ 5 MiB）**、**精确字节数**与**小写 SHA-256 摘要**；
   - 任何一处不匹配都会立即中止安装，绝不写入或破坏已安装数据；全部校验通过后才原子切换生效。
3. **离线插件包导入与导出（`.vfplugin.json`）**：
   - 任何已安装插件都可在「指南 → 导出离线包」生成带 `SHA-256` 校验摘要的单文件 `.vfplugin.json`；
   - 在无网或弱网设备上可直接「导入离线插件包」离线安装（同样执行大小上限、白名单声明式视图校验与 SHA-256 验签，绝不执行任意脚本）。
4. **插件 → 主工作台双向互通（Handoff）**：
   - 写作/翻译/战术类插件卡片支持一键 **「发送到写译工坊」**，直接带着题目要点与参考骨架开启草稿并自动保存；
   - 「长难句与语法诊所」支持一键 **「复制拆解笔记」** 与 **「去写译工坊仿写」**；
   - 所有词库类插件支持 **「一键收入本组」** 批量加入本机间隔复习词本。
5. **全三端「精简基础版」内置模块开关**：
   - Web、Windows 桌面端与 Android 原生端均可在插件中心底部一键切换「精简基础版」或单独开关非核心内置模块，让主导航保持极简清爽。

---

## 三、如何新增或更新官方插件

1. 在 `plugins/<plugin-id>/` 下创建：
   - `plugin.json`：清单文件（包含 `id`、`name`、`version`、`category`、`tabTitle`、`tabDesc`、`description`、`view`、`tags`、`guide`、`entry.data`）；
   - `data.json`：对应 `view`（`lexicon` / `guide` / `grammar` / `planner` / `calculator`）的结构化数据。
2. 运行目录构建脚本，自动计算每个文件的字节数与 SHA-256 并同步生成索引：
   ```bash
   node scripts/build-plugins-registry.cjs
   ```
   该脚本会同时更新 `plugins/registry.json` 与 `web/plugins-registry.json`（Android 编译时自动同步打包 `web/plugins-registry.json`）。
3. 运行三端插件回归校验：
   ```bash
   node --test scripts/check-plugins.cjs
   python qt_desktop/check_plugins.py
   ./android_native/gradlew -p android_native testDebugUnitTest --tests "*.PluginStoreTest"
   ```
4. 推送到 `main` 后，三端用户的「插件中心 → 刷新目录」即可即时看到新插件或新版本并按需升级。
