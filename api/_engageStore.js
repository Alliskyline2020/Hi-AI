import crypto from "node:crypto";
import {
  BlobNotFoundError,
  BlobPreconditionFailedError,
  get,
  put,
} from "@vercel/blob";

export const INDEX_PATH = "engage/index.json";
export const SLUG_RE = /^[a-zA-Z0-9._-]+$/;
export const MAX_SLUG_LEN = 140;
export const MAX_BODY_LEN = 1000;
export const MAX_URLS = 3;
export const COMMENT_COOLDOWN_MS = 10_000;
export const MAX_RETRIES = 4;

export function episodePath(slug) {
  return `engage/episodes/${slug}.json`;
}

export function isValidSlug(slug) {
  if (typeof slug !== "string") return false;
  if (slug.length < 1 || slug.length > MAX_SLUG_LEN) return false;
  if (slug.includes("..")) return false;
  return SLUG_RE.test(slug);
}

export function digest(value) {
  return crypto.createHash("sha256").update(String(value ?? ""), "utf8").digest();
}

export function passwordsMatch(given, expected) {
  if (typeof given !== "string" || typeof expected !== "string" || !expected) return false;
  return crypto.timingSafeEqual(digest(given), digest(expected));
}

export function headerValue(headers, name) {
  const value = headers?.[name] ?? headers?.[name.toLowerCase()];
  if (Array.isArray(value)) return value[0] ?? "";
  return typeof value === "string" ? value : "";
}

export function readAdminPassword(req) {
  const direct = headerValue(req?.headers, "x-admin-password").trim();
  if (direct) return direct;
  const auth = headerValue(req?.headers, "authorization");
  const match = /^Bearer\s+(.+)$/i.exec(auth);
  return match ? match[1].trim() : "";
}

export function isAdminRequest(req, expected = process.env.ADMIN_PASSWORD) {
  if (!expected) return false;
  const given = readAdminPassword(req);
  if (!given) return false;
  return passwordsMatch(given, expected);
}

