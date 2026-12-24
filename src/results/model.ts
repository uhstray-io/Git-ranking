/**
 * View model for the repository results page (`renderResultsPage`, src/results/render.ts).
 *
 * This is a design draft: today only the dev-only previews (src/preview/) build these models,
 * from sample fixtures. The production repo page still renders `RankingOutcome`s through
 * `renderRepo` (src/pages.ts). The model extends the outcome shape from src/rankings/types.ts:
 * same `source` info and status names, plus what a result card needs to show (what was
 * measured, several metrics per source, scope, freshness, license and attribution) and a
 * `pending` state.
 */
import type { RepoRef } from "../github";
import type { RankingSourceInfo } from "../rankings/types";

/** Everything `renderResultsPage` needs. Plain data: no functions, safe to serialize. */
export interface ResultsPageModel {
  readonly repo: RepoSummary;
  /** Headline facts shown above the cards, each pointing at the card it came from. */
  readonly highlights: readonly Highlight[];
  /** One entry per source checked, in display order. */
  readonly results: readonly SourceResult[];
  /** ISO 8601 time the page was assembled. Ages ("3 days ago") are measured from this. */
  readonly generatedAt: string;
  /**
   * True when the values are made up (design previews, tests). Renders the "Sample data"
   * banner. Required, so a model can never omit the decision.
   */
  readonly sample: boolean;
}

/** Repository header. Everything except owner/repo is optional (it needs a GitHub lookup). */
export interface RepoSummary extends RepoRef {
  readonly description?: string;
  readonly language?: string;
  readonly stars?: number;
  readonly topics?: readonly string[];
}

export interface Highlight {
  /** Short, prominent value, e.g. "#22" or "Top 0.01%". */
  readonly value: string;
  /** What the value means, e.g. "most-starred repository on GitHub". */
  readonly label: string;
  /** `source.id` of the result card this comes from; the highlight links to it. */
  readonly sourceId: string;
}

/** A source plus how it must be credited. */
export interface SourceInfo extends RankingSourceInfo {
  /** Data license, e.g. { name: "CC BY-SA 4.0", url: "https://creativecommons.org/..." }. */
  readonly license?: License;
  /**
   * Credit line shown on the card, e.g. "Data from awesome.ecosyste.ms". Required where the
   * license demands attribution (CC BY, CC BY-SA, CC BY-ND).
   */
  readonly attribution?: string;
  /** How often the source publishes new data, e.g. "daily" or "weekly". */
  readonly cadence?: string;
}

export interface License {
  readonly name: string;
  readonly url?: string;
}

/** What a metric applies to: the whole of GitHub, one language, one topic or category, ... */
export interface Scope {
  readonly kind: "global" | "language" | "topic" | "category" | "registry" | "period";
  /** Human label, e.g. "All of GitHub", "JavaScript", "npm", "2025". */
  readonly label: string;
}

/**
 * One number a source reports. Sources mix kinds: a position in a list, a registry
 * percentile, a score, membership in lists, or a plain count for context.
 */
export type Metric =
  | {
      readonly kind: "rank";
      /** 1-based position. */
      readonly rank: number;
      /** Size of the ranked set, if known (e.g. 100 for a top-100 list). */
      readonly outOf?: number;
      readonly scope: Scope;
    }
  | {
      readonly kind: "percentile";
      /** Share of the scope ranked at or above this repo, in percent (0.01 = top 0.01%). */
      readonly topPercent: number;
      /** What is ranked, e.g. "downloads" or "dependent packages". */
      readonly basis: string;
      readonly scope: Scope;
    }
  | {
      readonly kind: "score";
      readonly value: number;
      /** Upper bound if the scale has one (10 for Scorecard); open-ended scores omit it. */
      readonly max?: number;
      /** Unit or name of the score, e.g. "OpenRank". */
      readonly label: string;
      readonly scope?: Scope;
    }
  | {
      readonly kind: "membership";
      /** How many lists include the repo. */
      readonly count: number;
      /** Plural noun for what was counted, e.g. "awesome lists". */
      readonly noun: string;
      /** The most notable lists (largest first), at most a handful. */
      readonly items: readonly ListItem[];
      /** Categories or headings the repo is listed under. */
      readonly categories?: readonly string[];
    }
  | {
      readonly kind: "count";
      readonly value: number;
      /** e.g. "dependent packages". */
      readonly label: string;
    };

export interface ListItem {
  readonly name: string;
  readonly url?: string;
  /** Short context, e.g. "38k stars". */
  readonly detail?: string;
}

/** When the source's data was produced, and whether it is older than the source's cadence. */
export interface Freshness {
  /** ISO 8601 date or timestamp of the source data (or of our last crawl of it). */
  readonly asOf: string;
  /** Set by whoever builds the model, from the source's cadence and our caching rules. */
  readonly stale?: boolean;
}

interface ResultBase {
  readonly source: SourceInfo;
  /** What the source measures, e.g. "Stars on GitHub" or "Security practices". */
  readonly measured: string;
}

/** Outcome of one source for one repo, as displayed. Mirrors `RankingOutcome`'s statuses. */
export type SourceResult =
  | (ResultBase & {
      readonly status: "ranked";
      /** At least one; the first is the card's headline. */
      readonly metrics: readonly [Metric, ...Metric[]];
      readonly freshness: Freshness;
      /** Link to the repo's own entry on the source, if it has one. */
      readonly entryUrl?: string;
      /** Extra context, e.g. "Scores are not positions." Plain text. */
      readonly note?: string;
    })
  | (ResultBase & {
      readonly status: "unranked";
      /** When we last checked the source (list-only sources: last crawl). */
      readonly freshness?: Freshness;
      /** e.g. "Only the top 100 repositories per language are listed." */
      readonly note?: string;
    })
  | (ResultBase & {
      readonly status: "error";
      /** Visitor-facing explanation. Plain text. */
      readonly message: string;
    })
  | (ResultBase & {
      readonly status: "pending";
      /** e.g. "Refreshed on the next crawl." */
      readonly note?: string;
    });

export type ResultStatus = SourceResult["status"];
