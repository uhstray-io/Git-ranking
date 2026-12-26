import { describe, expect, it } from "vitest";
import { canonicalRepo, classify, EDGE_TTL, policyFor, REDIRECT_POLICY } from "../src/outcome";
import { PAGE_CACHE_VERSION, pageCacheKey } from "../src/page-cache";
import type { RankingOutcome, RankingSourceInfo } from "../src/rankings/types";

type Status = "ranked" | "unranked" | "pending" | "error";
const of = (...statuses: Status[]) => statuses.map((status) => ({ status }));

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

  it("uses the plan's TTLs", () => {
    expect(EDGE_TTL).toEqual({
      ranked: 1800,
      notRanked: 3600,
      partial: 60,
      notFound: 3600,
      redirect: 86_400,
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
