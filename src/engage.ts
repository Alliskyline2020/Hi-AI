import { useEffect, useState } from "react";

export const GITHUB_REPO_URL = "https://github.com/Alliskyline2020/Hi-AI";
export const GUEST_NAME_KEY = "hi-ai-guest-name";
export const ADMIN_SESSION_KEY = "hi-ai-admin-password";

export type EngageCounts = {
  subscribers: number;
  comments: number;
};

export type EngageSummaryMap = Record<string, EngageCounts>;

export type EngageComment = {
  id: string;
  parentId: string | null;
  author: string;
  isOwner: boolean;
  body: string;
  createdAt: string;
};

export type EpisodeEngageData = {
  slug: string;
  subscriberCount: number;
  subscribed: boolean;
  commentCount: number;
  comments: EngageComment[];
};

export type EngageErrorCode =
  | "unavailable"
  | "rate_limited"
  | "empty_body"
  | "body_too_long"
  | "too_many_links"
  | "unauthorized"
  | "unknown";

export class EngageApiError extends Error {
  code: EngageErrorCode;
  status: number;

  constructor(code: EngageErrorCode, status = 0) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

function classifyError(status: number, errorField?: string): EngageErrorCode {
  if (status === 0 || status === 404 || status === 502 || status === 503 || errorField === "storage_not_configured") {
    return "unavailable";
  }
  if (status === 429 || errorField === "rate_limited") return "rate_limited";
  if (status === 401 || errorField === "unauthorized") return "unauthorized";
  if (errorField === "empty_body" || errorField === "body_too_long" || errorField === "too_many_links") {
    return errorField;
  }
  return "unknown";
}

async function parseJsonSafe(response: Response): Promise<Record<string, unknown> | null> {
  try {
    return (await response.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

let cachedSummary: EngageSummaryMap | null = null;
let summaryFetchedAt = 0;
let summaryPromise: Promise<EngageSummaryMap> | null = null;
const SUMMARY_TTL_MS = 15_000;

export function invalidateEngageSummary() {
  cachedSummary = null;
  summaryFetchedAt = 0;
  summaryPromise = null;
}

export function patchEngageSummary(slug: string, subscribers: number, comments: number) {
  if (!cachedSummary) cachedSummary = {};
  if (subscribers > 0 || comments > 0) {
    cachedSummary = { ...cachedSummary, [slug]: { subscribers, comments } };
  } else {
    const next = { ...cachedSummary };
    delete next[slug];
    cachedSummary = next;
  }
  summaryFetchedAt = Date.now();
}

export async function fetchEngageSummary(force = false): Promise<EngageSummaryMap> {
  if (!force && cachedSummary && Date.now() - summaryFetchedAt < SUMMARY_TTL_MS) {
    return cachedSummary;
  }
  if (!force && summaryPromise) return summaryPromise;
  summaryPromise = (async () => {
    try {
      const response = await fetch("/api/engage?summary=1", { credentials: "same-origin" });
      const body = await parseJsonSafe(response);
      if (!response.ok || !body?.ok || !body.summary || typeof body.summary !== "object") {
        return cachedSummary ?? {};
      }
      cachedSummary = body.summary as EngageSummaryMap;
      summaryFetchedAt = Date.now();
      return cachedSummary;
    } catch {
      return cachedSummary ?? {};
    } finally {
      summaryPromise = null;
    }
  })();
  return summaryPromise;
}

export function useEngageSummary(): EngageSummaryMap {
  const [summary, setSummary] = useState<EngageSummaryMap>(() => cachedSummary ?? {});
  useEffect(() => {
    let live = true;
    fetchEngageSummary().then((data) => {
      if (live) setSummary(data);
    });
    return () => {
      live = false;
    };
  }, []);
  return summary;
}

export async function fetchEpisodeEngage(slug: string): Promise<EpisodeEngageData> {
  let response: Response;
  try {
    response = await fetch(`/api/engage?slug=${encodeURIComponent(slug)}`, {
      credentials: "same-origin",
    });
  } catch {
    throw new EngageApiError("unavailable", 0);
  }
  const body = await parseJsonSafe(response);
  if (!response.ok || !body?.ok) {
    throw new EngageApiError(classifyError(response.status, typeof body?.error === "string" ? body.error : undefined), response.status);
  }
  return {
    slug: String(body.slug ?? slug),
    subscriberCount: Number(body.subscriberCount) || 0,
    subscribed: Boolean(body.subscribed),
    commentCount: Number(body.commentCount) || 0,
    comments: Array.isArray(body.comments) ? (body.comments as EngageComment[]) : [],
  };
}

export async function toggleEpisodeSubscribe(slug: string): Promise<{ subscribed: boolean; subscriberCount: number; commentCount: number }> {
  let response: Response;
  try {
    response = await fetch("/api/engage", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "subscribe", slug }),
    });
  } catch {
    throw new EngageApiError("unavailable", 0);
  }
  const body = await parseJsonSafe(response);
  if (!response.ok || !body?.ok) {
    throw new EngageApiError(classifyError(response.status, typeof body?.error === "string" ? body.error : undefined), response.status);
  }
  const out = {
    subscribed: Boolean(body.subscribed),
    subscriberCount: Number(body.subscriberCount) || 0,
    commentCount: Number(body.commentCount) || 0,
  };
  patchEngageSummary(slug, out.subscriberCount, out.commentCount);
  return out;
}

export async function postEpisodeComment(input: {
  slug: string;
  author?: string;
  body: string;
  parentId?: string | null;
  website?: string;
  lang: "zh" | "en";
  adminPassword?: string;
}): Promise<{ comment?: EngageComment; ignored?: boolean; commentCount: number; subscriberCount: number }> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (input.adminPassword) headers["x-admin-password"] = input.adminPassword;
  let response: Response;
  try {
    response = await fetch("/api/engage", {
      method: "POST",
      credentials: "same-origin",
      headers,
      body: JSON.stringify({
        action: "comment",
        slug: input.slug,
        author: input.author ?? "",
        body: input.body,
        parentId: input.parentId ?? null,
        website: input.website ?? "",
        lang: input.lang,
      }),
    });
  } catch {
    throw new EngageApiError("unavailable", 0);
  }
  const body = await parseJsonSafe(response);
  if (!response.ok || !body?.ok) {
    throw new EngageApiError(classifyError(response.status, typeof body?.error === "string" ? body.error : undefined), response.status);
  }
  if (body.ignored) {
    return { ignored: true, commentCount: 0, subscriberCount: 0 };
  }
  const out = {
    comment: body.comment as EngageComment | undefined,
    commentCount: Number(body.commentCount) || 0,
    subscriberCount: Number(body.subscriberCount) || 0,
  };
  patchEngageSummary(input.slug, out.subscriberCount, out.commentCount);
  return out;
}

