import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const VERTICALS = ["AI", "科技", "金融", "军事"];

const SHOWS = [
  ["odd-lots", "Odd Lots", "Joe Weisenthal & Tracy Alloway", "Bloomberg", "创投与宏观", "彭博 Joe 与 Tracy 的宏观与市场对谈，是本站目前收录最多的栏目。", ["masters-in-business"]],
  ["20vc", "20VC", "Harry Stebbings", "20VC", "创投与宏观", "Harry Stebbings 的创投访谈，常问到算力、模型和基金结构。", []],
  ["decoder", "Decoder", "Nilay Patel", "The Verge", "科技媒体与长访谈", "The Verge 的 Nilay Patel 追问产品决策与权力结构。", []],
  ["all-in", "All-In Podcast", "Chamath / Sacks / Friedberg / Calacanis", "All-In", "创投与宏观", "All-In 四主持的访谈特辑，偏科技公司 CEO 与产业现场。", []],
  ["dwarkesh", "Dwarkesh Podcast", "Dwarkesh Patel", "Dwarkesh Patel", "AI 访谈与研究", "Dwarkesh Patel 的长访谈与亲自做的研究型长文，焦点在 AI 能力与风险。", []],
  ["hard-fork", "Hard Fork", "Kevin Roose & Casey Newton", "The New York Times", "科技媒体与长访谈", "《纽约时报》Kevin Roose 与 Casey Newton 的科技周报式对谈。", []],
  ["latent-space", "Latent Space", "swyx & Alessio Fanelli", "Latent Space", "AI 访谈与研究", "swyx 与 Alessio 面向 AI 工程师的技术访谈。", []],
  ["no-priors", "No Priors", "Sarah Guo & Elad Gil", "Conviction", "AI 访谈与研究", "Sarah Guo 与 Elad Gil 对创始人与研究负责人的一线访谈。", []],
  ["war-on-the-rocks", "War on the Rocks", "Ryan Evans 等", "War on the Rocks", "军事与地缘", "战争与战略分析对谈，覆盖战例、军种与印太安全。", ["cogs-of-war"]],
  ["chinatalk", "ChinaTalk", "Jordan Schneider", "ChinaTalk", "科技媒体与长访谈", "Jordan Schneider 谈中国政治、技术与历史；含 WarTalk 系列。", []],
  ["cogs-of-war", "Cogs of War", "War on the Rocks 主创", "War on the Rocks", "军事与地缘", "War on the Rocks 旗下关注军工后勤、产能与战场保障的系列。", ["war-on-the-rocks"]],
  ["conversations-with-tyler", "Conversations with Tyler", "Tyler Cowen", "Mercatus Center", "科技媒体与长访谈", "Tyler Cowen 与学者、创始人的广谱深谈。", []],
  ["defaero", "Defense & Aerospace Report", "DEFAERO", "Defense & Aerospace Report", "军事与地缘", "Defense & Aerospace Report 的战略系列，偏防务政策与现场论坛。", []],
  ["goldman-sachs-exchanges", "Goldman Sachs Exchanges", "Goldman Sachs", "Goldman Sachs", "创投与宏观", "高盛的市场与主题交流，适合听投资周期与宏观框架。", []],
  ["cognitive-revolution", "The Cognitive Revolution", "Nathan Labenz & Erik Torenberg", "The Cognitive Revolution", "AI 访谈与研究", "Nathan Labenz 等围绕 AI 产品、安全与产业的长访谈。", []],
  ["the-spillover", "The Spillover", "CFR 主创", "CFR", "军事与地缘", "美国外交关系委员会（CFR）讨论防务、出口管制与安全外溢。", []],
  ["80k-hours", "80,000 Hours Podcast", "Rob Wiblin 等", "80,000 Hours", "AI 访谈与研究", "80,000 Hours 的深度访谈，本集关注中国视角下的 AI 风险。", []],
  ["firing-line", "Firing Line", "Margaret Hoover", "PBS", "科技媒体与长访谈", "PBS Margaret Hoover 主持的电视访谈。", []],
  ["foreign-podicy", "Foreign Podicy", "FDD", "Foundation for Defense of Democracies", "军事与地缘", "FDD 的外交与防务对谈。", []],
  ["geopolitics-decanted", "Geopolitics Decanted", "Silverado", "Silverado Policy Accelerator", "军事与地缘", "Silverado 政策加速器的地缘与产业政策讨论。", []],
  ["invest-like-the-best", "Invest Like the Best", "Patrick O'Shaughnessy", "Colossus", "创投与宏观", "Patrick O'Shaughnessy / Colossus 的投资与产业长访谈。", []],
  ["irregular-warfare", "Irregular Warfare Podcast", "IWI 主创", "Modern War Institute / Princeton ESOC", "军事与地缘", "西点 MWI 与普林斯顿 ESOC 的非常规战对谈。", []],
  ["lawfare-daily", "Lawfare Daily", "Lawfare 主创", "Lawfare", "军事与地缘", "Lawfare 的法律、国家安全与政策日更对谈。", []],
  ["lex-fridman", "Lex Fridman Podcast", "Lex Fridman", "Lex Fridman", "科技媒体与长访谈", "Lex Fridman 的长访谈；本集为乌克兰战争专题。", []],
  ["masters-in-business", "Masters in Business", "Barry Ritholtz", "Bloomberg", "创投与宏观", "彭博 Barry Ritholtz 对资产管理机构负责人的专访。", ["odd-lots"]],
  ["natsec-matters", "NatSec Matters", "Beacon Global Strategies", "Beacon Global Strategies", "军事与地缘", "Beacon Global Strategies 的国家安全对谈。", []],
  ["sourcery", "Sourcery", "Molly O'Shea", "Molly O'Shea", "创投与宏观", "Molly O'Shea 的投资与科技访谈。", []],
  ["the-every-podcast", "The Every Podcast", "Dan Shipper", "Every", "科技媒体与长访谈", "Dan Shipper / Every 对产品与写作工具创始人的访谈。", []],
  ["jedburgh", "The Jedburgh Podcast", "Green Beret Foundation", "Green Beret Foundation", "军事与地缘", "绿色贝雷帽基金会的军种与领导力对谈。", []],
  ["a16z-show", "The a16z Show", "a16z / Robert Hackett", "Andreessen Horowitz", "AI 访谈与研究", "a16z 出品，本集来自 Frontier 系列，讨论 AI 与密码学。", []],
  ["training-data", "Training Data", "Sonya Huang & Pat Grady", "Sequoia Capital", "AI 访谈与研究", "红杉 Training Data，对 AI 研究者与创始人的访谈。", []],
  ["standalone-talks", "独立讲座 / 公开课", "", "北京大学", "独立讲座 / 公开课", "不属于固定栏目的讲座与公开课，目前为北大 AI 课 · 张涛。", []],
];

