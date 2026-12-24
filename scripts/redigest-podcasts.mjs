#!/usr/bin/env node
/**
 * redigest-podcasts — 基于仓库内已有的原始逐字稿，对 MacBook podcast-digester 导入的播客
 * 重跑高质量 LLM 精读与逐字稿清洗流程，对齐北大张涛公开课 / 12月3日 Grokbot 黄金模板。
 *
 * 用法：
 *   node scripts/redigest-podcasts.mjs --list                       # 列出待处理的 digester 集数
 *   node scripts/redigest-podcasts.mjs --slugs slug1,slug2          # 试跑指定集数
 *   node scripts/redigest-podcasts.mjs --limit 3                    # 试跑前 3 篇未处理集数
 *   node scripts/redigest-podcasts.mjs --all                        # 批量跑完所有未处理集数
 *   node scripts/redigest-podcasts.mjs --style grok --limit 3       # 使用 12月3日 Grokbot 模板（默认 pku 北大张涛精读模板）
 *   node scripts/redigest-podcasts.mjs --skip-transcript --limit 3  # 仅重跑精读卡片，跳过逐字稿逐段清洗
 *   node scripts/redigest-podcasts.mjs --provider gemini --model gemini-2.5-pro
 *   node scripts/redigest-podcasts.mjs --concurrency 2 --force
 *
 * 支持的模型提供商（自动根据环境变量识别，也可用 --provider 指定）：
 *   gemini     : GEMINI_API_KEY     (默认 gemini-2.5-pro)
 *   openai     : OPENAI_API_KEY     (默认 gpt-4.1)
 *   anthropic  : ANTHROPIC_API_KEY  (默认 claude-sonnet-4-5)
 *   xai        : XAI_API_KEY        (默认 grok-3)
 *   deepseek   : DEEPSEEK_API_KEY   (默认 deepseek-chat)
 *   openrouter : OPENROUTER_API_KEY (默认 google/gemini-2.5-pro)
 */
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deduplicateSections } from "./dedup-sections.mjs";
import { formatClock, isDisclaimer, scrub } from "./ingest.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const podDir = path.join(root, "data", "podcasts");
const statePath = path.join(root, ".sync", "redigest-state.json");

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const opt = (name, fallback = "") => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : fallback;
};

const PROVIDERS = {
  gemini: {
    env: "GEMINI_API_KEY",
    defaultModel: "gemini-2.5-pro",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
  },
  openai: {
    env: "OPENAI_API_KEY",
    defaultModel: "gpt-4.1",
    baseUrl: "https://api.openai.com/v1",
  },
  anthropic: {
    env: "ANTHROPIC_API_KEY",
    defaultModel: "claude-sonnet-4-5",
    baseUrl: "https://api.anthropic.com/v1",
  },
  xai: {
    env: "XAI_API_KEY",
    defaultModel: "grok-3",
    baseUrl: "https://api.x.ai/v1",
  },
  deepseek: {
    env: "DEEPSEEK_API_KEY",
    defaultModel: "deepseek-chat",
    baseUrl: "https://api.deepseek.com/v1",
  },
  openrouter: {
    env: "OPENROUTER_API_KEY",
    defaultModel: "google/gemini-2.5-pro",
    baseUrl: "https://openrouter.ai/api/v1",
  },
};

const CATEGORY_NORM = {
  AI: "AI 前沿",
  "AI 前沿": "AI 前沿",
  科技: "科技与产品",
  "科技与产品": "科技与产品",
  金融: "金融与宏观",
  "金融与宏观": "金融与宏观",
  军事: "军事与地缘",
  "军事与地缘": "军事与地缘",
};

const GENERIC_SPEAKERS = new Set(["主讲", "嘉宾", "主持", "主持人", "说话人", "未知", "A", "B", "C", "D"]);
const BOILERPLATE_PATTERNS = [/主流做法是.{0,80}的自然延续/, /多数人会把这一点理解成常规叙事的延续/];

function readJson(file, fallback = null) {
  if (!existsSync(file)) return fallback;
  return JSON.parse(readFileSync(file, "utf8"));
}