export async function deleteEpisodeComment(
  slug: string,
  id: string,
  adminPassword: string,
): Promise<{ deleted: number; subscriberCount: number; commentCount: number }> {
  let response: Response;
  try {
    response = await fetch(`/api/engage?slug=${encodeURIComponent(slug)}&id=${encodeURIComponent(id)}`, {
      method: "DELETE",
      credentials: "same-origin",
      headers: { "x-admin-password": adminPassword },
    });
  } catch {
    throw new EngageApiError("unavailable", 0);
  }
  const body = await parseJsonSafe(response);
  if (!response.ok || !body?.ok) {
    throw new EngageApiError(classifyError(response.status, typeof body?.error === "string" ? body.error : undefined), response.status);
  }
  const out = {
    deleted: Number(body.deleted) || 0,
    subscriberCount: Number(body.subscriberCount) || 0,
    commentCount: Number(body.commentCount) || 0,
  };
  patchEngageSummary(slug, out.subscriberCount, out.commentCount);
  return out;
}

export function loadSavedGuestName(): string {
  try {
    return localStorage.getItem(GUEST_NAME_KEY) ?? "";
  } catch {
    return "";
  }
}

export function saveGuestName(name: string): void {
  try {
    const clean = name.trim();
    if (clean) localStorage.setItem(GUEST_NAME_KEY, clean);
    else localStorage.removeItem(GUEST_NAME_KEY);
  } catch {
    // ignore storage quota/privacy errors
  }
}

export function readSessionAdminPassword(): string {
  try {
    return sessionStorage.getItem(ADMIN_SESSION_KEY) ?? "";
  } catch {
    return "";
  }
}
