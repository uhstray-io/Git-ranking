import { describe, expect, it } from "vitest";
import type { Cadence, Metric, SourceInfo, SourceResult } from "../src/results/model";
import {
  cadenceLabel,
  formatDuration,
  GITHUB_STAR_RANK_MAX_GLOBAL,
  GITHUB_STAR_RANK_MAX_SCOPED,
  GITHUB_STAR_RANK_SOURCE_ID,
  isStale,
  MAX_HIGHLIGHTS,
  orderResults,
  selectHighlights,
  staleMessage,
} from "../src/results/rules";

const NOW = "2026-12-24T12:00:00Z";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WEEKLY: Cadence = { every: 1, unit: "week" };

/** ISO time `ms` before NOW. */
function ago(ms: number): string {
  return new Date(Date.parse(NOW) - ms).toISOString();
}

function src(id: string, extra: Partial<SourceInfo> = {}): SourceInfo {
  return {
    id,
    name: id,
    homepage: `https://${id}.example`,
    license: { kind: "not-stated" },
    cadence: { every: 1, unit: "day" },
    ...extra,
  };
}

function ranked(
  id: string,
  metrics: [Metric, ...Metric[]],
  extra: { source?: Partial<SourceInfo>; asOf?: string } = {},
): SourceResult {
  return {
    source: src(id, extra.source),
    measured: "m",
    status: "ranked",
    metrics,
    freshness: { asOf: extra.asOf ?? NOW },
  };
}

const rank = (
  n: number,
  kind: "global" | "language" | "topic" | "category" = "global",
): Metric => ({
  kind: "rank",
  rank: n,
  scope: { kind, label: kind },
});
const pct = (topPercent: number): Metric => ({
  kind: "percentile",
  topPercent,
  basis: "downloads",
  scope: { kind: "registry", label: "npm" },
});
const lists = (count: number): Metric => ({ kind: "membership", count, noun: "lists", items: [] });
const bounded = (value: number, max = 10): Metric => ({ kind: "score", value, max, label: "s" });
const openScore = (value: number): Metric => ({ kind: "score", value, label: "s" });
const count = (value: number): Metric => ({ kind: "count", value, label: "c" });

function ids(results: readonly { source: { id: string } }[]): string[] {
  return results.map((r) => r.source.id);
}

function tiles(results: readonly SourceResult[]): string[] {
  return selectHighlights(results, NOW).map((h) => h.sourceId);
}

describe("isStale", () => {
  it("is not stale at exactly twice the cadence, and stale just past it", () => {
    expect(isStale(ago(14 * DAY), WEEKLY, NOW)).toBe(false);
    expect(isStale(ago(14 * DAY + 1), WEEKLY, NOW)).toBe(true);
    expect(isStale(ago(13 * DAY), WEEKLY, NOW)).toBe(false);
  });

  it.each([
    [{ every: 6, unit: "hour" }, 12 * HOUR],
    [{ every: 1, unit: "day" }, 2 * DAY],
    [{ every: 1, unit: "month" }, 60 * DAY],
    [{ every: 3, unit: "month" }, 180 * DAY],
    [{ every: 1, unit: "year" }, 730 * DAY],
  ] as const)("uses the cadence as a duration: %j stale after %d ms", (cadence, limit) => {
    expect(isStale(ago(limit), cadence, NOW)).toBe(false);
    expect(isStale(ago(limit + 1), cadence, NOW)).toBe(true);
  });

  it("is never stale without a cadence or with an unparseable date", () => {
    expect(isStale(ago(1000 * DAY), undefined, NOW)).toBe(false);
    expect(isStale("not a date", WEEKLY, NOW)).toBe(false);
    expect(isStale(ago(1000 * DAY), WEEKLY, "not a date")).toBe(false);
  });

  it("depends only on the injected now", () => {
    const asOf = "2026-01-01T00:00:00Z";
    expect(isStale(asOf, WEEKLY, "2026-01-15T00:00:00Z")).toBe(false);
    expect(isStale(asOf, WEEKLY, "2026-01-15T00:00:00.001Z")).toBe(true);
  });
});

describe("cadence copy", () => {
  it.each([
    [{ every: 1, unit: "hour" }, "hourly"],
    [{ every: 6, unit: "hour" }, "every 6 hours"],
    [{ every: 1, unit: "day" }, "daily"],
    [{ every: 1, unit: "week" }, "weekly"],
    [{ every: 1, unit: "month" }, "monthly"],
    [{ every: 3, unit: "month" }, "every 3 months"],
    [{ every: 1, unit: "year" }, "yearly"],
  ] as const)("%j is %s", (cadence, label) => {
    expect(cadenceLabel(cadence)).toBe(label);
  });

  it("derives the stale message from the cadence and the age", () => {
    expect(staleMessage("2026-11-02T00:00:00Z", WEEKLY, NOW)).toBe(
      "Usually updates weekly; last data is 52 days old.",
    );
    expect(staleMessage(ago(14 * HOUR), { every: 6, unit: "hour" }, NOW)).toBe(
      "Usually updates every 6 hours; last data is 14 hours old.",
    );
    expect(formatDuration(DAY)).toBe("1 day");
    expect(formatDuration(HOUR)).toBe("1 hour");
    expect(formatDuration(1234 * DAY)).toBe("1,234 days");
    expect(formatDuration(-1)).toBe("");
  });
});