const SHOW_BY_ID = Object.fromEntries(
  SHOWS.map(([showId, name, host, publisher, shelf, blurb, relatedShowIds]) => [
    showId,
    { showId, name, host, publisher, shelf, blurb, relatedShowIds },
  ]),
);

function assign(showId, slugs, seriesBySlug = {}) {
  return Object.fromEntries(slugs.map((slug) => [slug, { showId, series: seriesBySlug[slug] || "" }]));
}

const EPISODES = {
  ...assign("odd-lots", [
    "2026-12-01-oddlots-louis-vincent-gave-us-china",
    "2026-11-28-odd-lots-isabella-weber-affordability",
    "2026-11-27-odd-lots-marc-levinson-ups-logistics",
    "2026-11-25-odd-lots-jensen-return-ai-trade",
    "2026-11-24-odd-lots-vibecoders-afra-wang",
    "2026-11-22-odd-lots-china-ai-industrial-policy",
    "2026-11-21-odd-lots-american-ai-company-chinese-open-weight-models",
    "2026-11-20-odd-lots-ai-most-bullish-chart",
    "2026-11-19-odd-lots-gta6-jason-schreier",
    "2026-11-17-odd-lots-sovereign-trilemma-nvidia",
    "2026-11-15-odd-lots-stacy-rasgon-nvidia",
    "2026-11-13-odd-lots-nvidia-megaspeed",
    "2026-11-16-odd-lots-hedge-funds-perfect-storm",
    "2026-11-12-odd-lots-blue-tsunami-macro",
    "2026-11-11-odd-lots-ai-trade",
  ]),
  ...assign("20vc", [
    "2026-12-03-20vc-david-clark-vencap",
    "2026-11-25-20vc-anjney-midha-vcs-ai",
    "2026-11-23-20vc-kush-bavaria-state-of-compute",
    "2026-11-12-20vc-mistral-arthur-mensch",
  ]),
  ...assign("decoder", [
    "2026-11-22-decoder-anthropic-ipo-safety-first",
    "2026-11-20-decoder-jon-favreau-silicon-valley-lost-the-public",
    "2026-11-16-decoder-helen-toner-ai-safety",
    "2026-11-14-decoder-kyle-chan-nvidia-china",
  ]),
  ...assign("all-in", [
    "2026-11-25-all-in-crowdstrike-george-kurtz",
    "2026-11-18-all-in-databricks-ali-ghodsi",
    "2026-11-13-all-in-axon-rick-smith",
  ], {
    "2026-11-18-all-in-databricks-ali-ghodsi": "Interview 访谈特辑",
    "2026-11-13-all-in-axon-rick-smith": "Interview 访谈特辑",
  }),
  ...assign("dwarkesh", [
    "2026-12-01-dwarkesh-kokotajlo-erdil-what-next",
    "2026-11-17-dwarkesh-paul-christiano-takeover",
    "2026-11-11-dwarkesh-clocktower",
  ]),
  ...assign("hard-fork", [
    "2026-11-28-hard-fork-terence-tao-ai-mathematics",
    "2026-11-29-hard-fork-jensen-huang-back-at-nvidia",
    "2026-11-12-hard-fork-jensen-huang-affair",
  ]),
  ...assign("latent-space", [
    "2026-12-02-lspace-deepmind-gemini4-post-training",
    "2026-12-01-lspace-viren-jain-brain-not-ram",
    "2026-11-29-latent-space-gabe-greenberg-ai-training-data",
  ], {
    "2026-12-01-lspace-viren-jain-brain-not-ram": "AI for Science",
  }),
  ...assign("no-priors", [
    "2026-11-20-no-priors-bob-mcgrew-arda-physical-world",
    "2026-11-13-no-priors-isomorphic-max-jaderberg",
    "2026-11-11-no-priors-vlad-tenev",
  ]),
  ...assign("war-on-the-rocks", [
    "2026-11-21-war-on-the-rocks-ukraine-lessons-for-war",
    "2026-11-17-war-on-the-rocks-taiwan-political-security",
    "2026-11-11-war-on-the-rocks-army-c2",
  ]),
  ...assign("chinatalk", [
    "2026-12-02-chinatalk-wartalk-gunpowder-age",
    "2026-11-24-chinatalk-jensen-back",
  ], {
    "2026-12-02-chinatalk-wartalk-gunpowder-age": "WarTalk",
  }),
  ...assign("cogs-of-war", [
    "2026-11-29-cogs-of-war-battlefield-power",
    "2026-11-12-cogs-of-war-munitions-ramp",
  ]),
  ...assign("conversations-with-tyler", [
    "2026-11-26-cwt-moxie-marlinspike-privacy-ai",
    "2026-11-14-conversations-with-tyler-terence-tao",
  ]),
  ...assign("defaero", [
    "2026-11-30-defaero-farkas-bricker-halifax-2026",
    "2026-11-13-defaero-bendett-rumer-ukraine",
  ], {
    "2026-11-30-defaero-farkas-bricker-halifax-2026": "Strategy Series",
    "2026-11-13-defaero-bendett-rumer-ukraine": "Strategy Series",
  }),
  ...assign("goldman-sachs-exchanges", [
    "2026-11-26-gs-exchanges-ai-investment-cycle-durability",
    "2026-11-18-goldman-exchanges-2027-outlook",
  ]),
  ...assign("cognitive-revolution", [
    "2026-12-02-cogrev-lovable-fabian-hedin",
    "2026-11-22-cognitive-ben-buchanan-tantum-collins-bitter-struggle",
  ]),
  ...assign("the-spillover", [
    "2026-11-18-spillover-nvidia-china-chip-export-controls",
    "2026-11-15-spillover-doug-beck-defense",
  ]),
  ...assign("80k-hours", ["2026-11-24-80k-julian-gewirtz-ai-risks-beijing"]),
  ...assign("firing-line", ["2026-11-15-firing-line-geoffrey-hinton"]),
  ...assign("foreign-podicy", ["2026-11-23-foreign-podicy-mark-montgomery-kyiv-jerusalem-washington"]),
  ...assign("geopolitics-decanted", ["2026-11-27-decanted-bitter-struggle-ai-race"]),
  ...assign("invest-like-the-best", ["2026-11-27-ilb-scott-wu-race-to-patch-the-world"]),
  ...assign("irregular-warfare", ["2026-11-14-irregular-warfare-podcast-marines-gce-2040"]),
  ...assign("lawfare-daily", ["2026-11-21-lawfare-chris-mcguire-nvidia-scandal"]),
  ...assign("lex-fridman", ["2026-11-11-lex-fridman-504-ukraine-war"]),
  ...assign("masters-in-business", ["2026-11-14-masters-in-business-salim-ramji"]),
  ...assign("natsec-matters", ["2026-11-16-natsec-matters-mick-ryan"]),
  ...assign("sourcery", ["2026-11-23-sourcery-apoorv-agrawal-four-seasons-of-ai"]),
  ...assign("the-every-podcast", ["2026-11-19-every-notion-ivan-zhao"]),
  ...assign("jedburgh", ["2026-11-19-jedburgh-navy-mcpon-perryman"]),
  ...assign("a16z-show", ["2026-12-03-a16z-frontier-ai-breaking-cryptography"], {
    "2026-12-03-a16z-frontier-ai-breaking-cryptography": "a16z Frontier",
  }),
  ...assign("training-data", ["2026-11-26-training-data-noam-brown-game-theory"]),
  ...assign("standalone-talks", ["2026-11-22-manus-zhangtao-pku-ai-course"], {
    "2026-11-22-manus-zhangtao-pku-ai-course": "北大 AI 课",
  }),
};

