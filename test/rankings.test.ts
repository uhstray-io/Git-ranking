import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { lookupAll, rankingSources } from "../src/rankings/registry";
import type { RankingSource } from "../src/rankings/types";

const repo = { owner: "octocat", repo: "hello-world" };
const ctx = {
  env,
  fetch: () => Promise.reject(new Error("network disabled in tests")),
};

function fakeSource(id: string, lookup: RankingSource["lookup"]): RankingSource {
  return { id, name: `Source ${id}`, homepage: `https://${id}.example`, lookup };
}

describe("ranking registry", () => {
  it("ships with no real sources yet", () => {
    expect(rankingSources).toEqual([]);
  });

  it("returns no outcomes when there are no sources", async () => {
    await expect(lookupAll(repo, [], ctx)).resolves.toEqual([]);
  });

  it("maps ranked, unranked and failing sources, in order", async () => {
    const sources = [
      fakeSource("a", () => Promise.resolve({ rank: 3, outOf: 100 })),
      fakeSource("b", () => Promise.resolve(null)),
      fakeSource("c", () => Promise.reject(new Error("boom"))),
    ];

    const outcomes = await lookupAll(repo, sources, ctx);

    expect(outcomes).toEqual([
      {
        source: { id: "a", name: "Source a", homepage: "https://a.example" },
        status: "ranked",
        entry: { rank: 3, outOf: 100 },
      },
      { source: { id: "b", name: "Source b", homepage: "https://b.example" }, status: "unranked" },
      {
        source: { id: "c", name: "Source c", homepage: "https://c.example" },
        status: "error",
        message: "boom",
      },
    ]);
  });

  it("passes the repo and context to each source", async () => {
    const seen: unknown[] = [];
    const source = fakeSource("spy", (r, c) => {
      seen.push(r, c);
      return Promise.resolve(null);
    });

    await lookupAll(repo, [source], ctx);

    expect(seen).toEqual([repo, ctx]);
  });
});
