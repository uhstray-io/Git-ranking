/**
 * Pure display rules for the results page: staleness, "At a glance" highlights and card order.
 * No I/O and no clock: "now" is always passed in (the page's `generatedAt`), so the same model
 * always renders the same page. Decisions recorded in docs/architecture.md ("Results page
 * design").
 */
import type {
  Cadence,
  CardResult,
  Metric,
  RankedResult,
  Scope,
  SourceResult,
  UnrankedResult,
} from "./model";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

const UNIT_MS: Readonly<Record<Cadence["unit"], number>> = {
  hour: HOUR_MS,
  day: DAY_MS,
  week: 7 * DAY_MS,
  month: 30 * DAY_MS,
  year: 365 * DAY_MS,
};

/** Data counts as stale once it is older than this many update cadences. */
export const STALE_AFTER_CADENCES = 2;

/** At most this many "At a glance" tiles. */
export const MAX_HIGHLIGHTS = 4;

/** Source id of Git Ranking's own GitHub star rank, which the thresholds below apply to. */
export const GITHUB_STAR_RANK_SOURCE_ID = "github-stars";

/** A GitHub star rank across all of GitHub is highlighted only up to this position. */
export const GITHUB_STAR_RANK_MAX_GLOBAL = 100_000;

/** A GitHub star rank within a language or topic (any narrower scope) is highlighted up to this. */
export const GITHUB_STAR_RANK_MAX_SCOPED = 10_000;

export function cadenceMs(cadence: Cadence): number {
  return cadence.every * UNIT_MS[cadence.unit];
}

/** "hourly", "daily", "weekly", "monthly", "yearly", or "every 6 hours", "every 3 months". */
export function cadenceLabel(cadence: Cadence): string {
  if (cadence.every === 1) {
    return cadence.unit === "day" ? "daily" : `${cadence.unit}ly`;
  }
  return `every ${String(cadence.every)} ${cadence.unit}s`;
}

/** Milliseconds from `asOf` to `now`, or NaN if either is not a parseable date. */
export function ageMs(asOf: string, now: string): number {
  return Date.parse(now) - Date.parse(asOf);
}

/**
 * True when `now - asOf > STALE_AFTER_CADENCES × cadence`. Exactly twice the cadence is not yet
 * stale. No cadence, or an unparseable date, is never stale.
 */
export function isStale(asOf: string, cadence: Cadence | undefined, now: string): boolean {
  if (cadence === undefined) return false;
  const age = ageMs(asOf, now);
  return !Number.isNaN(age) && age > STALE_AFTER_CADENCES * cadenceMs(cadence);
}

/** Staleness of one result card. Only ranked cards carry data that can go stale. */
export function isStaleResult(result: SourceResult, now: string): boolean {
  return result.status === "ranked" && isStale(result.freshness.asOf, result.source.cadence, now);
}

/** "14 hours", "1 day", "52 days": whole units, rounded down. Empty if negative or unparseable. */
export function formatDuration(ms: number): string {
  if (Number.isNaN(ms) || ms < 0) return "";
  if (ms < DAY_MS) {
    const hours = Math.floor(ms / HOUR_MS);
    return hours === 1 ? "1 hour" : `${String(hours)} hours`;
  }
  const days = Math.floor(ms / DAY_MS);
  return days === 1 ? "1 day" : `${days.toLocaleString("en-US")} days`;
}

/** "Usually updates weekly; last data is 52 days old." for a stale card. */
export function staleMessage(asOf: string, cadence: Cadence, now: string): string {
  const age = formatDuration(ageMs(asOf, now));
  const last = age === "" ? "" : `; last data is ${age} old`;
  return `Usually updates ${cadenceLabel(cadence)}${last}.`;
}

// ---------- Highlights and order ----------

/** Highlight priority by metric kind: rank, then percentile, membership, bounded score. */
type Tier = 0 | 1 | 2 | 3;

/** A metric that may be highlighted, with its priority tier. */
interface Candidate {
  readonly tier: Tier;
  readonly metric: Metric;
}

