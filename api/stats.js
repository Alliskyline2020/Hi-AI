const crypto = require("crypto");

const DEFAULT_PROJECT_ID = "prj_hcS2AolKvfM51XsXk2MozeLWtGq0";
const DEFAULT_TEAM_ID = "team_4xNHw3XMroHBAUX6MqApcUz8";

function digest(value) {
  return crypto.createHash("sha256").update(String(value ?? ""), "utf8").digest();
}

function passwordsMatch(given, expected) {
  return crypto.timingSafeEqual(digest(given), digest(expected));
}

function headerValue(headers, name) {
  const value = headers?.[name] ?? headers?.[name.toLowerCase()];
  if (Array.isArray(value)) return value[0] ?? "";
  return typeof value === "string" ? value : "";
}

function readPassword(req) {
  const direct = headerValue(req.headers, "x-admin-password").trim();
  if (direct) return direct;
  const auth = headerValue(req.headers, "authorization");
  const match = /^Bearer\s+(.+)$/i.exec(auth);
  return match ? match[1].trim() : "";
}

function rangeWindow(raw) {
  const range = raw === "24h" || raw === "30d" ? raw : "7d";
  const until = Date.now();
  const span = range === "24h" ? 24 * 60 * 60 * 1000 : range === "30d" ? 30 * 24 * 60 * 60 * 1000 : 7 * 24 * 60 * 60 * 1000;
  return { range, since: until - span, until };
}

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

function asNumber(...values) {
  for (const value of values) {
    if (value == null || value === "") continue;
    const number = Number(value);
    if (Number.isFinite(number)) return number;
  }
  return 0;
}

function rowsOf(payload) {
  if (!payload) return [];
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload.data)) return payload.data;
  if (Array.isArray(payload.rows)) return payload.rows;
  if (payload.data && Array.isArray(payload.data.rows)) return payload.data.rows;
  if (payload.data && Array.isArray(payload.data.data)) return payload.data.data;
  if (Array.isArray(payload.result)) return payload.result;
  return [];
}

function metric(row, names) {
  if (!row || typeof row !== "object") return 0;
  for (const name of names) {
    if (row[name] != null && Number.isFinite(Number(row[name]))) return Number(row[name]);
  }
  return 0;
}

function keyOf(row) {
  if (!row || typeof row !== "object") return "";
  const key = row.key ?? row.id ?? row.name ?? row.date ?? row.day ?? row.path ?? row.requestPath ?? row.referrer ?? row.country ?? row.deviceType;
  return key == null ? "" : String(key);
}

function breakdown(payload) {
  return rowsOf(payload)
    .map((row) => ({
      key: keyOf(row),
      pageviews: metric(row, ["pageviews", "total", "count", "views"]),
      visitors: metric(row, ["visitors", "devices", "uniques", "users"]),
    }))
    .filter((row) => row.key)
    .sort((a, b) => b.pageviews - a.pageviews || b.visitors - a.visitors);
}

async function queryAnalytics(token, path, params) {
  const url = new URL(`https://api.vercel.com${path}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  return { status: response.status, body };
}

function notEnabled(result) {
  if (result.status !== 400) return false;
  const blob = JSON.stringify(result.body ?? {});
  return blob.includes("web_analytics_not_enabled");
}

module.exports = async function handler(req, res) {
  if ((req.method || "GET").toUpperCase() !== "GET") {
    send(res, 405, { ok: false, error: "method_not_allowed" });
    return;
  }

  const expected = process.env.ADMIN_PASSWORD;
  if (!expected) {
    send(res, 503, { ok: false, error: "admin_password_not_configured" });
    return;
  }
  if (!passwordsMatch(readPassword(req), expected)) {
    send(res, 401, { ok: false, error: "unauthorized" });
    return;
  }

  const requestUrl = new URL(req.url || "/api/stats", "http://localhost");
  const requested = requestUrl.searchParams.get("range") || req.query?.range;
  const { range, since, until } = rangeWindow(requested);
  const token = process.env.VERCEL_ANALYTICS_TOKEN;
  const projectId = process.env.VERCEL_PROJECT_ID || DEFAULT_PROJECT_ID;
  const teamId = process.env.VERCEL_TEAM_ID || DEFAULT_TEAM_ID;

  if (!token) {
    send(res, 200, { ok: true, analyticsConfigured: false, analyticsEnabled: false, range, since, until });
    return;
  }

  const base = { projectId, teamId, since, until };
  let results;
  try {
    results = await Promise.all([
      queryAnalytics(token, "/v1/query/web-analytics/visits/count", base),
      queryAnalytics(token, "/v1/query/web-analytics/visits/aggregate", { ...base, by: "day" }),
      queryAnalytics(token, "/v1/query/web-analytics/visits/aggregate", { ...base, by: "requestPath" }),
      queryAnalytics(token, "/v1/query/web-analytics/visits/aggregate", { ...base, by: "referrerHostname" }),
      queryAnalytics(token, "/v1/query/web-analytics/visits/aggregate", { ...base, by: "deviceType" }),
      queryAnalytics(token, "/v1/query/web-analytics/visits/aggregate", { ...base, by: "country" }),
    ]);
  } catch {
    send(res, 502, { ok: false, error: "analytics_unreachable" });
    return;
  }

  if (results.some(notEnabled)) {
    send(res, 200, { ok: true, analyticsConfigured: true, analyticsEnabled: false, range, since, until });
    return;
  }

  if (results.some((item) => item.status >= 400)) {
    send(res, 502, { ok: false, error: "analytics_query_failed" });
    return;
  }

  const [count, byDay, byPath, byReferrer, byDevice, byCountry] = results.map((item) => item.body);
  const countObject = count && typeof count === "object" && !Array.isArray(count) ? count : {};
  const nested = countObject.data && typeof countObject.data === "object" && !Array.isArray(countObject.data) ? countObject.data : {};
  const countRows = rowsOf(count);
  const series = breakdown(byDay).map((row) => ({ date: row.key, pageviews: row.pageviews, visitors: row.visitors }));
  const totals = {
    pageviews: asNumber(
      countObject.pageviews,
      nested.pageviews,
      countObject.total,
      nested.total,
      countRows[0] && metric(countRows[0], ["pageviews", "total", "count", "views"]),
    ),
    visitors: asNumber(
      countObject.visitors,
      nested.visitors,
      countObject.devices,
      nested.devices,
      countRows[0] && metric(countRows[0], ["visitors", "devices", "uniques", "users"]),
    ),
  };
  if (!totals.pageviews && series.length) totals.pageviews = series.reduce((sum, row) => sum + row.pageviews, 0);
  if (!totals.visitors && series.length) totals.visitors = series.reduce((sum, row) => sum + row.visitors, 0);

  send(res, 200, {
    ok: true,
    analyticsConfigured: true,
    analyticsEnabled: true,
    range,
    since,
    until,
    totals,
    series,
    topPages: breakdown(byPath).slice(0, 12),
    referrers: breakdown(byReferrer).slice(0, 8),
    devices: breakdown(byDevice),
    countries: breakdown(byCountry).slice(0, 8),
  });
};
