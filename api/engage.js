import crypto from "node:crypto";
import {
  INDEX_PATH,
  applyCommentCreate,
  applyCommentDelete,
  applySubscribeToggle,
  buildGuestCookie,
  createVercelBlobAdapter,
  emptyEpisodeDoc,
  episodePath,
  hashGuestId,
  headerValue,
  isAdminRequest,
  isValidSlug,
  normalizeEpisodeDoc,
  normalizeIndexDoc,
  parseCookies,
  toPublicEpisode,
  updateJsonBlob,
  updateSummaryIndex,
  validateCommentInput,
} from "./_engageStore.js";

const MAX_BODY_BYTES = 32 * 1024;
const IP_WINDOW_MS = 60_000;
const IP_COMMENT_LIMIT = 6;
const IP_SUBSCRIBE_LIMIT = 30;
const ipBuckets = new Map();

function send(res, status, body, cacheControl = "no-store") {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", cacheControl);
  res.end(JSON.stringify(body));
}

function clientIpKey(req, salt) {
  const fwd = headerValue(req?.headers, "x-forwarded-for");
  const rawIp = (fwd.split(",")[0] || req?.socket?.remoteAddress || "").trim();
  if (!rawIp) return "";
  return hashGuestId(`ip:${rawIp}`, salt);
}

function checkIpRate(key, bucket, limit) {
  if (!key) return true;
  const now = Date.now();
  const fullKey = `${bucket}:${key}`;
  const list = (ipBuckets.get(fullKey) || []).filter((ts) => now - ts < IP_WINDOW_MS);
  if (list.length >= limit) {
    ipBuckets.set(fullKey, list);
    return false;
  }
  list.push(now);
  ipBuckets.set(fullKey, list);
  if (ipBuckets.size > 2000) {
    const cutoff = now - IP_WINDOW_MS;
    for (const [k, entries] of ipBuckets.entries()) {
      const kept = entries.filter((ts) => ts >= cutoff);
      if (kept.length) ipBuckets.set(k, kept);
      else ipBuckets.delete(k);
    }
  }
  return true;
}

function isSecureRequest(req) {
  const proto = headerValue(req?.headers, "x-forwarded-proto");
  if (proto) return proto.split(",")[0].trim() === "https";
  return Boolean(process.env.VERCEL || process.env.NODE_ENV === "production");
}

function getOrIssueGuestId(req, res, issueIfMissing) {
  const cookies = parseCookies(headerValue(req?.headers, "cookie"));
  const existing = cookies.hiai_gid;
  if (typeof existing === "string" && /^[a-zA-Z0-9_-]{12,64}$/.test(existing)) {
    return existing;
  }
  if (!issueIfMissing) return "";
  const created = crypto.randomUUID();
  res.setHeader("Set-Cookie", buildGuestCookie(created, isSecureRequest(req)));
  return created;
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) {
    return req.body;
  }
  if (typeof req.body === "string") {
    return req.body ? JSON.parse(req.body) : {};
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      const err = new Error("payload_too_large");
      err.statusCode = 413;
      throw err;
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  return raw ? JSON.parse(raw) : {};
}