export function parseCookies(cookieHeader) {
  const out = {};
  if (typeof cookieHeader !== "string" || !cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export function buildGuestCookie(guestId, secure = true) {
  const parts = [
    `hiai_gid=${encodeURIComponent(guestId)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=31536000",
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function hashGuestId(guestId, salt) {
  if (!guestId || !salt) return "";
  return crypto
    .createHmac("sha256", String(salt))
    .update(String(guestId), "utf8")
    .digest("hex")
    .slice(0, 32);
}

export function countUrls(text) {
  if (typeof text !== "string" || !text) return 0;
  const matches = text.match(/https?:\/\/\S+/gi);
  return matches ? matches.length : 0;
}

export function guestDisplayName(guestHash) {
  const hex = typeof guestHash === "string" ? guestHash.replace(/[^0-9a-f]/gi, "").slice(0, 8) : "";
  const num = hex ? Number.parseInt(hex, 16) : 0;
  const tag = 1000 + ((Number.isFinite(num) ? num : 0) % 9000);
  return `游客 #${tag}`;
}

export function resolveCommentAuthor({ isOwner = false, guestHash = "" } = {}) {
  if (isOwner) return "站长";
  return guestDisplayName(guestHash);
}

export function validateCommentInput({ body, parentId, website }) {
  if (typeof website === "string" && website.trim().length > 0) {
    return { ok: true, honeypot: true };
  }
  const cleanBody =
    typeof body === "string"
      ? body.replace(/\r\n?/g, "\n").replace(/\n{4,}/g, "\n\n\n").trim()
      : "";
  if (!cleanBody) {
    return { ok: false, error: "empty_body" };
  }
  if ([...cleanBody].length > MAX_BODY_LEN) {
    return { ok: false, error: "body_too_long" };
  }
  if (countUrls(cleanBody) > MAX_URLS) {
    return { ok: false, error: "too_many_links" };
  }
  const cleanParentId =
    typeof parentId === "string" && parentId.trim() ? parentId.trim() : null;
  if (cleanParentId && cleanParentId.length > 64) {
    return { ok: false, error: "invalid_parent" };
  }
  return {
    ok: true,
    honeypot: false,
    body: cleanBody,
    parentId: cleanParentId,
  };
}

export function emptyEpisodeDoc() {
  return { subscribers: [], comments: [], cooldowns: {} };
}

export function normalizeEpisodeDoc(raw) {
  if (!raw || typeof raw !== "object") return emptyEpisodeDoc();
  const subscribers = Array.isArray(raw.subscribers)
    ? [...new Set(raw.subscribers.filter((item) => typeof item === "string" && item.length > 0))]
    : [];
  const comments = Array.isArray(raw.comments)
    ? raw.comments
        .filter((item) => item && typeof item === "object" && typeof item.id === "string" && typeof item.body === "string")
        .map((item) => ({
          id: item.id,
          parentId: typeof item.parentId === "string" && item.parentId ? item.parentId : null,
          author: typeof item.author === "string" && item.author ? item.author : "游客",
          isOwner: Boolean(item.isOwner),
          body: item.body,
          createdAt: typeof item.createdAt === "string" ? item.createdAt : new Date(0).toISOString(),
        }))
    : [];
  const cooldowns =
    raw.cooldowns && typeof raw.cooldowns === "object" && !Array.isArray(raw.cooldowns)
      ? { ...raw.cooldowns }
      : {};
  return { subscribers, comments, cooldowns };
}

export function normalizeIndexDoc(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out = {};
  for (const [slug, counts] of Object.entries(raw)) {
    if (!isValidSlug(slug) || !counts || typeof counts !== "object") continue;
    const subscribers = Math.max(0, Number(counts.subscribers) || 0);
    const comments = Math.max(0, Number(counts.comments) || 0);
    if (subscribers > 0 || comments > 0) {
      out[slug] = { subscribers, comments };
    }
  }
  return out;
}

export function toPublicEpisode(slug, doc, guestHash) {
  const safe = normalizeEpisodeDoc(doc);
  return {
    slug,
    subscriberCount: safe.subscribers.length,
    subscribed: Boolean(guestHash && safe.subscribers.includes(guestHash)),
    commentCount: safe.comments.length,
    comments: safe.comments.map((item) => ({
      id: item.id,
      parentId: item.parentId,
      author: item.author,
      isOwner: Boolean(item.isOwner),
      body: item.body,
      createdAt: item.createdAt,
    })),
  };
}

export function applySubscribeToggle(doc, guestHash) {
  const next = normalizeEpisodeDoc(doc);
  const idx = next.subscribers.indexOf(guestHash);
  let subscribed;
  if (idx >= 0) {
    next.subscribers.splice(idx, 1);
    subscribed = false;
  } else {
    next.subscribers.push(guestHash);
    subscribed = true;
  }
  return {
    next,
    subscribed,
    subscriberCount: next.subscribers.length,
    commentCount: next.comments.length,
  };
}

export function applyCommentCreate(doc, { body, parentId, isOwner, guestHash, now = Date.now(), id = crypto.randomUUID() }) {
  const next = normalizeEpisodeDoc(doc);
  if (parentId) {
    const parent = next.comments.find((item) => item.id === parentId);
    if (!parent) {
      return { ok: false, status: 400, error: "parent_not_found" };
    }
    if (parent.parentId) {
      return { ok: false, status: 400, error: "reply_depth_exceeded" };
    }
  }
  if (!isOwner && guestHash) {
    const prev = Number(next.cooldowns[guestHash] || 0);
    if (prev > 0 && now - prev < COMMENT_COOLDOWN_MS) {
      return {
        ok: false,
        status: 429,
        error: "rate_limited",
        retryAfter: Math.ceil((COMMENT_COOLDOWN_MS - (now - prev)) / 1000),
      };
    }
    next.cooldowns[guestHash] = now;
    // Prune stale cooldown entries older than 1 hour so the private blob stays tiny.
    const cutoff = now - 60 * 60 * 1000;
    for (const [key, ts] of Object.entries(next.cooldowns)) {
      if (!Number.isFinite(Number(ts)) || Number(ts) < cutoff) delete next.cooldowns[key];
    }
  }
  const comment = {
    id,
    parentId: parentId || null,
    author: resolveCommentAuthor({ isOwner, guestHash }),
    isOwner: Boolean(isOwner),
    body,
    createdAt: new Date(now).toISOString(),
  };
  next.comments.push(comment);
  return {
    ok: true,
    next,
    comment,
    subscriberCount: next.subscribers.length,
    commentCount: next.comments.length,
  };
}

export function applyCommentDelete(doc, commentId) {
  const next = normalizeEpisodeDoc(doc);
  const exists = next.comments.some((item) => item.id === commentId);
  if (!exists) {
    return { ok: false, status: 404, error: "comment_not_found" };
  }
  const before = next.comments.length;
  next.comments = next.comments.filter((item) => item.id !== commentId && item.parentId !== commentId);
  return {
    ok: true,
    next,
    deleted: before - next.comments.length,
    subscriberCount: next.subscribers.length,
    commentCount: next.comments.length,
  };
}

function isRetryableBlobConflict(err, hadEtag) {
  if (!err) return false;
  if (err instanceof BlobPreconditionFailedError) return true;
  if (err.name === "BlobPreconditionFailedError") return true;
  if (err.statusCode === 412 || err.statusCode === 409) return true;
  if (!hadEtag && typeof err.message === "string" && /already exists|overwrite/i.test(err.message)) {
    return true;
  }
  return false;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createVercelBlobAdapter() {
  return {
    async readJson(pathname) {
      try {
        const res = await get(pathname, { access: "private", useCache: false });
        if (!res || res.statusCode !== 200 || !res.stream) {
          return { data: null, etag: null };
        }
        const text = await new Response(res.stream).text();
        const data = text ? JSON.parse(text) : null;
        return { data, etag: res.blob?.etag || null };
      } catch (err) {
        if (err instanceof BlobNotFoundError || err?.name === "BlobNotFoundError") {
          return { data: null, etag: null };
        }
        throw err;
      }
    },
    async writeJson(pathname, data, etag) {
      const payload = JSON.stringify(data);
      const options = {
        access: "private",
        contentType: "application/json",
        addRandomSuffix: false,
        ...(etag ? { allowOverwrite: true, ifMatch: etag } : { allowOverwrite: false }),
      };
      return put(pathname, payload, options);
    },
  };
}

export async function updateJsonBlob(adapter, pathname, defaultFactory, mutateFn, maxRetries = MAX_RETRIES) {
  let lastErr = null;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const { data, etag } = await adapter.readJson(pathname);
    const current = data == null ? defaultFactory() : data;
    const outcome = mutateFn(current);
    if (outcome?.skipWrite) {
      return outcome;
    }
    try {
      await adapter.writeJson(pathname, outcome.next, etag);
      return outcome;
    } catch (err) {
      lastErr = err;
      if (attempt < maxRetries && isRetryableBlobConflict(err, Boolean(etag))) {
        await sleep(35 + Math.floor(Math.random() * 85));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

export async function updateSummaryIndex(adapter, slug, subscriberCount, commentCount) {
  return updateJsonBlob(
    adapter,
    INDEX_PATH,
    () => ({}),
    (raw) => {
      const next = normalizeIndexDoc(raw);
      if (subscriberCount > 0 || commentCount > 0) {
        next[slug] = { subscribers: subscriberCount, comments: commentCount };
      } else {
        delete next[slug];
      }
      return { next };
    },
  );
}
