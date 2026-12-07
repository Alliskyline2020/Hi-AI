# Al's Blog

个人知识库。每日新闻和深度播客读成一栏纸感页面，手机上单列排开，不需要账号，也不需要后端。

> 开发流程：本地修改 → `git push origin main` → GitHub Actions CI（typecheck + build）→ Vercel 自动部署上线（https://hi-ai-iota.vercel.app）。

## 本地看

```bash
npm install
npm run dev
```

浏览器打开 [http://127.0.0.1:43123](http://127.0.0.1:43123)。

静态构建：

```bash
npm run build
npm run preview
```

`dist/` 可以放到任意静态托管。站点从 `/data/*.json` 读取内容，构建时会把 `data/` 原样拷进 `dist/data/`。

## 目录里有什么

- `data/news.json`：新闻数组。每条只有 `id`、`date`（`YYYY-MM-DD`）、`category`（`AI` / `科技` / `金融` / `军事`）、`title`、`summary`、`source`、`url`。
- `data/podcasts/index.json`：播客目录，不含逐字稿，首页和列表只用这一份。
- `data/podcasts/<slug>.json`：单集全文。打开一篇才请求这一份，所以列表不会被逐字稿拖慢。

播客分类用 `AI 前沿`、`科技与产品`、`金融与宏观`、`军事与地缘`。纯英文标题放在 `title` / `englishTitle`，页面上的中文标题放在 `displayTitle`。没有中文标题时，英文标题会按句子排版，不再整行大写。

## 每天怎么追加

新闻追加一条即可，`id` 自己保证不重复：

```json
{
  "id": "20261203-example",
  "date": "2026-12-03",
  "category": "AI",
  "title": "标题",
  "summary": "两三句就够。",
  "source": "来源名",
  "url": "https://example.com/story"
}
```

新播客做两步：把完整 JSON 写成 `data/podcasts/<slug>.json`，再把不含 `sections` 和 `transcript` 的同一份元数据插进 `data/podcasts/index.json` 最前面。然后 `npm run build`，把新的 `dist/` 发出去。

单集 JSON 至少包括目录里的那些字段，再加上：

- `sections`：按阅读顺序。`kind` 可以是 `summary`、`viewpoints`、`quotes`、`contrarian`、`hotTakes`、`stories`、`heuristics`、`chapters`、`takeaways`。摘要用 `paragraphs`，其余用 `items`。`items[].timestamp` 是秒，页面会链到 Bilibili 或原片对应位置。
- `transcript`：`{ "speaker", "text", "original", "timestamp" }`。`original` 是对照原文，默认折起来。

页面不会展示 Whisper、声纹分离、diarization、字幕误差或勘误表。这些句子请不要写进数据；入库脚本也会丢掉它们。

## 每天自动追加（daily-sync）

每日资讯工作流（`~/Downloads/grok/daily/YYYY-MM-DD/`，或任何 `DAILY_ROOT`）跑完一天后：

```bash
npm run sync            # 把还没同步过的日子写进 data/，封面写进 public/covers/，重建 issues.json
npm run sync:dry        # 只看会写什么
npm run sync:deploy     # 同步 → build → commit → push origin/main（CI → Vercel）
```

脚本幂等：新闻按 `sha1(date|title|url)[:12]` 识别，已存在的只补 `cover`；播客按 `<kicker_date>-<slug>` 识别，
已索引的保留手工元数据。新闻封面用 16:9 原图（`covers/news-NN.jpg`），缩到长边 1200px 存为
`public/covers/<id>.jpg`，列表里是标题右侧的小缩略图，看板里是格子上方的通栏图；没有封面文件的条目和以前一样。
术语表和说话人标签在入库时处理（去“（推断）”、丢“（提及）”、“；”→“ · ”），页面不出现任何转写说明。
同步过的日子记在 `.sync/state.json`。栏目（`shows.json`）按节目名匹配，匹配不到会新建。

## 从种子档案整库重建

飞书导出和播客底稿打成一个包之后：

```bash
npm run ingest -- /path/to/site-seed-bundle.tar.gz
npm run build
```

脚本认识这些路径：

- `feishu-podcast-kb/news_deduped.json`
- `feishu-podcast-kb/manifest.json` 和 `feishu-podcast-kb/docs/`
- `podcast-summaries/**/*.html`（张涛北大课那篇会按金句、非共识、暴论、故事、经验法则、章节脉络解析）
- `podcast-summaries/tools/tech_glossary.json`（术语替换，长的优先）

也可以直接把解压后的目录传进去。`npm run ingest:test` 用一份小型夹具检查去重、时间戳、术语和免责声明。
