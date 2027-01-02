# Al's Blog · Hi-AI

每日 AI、科技、金融与地缘精读，以及 480+ 期深度播客结构化精读与双语逐字稿。印刷排版风格，支持浅色 / 深色与中英文切换，无需注册即可订阅单集并参与讨论。

- **在线阅读 / Live Site**：[https://hi-ai-iota.vercel.app/?lang=zh](https://hi-ai-iota.vercel.app/?lang=zh)

## 功能概览 / Features

- **每日早报（Daily Briefs）**：按日归档、跨来源去重，固定按 `AI 前沿 · 科技与产品 · 金融与宏观 · 军事与地缘` 四个板块呈现，支持列表与四列看板视图。
- **深度播客精读（Podcast Distillations）**：480+ 期深度访谈与讲座，统一按 `核心摘要 · 金句 · 非共识 · 暴论 · 故事与案例 · 实战经验与方法论 · 核心脉络 · 完整逐字稿` 呈现，支持时间码跳转、逐字稿检索、中英对照与长图导出。
- **免登录订阅与讨论（Guest Subscriptions & Q&A）**：单集支持匿名订阅计数与二级回复讨论，无需账号即可留言或向站长提问（基于 Vercel Functions + 私有 Vercel Blob）。
- **印刷级阅读排版**：纸感浅色与护眼深色双主题，桌面端与移动端自适应，支持全站实时搜索（按 `/` 快捷键）。

## 本地开发 / Local Development

```bash
npm install
npm run dev
```

打开 [http://127.0.0.1:43123](http://127.0.0.1:43123) 即可预览静态站点。

构建检查：

```bash
npm run build
npm run preview
```

> 注：单集订阅与讨论 API（`/api/engage`）和后台统计 API（`/api/stats`）在 Vercel Serverless 环境运行，需配置 `BLOB_READ_WRITE_TOKEN`（私有 Vercel Blob）及 `ADMIN_PASSWORD`。本地纯静态预览时会自动优雅降级。

## 目录结构

- `src/`：React + TypeScript 前端应用与印刷风样式（`styles.css`、`reader.css`）。
- `api/`：Vercel Serverless Functions（`api/engage.js` 订阅与讨论接口，`api/stats.js` 后台流量代理）。
- `data/`：每日新闻与播客结构化 JSON 数据（构建时随静态产物发布）。
- `scripts/`：内容入库、去重与双语翻译脚本。

## 播客缺集检测与持续补全

站点按栏目保存已精读的单集。`scripts/audit-podcast-gaps.py` 会对照 `data/podcasts/sources.json` 里的 RSS / Apple 目录，列出每个栏目尚未入库的集数，以及本地缺摘要、逐字稿或英文 overlay 的单集。

```bash
npm run audit:podcasts                         # 对照上游目录做全库审计
npm run audit:podcasts -- --show-id odd-lots   # 只看一个栏目
npm run backfill:podcasts:dry                  # 只打印本轮将补的队列
npm run backfill:podcasts -- --show-id odd-lots --max-episodes 2 --max-minutes 35
```

GitHub Actions 工作流 `Podcast Gap Backfill` 每小时自动跑一轮，并在一轮成功入库后立刻衔接下一轮，避免空等 GitHub 的延迟 cron。每轮先补比本地最新日期更新的缺集，再补栏目时间窗内的空洞，最后按从新到旧回填历史目录。栏目拆成最多 5 个并行分片，每个分片 `LLM_CONCURRENCY=1`，以匹配 Coding Plan 账号级大约 5 路并发上限。单分片默认不设集数上限，墙钟大约 310 分钟；任务超时 345 分钟，给收尾和产物上传留余量。每个分片在 GLM 处理当前集时，后台下载/转写下一集，接口一返回就进入下一步；只有 429 或瞬时失败才指数退避。失败单集会写入 `data/podcasts/backfill-state.json` 并延后重试。每完成一集就把产物检查点写到分片目录，任务失败或超时也会 `always()` 上传已完成文件，由合并任务一次性提交数据和 `backfill-state.json`。若 5 小时或每周 `TOKENS_LIMIT` 用量达到 95%，本轮停止领取新集并成功退出，等额度窗口恢复后再跑。真正入库需要仓库密钥 `GLM_API_KEY`。默认走智谱 GLM Coding Plan 端点 `https://open.bigmodel.cn/api/coding/paas/v4` 与模型 `glm-5.3-flash`，可用 `LLM_BASE_URL` / `LLM_MODEL` 覆盖。若走音频转写，运行环境还要安装 `faster-whisper` 与 `ffmpeg`。

运行过程中不必等合并任务。每个分片会把进度写到非部署分支 `backfill-progress`：

`https://raw.githubusercontent.com/Alliskyline2020/Hi-AI/backfill-progress/progress/<run_id>/shard-<NN>.json`

汇总本轮各分片已完成集数：

```bash
python3 scripts/backfill-progress.py --run-id <run_id>
```


## 联系与交流 / Contact

欢迎在单集页下方的「讨论与交流」直接留言，或通过本仓库的 [GitHub Issues](https://github.com/Alliskyline2020/Hi-AI/issues) / Discussions 提出建议、反馈问题或交流播客话题。