/** Broader scopes first: "#22 on all of GitHub" outranks "#1 in a topic". */
const SCOPE_PRIORITY: Readonly<Record<Scope["kind"], number>> = {
  global: 0,
  language: 1,
  registry: 2,
  topic: 3,
  category: 4,
  period: 5,
};

/** The GitHub star rank threshold: is this rank notable enough to highlight? */
function passesStarRankThreshold(
  sourceId: string,
  metric: Extract<Metric, { kind: "rank" }>,
): boolean {
  if (sourceId !== GITHUB_STAR_RANK_SOURCE_ID) return true;
  const max =
    metric.scope.kind === "global" ? GITHUB_STAR_RANK_MAX_GLOBAL : GITHUB_STAR_RANK_MAX_SCOPED;
  return metric.rank <= max;
}

function candidate(sourceId: string, metric: Metric): Candidate | undefined {
  switch (metric.kind) {
    case "rank":
      return metric.rank >= 1 && passesStarRankThreshold(sourceId, metric)
        ? { tier: 0, metric }
        : undefined;
    case "percentile":
      return { tier: 1, metric };
    case "membership":
      // Presence alone ("Has a Star History page") is a fact for the card, not a figure.
      return metric.count > 0 && metric.presence === undefined ? { tier: 2, metric } : undefined;
    case "score":
      // Open-ended scores are not comparable across sources: never highlighted.
      return metric.max !== undefined && metric.max > 0 ? { tier: 3, metric } : undefined;
    case "count":
      return undefined;
  }
}

/** Larger ranked set first; an unknown size (`undefined`) first of all. */
function compareOutOf(a: number | undefined, b: number | undefined): number {
  if (a === b) return 0;
  if (a === undefined) return -1;
  if (b === undefined) return 1;
  return b - a;
}

/** Negative when `a` is the better highlight. Within a tier, best value first. */
function compareCandidates(a: Candidate, b: Candidate): number {
  if (a.tier !== b.tier) return a.tier - b.tier;
  const x = a.metric;
  const y = b.metric;
  if (x.kind === "rank" && y.kind === "rank") {
    return (
      SCOPE_PRIORITY[x.scope.kind] - SCOPE_PRIORITY[y.scope.kind] ||
      x.rank - y.rank ||
      // Same position: the larger ranked set wins (an unknown size counts as largest).
      compareOutOf(x.outOf, y.outOf)
    );
  }
  if (x.kind === "percentile" && y.kind === "percentile") {
    return (
      x.topPercent - y.topPercent || SCOPE_PRIORITY[x.scope.kind] - SCOPE_PRIORITY[y.scope.kind]
    );
  }
  if (x.kind === "membership" && y.kind === "membership") return y.count - x.count;
  if (x.kind === "score" && y.kind === "score" && x.max !== undefined && y.max !== undefined) {
    return y.value / y.max - x.value / x.max || y.max - x.max;
  }
  return 0;
}

/**
 * The result's best highlightable metric, optionally only of one tier, or undefined if it has
 * none. Ties: the earlier metric.
 */