export default async function handler(req, res) {
  const method = (req.method || "GET").toUpperCase();
  if (!["GET", "POST", "DELETE"].includes(method)) {
    send(res, 405, { ok: false, error: "method_not_allowed" });
    return;
  }

  const blobToken = process.env.BLOB_READ_WRITE_TOKEN;
  if (!blobToken) {
    send(res, 503, { ok: false, error: "storage_not_configured" });
    return;
  }

  const salt = process.env.ENGAGE_SALT || blobToken;
  const adapter = createVercelBlobAdapter();
  const requestUrl = new URL(req.url || "/api/engage", "http://localhost");

  try {
    if (method === "GET") {
      if (requestUrl.searchParams.get("summary") === "1") {
        const { data } = await adapter.readJson(INDEX_PATH);
        send(
          res,
          200,
          { ok: true, summary: normalizeIndexDoc(data) },
          "public, max-age=0, s-maxage=5, stale-while-revalidate=15",
        );
        return;
      }

      const slug = (requestUrl.searchParams.get("slug") || "").trim();
      if (!isValidSlug(slug)) {
        send(res, 400, { ok: false, error: "invalid_slug" });
        return;
      }

      const gid = getOrIssueGuestId(req, res, false);
      const guestHash = gid ? hashGuestId(gid, salt) : "";
      const { data } = await adapter.readJson(episodePath(slug));
      send(res, 200, { ok: true, ...toPublicEpisode(slug, data, guestHash) }, "no-store");
      return;
    }

    if (method === "POST") {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        send(res, err?.statusCode === 413 ? 413 : 400, {
          ok: false,
          error: err?.statusCode === 413 ? "payload_too_large" : "invalid_json",
        });
        return;
      }

      const action = typeof body?.action === "string" ? body.action.trim() : "";
      const slug = typeof body?.slug === "string" ? body.slug.trim() : "";
      if (!isValidSlug(slug)) {
        send(res, 400, { ok: false, error: "invalid_slug" });
        return;
      }

      const gid = getOrIssueGuestId(req, res, true);
      const guestHash = hashGuestId(gid, salt);
      const ipKey = clientIpKey(req, salt);

      if (action === "subscribe") {
        if (!checkIpRate(ipKey, "sub", IP_SUBSCRIBE_LIMIT)) {
          send(res, 429, { ok: false, error: "rate_limited" });
          return;
        }
        const outcome = await updateJsonBlob(
          adapter,
          episodePath(slug),
          emptyEpisodeDoc,
          (doc) => applySubscribeToggle(doc, guestHash),
        );
        await updateSummaryIndex(adapter, slug, outcome.subscriberCount, outcome.commentCount);
        send(res, 200, {
          ok: true,
          slug,
          subscribed: outcome.subscribed,
          subscriberCount: outcome.subscriberCount,
          commentCount: outcome.commentCount,
        });
        return;
      }

      if (action === "comment") {
        const isOwner = isAdminRequest(req);
        const lang = body?.lang === "en" ? "en" : "zh";
        const checked = validateCommentInput({
          author: body?.author,
          body: body?.body,
          parentId: body?.parentId,
          website: body?.website,
          isOwner,
          lang,
        });
        if (!checked.ok) {
          send(res, 400, { ok: false, error: checked.error });
          return;
        }
        if (checked.honeypot) {
          send(res, 200, { ok: true, slug, ignored: true });
          return;
        }
        if (!isOwner && !checkIpRate(ipKey, "cmt", IP_COMMENT_LIMIT)) {
          send(res, 429, { ok: false, error: "rate_limited" });
          return;
        }

        const outcome = await updateJsonBlob(
          adapter,
          episodePath(slug),
          emptyEpisodeDoc,
          (doc) => {
            const resObj = applyCommentCreate(doc, {
              author: checked.author,
              body: checked.body,
              parentId: checked.parentId,
              isOwner,
              guestHash,
            });
            if (!resObj.ok) {
              return { skipWrite: true, ...resObj };
            }
            return resObj;
          },
        );

        if (!outcome.ok) {
          if (outcome.retryAfter) res.setHeader("Retry-After", String(outcome.retryAfter));
          send(res, outcome.status || 400, { ok: false, error: outcome.error });
          return;
        }

        await updateSummaryIndex(adapter, slug, outcome.subscriberCount, outcome.commentCount);
        send(res, 200, {
          ok: true,
          slug,
          comment: outcome.comment,
          commentCount: outcome.commentCount,
          subscriberCount: outcome.subscriberCount,
        });
        return;
      }

      send(res, 400, { ok: false, error: "invalid_action" });
      return;
    }

    if (method === "DELETE") {
      if (!process.env.ADMIN_PASSWORD) {
        send(res, 503, { ok: false, error: "admin_password_not_configured" });
        return;
      }
      if (!isAdminRequest(req)) {
        send(res, 401, { ok: false, error: "unauthorized" });
        return;
      }

      const slug = (requestUrl.searchParams.get("slug") || "").trim();
      const id = (requestUrl.searchParams.get("id") || "").trim();
      if (!isValidSlug(slug) || !id) {
        send(res, 400, { ok: false, error: "invalid_params" });
        return;
      }

      const outcome = await updateJsonBlob(
        adapter,
        episodePath(slug),
        emptyEpisodeDoc,
        (doc) => {
          const resObj = applyCommentDelete(normalizeEpisodeDoc(doc), id);
          if (!resObj.ok) return { skipWrite: true, ...resObj };
          return resObj;
        },
      );

      if (!outcome.ok) {
        send(res, outcome.status || 404, { ok: false, error: outcome.error });
        return;
      }

      await updateSummaryIndex(adapter, slug, outcome.subscriberCount, outcome.commentCount);
      send(res, 200, {
        ok: true,
        slug,
        deleted: outcome.deleted,
        subscriberCount: outcome.subscriberCount,
        commentCount: outcome.commentCount,
      });
      return;
    }
  } catch (err) {
    console.error("[api/engage]", err?.name || "Error", err?.message || err);
    send(res, 500, { ok: false, error: "internal_error" });
  }
}
