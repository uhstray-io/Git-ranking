/**
 * What a repo page says overall, and how each outcome is served: status code, edge and browser
 * cache lifetimes, and whether search engines may index it. Pure (no I/O).
 *
 * Outcomes and lifetimes follow docs/plans/every-repo-page.md (§4.1, §7.1, decisions D1, D2,
 * D7). Phase 1 has no GitHub lookup, so a repo no source ranks is "unverified" (B′): we never
 * claim it exists. "not-ranked" (B, existence confirmed) and a GitHub 404 arrive in Phase 2.
 */
import { repoKey, type RepoRef } from "./github";
import type { RankingOutcome } from "./rankings/types";

/**
 * The page's outcome; also the JSON `outcome` field.
 * - `ranked` (A): at least one source ranks the repo (stale data counts).
 * - `not-ranked` (B): GitHub confirms the repo exists and every source answered "not listed".
 * - `unverified` (B′): every source answered "not listed"; existence not confirmed.
 * - `unavailable` (B″): nothing ranks it and at least one source failed, timed out or is still
 *   pending (or there are no sources), so we cannot say it is not ranked.
 * - `not-found` (C): not a valid repository name (Phase 2: GitHub says it does not exist).
 */
export type PageOutcome = "ranked" | "not-ranked" | "unverified" | "unavailable" | "not-found";

export interface Classification {
  readonly outcome: PageOutcome;
  /** Every source answered (ranked or not listed): none failed, timed out or is pending. */
  readonly complete: boolean;
}

/** The part of a source's outcome the classification reads (RankingOutcome, SourceResult). */
interface HasStatus {
  readonly status: "ranked" | "unranked" | "pending" | "error";
}

/** Classify a repo page from its sources' outcomes. */
export function classify(results: readonly HasStatus[]): Classification {
  const complete = results.every((r) => r.status === "ranked" || r.status === "unranked");
  if (results.some((r) => r.status === "ranked")) return { outcome: "ranked", complete };
  if (results.length === 0 || !complete) return { outcome: "unavailable", complete: false };
  return { outcome: "unverified", complete: true };
}

/** How a response is served. */
export interface ServePolicy {
  readonly status: 200 | 301 | 404;
  /** Seconds the edge page cache keeps it (`Cache-Control: max-age` on the stored copy). */
  readonly edgeTtl: number;
  /** `Cache-Control` sent to browsers. Short, so a bad deploy is fixable; the edge carries load. */
  readonly cacheControl: string;
  /** False: `noindex` (meta tag and `X-Robots-Tag`). */
  readonly indexable: boolean;
}

/** Edge TTLs in seconds (decision D7). */
export const EDGE_TTL = {
  ranked: 30 * 60,
  notRanked: 60 * 60,
  /** Any source failed: short, so a recovered source shows up within a minute. */
  partial: 60,
  notFound: 60 * 60,
  redirect: 24 * 60 * 60,
} as const;

const BROWSER_SHORT = "public, max-age=60";

/**
 * Policy for a 301 to a repo's page (deep GitHub paths; Phase 2: renames and casing). Robots
 * directives belong to the target page, so a redirect sends no `X-Robots-Tag`.
 */
export const REDIRECT_POLICY: ServePolicy = {
  status: 301,
  edgeTtl: EDGE_TTL.redirect,
  cacheControl: "public, max-age=3600",
  indexable: true,
};

/** Policy for an outcome (plan §7.1). A page where any source failed is never kept long. */
export function policyFor({ outcome, complete }: Classification): ServePolicy {
  switch (outcome) {
    case "ranked":
      return complete
        ? { status: 200, edgeTtl: EDGE_TTL.ranked, cacheControl: BROWSER_SHORT, indexable: true }
        : { status: 200, edgeTtl: EDGE_TTL.partial, cacheControl: "no-store", indexable: true };
    case "not-ranked":
    case "unverified":
      return {
        status: 200,
        edgeTtl: EDGE_TTL.notRanked,
        cacheControl: BROWSER_SHORT,
        indexable: false,
      };
    case "unavailable":
      return { status: 200, edgeTtl: EDGE_TTL.partial, cacheControl: "no-store", indexable: false };
    case "not-found":
      return {
        status: 404,
        edgeTtl: EDGE_TTL.notFound,
        cacheControl: BROWSER_SHORT,
        indexable: false,
      };
  }
}

/**
 * The spelling a ranked page names as canonical (decision D4, Phase 1): the first ranking
 * source that says how it lists the repo, if that is the same repo (names compared without
 * case); otherwise the spelling typed. Phase 2 replaces this with GitHub's `full_name`.
 */
export function canonicalRepo(typed: RepoRef, outcomes: readonly RankingOutcome[]): RepoRef {
  const key = repoKey(typed);
  for (const outcome of outcomes) {
    if (outcome.status !== "ranked") continue;
    const listed = outcome.entry.listedAs;
    if (listed !== undefined && repoKey(listed) === key) return listed;
  }
  return typed;
}
