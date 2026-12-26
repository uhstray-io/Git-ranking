import { describe, expect, it } from "vitest";
import {
  canonicalRepo,
  classify,
  EDGE_TTL,
  policyFor,
  ranksRepo,
  REDIRECT_POLICY,
} from "../src/outcome";
import { PAGE_CACHE_VERSION, pageCacheKey } from "../src/page-cache";
import type { RankingOutcome, RankingSourceInfo } from "../src/rankings/types";
import type { Metric } from "../src/results/model";

type Status = "ranked" | "unranked" | "pending" | "error";
const RANK: Metric = { kind: "rank", rank: 3, scope: { kind: "global", label: "All" } };
/** "ranked" results here carry a rank metric: they rank the repo. */
const of = (...statuses: Status[]) =>
  statuses.map((status) => (status === "ranked" ? { status, metrics: [RANK] } : { status }));

describe("classify", () => {
  it.each([
    [of("ranked"), "ranked", true],
    [of("ranked", "unranked"), "ranked", true],
    [of("ranked", "error"), "ranked", false],
    [of("ranked", "pending"), "ranked", false],
    [of("unranked"), "unverified", true],
    [of("unranked", "unranked"), "unverified", true],
    [of("unranked", "error"), "unavailable", false],
    [of("unranked", "pending"), "unavailable", false],
    [of("error"), "unavailable", false],
    [of(), "unavailable", false],
  ] as const)("%j is %s (complete: %s)", (results, outcome, complete) => {
    expect(classify(results)).toEqual({ outcome, complete });
    // No token: GitHub is not asked, exactly as without an identity.
    expect(classify(results, "unchecked")).toEqual({ outcome, complete });
  });

  it.each([
    // GitHub confirms the repo: "not ranked" (B) instead of "unverified" (B′).
    ["found", of("unranked"), { outcome: "not-ranked", complete: true }],
    ["found", of("ranked"), { outcome: "ranked", complete: true }],
    ["found", of("unranked", "error"), { outcome: "unavailable", complete: false }],
    // A definite 404 wins, even over a source that still lists it (D6).
    ["not-found", of("unranked"), { outcome: "not-found", complete: true }],
    ["not-found", of("ranked"), { outcome: "not-found", complete: true }],
    ["not-found", of("error"), { outcome: "not-found", complete: true }],
    // GitHub could not answer: never "not found", and marked for a short TTL.
    ["failed", of("unranked"), { outcome: "unverified", complete: true, identityFailed: true }],
    ["failed", of("ranked"), { outcome: "ranked", complete: true, identityFailed: true }],
    ["failed", of("error"), { outcome: "unavailable", complete: false }],
  ] as const)("GitHub %s with %j", (identity, results, expected) => {
    expect(classify(results, identity)).toEqual(expected);
  });
});

describe("classify: sources that list or score without ranking", () => {
  const presence: Metric = {
    kind: "membership",
    count: 1,
    noun: "pages",
    items: [],
    presence: "Has a page",
  };
  const score: Metric = { kind: "score", value: 7.3, max: 10, label: "Score" };
  const awesome: Metric = { kind: "membership", count: 12, noun: "awesome lists", items: [] };
  const percentile: Metric = {
    kind: "percentile",
    topPercent: 1,
    basis: "downloads",
    scope: { kind: "registry", label: "npm" },
  };
  const listed = (...metrics: Metric[]) => ({ status: "ranked" as const, metrics });

  it("never makes a page ranked by presence, membership or score alone", () => {
    for (const results of [
      [listed(presence)],
      [listed(score), { status: "unranked" as const }],
      [listed(awesome, score)],
    ]) {
      expect(classify(results)).toEqual({ outcome: "unverified", complete: true });
      expect(classify(results, "found")).toEqual({ outcome: "not-ranked", complete: true });
    }
  });

  it("still waits for every source before saying not ranked", () => {
    expect(classify([listed(presence), { status: "error" }])).toEqual({
      outcome: "unavailable",
      complete: false,
    });
  });

  it("ranks on a rank or a percentile, also beside listing-only cards", () => {
    expect(classify([listed(presence), listed(RANK)])).toEqual({
      outcome: "ranked",
      complete: true,
    });
    expect(classify([listed(percentile)])).toEqual({ outcome: "ranked", complete: true });
    expect(classify([listed(score, RANK), { status: "error" }])).toEqual({
      outcome: "ranked",
      complete: false,
    });
  });

  it("reads a registry outcome's entry as well as a displayed result's metrics", () => {
    expect(ranksRepo({ status: "ranked", entry: { metrics: [RANK] } })).toBe(true);
    expect(ranksRepo({ status: "ranked", entry: { metrics: [presence] } })).toBe(false);
    expect(ranksRepo({ status: "unranked" })).toBe(false);
  });
});