export function bestCandidate(result: RankedResult, tier?: Tier): Candidate | undefined {
  let best: Candidate | undefined;
  for (const metric of result.metrics) {
    const c = candidate(result.source.id, metric);
    if (c === undefined || (tier !== undefined && c.tier !== tier)) continue;
    if (best === undefined || compareCandidates(c, best) < 0) best = c;
  }
  return best;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Deterministic last resort: source name (case-insensitive), then name, then id. */
function compareSources(a: SourceResult, b: SourceResult): number {
  return (
    compareText(a.source.name.toLowerCase(), b.source.name.toLowerCase()) ||
    compareText(a.source.name, b.source.name) ||
    compareText(a.source.id, b.source.id)
  );
}

/** Ranked cards: by best highlightable metric, cards without one after, then by source name. */
function compareRanked(a: RankedResult, b: RankedResult): number {
  const ca = bestCandidate(a);
  const cb = bestCandidate(b);
  if (ca !== undefined && cb !== undefined) {
    return compareCandidates(ca, cb) || compareSources(a, b);
  }
  if (ca !== undefined) return -1;
  if (cb !== undefined) return 1;
  return compareSources(a, b);
}

/** The results grouped for display, each group in display order. */
export interface OrderedResults {
  /** Ranked and fresh. */
  readonly ranked: readonly RankedResult[];
  /** Ranked, but the data is older than twice the source's cadence. */
  readonly stale: readonly RankedResult[];
  /** Unavailable (error) first, then still checking (pending). */
  readonly other: readonly CardResult[];
  /** Not ranked: collapsed into one "Not listed in: ..." line. */
  readonly unranked: readonly UnrankedResult[];
}

/** Groups and orders results: ranked, stale, unavailable/checking, not listed. */
export function orderResults(results: readonly SourceResult[], now: string): OrderedResults {
  const ranked: RankedResult[] = [];
  const stale: RankedResult[] = [];
  const errors: CardResult[] = [];
  const pending: CardResult[] = [];
  const unranked: UnrankedResult[] = [];
  for (const r of results) {
    if (r.status === "ranked") (isStaleResult(r, now) ? stale : ranked).push(r);
    else if (r.status === "error") errors.push(r);
    else if (r.status === "pending") pending.push(r);
    else unranked.push(r);
  }
  return {
    ranked: ranked.sort(compareRanked),
    stale: stale.sort(compareRanked),
    other: [...errors.sort(compareSources), ...pending.sort(compareSources)],
    unranked: unranked.sort(compareSources),
  };
}

/** One "At a glance" tile: a metric, and the card (source) it links to. */
export interface Highlight {
  readonly sourceId: string;
  readonly sourceName: string;
  readonly metric: Metric;
}

/** Highlight tiers in priority order: rank, percentile, membership, bounded score. */
const TIERS: readonly Tier[] = [0, 1, 2, 3];

/**
 * Up to MAX_HIGHLIGHTS tiles, at most one per source, from fresh ranked cards only (stale,
 * unavailable, checking and not-ranked cards never produce one).
 *
 * 1. One tile per metric kind, in priority order: the best position rank (broadest scope, then
 *    lowest #, then the larger ranked set), the best percentile, the largest membership count,
 *    the best bounded score. Each pick skips sources that already have a tile.
 * 2. Slots left over (a kind had no eligible metric) go to the remaining sources' best
 *    metrics, by the same priority as the cards, still one per source.
 *
 * Counts, presence-only memberships and open-ended scores are never highlighted, nor GitHub
 * star ranks past the thresholds above. Ties go to the source name, then id. The tiles are listed in the order of
 * the cards they link to, so the two always agree.
 */
export function selectHighlights(results: readonly SourceResult[], now: string): Highlight[] {
  const cards = orderResults(results, now).ranked;
  const picked = new Map<RankedResult, Metric>();
  const sourceTaken = (r: RankedResult): boolean =>
    [...picked.keys()].some((p) => p.source.id === r.source.id);

  for (const tier of TIERS) {
    if (picked.size === MAX_HIGHLIGHTS) break;
    let best: { result: RankedResult; candidate: Candidate } | undefined;
    for (const result of cards) {
      if (sourceTaken(result)) continue;
      const c = bestCandidate(result, tier);
      if (c === undefined) continue;
      if (
        best === undefined ||
        (compareCandidates(c, best.candidate) || compareSources(result, best.result)) < 0
      ) {
        best = { result, candidate: c };
      }
    }
    if (best !== undefined) picked.set(best.result, best.candidate.metric);
  }

  for (const result of cards) {
    if (picked.size === MAX_HIGHLIGHTS) break;
    if (sourceTaken(result)) continue;
    const c = bestCandidate(result);
    if (c !== undefined) picked.set(result, c.metric);
  }

  return cards.flatMap((result) => {
    const metric = picked.get(result);
    return metric === undefined
      ? []
      : [{ sourceId: result.source.id, sourceName: result.source.name, metric }];
  });
}
