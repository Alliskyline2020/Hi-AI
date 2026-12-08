#!/usr/bin/env node
/**
 * dedup-digester — 清理 podcast-digester 导入阶段产生的 14 组重复播客（15 个重复条目）。
 *
 * 规则：
 * - 每组保留中文原声且时长/字数更完整的版本；
 * - 若被删除的副本拥有有效的 sourceUrl / youtubeUrl（通常是 YouTube 链接），将其迁移到保留条目；
 * - 游凯超 vLLM 集：08-01 版有完整 3 小时转录与 YouTube 链接，10-18 版截断在 2 小时，保留 08-01 版并沿用更规范的中文标题；
 * - 印奇阶跃星辰集：保留 10-18-131 编号 slug，合并 10-17 更完整的 7197s 逐字稿与 08-06 的 YouTube 链接；
 * - 同步更新 data/podcasts/index.json、data/podcasts/shows.json，并清理已删除条目的孤立封面图。
 *
 * 用法：
 *   node scripts/dedup-digester.mjs --dry-run
 *   node scripts/dedup-digester.mjs
 */
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const podDir = path.join(root, "data", "podcasts");
const coversDir = path.join(root, "public", "covers");
const DRY = process.argv.includes("--dry-run");

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function writeJson(file, value) {
  if (DRY) return;
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, file);
}

function cleanYoutubeUrl(url) {
  if (!url) return "";
  try {
    const u = new URL(url);
    if (/youtube\.com/i.test(u.hostname)) {
      u.searchParams.delete("t");
      return u.toString();
    }
    return url;
  } catch {
    return url;
  }
}

/**
 * 14 组经人工+时长+逐字稿逐一核验的重复集数：
 * keep: 保留的 slug
 * drop: 删除的 slug 列表
 * adoptTranscriptFrom?: 从指定副本继承更完整的 transcript
 * adoptTitleFrom?: 从指定副本继承更规范的中文标题
 */
const DEDUP_GROUPS = [
  {
    label: "张小珺 133 · 谢赛宁 7小时马拉松访谈",
    keep: "2026-10-18-133-dui-xie-sai-ning-de7xiao-shi",
    drop: ["2026-06-11-yu-xie-sai-ning-de7xiao-shi-ma"],
  },
  {
    label: "张小珺 145 · SpaceX 开发史（洪力德）",
    keep: "2026-10-18-145-kou-shu-spacex-kai-fa-shi",
    drop: ["2026-06-22-spacex-zheng-tu-kou-shu-shi-tai"],
  },
  {
    label: "张小珺 128 · Manus 决定出售前最后访谈（季逸超）",
    keep: "2026-10-18-128-manus-jue-ding-chu-shou-qian",
    drop: ["2026-06-25-manus-bei-shou-gou-qian-de-zui"],
  },
  {
    label: "张小珺 140 · 姚顺宇 4小时访谈",
    keep: "2026-10-18-140-dui-yao-shun-yu-de4xiao-shi",
    drop: ["2026-06-25-yao-shun-yu-rang-wo-zai-feng"],
  },
  {
    label: "张小珺 137 · 洪乐潼 Carina Hong 4小时访谈",
    keep: "2026-10-18-137-dui-hong-le-tong-de4xiao-shi",
    drop: ["2026-06-29-carina-hong-ai-neng-jie-shu-xue"],
  },
  {
    label: "张小珺 129 · 智谱 CEO 张鹏上市访谈",
    keep: "2026-10-18-129-quan-qiu-da-mo-xing-di",
    drop: ["2026-06-30-zhi-pu-ceo-zhang-peng-zhong-guo"],
  },
  {
    label: "AI炼金术 · 用 AI 做会议纪要",
    keep: "2026-07-14-yong-ai-zuo-hui-yi-ji-yao",
    drop: ["2026-07-14-yong-ai-zuo-hui-yi-ji-yao-1"],
  },
  {
    label: "张小珺 113 · 杨植麟 K2 访谈",
    keep: "2026-10-18-113-he-yang-zhi-lin-shi-ge1nian",
    drop: ["2026-07-25-kimi-chuang-shi-ren-yang-zhi-lin"],
  },
  {
    label: "张小珺 148 · 游凯超 vLLM 3小时访谈（保留完整 3h 转录与 YT 链接）",
    keep: "2026-08-01-you-kaichao-vllm-kai-yuan-ji-chu",
    drop: ["2026-10-18-148-dui-you-kai-chao3xiao-shi-fang"],
    adoptTitleFrom: "2026-10-18-148-dui-you-kai-chao3xiao-shi-fang",
  },
  {
    label: "张小珺 144 · 阳萌 Anker 4小时访谈",
    keep: "2026-10-18-144-dui-yang-meng-de4xiao-shi-fang",
    drop: ["2026-08-06-anker-shi-di-wenyang-xiao-fei-dian"],
  },
  {
    label: "张小珺 131 · 印奇出任阶跃星辰董事长（3合1）",
    keep: "2026-10-18-131-yin-qi-chu-ren-jie-yue",
    drop: [
      "2026-08-06-yin-qi-zhi-zhang-stepfun-zhi-neng",
      "2026-10-17-yin-qi-chu-ren-jie-yue-xing",
    ],
    adoptTranscriptFrom: "2026-10-17-yin-qi-chu-ren-jie-yue-xing",
  },
  {
    label: "张小珺 150 · 英伟达研究副总裁刘洺堉 4小时访谈",
    keep: "2026-10-18-150-dui-ying-wei-da-yan-jiu",
    drop: ["2026-09-13-nvidia-fu-zong-cai-liu-ming-yu"],
  },
  {
    label: "张小珺 106 · 王鹤 具身智能",
    keep: "2026-10-18-106-he-wang-he-liao-ju-shen",
    drop: ["2026-10-18-he-wang-he-liao-ju-shen-zhi"],
  },
  {
    label: "张小珺 154 · Dyna 创始人 Lindon Gao 3小时访谈",
    keep: "2026-10-18-154-dui-dyna-chuang-shi-ren-lindon",
    drop: ["2026-10-19-lindon-gao-dyna-zai-ji-qi-ren"],
  },
];

