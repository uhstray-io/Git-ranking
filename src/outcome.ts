/**
 * What a repo page says overall, and how each outcome is served: status code, edge and browser
 * cache lifetimes, and whether search engines may index it. Pure (no I/O).
 *
 * Outcomes and lifetimes follow docs/plans/every-repo-page.md (§4.1, §7.1, decisions D1, D2,
 * D6, D7). Without a GitHub answer (no token, or GitHub could not answer) a repo no source
 * ranks is "unverified" (B′): we never claim it exists. With one (Phase 2, src/github-api.ts),
 * it is "not-ranked" (B) when GitHub confirms it, and "not-found" (C) only on a definite 404.
 */
import { repoKey, type RepoRef } from "./github";
import type { RankingOutcome } from "./rankings/types";
import type { Metric } from "./results/model";

/**
 * The page's outcome; also the JSON `outcome` field.
 * - `ranked` (A): at least one source ranks the repo: gives it a position, a `rank` or
 *   `percentile` metric (stale data counts). A source that only lists it (presence or
 *   membership) or scores it does not make a page "ranked"; such cards still render.
 * - `not-ranked` (B): GitHub confirms the repo exists, every source answered and none ranks
 *   it (each said "not listed", or lists or scores it without a position).
 * - `unverified` (B′): the same, but existence is not confirmed.
 * - `unavailable` (B″): nothing ranks it and at least one source failed, timed out or is still
 *   pending (or there are no sources), so we cannot say it is not ranked.
 * - `not-found` (C): not a valid repository name, or GitHub says it does not exist (also when
 *   a source still lists it, decision D6).
 * - `redirect`: GitHub spells the name differently (renamed, transferred or other casing), so
 *   the page is a 301 to GitHub's `full_name` (decision D4). Decided by the Worker from the
 *   identity, never by `classify`.
 */
export type PageOutcome =
  "ranked" | "not-ranked" | "unverified" | "unavailable" | "not-found" | "redirect";

export interface Classification {
  readonly outcome: PageOutcome;
  /** Every source answered (ranked or not listed): none failed, timed out or is pending. */
  readonly complete: boolean;
  /**
   * GitHub was to be asked but gave no answer (timeout, error, rate limit, budget guard). The
   * page is then kept only briefly (EDGE_TTL.identityFailed), so the answer shows up soon.
   * Absent without a token: then GitHub is never asked, as in Phase 1.
   */
  readonly identityFailed?: true;
}

/**
 * What GitHub said, as far as the outcome cares (`RepoIdentity["status"]`,
 * src/github-api.ts): found, a definite 404, no answer, or not asked (no token).
 */
export type IdentityStatus = "found" | "not-found" | "failed" | "unchecked";

/** The part of a source's outcome the classification reads (RankingOutcome, SourceResult). */
interface HasStatus {
  readonly status: "ranked" | "unranked" | "pending" | "error";
  /** A displayed result's metrics (`SourceResult`). */
  readonly metrics?: readonly Metric[];
  /** A registry outcome's entry (`RankingOutcome`). */
  readonly entry?: { readonly metrics: readonly Metric[] };
}

/** A metric that places the repo in an ordered set: a rank or a percentile. */
export function isPosition(metric: Metric): boolean {
  return metric.kind === "rank" || metric.kind === "percentile";
}

/**
 * True when this source ranks the repo: it answered "ranked" with at least one position
 * metric. A card with only presence, membership, score or count metrics lists or scores the
 * repo without ranking it.
 */
export function ranksRepo(result: HasStatus): boolean {
  if (result.status !== "ranked") return false;
  const metrics = result.metrics ?? result.entry?.metrics ?? [];
  return metrics.some(isPosition);
}

/**
 * Classify a repo page from its sources' outcomes and GitHub's answer (default "unchecked":
 * Phase 1). A definite GitHub 404 wins over everything, even a source that lists the repo
 * (D6); uncertainty never does.
 */
export function classify(
  results: readonly HasStatus[],
  identity: IdentityStatus = "unchecked",
): Classification {
  if (identity === "not-found") return { outcome: "not-found", complete: true };
  const failed = identity === "failed" ? ({ identityFailed: true } as const) : {};
  const complete = results.every((r) => r.status === "ranked" || r.status === "unranked");
  if (results.some(ranksRepo)) return { outcome: "ranked", complete, ...failed };
  if (results.length === 0 || !complete) return { outcome: "unavailable", complete: false };
  if (identity === "found") return { outcome: "not-ranked", complete: true };
  return { outcome: "unverified", complete: true, ...failed };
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
  /** GitHub could not answer (plan §4.1, B′ "5 min when GitHub failed"). */
  identityFailed: 5 * 60,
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

/**
 * Policy for an outcome (plan §7.1). A page where any source failed is never kept long, nor
 * one GitHub could not answer for.
 */
export function policyFor({ outcome, complete, identityFailed }: Classification): ServePolicy {
  const retrySoon = identityFailed === true;
  switch (outcome) {
    case "ranked":
      if (!complete) {
        return {
          status: 200,
          edgeTtl: EDGE_TTL.partial,
          cacheControl: "no-store",
          indexable: true,
        };
      }
      return {
        status: 200,
        edgeTtl: retrySoon ? EDGE_TTL.identityFailed : EDGE_TTL.ranked,
        cacheControl: BROWSER_SHORT,
        indexable: true,
      };
    case "not-ranked":
    case "unverified":
      return {
        status: 200,
        edgeTtl: retrySoon ? EDGE_TTL.identityFailed : EDGE_TTL.notRanked,
        cacheControl: BROWSER_SHORT,
        indexable: false,
      };
    case "redirect":
      return REDIRECT_POLICY;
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
 * The spelling a ranked page names as canonical without a GitHub answer (decision D4, Phase
 * 1): the first ranking source that says how it lists the repo, if that is the same repo
 * (names compared without case); otherwise the spelling typed. When GitHub answers, the page
 * is served only under GitHub's `full_name` (other spellings get a 301), so that is canonical.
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
