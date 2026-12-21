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

## 联系与交流 / Contact

欢迎在单集页下方的「讨论与交流」直接留言，或通过本仓库的 [GitHub Issues](https://github.com/Alliskyline2020/Hi-AI/issues) / Discussions 提出建议、反馈问题或交流播客话题。
