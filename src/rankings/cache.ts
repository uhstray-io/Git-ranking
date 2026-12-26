/**
 * Edge caching of upstream answers for ranking sources, through the injected `ResponseCache`
 * (`caches.default` in production). Only answers a source could use are stored: a successful
 * lookup or a definite "not listed". Errors are never stored, so the next visitor retries.
 *
 * A stored entry is a small synthetic response: the upstream body, plus the upstream status and
 * the time it was fetched in headers, and a `Cache-Control: max-age` that sets its edge TTL.
 */
import type { ResponseCache } from "./types";

/** TTL when the upstream sends no usable Cache-Control: one hour. */
export const DEFAULT_TTL_SECONDS = 3600;

/** Longest TTL taken from upstream headers: one day. */
export const MAX_TTL_SECONDS = 86_400;

/** TTL of presence answers ("has a page", "tracked", "not listed"): one day. */
export const PRESENCE_TTL_SECONDS = 86_400;

const STATUS_HEADER = "x-gitranking-upstream-status";
const FETCHED_AT_HEADER = "x-gitranking-fetched-at";
const META_HEADER = "x-gitranking-meta";

/** An upstream answer as stored in the cache. */
export interface CachedAnswer {
  /** Upstream HTTP status. */
  readonly status: number;
  readonly body: string;
  /** ISO 8601 time the upstream answered. */
  readonly fetchedAt: string;
  /** A short ASCII note the source keeps with the answer (e.g. the date of a data file). */
  readonly meta?: string;
}

/**
 * Edge TTL in seconds from an upstream `Cache-Control` header, or `null` when the upstream
 * forbids shared caching (`no-store`, `no-cache`, `private`, or a max-age of 0). `s-maxage` wins
 * over `max-age`; values are capped at MAX_TTL_SECONDS. Without either directive: `fallback`.
 */
export function ttlFromCacheControl(
  header: string | null,
  fallback: number = DEFAULT_TTL_SECONDS,
): number | null {
  if (header === null || header.trim() === "") return fallback;
  const directives = new Map<string, string>();
  for (const part of header.split(",")) {
    const [rawName = "", rawValue = ""] = part.split("=", 2);
    const name = rawName.trim().toLowerCase();
    if (name !== "") directives.set(name, rawValue.trim().replace(/^"|"$/g, ""));
  }
  if (directives.has("no-store") || directives.has("no-cache") || directives.has("private")) {
    return null;
  }
  const raw = directives.get("s-maxage") ?? directives.get("max-age");
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw)) return fallback;
  const seconds = Number(raw);
  if (seconds <= 0) return null;
  return Math.min(seconds, MAX_TTL_SECONDS);
}

export interface ReadOptions {
  /**
   * Asked with the stored answer's headers before its body is read: return true to skip the
   * body (it is cancelled and `body` is ""), e.g. when the source already holds it parsed.
   */
  readonly skipBody?: (head: Omit<CachedAnswer, "body">) => boolean;
}

/** The stored answer for `key`, or undefined on a miss. A broken cache counts as a miss. */
export async function readCached(
  cache: ResponseCache,
  key: string,
  { skipBody }: ReadOptions = {},
): Promise<CachedAnswer | undefined> {
  let stored: Response | undefined;
  try {
    stored = await cache.match(key);
  } catch {
    return undefined;
  }
  if (stored === undefined) return undefined;
  const status = Number(stored.headers.get(STATUS_HEADER));
  const fetchedAt = stored.headers.get(FETCHED_AT_HEADER);
  if (!Number.isInteger(status) || fetchedAt === null || Number.isNaN(Date.parse(fetchedAt))) {
    return undefined;
  }
  const meta = stored.headers.get(META_HEADER);
  const head = { status, fetchedAt, ...(meta === null ? {} : { meta }) };
  try {
    if (skipBody?.(head) === true) {
      await stored.body?.cancel();
      return { ...head, body: "" };
    }
    return { ...head, body: await stored.text() };
  } catch {
    return undefined;
  }
}

/** Store `answer` under `key` for `ttlSeconds`. A failing cache never fails the lookup. */
export async function writeCached(
  cache: ResponseCache,
  key: string,
  answer: CachedAnswer,
  ttlSeconds: number,
): Promise<void> {
  const response = new Response(answer.body, {
    status: 200,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": `max-age=${String(ttlSeconds)}`,
      [STATUS_HEADER]: String(answer.status),
      [FETCHED_AT_HEADER]: answer.fetchedAt,
      ...(answer.meta === undefined ? {} : { [META_HEADER]: answer.meta }),
    },
  });
  try {
    await cache.put(key, response);
  } catch {
    // Caching is an optimisation only.
  }
}