describe("policyFor (decisions D1, D7)", () => {
  it.each([
    ["ranked", true, 200, EDGE_TTL.ranked, "public, max-age=60", true],
    ["ranked", false, 200, 60, "no-store", true],
    ["not-ranked", true, 200, 3600, "public, max-age=60", false],
    ["unverified", true, 200, 3600, "public, max-age=60", false],
    ["unavailable", false, 200, 60, "no-store", false],
    ["not-found", true, 404, 3600, "public, max-age=60", false],
    ["redirect", true, 301, 86_400, "public, max-age=3600", true],
  ] as const)(
    "%s (complete: %s): %i, edge %i s, browser %j, indexable %s",
    (outcome, complete, status, edgeTtl, cacheControl, indexable) => {
      expect(policyFor({ outcome, complete })).toEqual({
        status,
        edgeTtl,
        cacheControl,
        indexable,
      });
    },
  );

  it.each([
    ["ranked", true, 300],
    ["ranked", false, 60],
    ["unverified", true, 300],
  ] as const)(
    "%s (complete: %s) after GitHub failed: kept %i s at the edge",
    (outcome, complete, edgeTtl) => {
      expect(policyFor({ outcome, complete, identityFailed: true }).edgeTtl).toBe(edgeTtl);
    },
  );

  it("uses the plan's TTLs", () => {
    expect(EDGE_TTL).toEqual({
      ranked: 1800,
      notRanked: 3600,
      partial: 60,
      notFound: 3600,
      redirect: 86_400,
      identityFailed: 300,
    });
    expect(REDIRECT_POLICY).toMatchObject({ status: 301, cacheControl: "public, max-age=3600" });
  });
});

describe("canonicalRepo (decision D4, Phase 1)", () => {
  const source: RankingSourceInfo = {
    id: "s",
    name: "S",
    homepage: "https://s.example/",
    measured: "m",
    license: { kind: "not-stated" },
  };
  const rankedAs = (owner: string, repo: string): RankingOutcome => ({
    source,
    status: "ranked",
    entry: {
      metrics: [{ kind: "rank", rank: 1, scope: { kind: "global", label: "All" } }],
      asOf: "2026-12-26",
      listedAs: { owner, repo },
    },
  });
  const typed = { owner: "PALLETS", repo: "Flask" };

  it("uses the first listed spelling of the same repo", () => {
    expect(
      canonicalRepo(typed, [rankedAs("pallets", "flask"), rankedAs("Pallets", "Flask")]),
    ).toEqual({ owner: "pallets", repo: "flask" });
  });

  it("skips listings of another repo and keeps the typed spelling without one", () => {
    expect(canonicalRepo(typed, [rankedAs("evil", "flask")])).toEqual(typed);
    expect(canonicalRepo(typed, [{ source, status: "unranked", checkedAt: "x" }])).toEqual(typed);
    expect(canonicalRepo(typed, [])).toEqual(typed);
  });
});

describe("pageCacheKey", () => {
  it("is the repo path on PUBLIC_ORIGIN plus representation and version, never the query", () => {
    const repo = { owner: "OctoCat", repo: "Hello-World" };
    expect(pageCacheKey("https://gitranking.com", repo, "html")).toBe(
      `https://gitranking.com/OctoCat/Hello-World?as=html&v=${PAGE_CACHE_VERSION}`,
    );
    expect(pageCacheKey("https://gitranking.com/", repo, "json")).toBe(
      `https://gitranking.com/OctoCat/Hello-World?as=json&v=${PAGE_CACHE_VERSION}`,
    );
  });
});
