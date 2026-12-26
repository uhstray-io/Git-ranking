import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { GENERIC_UNAVAILABLE, SourceUnavailableError } from "../src/rankings/errors";
import { lookupAll, rankingSources, sourceInfo } from "../src/rankings/registry";
import type { RankingEntry, RankingSource } from "../src/rankings/types";
import { fixedClock, MemoryCache, noFetch } from "./support";

const repo = { owner: "octocat", repo: "hello-world" };
const ctx = {
  env,
  fetch: noFetch(),
  cache: new MemoryCache(),
  now: fixedClock("2026-12-26T00:00:00Z"),
};

const entry: RankingEntry = {
  metrics: [{ kind: "rank", rank: 3, outOf: 100, scope: { kind: "global", label: "All" } }],
  asOf: "2026-12-25",
};

function fakeSource(id: string, lookup: RankingSource["lookup"]): RankingSource {
  return {
    id,
    name: `Source ${id}`,
    homepage: `https://${id}.example`,
    measured: `What ${id} measures`,
    license: { kind: "not-stated" },
    lookup,
  };
}

function info(id: string) {
  return {
    id,
    name: `Source ${id}`,
    homepage: `https://${id}.example`,
    measured: `What ${id} measures`,
    license: { kind: "not-stated" },
  };
}

describe("ranking registry", () => {
  it("registers the sources the owner chose", () => {
    expect(rankingSources.map((s) => s.id)).toEqual([
      "risingrepos",
      "evanli-github-ranking",
      "star-history",
      "libhunt",
      "openssf-scorecard",
      "awesome-ecosystems",
    ]);
  });

  it("returns no outcomes when there are no sources", async () => {
    await expect(lookupAll(repo, [], ctx)).resolves.toEqual([]);
  });

  it("maps ranked, unranked, pending and failing sources, in order", async () => {
    const sources = [
      fakeSource("a", () => Promise.resolve({ status: "ranked", entry })),
      fakeSource("b", () =>
        Promise.resolve({ status: "unranked", checkedAt: "2026-12-25T01:00:00Z" }),
      ),
      fakeSource("c", () => Promise.resolve({ status: "pending", note: "Next crawl." })),
      fakeSource("d", () => Promise.reject(new SourceUnavailableError("D is down."))),
    ];

    const outcomes = await lookupAll(repo, sources, ctx);

    expect(outcomes).toEqual([
      { source: info("a"), status: "ranked", entry },
      { source: info("b"), status: "unranked", checkedAt: "2026-12-25T01:00:00Z" },
      { source: info("c"), status: "pending", note: "Next crawl." },
      { source: info("d"), status: "error", message: "D is down." },
    ]);
  });

  it("never shows a source's internal error message", async () => {
    const sources = [
      fakeSource("x", () => Promise.reject(new TypeError("secret internals at line 42"))),
      fakeSource("y", () => Promise.reject(new Error("boom"))),
    ];
    const outcomes = await lookupAll(repo, sources, ctx);
    expect(outcomes.map((o) => (o.status === "error" ? o.message : ""))).toEqual([
      GENERIC_UNAVAILABLE,
      GENERIC_UNAVAILABLE,
    ]);
  });

  it("passes the repo and context to each source", async () => {
    const seen: unknown[] = [];
    const source = fakeSource("spy", (r, c) => {
      seen.push(r, c);
      return Promise.resolve({ status: "unranked", checkedAt: "2026-12-26T00:00:00Z" });
    });

    await lookupAll(repo, [source], ctx);

    expect(seen).toEqual([repo, ctx]);
  });

  it("exposes source metadata without the lookup function", () => {
    const source = {
      ...fakeSource("m", () => Promise.reject(new Error("unused"))),
      cadence: { every: 1, unit: "day" } as const,
    };
    const meta = sourceInfo(source);
    expect(meta).toEqual({ ...info("m"), cadence: { every: 1, unit: "day" } });
    expect(JSON.parse(JSON.stringify(meta))).toEqual(meta);
  });
});

describe("ranking registry deadline", () => {
  const ranked = fakeSource("fast", () => Promise.resolve({ status: "ranked", entry }));
  const hung = fakeSource("slow", () => new Promise(() => undefined));

  it("turns a source still running at the deadline into a timed-out error", async () => {
    let fire = (): void => undefined;
    const deadline = new Promise<void>((resolve) => {
      fire = resolve;
    });
    const pending = lookupAll(repo, [ranked, hung], ctx, { deadline });
    // Let the fast source answer, then hit the deadline.
    await new Promise((resolve) => setTimeout(resolve, 0));
    fire();
    expect(await pending).toEqual([
      { source: info("fast"), status: "ranked", entry },
      { source: info("slow"), status: "error", message: "Source slow did not answer in time." },
    ]);
  });

  it("waits for every source when the deadline never comes", async () => {
    const outcomes = await lookupAll(repo, [ranked], ctx, {
      deadline: new Promise(() => undefined),
    });
    expect(outcomes.map((o) => o.status)).toEqual(["ranked"]);
  });

  it("isolates a source that throws synchronously", async () => {
    const sync = fakeSource("sync", () => {
      throw new Error("not even a promise");
    });
    const [outcome] = await lookupAll(repo, [sync], ctx);
    expect(outcome).toEqual({
      source: info("sync"),
      status: "error",
      message: GENERIC_UNAVAILABLE,
    });
  });
});
