# v4.1 三端数据约定

- 共享词块库为 `web/collocations.json`。词条含 `key`、`expr`、`kind`、`exams`、`common`、`examMeaning`、`example`。考试类别是适用范围，不代表未经测量的出现频率。原文只作纯文本匹配；模考或普通作答未交卷时不显示考点。
- `verba-folio-sync-1` 与 `verba-folio-encrypted-1` 保持原版本。同步备份可以可选携带 `web_records.mistakeTags`，键为题目 UID，记录含 `uid`、`tags`、`note`、毫秒时间戳 `updated_at` 和可选 `deleted`。没有记录不写空字段；有删除记录时必须保留。
- 预设排序为 `location` → `syntax` → `polysemy` → `distractor` → `careless` → `listening`。最新毫秒记录获胜；同毫秒并发先取删除，否则以规范化后的标签串、换行和备注按 UTF-16 码元顺序比较，保证两种合并顺序一致。统计以已标注题数为分母，多标签占比之和可大于 100%。
- 快速导入的英文短文为个人精读材料，不是有标准答案的试题；兼容自定义试卷 JSON，可携带 `reading_only`、`translation`、`category`，不把私人的正文自动上传云端。阅读时长是按每分钟 180 词计算的参考值。
- 升级离线壳由用户点击确认，不后台强制刷新。v4.1 代码准备不变更现有发行版本号、标签或 Release。

`scripts/fixtures/v41-mistake-tags.json` 使用合成题目与测试口令，覆盖旧备份没有新字段、同时间戳删除优先、并发 Unicode 排序、删除记录不被旧数据复活，以及新增/保留题目。该口令仅用于自动化测试。
