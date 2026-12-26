/**
 * Crawler-facing text (pure). `robots.txt` is served by the Worker (route "robots",
 * src/router.ts) rather than from public/, so it can name URLs on `PUBLIC_ORIGIN` without
 * hardcoding the domain.
 *
 * Rules (docs/plans/every-repo-page.md §6):
 * - Never disallow repo paths: a crawler blocked by robots.txt never sees a page's `noindex`
 *   (https://developers.google.com/search/docs/crawling-indexing/block-indexing), and ranked
 *   pages must stay crawlable.
 * - Disallow `/lookup` (it only redirects or re-renders the form) and `/__preview` (dev-only).
 *   `/lookup` is matched exactly (`$`) or with a query (`?`), never as a bare prefix: an owner
 *   named `lookup`, `lookups` or `lookup-x` can be a GitHub account, and its repo pages must stay
 *   crawlable. Owner names cannot start with `_`, so `/__preview` is safe as a prefix.
 * - No `Sitemap:` line yet: there is no sitemap until Phase 3 (plan §11), and pointing at a
 *   missing one would only produce crawler errors. Phase 3 adds `Sitemap: <origin>/sitemap.xml`.
 */
import { LOOKUP_PATH, PREVIEW_PATH } from "./router";

/** The robots.txt body. */
export function renderRobotsTxt(): string {
  return `${[
    "User-agent: *",
    `Disallow: ${LOOKUP_PATH}$`,
    `Disallow: ${LOOKUP_PATH}?`,
    `Disallow: ${PREVIEW_PATH}`,
    "Allow: /",
  ].join("\n")}\n`;
}
