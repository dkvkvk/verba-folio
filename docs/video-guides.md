# B 站视频讲解：索引与跨端绑定

交卷后在题目解析、模考复盘或错题详情点「B 站视频讲解」。普通网页练习点选即提交该题，Android 按大题判分，Windows 按交卷判定。作答中、暂停的模考、尚未交卷的小测和仅提前查看答案时不创建视频入口。已提交的错题重做可复盘。

网页只在展开讲解后才读取本站索引，点「播放讲解」才加载 B 站官方播放器；收起会销毁播放器。Windows 和 Android 由系统浏览器或已安装的 B 站应用打开官方链接。均不访问视频流、不解析短链、不代理、不下载。播放、搜索结果、分 P 和时间定位受第三方服务及客户端支持情况影响。离线可管理绑定、查本地索引，不能离线播放。

## 索引 v1

唯一源文件是 [web/video-guides.json](../web/video-guides.json)。网页通过 Service Worker 按需缓存，不参与启动必需文件清单；Android 的 `collectStudyAssets` 与 Windows 的 PyInstaller 工作流在构建时复制同一文件。源码运行的 Qt 端会回退读取网站目录。更新索引后应重新发布各客户端。

以下为**结构测试数据**，不是实际视频推荐。发布索引默认 `items` 为 `{}`，不要将测试 BV 写入正式索引。所有示例都是严格 JSON，不允许注释、尾逗号或重复属性。

```json
{
  "version": 1,
  "updatedAt": "2026-12-13",
  "items": {
    "test-paper": {
      "paper": { "bvid": "BV0000000001", "p": 1, "t": 0, "title": "测试专用 · 整卷" },
      "sections": {
        "reading1": { "bvid": "BV0000000002", "p": 2, "t": 95 }
      },
      "questions": {
        "test-paper:reading1:1": { "bvid": "BV0000000003", "p": 3, "t": 3662, "uploader": "测试专用" }
      }
    }
  }
}
```

- `items` 按 `paperId`（即试卷的 `paper_key`）索引。`paper`、`sections` 和 `questions` 都可省略。大题键用 `section_id`（Android `Part.id`），如 `listening`、`reading1`、考研分篇的 `reading1-text_2`。本题键用完整 `uid`，不自行拼题号。
- `bvid` 必须匹配大小写敏感的 `^BV[0-9A-Za-z]{10}$`。`p` 为 1–1000 的整数，默认 1；`t` 为 0–86400 的整数秒，默认 0。`title` 和 `uploader` 为可选纯文本，分别不超过 200 和 100 个 UTF-16 码元。
- 绑定时可直接粘贴 BV，或 `https://www.bilibili.com/video/<BV>/?p=2&t=1m35s`、`https://m.bilibili.com/video/<BV>`。输入的 `t` 支持数字秒或按顺序组合的 h/m/s，保存时统一换成秒。其余追踪字段、原始 URL 不保存。遇到 b23.tv 短链，请在 B 站复制含 BV 的完整链接。
- 查找顺序：个人本题 → 个人大题 → 个人整卷 → 索引本题 → 索引大题 → 索引整卷。删除或无效项跳过。仍无结果时，用原试卷名（含考试、年份、套别）、题型或题号及「真题讲解」生成经 URL 编码的 B 站搜索链接。整卷复盘直接查整卷层级；逐题复盘使用完整顺序。搜索入口覆盖题库，不表示每套卷都有人上传讲解。

## 同步与删除

原有 `verba-folio-sync-1` 档案的 `web_records` 中新增可选数组 `videoLinks`，明文备份、云同步及 `verba-folio-encrypted-1` 加密信封共用该字段。数组缺省表示无新记录，不清空另一端。旧版本可读原有数据，但旧客户端重新导出时可能忽略此字段。

```json
{
  "videoLinks": [
    { "key": "q:test-paper:reading1:1", "updated_at": 1797110000.021, "deleted": false, "bvid": "BV0000000003", "p": 3, "t": 3662 },
    { "key": "s:test-paper:reading1", "updated_at": 1797110001, "deleted": true },
    { "key": "p:test-paper", "updated_at": 1797110002, "deleted": false, "bvid": "BV0000000001", "p": 1, "t": 0 }
  ]
}
```

键为 `q:<questionUid>`、`s:<paperId>:<sectionKey>`、`p:<paperId>`。同键按 `updated_at`（Unix 秒，允许小数）取最新；同一时间先让删除胜出，再按 `bvid`、数值 `p`、数值 `t`、`title`、`uploader` 逐项取较大值。缺失文本视为空串，字符串按 UTF-16 码元比较，输出按键排序。删除仅保留键、时间和 `deleted: true`，不能丢弃墓碑，否则旧副本会恢复已删绑定。删除后可继续匹配下一级或官方搜索。

## 回归检查

- 三端共用 [测试索引](../android_native/app/src/test/resources/video-guides-fixture.json) 和 [Web 加密测试向量](../android_native/app/src/test/resources/video-sync-vector.json)。测试不依赖任何视频可用性。
- Web：`node --test scripts/check-video-guides.cjs`，安装 Playwright 和 Chrome 后运行 `node scripts/check-video-guides-browser.cjs`。浏览器测试拦截外部请求。
- Qt：安装项目依赖后运行 `python qt_desktop/check_video_guides.py`，使用临时用户目录和本地 ESQ 测试卷。
- Android：在 `android_native` 运行 `./gradlew :app:testDebugUnitTest --tests "*.VideoGuidesTest" --tests "*.PhoneTest.videoGuideNeedsSubmissionEvenWithPreviousMistakes"`。
