/**
 * View model for the repository results page (`renderResultsPage`, src/results/render.ts).
 *
 * Built two ways: the live repo page builds it from the registry's `RankingOutcome`s
 * (`buildResultsPage`, src/results/build.ts), and the dev-only previews (src/preview/) from
 * sample fixtures. Ranking sources declare their facts with the types below (`SourceInfo`,
 * `Metric`, `Cadence`, ...), see src/rankings/types.ts.
 *
 * The model holds facts only. Everything derived from them (the "At a glance" highlights, the
 * card order, whether data is stale) is computed by the pure rules in src/results/rules.ts, so
 * no model can hand-pick a highlight or mark data stale by hand.
 */
import type { RepoRef } from "../github";

/** Everything `renderResultsPage` needs. Plain data: no functions, safe to serialize. */
export interface ResultsPageModel {
  readonly repo: RepoSummary;
  /** One entry per source checked, in any order: the renderer orders them. */
  readonly results: readonly SourceResult[];
  /**
   * ISO 8601 time the page was assembled: the page's "now". Ages ("3 days ago") and staleness
   * are measured from this, never from the clock, so rendering is a pure function of the model.
   */
  readonly generatedAt: string;
  /**
   * True when the values are made up (design previews, tests). Renders the "Sample data"
   * banner. Required, so a model can never omit the decision.
   */
  readonly sample: boolean;
  /** Plain-text note under the summary line, e.g. how many sources are connected so far. */
  readonly coverageNote?: string;
  /**
   * Links that exist for every repository (its star chart, GitHub Trending), shown under
   * "See also". Pointers only: nothing was checked, so they never claim anything about the
   * repo (src/results/see-also.ts).
   */
  readonly seeAlso?: readonly SeeAlsoLink[];
}

/** One "See also" link. */
export interface SeeAlsoLink {
  /** Link text, e.g. "Star history chart". Plain text. */
  readonly name: string;
  /** An absolute https URL. */
  readonly url: string;
  /** What is behind the link, e.g. "Stars over time, on Star History". Plain text. */
  readonly note: string;
}

/** Repository header. Everything except owner/repo is optional (it needs a GitHub lookup). */
export interface RepoSummary extends RepoRef {
  /**
   * True once GitHub has confirmed the repository exists (Phase 2, src/github-api.ts). Until
   * then a page where no source ranks it says so: "We haven’t confirmed that
   * github.com/<owner>/<repo> exists". A verified page credits GitHub under "Sources & licenses".
   */
  readonly verified?: boolean;
  readonly description?: string;
  readonly language?: string;
  readonly stars?: number;
  readonly topics?: readonly string[];
  /** GitHub marks the repository archived (read-only). Shown as a tag in the header. */
  readonly archived?: boolean;
  /** The repository on github.com, as GitHub gives it; else built from owner/repo. */
  readonly url?: string;
}

/** A source plus how it must be credited. */
export interface SourceInfo {
  /** Stable, URL-safe identifier, e.g. "example-list". Never reuse or rename. */
  readonly id: string;
  /** Human-readable name shown in the UI. */
  readonly name: string;
  /** Public URL of the ranking/list itself. */
  readonly homepage: string;
  /** Terms the data comes under. Required, so every source states one, even "not stated". */
  readonly license: SourceLicense;
  /**
   * Credit line shown on the card and under "Sources & licenses", e.g. "Data from ecosyste.ms".
   * Required where the license demands attribution (CC BY, CC BY-SA, CC BY-ND). A source with
   * no stated license is credited as "Data from <name>" when this is omitted.
   */
  readonly attribution?: string;
  /** How often the source publishes new data. Without one, its data is never shown as stale. */
  readonly cadence?: Cadence;
}

/**
 * Terms a source's data comes under.
 * - `license`: a published data license, e.g. CC BY-SA 4.0.
 * - `computed`: there is no third-party dataset; Git Ranking computes the value from a
 *   service's API (e.g. GitHub star ranks). Shown as a credit plus a link to the service's
 *   terms, never as a data license.
 * - `not-stated`: no license was found. Shown as "License not stated"; the source is still
 *   credited.
 */
export type SourceLicense =
  | { readonly kind: "license"; readonly name: string; readonly url?: string }
  | {
      readonly kind: "computed";
      /** e.g. "Computed by Git Ranking from GitHub API data". */
      readonly text: string;
      /** The terms the underlying data is used under, e.g. GitHub's Terms of Service. */
      readonly terms: Link;
    }
  | { readonly kind: "not-stated" };

export interface Link {
  readonly name: string;
  readonly url: string;
}

/** Update cadence as a duration: { every: 1, unit: "week" } is weekly. */
export interface Cadence {
  /** A positive whole number. */
  readonly every: number;
  /** For staleness a month counts as 30 days and a year as 365 days. */
  readonly unit: "hour" | "day" | "week" | "month" | "year";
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
      /**
       * Presence only: the source shows that it lists the repo (it has a page for it, tracks
       * it, or has it in at least one list) but gives no count worth showing. The metric then
       * renders as this text, e.g. "Has a Star History page", instead of `count` and `noun`
       * (`count` is 1, the least it can be), and is never an "At a glance" tile. Plain text.
       */
      readonly presence?: string;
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

/**
 * When the source's data was produced. Whether it is stale is derived from this, the source's
 * cadence and the page's `generatedAt` (`isStale`, src/results/rules.ts).
 */
export interface Freshness {
  /** ISO 8601 date or timestamp of the source data (or of our last crawl of it). */
  readonly asOf: string;
}

interface ResultBase {
  readonly source: SourceInfo;
  /** What the source measures, e.g. "Stars on GitHub" or "Security practices". */
  readonly measured: string;
}

/**
 * Outcome of one source for one repo, as displayed. Mirrors `RankingOutcome`'s statuses.
 *
 * "ranked" means the source answered with something to show (a card). Whether that ranks the
 * repo, i.e. gives it a position, is decided by its metrics (`ranksRepo`, src/outcome.ts):
 * a card with only presence, membership or score metrics lists the repo without ranking it.
 */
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
      /** Collapsed with the other unranked sources into one "Not listed in: ..." line. */
      readonly status: "unranked";
      /** When we last checked the source (list-only sources: last crawl). */
      readonly freshness?: Freshness;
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

export type RankedResult = Extract<SourceResult, { status: "ranked" }>;

export type UnrankedResult = Extract<SourceResult, { status: "unranked" }>;

/** A result shown as its own card: every status except "unranked" (collapsed into one line). */
export type CardResult = Exclude<SourceResult, { status: "unranked" }>;