function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, file);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function detectProvider() {
  const explicit = opt("--provider", process.env.LLM_PROVIDER || "").toLowerCase();
  if (explicit) {
    if (!PROVIDERS[explicit]) {
      throw new Error(`Unsupported provider "${explicit}". Supported: ${Object.keys(PROVIDERS).join(", ")}`);
    }
    const cfg = PROVIDERS[explicit];
    const apiKey = process.env[cfg.env] || process.env.LLM_API_KEY || "";
    if (!apiKey) throw new Error(`Missing API key env var ${cfg.env} for provider "${explicit}"`);
    return {
      name: explicit,
      apiKey,
      model: opt("--model", process.env.LLM_MODEL || cfg.defaultModel),
      baseUrl: opt("--base-url", process.env.LLM_BASE_URL || cfg.baseUrl).replace(/\/+$/, ""),
    };
  }
  for (const [name, cfg] of Object.entries(PROVIDERS)) {
    const apiKey = process.env[cfg.env];
    if (apiKey) {
      return {
        name,
        apiKey,
        model: opt("--model", process.env.LLM_MODEL || cfg.defaultModel),
        baseUrl: opt("--base-url", process.env.LLM_BASE_URL || cfg.baseUrl).replace(/\/+$/, ""),
      };
    }
  }
  throw new Error(
    `No LLM API key found in environment. Set one of: ${Object.values(PROVIDERS)
      .map((p) => p.env)
      .join(", ")}`
  );
}

// ---------------------------------------------------------------------------
// Discover target digester episodes (present on disk & originally imported in e5eebff)
// ---------------------------------------------------------------------------

function discoverDigesterSlugs() {
  let raw = "";
  try {
    raw = execSync("git diff-tree --no-commit-id --name-only -r --diff-filter=A e5eebff", {
      cwd: root,
      encoding: "utf8",
    });
  } catch {
    // Fallback: episodes dated before 2026-11-01
    const index = readJson(path.join(podDir, "index.json"), []);
    return index
      .filter((e) => e.date < "2026-11-01" && existsSync(path.join(podDir, `${e.slug}.json`)))
      .map((e) => e.slug)
      .sort();
  }
  return raw
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data/podcasts/") && line.endsWith(".json"))
    .map((line) => path.basename(line, ".json"))
    .filter((slug) => existsSync(path.join(podDir, `${slug}.json`)))
    .sort();
}

// ---------------------------------------------------------------------------
// LLM HTTP client (with JSON extraction + exponential backoff retries)
// ---------------------------------------------------------------------------

function extractJsonText(raw) {
  const text = String(raw ?? "").trim();
  if (!text) throw new Error("Empty LLM response");
  // Strip ```json ... ``` fences if present
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fence ? fence[1].trim() : text;
  try {
    return JSON.parse(candidate);
  } catch {
    // Try extracting outermost { ... } or [ ... ]
    const firstBrace = candidate.indexOf("{");
    const firstBracket = candidate.indexOf("[");
    const start =
      firstBrace >= 0 && (firstBracket < 0 || firstBrace < firstBracket) ? firstBrace : firstBracket;
    const endChar = start === firstBrace ? "}" : "]";
    const end = candidate.lastIndexOf(endChar);
    if (start >= 0 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1));
    }
    throw new Error(`Invalid JSON in LLM response (first 240 chars): ${candidate.slice(0, 240)}`);
  }
}