describe("selectHighlights", () => {
  it("prefers rank, then percentile, then membership, then bounded score", () => {
    const results = [
      ranked("d-score", [bounded(9.9)]),
      ranked("c-lists", [lists(500)]),
      ranked("b-pct", [pct(0.001)]),
      ranked("a-rank", [rank(90_000)]),
    ];
    expect(tiles(results)).toEqual(["a-rank", "b-pct", "c-lists", "d-score"]);
  });

  it("shows one tile per metric kind before a second tile of any kind", () => {
    const results = [
      ranked("r1", [rank(1)]),
      ranked("r2", [rank(2)]),
      ranked("r3", [rank(3)]),
      ranked("pct", [pct(5)]),
      ranked("lists", [lists(2)]),
      ranked("score", [bounded(1)]),
    ];
    expect(tiles(results)).toEqual(["r1", "pct", "lists", "score"]);
  });

  it("fills slots of missing kinds with the next-best metrics, one per source", () => {
    const results = [
      ranked("r1", [rank(1)]),
      ranked("r2", [rank(2)]),
      ranked("r3", [rank(3)]),
      ranked("r4", [rank(4)]),
      ranked("lists", [lists(2)]),
    ];
    // rank (r1) and membership (lists) by kind, then r2 and r3 fill the two empty slots.
    expect(tiles(results)).toEqual(["r1", "r2", "r3", "lists"]);
    expect(tiles([ranked("only", [rank(1), pct(1), lists(1), bounded(1)])])).toEqual(["only"]);
  });

  it("picks each kind's best from sources without a tile yet", () => {
    // "a" is the best rank and the best percentile; it takes the rank tile, so the percentile
    // tile goes to the next-best percentile.
    const results = [
      ranked("a", [rank(1), pct(0.01)]),
      ranked("b", [pct(1)]),
      ranked("c", [pct(2)]),
    ];
    const picked = selectHighlights(results, NOW);
    expect(picked.map((h) => [h.sourceId, h.metric.kind])).toEqual([
      ["a", "rank"],
      ["b", "percentile"],
      ["c", "percentile"],
    ]);
  });

  it("uses a source's best metric of the kind being filled", () => {
    // "b" loses the rank tile to "a" but has the best percentile; "c" then fills with its rank.
    const results = [
      ranked("a", [rank(1)]),
      ranked("b", [rank(2), pct(0.5)]),
      ranked("c", [rank(3), pct(9)]),
    ];
    const picked = selectHighlights(results, NOW);
    expect(picked.map((h) => [h.sourceId, h.metric])).toEqual([
      ["a", rank(1)],
      ["b", pct(0.5)],
      ["c", rank(3)],
    ]);
  });

  it("breaks ties within a kind by source name", () => {
    const results = [
      ranked("z", [pct(1)], { source: { name: "Zed" } }),
      ranked("y", [rank(1), pct(1)], { source: { name: "Alpha" } }),
      ranked("x", [pct(1)], { source: { name: "Mid" } }),
    ];
    // Alpha takes the rank tile; of the tied percentiles, Mid comes before Zed.
    expect(tiles(results)).toEqual(["y", "x", "z"]);
  });

  it("never highlights counts or open-ended scores", () => {
    const results = [ranked("a", [count(1_000_000), openScore(5000)]), ranked("b", [lists(1)])];
    expect(tiles(results)).toEqual(["b"]);
  });

  it("gives each source at most one tile, its best metric", () => {
    const [h, ...rest] = selectHighlights(
      [ranked("a", [lists(80), pct(0.5), rank(3, "topic"), rank(22, "global")])],
      NOW,
    );
    expect(rest).toEqual([]);
    expect(h?.metric).toEqual(rank(22, "global"));
  });

  it("returns at most MAX_HIGHLIGHTS tiles", () => {
    const results = ["a", "b", "c", "d", "e", "f"].map((id, i) => ranked(id, [rank(i + 1)]));
    expect(MAX_HIGHLIGHTS).toBe(4);
    expect(tiles(results)).toEqual(["a", "b", "c", "d"]);
  });

  it("ranks broader scopes first, then the lowest position, then the larger ranked set", () => {
    const results = [
      ranked("topic-1", [rank(1, "topic")]),
      ranked("lang-5", [rank(5, "language")]),
      ranked("global-40", [rank(40)]),
      ranked("global-22-of-100", [
        { kind: "rank", rank: 22, outOf: 100, scope: { kind: "global", label: "g" } },
      ]),
      ranked("global-22", [rank(22)]),
    ];
    expect(tiles(results)).toEqual(["global-22", "global-22-of-100", "global-40", "lang-5"]);
  });

  it("compares percentiles, memberships and bounded scores by value", () => {
    expect(tiles([ranked("a", [pct(1)]), ranked("b", [pct(0.1)])])).toEqual(["b", "a"]);
    expect(tiles([ranked("a", [lists(2)]), ranked("b", [lists(87)])])).toEqual(["b", "a"]);
    expect(tiles([ranked("a", [bounded(7.3)]), ranked("b", [bounded(4, 5)])])).toEqual(["b", "a"]);
  });

  it("breaks ties by source name, whatever the input order", () => {
    const a = ranked("x1", [rank(7)], { source: { name: "Alpha" } });
    const b = ranked("x2", [rank(7)], { source: { name: "beta" } });
    const c = ranked("x3", [rank(7)], { source: { name: "Gamma" } });
    expect(tiles([c, b, a])).toEqual(["x1", "x2", "x3"]);
    expect(tiles([b, a, c])).toEqual(["x1", "x2", "x3"]);
  });

  it("applies the GitHub star rank thresholds only to the GitHub star rank", () => {
    const stars = (m: Metric) => [ranked(GITHUB_STAR_RANK_SOURCE_ID, [m])];
    expect(GITHUB_STAR_RANK_MAX_GLOBAL).toBe(100_000);
    expect(GITHUB_STAR_RANK_MAX_SCOPED).toBe(10_000);
    expect(tiles(stars(rank(100_000)))).toHaveLength(1);
    expect(tiles(stars(rank(100_001)))).toHaveLength(0);
    expect(tiles(stars(rank(10_000, "language")))).toHaveLength(1);
    expect(tiles(stars(rank(10_001, "language")))).toHaveLength(0);
    expect(tiles(stars(rank(10_001, "topic")))).toHaveLength(0);
    expect(tiles([ranked("other-list", [rank(500_000)])])).toEqual(["other-list"]);
  });

  it("falls back to a star rank metric within the threshold", () => {
    const [h] = selectHighlights(
      [
        ranked(GITHUB_STAR_RANK_SOURCE_ID, [
          rank(389_120),
          rank(14_210, "language"),
          rank(38, "topic"),
        ]),
      ],
      NOW,
    );
    expect(h?.metric).toEqual(rank(38, "topic"));
  });

  it("skips stale, unavailable, checking and not-ranked sources", () => {
    const base = { measured: "m" };
    const results: SourceResult[] = [
      ranked("stale", [rank(1)], { source: { cadence: WEEKLY }, asOf: ago(15 * DAY) }),
      { ...base, source: src("error"), status: "error", message: "x" },
      { ...base, source: src("pending"), status: "pending" },
      { ...base, source: src("unranked"), status: "unranked" },
      ranked("fresh", [rank(50)], { source: { cadence: WEEKLY }, asOf: ago(14 * DAY) }),
    ];
    expect(tiles(results)).toEqual(["fresh"]);
    expect(tiles(results.slice(0, 4))).toEqual([]);
  });
});