export function applyTaxonomy(dataDir = path.join(root, "data")) {
  const indexPath = path.join(dataDir, "podcasts", "index.json");
  const newsPath = path.join(dataDir, "news.json");
  const index = JSON.parse(readFileSync(indexPath, "utf8"));
  const news = JSON.parse(readFileSync(newsPath, "utf8"));
  const slugs = new Set(index.map((item) => item.slug));
  const missing = Object.keys(EPISODES).filter((slug) => !slugs.has(slug));
  const unknown = index.filter((item) => !EPISODES[item.slug]).map((item) => item.slug);
  if (missing.length || unknown.length || index.length !== 71) {
    return { applied: false, missing, unknown, episodes: index.length };
  }

  const annotated = index.map((item) => {
    const episode = EPISODES[item.slug];
    const show = SHOW_BY_ID[episode.showId];
    const next = {
      ...item,
      showId: show.showId,
      showName: show.name,
      host: show.host,
      publisher: show.publisher,
      shelf: show.shelf,
      showRaw: item.showRaw || item.show || "",
    };
    if (episode.series) next.series = episode.series;
    else delete next.series;
    return next;
  });
  writeFileSync(indexPath, `${JSON.stringify(annotated, null, 2)}\n`);

  const shows = SHOWS.map(([showId, name, host, publisher, shelf, blurb, relatedShowIds]) => {
    const rows = annotated.filter((item) => item.showId === showId);
    const series = [...new Set(rows.map((item) => item.series).filter(Boolean))];
    return {
      showId,
      name,
      host,
      publisher,
      shelf,
      blurb,
      episodeCount: rows.length,
      latestDate: rows.map((item) => item.date).sort().at(-1) || "",
      relatedShowIds,
      ...(series.length ? { series } : {}),
    };
  });
  writeFileSync(path.join(dataDir, "podcasts", "shows.json"), `${JSON.stringify(shows, null, 2)}\n`);

  const byDate = new Map();
  for (const item of news) {
    if (!byDate.has(item.date)) byDate.set(item.date, []);
    byDate.get(item.date).push(item);
  }
  const dates = [...byDate.keys()].sort();
  const issues = dates.map((date, index) => {
    const rows = byDate.get(date);
    const ordered = [];
    const counts = {};
    for (const vertical of VERTICALS) {
      const group = rows.filter((item) => item.category === vertical).sort((a, b) => a.title.localeCompare(b.title, "zh"));
      counts[vertical] = group.length;
      ordered.push(...group.map((item) => item.id));
    }
    const extras = rows.filter((item) => !VERTICALS.includes(item.category));
    ordered.push(...extras.map((item) => item.id));
    return {
      date,
      issueNo: index + 1,
      incomplete: date === "2026-11-09",
      counts,
      itemIds: ordered,
    };
  });
  writeFileSync(path.join(dataDir, "issues.json"), `${JSON.stringify(issues, null, 2)}\n`);

  const oddLots = annotated.filter((item) => item.showId === "odd-lots").length;
  const standalone = annotated.filter((item) => item.showId === "standalone-talks").length;
  if (oddLots !== 15 || standalone !== 1 || shows.length !== 32 || issues.length !== 24) {
    throw new Error(`taxonomy counts off: oddLots=${oddLots} standalone=${standalone} shows=${shows.length} issues=${issues.length}`);
  }
  const itemTotal = issues.reduce((sum, issue) => sum + issue.itemIds.length, 0);
  if (itemTotal !== news.length) throw new Error(`issue items ${itemTotal} != news ${news.length}`);
  return { applied: true, episodes: annotated.length, shows: shows.length, issues: issues.length, oddLots, standalone };
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
  const report = applyTaxonomy();
  console.log(JSON.stringify(report));
  if (!report.applied) process.exitCode = 1;
}