async function callLlmJson(provider, { system, user, maxTokens = 8192, temperature = 0.2 }) {
  const maxAttempts = 4;
  let lastError;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      let text = "";

      if (provider.name === "gemini") {
        const url = `${provider.baseUrl}/models/${encodeURIComponent(provider.model)}:generateContent`;
        const res = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": provider.apiKey,
          },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: system }] },
            contents: [{ role: "user", parts: [{ text: user }] }],
            generationConfig: {
              temperature,
              maxOutputTokens: maxTokens,
              responseMimeType: "application/json",
            },
          }),
        });
        if (!res.ok) {
          const errBody = await res.text().catch(() => "");
          throw new Error(`Gemini HTTP ${res.status}: ${errBody.slice(0, 400)}`);
        }
        const data = await res.json();
        text = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
      } else if (provider.name === "anthropic") {
        const url = `${provider.baseUrl}/messages`;
        const res = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-api-key": provider.apiKey,
            "anthropic-version": "2023-06-01",
          },
          body: JSON.stringify({
            model: provider.model,
            max_tokens: maxTokens,
            temperature,
            system,
            messages: [{ role: "user", content: user }],
          }),
        });
        if (!res.ok) {
          const errBody = await res.text().catch(() => "");
          throw new Error(`Anthropic HTTP ${res.status}: ${errBody.slice(0, 400)}`);
        }
        const data = await res.json();
        text = (data.content || []).filter((c) => c.type === "text").map((c) => c.text).join("");
      } else {
        // OpenAI-compatible (openai, xai, deepseek, openrouter)
        const url = `${provider.baseUrl}/chat/completions`;
        const body = {
          model: provider.model,
          temperature,
          max_tokens: maxTokens,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
        };
        if (provider.name === "openai" || provider.name === "deepseek" || provider.name === "xai") {
          body.response_format = { type: "json_object" };
        }
        const res = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${provider.apiKey}`,
          },
          body: JSON.stringify(body),
        });
        if (!res.ok) {
          const errBody = await res.text().catch(() => "");
          throw new Error(`${provider.name} HTTP ${res.status}: ${errBody.slice(0, 400)}`);
        }
        const data = await res.json();
        text = data.choices?.[0]?.message?.content || "";
      }

      return extractJsonText(text);
    } catch (err) {
      lastError = err;
      const waitMs = Math.min(30_000, 2000 * 2 ** (attempt - 1));
      console.warn(`  [retry ${attempt}/${maxAttempts}] ${err.message} — waiting ${waitMs}ms`);
      if (attempt < maxAttempts) await sleep(waitMs);
    }
  }
  throw lastError;
}

// ---------------------------------------------------------------------------
// Stage 1: Cast Identification + Transcript Speaker Attribution & ASR Cleanup
// ---------------------------------------------------------------------------

async function identifyCast(provider, ep) {
  const opening = ep.transcript
    .slice(0, 20)
    .map((t, i) => `[#${i} ${formatClock(t.timestamp)}] ${t.text}`)
    .join("\n");
  const ending = ep.transcript
    .slice(-5)
    .map((t, i) => `[#end-${i} ${formatClock(t.timestamp)}] ${t.text}`)
    .join("\n");

  const system = `你是顶级中文科技/商业播客编辑，擅长从播客标题、节目信息和开场逐字稿中准确识别真实主持人、嘉宾姓名、节目主题分类及高频专业术语。
严禁编造不存在的人物；如果确实是单人演讲/课程，host 可以为空或与主讲人一致。
必须只输出合法 JSON 对象。`;

  const user = `请分析以下播客元信息与开场/结尾逐字稿，输出规范化的出场人物与术语表：

标题：${ep.displayTitle || ep.title}
原栏目：${ep.showName || ep.show || ""}
原主持：${ep.host || ""}
原嘉宾：${ep.guest || ""}
原分类：${ep.category || ""}

开场片段：
${opening.slice(0, 5000)}

结尾片段：
${ending.slice(0, 1500)}

请返回 JSON：
{
  "host": "真实主持人姓名（无则空字符串）",
  "guest": "嘉宾姓名与简短头衔，如 '姚顺雨（OpenAI 研究员）'，最多 2 位嘉宾，超过写 '等N人'",
  "speakers": ["本集所有可能出现的真实发言人短名，如 '张小珺', '姚顺雨'；外宾优先用常见中文名或英文全名；单人课可写主讲人名"],
  "category": "必须四选一：AI 前沿 | 科技与产品 | 金融与宏观 | 军事与地缘",
  "glossary": [["常见ASR错词或误译", "正确写法"]],
  "isInterview": true
}`;

  const result = await callLlmJson(provider, { system, user, maxTokens: 1500, temperature: 0.1 });
  return {
    host: String(result.host || ep.host || "").trim(),
    guest: String(result.guest || ep.guest || "").trim(),
    speakers: Array.isArray(result.speakers) ? result.speakers.map((s) => String(s).trim()).filter(Boolean) : [],
    category: CATEGORY_NORM[result.category] || CATEGORY_NORM[ep.category] || "AI 前沿",
    glossary: Array.isArray(result.glossary) ? result.glossary : [],
    isInterview: result.isInterview !== false,
  };
}

function buildChunks(transcript, maxChars = 7500, maxItems = 45) {
  const chunks = [];
  let current = [];
  let chars = 0;
  for (let i = 0; i < transcript.length; i++) {
    const seg = transcript[i];
    const len = (seg.text || "").length;
    if (current.length > 0 && (chars + len > maxChars || current.length >= maxItems)) {
      chunks.push(current);
      current = [];
      chars = 0;
    }
    current.push({ idx: i, seg });
    chars += len;
  }
  if (current.length) chunks.push(current);
  return chunks;
}

async function cleanTranscript(provider, ep, cast, { chunkConcurrency = 2 } = {}) {
  const chunks = buildChunks(ep.transcript, 7500, 45);
  const cleaned = ep.transcript.map((seg) => ({ ...seg }));
  const speakerHint = cast.speakers.length ? cast.speakers.join("、") : [cast.host, cast.guest].filter(Boolean).join("、");
  const glossaryHint = cast.glossary.length
    ? cast.glossary.map(([a, b]) => `${a} → ${b}`).join("；")
    : "无";

  const system = `你是专业播客逐字稿校对编辑。你的任务是对 ASR 自动转写分段做两件事：
1. **精准标注真实发言人**：根据对话逻辑、称呼、问答语气，为每段标出真实发言人短名（如「${speakerHint || "主持/嘉宾"}」，片头预告用「片头」，旁白用「旁白」，广告用「广告」）。严禁使用「主讲」「说话人」「A」「B」这类占位标签（除非完全无法辨认，才用真实身份或「嘉宾」）。
2. **克制修复 ASR 错别字与乱码**：
   - 修复明显的同音错字、人名/公司名/模型名/技术术语错写（如 谢谢赛宁→谢赛宁、摇操→遥操、戴蓝色→淡蓝色、阴齐→印奇、vllm→vLLM、moe→MoE 等）；
   - 删掉开头/结尾无意义的英文 ASR 幻觉杂音（如 "You.", "Young hat sing."）；
   - 补全合理标点让语句顺畅可读，但**严禁删减观点或大幅改写**，必须忠实保留原话信息量。
3. **严格保持段落编号一一对应**，不得合并或漏掉输入里的段落编号。
必须只输出合法 JSON 对象：{"items": [{"i": 编号, "s": "发言人", "t": "校对后文本"}]}`;

  // Process chunks sequentially or with small concurrency; sequential gives slightly better speaker continuity
  let prevTail = "";
  for (let c = 0; c < chunks.length; c++) {
    const chunk = chunks[c];
    const body = chunk
      .map(({ idx, seg }) => `[${idx}] (${formatClock(seg.timestamp)}) ${seg.text}`)
      .join("\n");

    const user = `节目：${ep.displayTitle}
出场人物：${speakerHint}（主持：${cast.host || "无"}；嘉宾：${cast.guest || "无"}）
术语修正参考：${glossaryHint}
${prevTail ? `上一段衔接（供延续说话人判断，勿输出）：\n${prevTail}\n` : ""}
请校对以下第 ${c + 1}/${chunks.length} 块（共 ${chunk.length} 段）：
${body}`;

    const res = await callLlmJson(provider, { system, user, maxTokens: 12000, temperature: 0.1 });
    const items = Array.isArray(res?.items) ? res.items : Array.isArray(res) ? res : [];
    const byIdx = new Map(items.map((it) => [Number(it.i), it]));

    for (const { idx, seg } of chunk) {
      const hit = byIdx.get(idx);
      if (hit && typeof hit.t === "string" && hit.t.trim()) {
        const text = scrub(hit.t.trim());
        const spk = String(hit.s || "").trim();
        cleaned[idx] = {
          ...(spk && !GENERIC_SPEAKERS.has(spk) ? { speaker: spk } : spk ? { speaker: spk } : {}),
          text: text || seg.text,
          ...(seg.original ? { original: seg.original } : {}),
          ...(seg.timestamp != null ? { timestamp: seg.timestamp } : {}),
        };
      }
    }
    const lastTwo = chunk.slice(-2).map(({ idx }) => cleaned[idx]);
    prevTail = lastTwo.map((s) => `${s.speaker || "?"}: ${s.text.slice(0, 140)}`).join("\n");
    process.stdout.write(`  transcript ${c + 1}/${chunks.length}\r`);
  }
  process.stdout.write("\n");

  // Filter out empty or ASR disclaimer segments
  return cleaned.filter((seg) => seg.text && !isDisclaimer(seg.text));
}

// ---------------------------------------------------------------------------
// Stage 2: Deep Editorial Synthesis (PKU Zhang Tao / Dec 3 Grokbot Gold Standard)
// ---------------------------------------------------------------------------

function formatTranscriptForSynthesis(transcript) {
  return transcript
    .map((seg, i) => {
      const ts = seg.timestamp != null ? `${seg.timestamp}s/${formatClock(seg.timestamp)}` : `#${i + 1}`;
      const who = seg.speaker ? `${seg.speaker}：` : "";
      return `[${ts}] ${who}${seg.text}`;
    })
    .join("\n");
}

function buildStyleInstructions(style) {
  if (style === "grok") {
    return `输出结构必须对齐 12 月 3 日 Grokbot 黄金模板（sections 按以下顺序）：
1. kind="summary", title="核心摘要"：paragraphs 数组，3–5 段凝练连贯的深度编辑导读（每段 140–260 字，讲清背景、核心判断、关键技术/商业机制、落地与分歧，绝不写成碎片列表）。
2. kind="contrarian", title="非共识"：items 数组，4–6 条真正反常识的判断。
   - detail 必须以「常见看法：」开头，具体、忠实地概括行业真实主流共识（严禁套用“主流做法是…的自然延续”等空洞废话！）；
   - text 是嘉宾针锋相对的判断与核心依据；
   - 必须附带准确 timestamp（整数秒，来自原文对应片段）；严禁与核心观点、原话、关键收获在板块内或跨板块重复或同义改写。
3. kind="viewpoints", title="核心观点"：items 数组，6–10 条，格式为「真实发言人：凝练的核心论断」，每条附准确 timestamp。
4. kind="quotes", title="原话"：items 数组，5–8 条最值得反复品味的精选原话。
   - text 为洗去口语碎词但忠实原意的有力金句；
   - detail 为「上下文说明 —— 真实发言人」；
   - 附准确 timestamp。
5. kind="takeaways", title="关键收获"：items 数组，6–10 条。
   - text 为 6–18 字的凝练主题句；
   - detail 为 40–100 字的扎实展开（包含具体数字、案例或机制，不可为空！）；
   - 附准确 timestamp。
6. kind="chapters", title="章节脉络"：items 数组，8–14 个按时间顺序覆盖全片的章节。
   - text 为章节标题；
   - detail 为「HH:MM:SS–HH:MM:SS · 一句话脉络概要」；
   - timestamp 为章节起始秒数。`;
  }

  // Default: PKU Zhang Tao lecture gold template (triggers rich Hero stats & dedicated cards in EpisodePage.tsx)
  return `输出结构必须对齐《Manus创始人张涛北大AI课》黄金精读模板（sections 严格按以下 7 个顺序）：
1. kind="summary", title="核心摘要"：paragraphs 数组，3–5 段高密度编辑导读（每段 150–280 字）。像顶级商业/科技特稿导语一样，把全集主线、核心判断、关键数据/案例与收束观点串成一体，逻辑严密，不写空话套话。
2. kind="quotes", title="金句"：items 数组，8–12 条全集最具洞察力与传播力的原话。
   - text：忠实于原话、洗去“那个/就是/对吧”等口语赘词后的锐利表达；
   - detail：一句话交代说出这句话的语境 + 真实发言人（例如「解释为何砍掉已做好的 AI 浏览器。 —— 张涛」）；
   - timestamp：整数秒（必须真实对应逐字稿时间戳）。
3. kind="contrarian", title="非共识"：items 数组，6–10 条全集最核心的反共识洞察。
   - detail：必须以「常见看法：」开头，精准、有说服力地写出行业/大众的真实共识（严禁出现“主流做法是…的自然延续”“常规叙事的延续”等偷懒模板！）；
   - text：嘉宾针锋相对的反常识判断与核心论证（严禁与金句、暴论、经验法则重复或同义改写）；
   - timestamp：整数秒。
4. kind="hotTakes", title="暴论"：items 数组，5–8 条直击要害、立场鲜明、让人拍案或引发争议的锐评。
   - text：10–35 字的一针见血断语；
   - detail：50–120 字交代他说这句话的背景、事实依据与言外之意；
   - timestamp：整数秒。
5. kind="stories", title="实战故事"：items 数组，5–9 个访谈中具体的一手经历、踩坑复盘或行业案例。
   - text：简短有画面感的故事标题（8–22 字）；
   - detail：必须严格包含两段，用「\\n启示：」分隔：第一段用具体细节讲清故事经过（人物、时间、数字、转折），换行后紧跟「启示：」写出一句可迁移的深层启发；
   - timestamp：整数秒。
6. kind="heuristics", title="经验法则"：items 数组，6–10 条可落地的认知框架、工程/产品/管理/投资法则。
   - text：凝练的法则名称（6–20 字）；
   - detail：50–120 字讲清适用场景与具体做法；
   - timestamp：整数秒。
7. kind="chapters", title="章节脉络"：items 数组，8–16 个按时间顺序覆盖 00:00 到结尾的完整章节。
   - text：精炼章节标题；
   - detail：「HH:MM:SS–HH:MM:SS · 一句话讲清本段讨论核心」；
   - timestamp：该章节起始秒数（整数）。`;
}

async function synthesizeFromText(provider, ep, cast, formattedText, style, maxTs) {
  const system = `你是中文世界最顶尖的 AI/科技/商业深度播客主编，正在为个人知识库撰写可直接发布的高密度精读卡片。
写作原则：
- 全部结论、数字、故事、原话、时间戳必须 100% 源自下方逐字稿，严禁凭空编造；
- 追求极高信息密度、克制锋利的媒体笔法，拒绝水词、官话、公关腔和 AI 味总结；
- 所有人名、公司名、模型名、学术术语拼写准确统一；
- 绝不在任何字段中提及 Whisper、ASR、声纹分离、转写误差、字幕校对等技术说明；
- 每个 item 的 timestamp 必须是整数秒（0 到 ${maxTs} 之间），与逐字稿里的 [秒数s/时分] 精确对应；
- 必须只输出合法 JSON 对象。`;

  const user = `请对以下播客全文进行深度精读提炼：

标题：${ep.displayTitle || ep.title}
栏目：${ep.showName || ep.show || ""}
主持：${cast.host || "无"}
嘉宾：${cast.guest || "无"}
时长上限：${maxTs} 秒（${formatClock(maxTs)}）

${buildStyleInstructions(style)}

请严格返回以下 JSON 格式：
{
  "displayTitle": "保留或微调得更干净的中文标题（不要破坏原有编号如 '115. '）",
  "host": "${cast.host}",
  "guest": "${cast.guest}",
  "category": "${cast.category}",
  "sections": [
    { "id": "summary-0", "title": "核心摘要", "kind": "summary", "paragraphs": ["..."] },
    { "id": "...", "title": "...", "kind": "...", "items": [{ "text": "...", "detail": "...", "timestamp": 123 }] }
  ]
}

===== 完整逐字稿 =====
${formattedText}`;

  return callLlmJson(provider, { system, user, maxTokens: 16384, temperature: 0.25 });
}

async function mapReduceMegaTranscript(provider, ep, cast, transcript, style, maxTs) {
  // Split transcript into ~75k-char chronological blocks
  const blocks = [];
  let cur = [];
  let chars = 0;
  for (const seg of transcript) {
    const len = (seg.text || "").length;
    if (cur.length && chars + len > 75_000) {
      blocks.push(cur);
      cur = [];
      chars = 0;
    }
    cur.push(seg);
    chars += len;
  }
  if (cur.length) blocks.push(cur);

  console.log(`  mega-transcript (${transcript.reduce((a, b) => a + b.text.length, 0)} chars) -> map-reduce across ${blocks.length} blocks`);

  const mapSystem = `你是顶级播客精读研究员。你正在分段阅读一场超长访谈的其中一部分。
请从本段逐字稿中尽可能高密度地提取素材（全部保留真实整数秒 timestamp 与真实发言人姓名），严禁遗漏关键数据、一手故事、反共识观点、锐评金句和章节节点。
必须只输出合法 JSON。`;

  const extracted = [];
  for (let i = 0; i < blocks.length; i++) {
    const blk = blocks[i];
    const startTs = blk[0]?.timestamp ?? 0;
    const endTs = blk.at(-1)?.timestamp ?? maxTs;
    const text = formatTranscriptForSynthesis(blk);
    const mapUser = `节目：${ep.displayTitle}（主持：${cast.host}；嘉宾：${cast.guest}）
当前分段：第 ${i + 1}/${blocks.length} 段（${formatClock(startTs)} – ${formatClock(endTs)}）

请提取本段高价值素材，返回 JSON：
{
  "range": "${formatClock(startTs)}-${formatClock(endTs)}",
  "summary": "本段 250-400 字高密度摘要",
  "chapters": [{"title": "...", "note": "...", "start": 0, "end": 0}],
  "quotes": [{"text": "原话金句", "context": "语境", "speaker": "实名", "timestamp": 0}],
  "contrarian": [{"consensus": "常见看法", "take": "反常识判断", "timestamp": 0}],
  "hotTakes": [{"take": "锐评", "detail": "背景依据", "timestamp": 0}],
  "stories": [{"title": "故事名", "body": "经过细节", "lesson": "启示", "timestamp": 0}],
  "heuristics": [{"title": "法则名", "detail": "做法说明", "timestamp": 0}],
  "viewpoints": [{"speaker": "实名", "point": "观点", "timestamp": 0}]
}

===== 本段逐字稿 =====
${text}`;

    const part = await callLlmJson(provider, { system: mapSystem, user: mapUser, maxTokens: 10000, temperature: 0.2 });
    extracted.push(part);
    console.log(`  map block ${i + 1}/${blocks.length} done`);
  }

  // Reduce step: synthesize unified gold-standard episode from all extracted blocks
  const reduceText = JSON.stringify(extracted, null, 2);
  return synthesizeFromText(provider, ep, cast, `（以下为全片 ${blocks.length} 个时段的完整结构化素材摘录，已保留精确时间戳与原话）\n\n${reduceText}`, style, maxTs);
}

// ---------------------------------------------------------------------------
// Validation & Normalization
// ---------------------------------------------------------------------------

function validateAndNormalizeSections(rawSections, style, maxTs) {
  if (!Array.isArray(rawSections) || rawSections.length < 4) {
    throw new Error(`Too few sections returned (${rawSections?.length ?? 0})`);
  }
  const sections = [];
  let idx = 0;

  for (const sec of rawSections) {
    if (!sec || !sec.kind || !sec.title) continue;
    const kind = String(sec.kind).trim();
    const title = String(sec.title).trim();

    if (kind === "summary") {
      const paragraphs = (sec.paragraphs || [])
        .map((p) => scrub(String(p || "")))
        .filter((p) => p.length > 20);
      if (paragraphs.length < 2) throw new Error("Summary must have at least 2 substantial paragraphs");
      sections.push({ id: `summary-${idx++}`, title: "核心摘要", kind: "summary", paragraphs });
      continue;
    }

    const items = (sec.items || [])
      .map((it) => {
        const text = scrub(String(it?.text || ""));
        const detail = it?.detail ? scrub(String(it.detail)) : undefined;
        if (!text) return null;
        for (const pat of BOILERPLATE_PATTERNS) {
          if (pat.test(text) || (detail && pat.test(detail))) {
            throw new Error(`Rejected boilerplate text in ${kind}: ${(detail || text).slice(0, 80)}`);
          }
        }
        let ts = it?.timestamp != null && Number.isFinite(Number(it.timestamp)) ? Math.round(Number(it.timestamp)) : undefined;
        if (ts != null) {
          if (ts < 0) ts = 0;
          if (maxTs > 0 && ts > maxTs + 60) ts = Math.min(ts, maxTs);
        }
        const out = { text };
        if (detail) {
          if (kind === "contrarian" && !/^常见看法：/.test(detail)) {
            out.detail = `常见看法：${detail}`;
          } else {
            out.detail = detail;
          }
        }
        if (ts != null) {
          out.timestamp = ts;
          out.timestampLabel = formatClock(ts);
        }
        return out;
      })
      .filter(Boolean);

    if (items.length) {
      sections.push({ id: `${kind}-${idx++}`, title, kind, items });
    }
  }

  const { sections: dedupedSections } = deduplicateSections(sections, { isEn: false });
  sections.length = 0;
  sections.push(...dedupedSections);
  const kinds = new Set(sections.map((s) => s.kind));
  if (!kinds.has("summary")) throw new Error("Missing summary section");
  if (!kinds.has("contrarian")) throw new Error("Missing contrarian section");
  if (!kinds.has("quotes")) throw new Error("Missing quotes section");
  if (style === "pku") {
    const richCount = ["quotes", "contrarian", "hotTakes", "stories", "heuristics"].filter((k) => kinds.has(k)).length;
    if (richCount < 4) throw new Error(`PKU style requires rich insight sections, only got ${richCount}`);
  }

  return sections;
}

// ---------------------------------------------------------------------------
// Process Single Episode & Sync Index / Shows
// ---------------------------------------------------------------------------

async function processEpisode(provider, slug, { style, skipTranscript }) {
  const file = path.join(podDir, `${slug}.json`);
  const ep = readJson(file);
  if (!ep || !Array.isArray(ep.transcript) || !ep.transcript.length) {
    throw new Error(`${slug}: missing transcript`);
  }

  const totalChars = ep.transcript.reduce((sum, seg) => sum + (seg.text || "").length, 0);
  const maxTs = Math.max(0, ...ep.transcript.map((seg) => Number(seg.timestamp || 0)));
  console.log(`\n==> [${slug}] ${ep.displayTitle} (${ep.transcript.length} paras, ${totalChars} chars, ${formatClock(maxTs)})`);

  // Fast model for Stage 1 (cast + chunked speaker/ASR cleanup), flagship model for Stage 2 (deep synthesis)
  const fastModel = opt("--transcript-model", provider.name === "gemini" ? "gemini-2.5-flash" : provider.model);
  const fastProvider = { ...provider, model: fastModel };

  // Step 1: Identify real host/guest/speakers & category
  const cast = await identifyCast(fastProvider, ep);
  console.log(`  cast: host="${cast.host}" | guest="${cast.guest}" | speakers=[${cast.speakers.join(", ")}] | cat="${cast.category}"`);

  // Step 2: Transcript speaker attribution & ASR cleanup
  let transcript = ep.transcript;
  if (!skipTranscript) {
    transcript = await cleanTranscript(fastProvider, ep, cast);
    const uniqueSpk = [...new Set(transcript.map((s) => s.speaker).filter(Boolean))];
    console.log(`  cleaned transcript (${fastModel}): ${transcript.length} paras, speakers=[${uniqueSpk.slice(0, 8).join(", ")}]`);
  }

  // Step 3: Deep editorial synthesis
  const cleanedChars = transcript.reduce((sum, seg) => sum + (seg.text || "").length, 0);
  const defaultDirectLimit = provider.name === "gemini" ? "400000" : "140000";
  const DIRECT_LIMIT = Number(opt("--direct-limit", defaultDirectLimit));
  let synth;
  if (cleanedChars <= DIRECT_LIMIT) {
    console.log(`  synthesizing (${style} style, ${provider.model}, single-pass ${cleanedChars} chars)...`);
    synth = await synthesizeFromText(provider, ep, cast, formatTranscriptForSynthesis(transcript), style, maxTs);
  } else {
    synth = await mapReduceMegaTranscript(provider, ep, cast, transcript, style, maxTs);
  }

  const sections = validateAndNormalizeSections(synth.sections, style, maxTs);
  const summarySection = sections.find((s) => s.kind === "summary");
  const summaryText = (summarySection?.paragraphs || []).join("\n\n");

  const nextEp = {
    ...ep,
    displayTitle: String(synth.displayTitle || ep.displayTitle || ep.title).trim(),
    title: String(synth.displayTitle || ep.title || ep.displayTitle).trim(),
    host: String(synth.host || cast.host || ep.host || "").trim(),
    guest: String(synth.guest || cast.guest || ep.guest || "").trim(),
    category: CATEGORY_NORM[synth.category] || cast.category || CATEGORY_NORM[ep.category] || "AI 前沿",
    summary: summaryText || ep.summary,
    sections,
    transcript,
  };

  writeJson(file, nextEp);
  console.log(
    `  SAVED ${slug}: ${sections.map((s) => `${s.title}(${(s.paragraphs || s.items || []).length})`).join(" · ")}`
  );
  return nextEp;
}

function syncIndexAndShows(updatedMap) {
  const indexPath = path.join(podDir, "index.json");
  const showsPath = path.join(podDir, "shows.json");
  const index = readJson(indexPath, []);
  const shows = readJson(showsPath, []);

  const nextIndex = index.map((meta) => {
    const ep = updatedMap.get(meta.slug);
    if (!ep) return meta;
    return {
      ...meta,
      title: ep.title,
      displayTitle: ep.displayTitle,
      host: ep.host || meta.host,
      guest: ep.guest,
      category: ep.category,
      summary: ep.summary,
    };
  });

  for (const show of shows) {
    const rows = nextIndex.filter((e) => e.showId === show.showId);
    show.episodeCount = rows.length;
    show.latestDate = rows.map((r) => r.date).sort().at(-1) || "";
  }

  writeJson(indexPath, nextIndex);
  writeJson(showsPath, shows);
}

// ---------------------------------------------------------------------------
// CLI Entrypoint
// ---------------------------------------------------------------------------

async function main() {
  const allDigester = discoverDigesterSlugs();
  const state = readJson(statePath, { completed: {} });

  if (flag("--list")) {
    console.log(`Digester episodes on disk: ${allDigester.length} (completed: ${Object.keys(state.completed).length})`);
    allDigester.forEach((slug, i) => {
      const done = state.completed[slug] ? "DONE" : "TODO";
      const ep = readJson(path.join(podDir, `${slug}.json`));
      const chars = (ep?.transcript || []).reduce((a, b) => a + (b.text || "").length, 0);
      console.log(`${String(i + 1).padStart(2, " ")}. [${done}] ${slug} (${chars}c) — ${ep?.displayTitle?.slice(0, 48)}`);
    });
    return;
  }

  const provider = detectProvider();
  const style = opt("--style", "pku");
  const skipTranscript = flag("--skip-transcript");
  const force = flag("--force");
  const explicitSlugs = opt("--slugs", "");
  const limit = Number(opt("--limit", flag("--all") ? "9999" : "3"));
  const concurrency = Math.max(1, Number(opt("--concurrency", "1")));

  let targets;
  if (explicitSlugs) {
    targets = explicitSlugs.split(",").map((s) => s.trim()).filter(Boolean);
  } else {
    targets = allDigester.filter((slug) => force || !state.completed[slug]).slice(0, limit);
  }

  if (!targets.length) {
    console.log("No target episodes to process. Use --force or --slugs to re-run.");
    return;
  }

  console.log(
    `redigest-podcasts: provider=${provider.name} model=${provider.model} style=${style} skipTranscript=${skipTranscript} targets=${targets.length} concurrency=${concurrency}`
  );

  const updated = new Map();
  let failed = 0;

  // Worker pool
  let cursor = 0;
  async function worker() {
    while (cursor < targets.length) {
      const slug = targets[cursor++];
      try {
        const ep = await processEpisode(provider, slug, { style, skipTranscript });
        updated.set(slug, ep);
        state.completed[slug] = {
          at: new Date().toISOString(),
          provider: provider.name,
          model: provider.model,
          style,
          skipTranscript,
        };
        writeJson(statePath, state);
        syncIndexAndShows(updated);
      } catch (err) {
        failed++;
        console.error(`  FAILED ${slug}: ${err.message}`);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, () => worker()));
  console.log(`\nDone: ${updated.size} succeeded, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