const indexPath = path.join(podDir, "index.json");
const showsPath = path.join(podDir, "shows.json");
let index = readJson(indexPath);
const shows = readJson(showsPath);
const bySlug = new Map(index.map((e) => [e.slug, e]));
const droppedSlugs = new Set();

let removedFiles = 0;
let removedCovers = 0;
let rescuedUrls = 0;

for (const group of DEDUP_GROUPS) {
  const keepFile = path.join(podDir, `${group.keep}.json`);
  if (!existsSync(keepFile)) {
    console.warn(`SKIP (keep missing): ${group.keep}`);
    continue;
  }
  const keepEp = readJson(keepFile);
  const keepMeta = bySlug.get(group.keep);
  let keepChanged = false;

  for (const dropSlug of group.drop) {
    const dropFile = path.join(podDir, `${dropSlug}.json`);
    if (!existsSync(dropFile)) {
      console.log(`  already removed: ${dropSlug}`);
      continue;
    }
    const dropEp = readJson(dropFile);

    // Rescue sourceUrl / youtubeUrl if keep lacks one
    const candidateUrl = cleanYoutubeUrl(dropEp.youtubeUrl || dropEp.sourceUrl);
    if (!keepEp.sourceUrl && candidateUrl) {
      keepEp.sourceUrl = candidateUrl;
      keepEp.sourceLabel = dropEp.sourceLabel || (/youtu/i.test(candidateUrl) ? "YouTube" : "原文");
      if (/youtu/i.test(candidateUrl)) keepEp.youtubeUrl = candidateUrl;
      keepChanged = true;
      rescuedUrls++;
    }

    // Rescue fuller transcript if configured
    if (group.adoptTranscriptFrom === dropSlug && Array.isArray(dropEp.transcript) && dropEp.transcript.length > (keepEp.transcript?.length || 0)) {
      keepEp.transcript = dropEp.transcript;
      keepChanged = true;
    }

    // Rescue better Chinese title if configured
    if (group.adoptTitleFrom === dropSlug && dropEp.displayTitle) {
      keepEp.title = dropEp.title;
      keepEp.displayTitle = dropEp.displayTitle;
      keepChanged = true;
    }

    // Delete dropped episode json + orphaned cover
    droppedSlugs.add(dropSlug);
    if (!DRY) unlinkSync(dropFile);
    removedFiles++;

    const dropCover = path.join(coversDir, `pod-${dropSlug}.jpg`);
    if (existsSync(dropCover)) {
      if (!DRY) unlinkSync(dropCover);
      removedCovers++;
    }
  }

  if (keepChanged) {
    writeJson(keepFile, keepEp);
    if (keepMeta) {
      keepMeta.title = keepEp.title;
      keepMeta.displayTitle = keepEp.displayTitle;
      keepMeta.sourceUrl = keepEp.sourceUrl;
      keepMeta.sourceLabel = keepEp.sourceLabel;
      if (keepEp.youtubeUrl) keepMeta.youtubeUrl = keepEp.youtubeUrl;
    }
  }
  console.log(`OK  ${group.label}: keep ${group.keep}, drop ${group.drop.length}`);
}

const nextIndex = index.filter((e) => !droppedSlugs.has(e.slug));
for (const show of shows) {
  const rows = nextIndex.filter((e) => e.showId === show.showId);
  show.episodeCount = rows.length;
  show.latestDate = rows.map((r) => r.date).sort().at(-1) || "";
}

writeJson(indexPath, nextIndex);
writeJson(showsPath, shows);

console.log(
  `\ndedup-digester${DRY ? " (DRY RUN)" : ""}: removed ${removedFiles} duplicate episodes (${index.length} -> ${nextIndex.length}), removed ${removedCovers} orphaned covers, rescued ${rescuedUrls} source URLs.`
);
