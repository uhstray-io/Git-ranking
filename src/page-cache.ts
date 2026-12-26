/**
 * Edge cache of rendered repo pages (HTML or JSON), through the injected `ResponseCache`
 * (`caches.default` in production: per Cloudflare data centre). A hit costs no upstream calls.
 *
 * Key: `PUBLIC_ORIGIN/<owner>/<repo>` in the visitor's casing (the page shows it), plus the
 * representation and a format version. The request's query string is never part of it, so
 * `?x=<random>` cannot bypass the cache; a trailing slash or `.git` maps to the same entry.
 *
 * A stored entry is a synthetic 200 response: the page body, its real status, content type and
 * outcome in headers, and `Cache-Control: max-age=<edge TTL>` for the outcome (src/outcome.ts).
 * The headers visitors get (browser Cache-Control, X-Robots-Tag) are rebuilt from the stored
 * outcome on every hit, so a hit is served exactly like the miss that stored it. Cache failures
 * count as a miss and never fail the page (same rule as src/rankings/cache.ts).
 */
import type { RepoRef } from "./github";
import type { Classification, PageOutcome } from "./outcome";
import type { ResponseCache } from "./rankings/types";

/**
 * Bump when stored pages would no longer be served correctly: the entry format changed, or the
 * page markup changed so that a stored page would not match the current public/styles.css
 * ("2": the Broadsheet redesign).
 */
export const PAGE_CACHE_VERSION = "2";

export type Representation = "html" | "json";

/** A rendered page as stored and served. */
export interface CachedPage extends Classification {
  readonly status: number;
  readonly contentType: string;
  readonly body: string;
}

const STATUS_HEADER = "x-gitranking-status";
const OUTCOME_HEADER = "x-gitranking-outcome";
const COMPLETE_HEADER = "x-gitranking-complete";

const OUTCOMES: ReadonlySet<string> = new Set<PageOutcome>([
  "ranked",
  "not-ranked",
  "unverified",
  "unavailable",
  "not-found",
]);

function isOutcome(value: string | null): value is PageOutcome {
  return value !== null && OUTCOMES.has(value);
}

/** The cache key of a repo page. Owner and repo names are URL-safe ASCII (src/github.ts). */
export function pageCacheKey(
  publicOrigin: string,
  repo: RepoRef,
  representation: Representation,
): string {
  const url = new URL(`/${repo.owner}/${repo.repo}`, publicOrigin);
  url.searchParams.set("as", representation);
  url.searchParams.set("v", PAGE_CACHE_VERSION);
  return url.href;
}

/** The stored page for `key`, or undefined on a miss, a broken entry or a cache failure. */
export async function readPage(cache: ResponseCache, key: string): Promise<CachedPage | undefined> {
  try {
    const stored = await cache.match(key);
    if (stored === undefined) return undefined;
    const status = Number(stored.headers.get(STATUS_HEADER));
    const outcome = stored.headers.get(OUTCOME_HEADER);
    const complete = stored.headers.get(COMPLETE_HEADER);
    const contentType = stored.headers.get("content-type");
    if (
      !Number.isInteger(status) ||
      status < 200 ||
      status > 599 ||
      !isOutcome(outcome) ||
      (complete !== "true" && complete !== "false") ||
      contentType === null
    ) {
      return undefined;
    }
    return {
      status,
      outcome,
      complete: complete === "true",
      contentType,
      body: await stored.text(),
    };
  } catch {
    return undefined;
  }
}

/** Store `page` under `key` for `ttlSeconds`. A failing cache never fails the page. */
export async function writePage(
  cache: ResponseCache,
  key: string,
  page: CachedPage,
  ttlSeconds: number,
): Promise<void> {
  const response = new Response(page.body, {
    status: 200,
    headers: {
      "content-type": page.contentType,
      "cache-control": `max-age=${String(ttlSeconds)}`,
      [STATUS_HEADER]: String(page.status),
      [OUTCOME_HEADER]: page.outcome,
      [COMPLETE_HEADER]: String(page.complete),
    },
  });
  try {
    await cache.put(key, response);
  } catch {
    // Caching is an optimisation only.
  }
}
