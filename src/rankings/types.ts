import type { RepoRef } from "../github";
import type { Metric, SourceInfo } from "../results/model";

/**
 * Contract every ranking source implements. A "ranking source" is one external website or list
 * that ranks GitHub repositories. One file per source in `src/rankings/sources/<id>.ts`,
 * registered in `src/rankings/registry.ts`.
 *
 * The source-level facts (`license`, `attribution`, `cadence`) come from `SourceInfo` in
 * src/results/model.ts, so the results page shows exactly what the source declares.
 */
export interface RankingSource extends SourceInfo {
  /** What the source measures, shown under its name, e.g. "Stars on GitHub". Plain text. */
  readonly measured: string;
  /**
   * Look up where `repo` sits in this source.
   * Resolve to a `RankingLookup` for every answer the source gave, including "not listed".
   * Throw (or reject) only for real failures (network error, timeout, unexpected status or
   * format); the registry isolates failures so one broken source never breaks the page.
   * Throw a `SourceUnavailableError` (src/rankings/errors.ts) to choose the visitor-facing
   * reason; any other error is shown as a generic one.
   */
  lookup(repo: RepoRef, ctx: RankingLookupContext): Promise<RankingLookup>;
}

/** Dependencies handed to a source. Injected so sources stay testable. */
export interface RankingLookupContext {
  readonly env: Env;
  /** Use this instead of the global `fetch` so tests can stub network I/O. */
  readonly fetch: typeof fetch;
  /** Edge cache for upstream answers (`caches.default` in production, a fake in tests). */
  readonly cache: ResponseCache;
  /** The clock. Use this instead of `Date.now()` so tests are deterministic. */
  readonly now: () => Date;
}

/**
 * The subset of the Workers Cache API (`caches.default`) a source uses. Keys are absolute
 * http(s) URLs. A stored response's `Cache-Control: max-age` sets how long the edge keeps it.
 */
export interface ResponseCache {
  match(key: string): Promise<Response | undefined>;
  put(key: string, response: Response): Promise<void>;
}

/** A repo's entry in one ranking source: what a ranked result card shows. */
export interface RankingEntry {
  /** At least one; the first is the card's headline. */
  readonly metrics: readonly [Metric, ...Metric[]];
  /** Link to the repo's own entry on the source, if it has one. */
  readonly entryUrl?: string;
  /** ISO 8601 date or timestamp of the source data (or of when we fetched it). */
  readonly asOf: string;
  /** Extra context shown on the card. Plain text. */
  readonly note?: string;
  /**
   * The owner and name as the source lists them (its casing). A ranked page names this
   * spelling as its canonical URL when it is the same repo (src/outcome.ts `canonicalRepo`).
   */
  readonly listedAs?: RepoRef;
}

/** What one source said about one repo. Failures are thrown instead (see `lookup`). */
export type RankingLookup =
  | { readonly status: "ranked"; readonly entry: RankingEntry }
  /** The source answered and does not list the repo. `checkedAt`: when it answered (ISO). */
  | { readonly status: "unranked"; readonly checkedAt: string }
  /** The answer is not ready yet (e.g. waiting for the next crawl). */
  | { readonly status: "pending"; readonly note?: string };

/** Public metadata about a source, safe to serialize: a `RankingSource` without `lookup`. */
export type RankingSourceInfo = Omit<RankingSource, "lookup">;

/** Outcome of asking one source about one repo. */
export type RankingOutcome =
  | { readonly source: RankingSourceInfo; readonly status: "ranked"; readonly entry: RankingEntry }
  | {
      readonly source: RankingSourceInfo;
      readonly status: "unranked";
      readonly checkedAt: string;
    }
  | { readonly source: RankingSourceInfo; readonly status: "pending"; readonly note?: string }
  | { readonly source: RankingSourceInfo; readonly status: "error"; readonly message: string };