describe("orderResults", () => {
  const base = { measured: "m" };
  const results: SourceResult[] = [
    { ...base, source: src("unranked-b"), status: "unranked" },
    { ...base, source: src("pending-a"), status: "pending" },
    ranked("no-candidate", [openScore(3)]),
    ranked("stale", [rank(1)], { asOf: ago(3 * DAY) }),
    { ...base, source: src("error-z"), status: "error", message: "x" },
    ranked("lists", [lists(3)]),
    { ...base, source: src("unranked-a"), status: "unranked" },
    ranked("rank", [rank(9)]),
    { ...base, source: src("error-a"), status: "error", message: "x" },
  ];

  it("orders ranked, then stale, then unavailable and checking, then not listed", () => {
    const o = orderResults(results, NOW);
    expect(ids(o.ranked)).toEqual(["rank", "lists", "no-candidate"]);
    expect(ids(o.stale)).toEqual(["stale"]);
    expect(ids(o.other)).toEqual(["error-a", "error-z", "pending-a"]);
    expect(ids(o.unranked)).toEqual(["unranked-a", "unranked-b"]);
  });

  it("does not depend on the input order", () => {
    const flat = (r: readonly SourceResult[]) => {
      const o = orderResults(r, NOW);
      return ids([...o.ranked, ...o.stale, ...o.other, ...o.unranked]);
    };
    expect(flat([...results].reverse())).toEqual(flat(results));
  });

  it("lists the tiles in the same relative order as their cards", () => {
    const cards = ids(orderResults(results, NOW).ranked);
    expect(tiles(results)).toEqual(cards.filter((id) => tiles(results).includes(id)));
  });
});
