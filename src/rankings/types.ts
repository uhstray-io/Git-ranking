import type { RepoRef } from "../github";

/**
 * Contract every ranking source implements. A "ranking source" is one
 * external website or list that ranks GitHub repositories.
 *
 * No sources exist yet: which sources to use, how to fetch them and how to
 * cache results are open decisions (see docs/architecture.md).
 */
export interface RankingSource {
  /** Stable, URL-safe identifier, e.g. "example-list". Never reuse or rename. */
  readonly id: string;
  /** Human-readable name shown in the UI. */
  readonly name: string;
  /** Public URL of the ranking/list itself. */
  readonly homepage: string;
  /**
   * Look up where `repo` sits in this source.
   * Resolve to `null` when the repo is not listed. Throw (or reject) only for
   * real failures (network error, unexpected format); the registry isolates
   * failures so one broken source never breaks the page.
   */
  lookup(repo: RepoRef, ctx: RankingLookupContext): Promise<RankingEntry | null>;
}

/** Dependencies handed to a source. Injected so sources stay testable. */
export interface RankingLookupContext {
  readonly env: Env;
  /** Use this instead of the global `fetch` so tests can stub network I/O. */
  readonly fetch: typeof fetch;
}

/** A repo's position in one ranking source. */
export interface RankingEntry {
  /** 1-based position. */
  readonly rank: number;
  /** Total number of entries in the ranking, if known. */
  readonly outOf?: number;
  /** Category, language or sub-list the rank applies to, if any. */
  readonly category?: string;
  /** Link to the repo's entry on the source, if it has one. */
  readonly url?: string;
  /** ISO 8601 timestamp of when the source data was produced, if known. */
  readonly asOf?: string;
}

/** Public metadata about a source, safe to serialize. */
export type RankingSourceInfo = Pick<RankingSource, "id" | "name" | "homepage">;

/** Outcome of asking one source about one repo. */
export type RankingOutcome =
  | { readonly source: RankingSourceInfo; readonly status: "ranked"; readonly entry: RankingEntry }
  | { readonly source: RankingSourceInfo; readonly status: "unranked" }
  | { readonly source: RankingSourceInfo; readonly status: "error"; readonly message: string };
