import { describe, expect, it } from "vitest";
import { PRESENCE_TTL_SECONDS } from "../../src/rankings/cache";
import {
  createStarHistorySource,
  HEAD_BYTES,
  isNotFoundTitle,
  listedName,
  pageUrl,
  STAR_HISTORY_INFO,
  starHistory,
  titleOf,
} from "../../src/rankings/sources/starhistory";
import listed from "../fixtures/star-history/listed.json";
import listedCasing from "../fixtures/star-history/listed-casing.json";
import notFound from "../fixtures/star-history/not-found.json";
import softNotFound from "../fixtures/star-history/soft-404.json";
import { brokenCache, MemoryCache, replay, stubFetch, type Recording } from "../support";
import { context, describeCommonFailures, failure, NOW } from "./common";

const react = { owner: "react", repo: "react" };

function answering(recording: Recording) {
  return stubFetch(() => replay(recording));
}

describe("Star History: parsing recorded pages", () => {
  it("reads the title of a listed page and the soft 404", () => {
    expect(titleOf(listed.response.body)).toBe("react/react - 251.6k Stars · Global Rank #22");
    expect(titleOf(softNotFound.response.body)).toBe("404 — Star History");
    expect(isNotFoundTitle("404 — Star History")).toBe(true);
    expect(isNotFoundTitle("react/react - 251.6k Stars · Global Rank #22")).toBe(false);
    expect(titleOf("<html><head></head>")).toBeNull();
  });

  it("reads the listed spelling from the title", () => {
    expect(listedName("microsoft/TypeScript - 112.2k Stars · Global Rank #124")).toEqual({
      owner: "microsoft",
      repo: "TypeScript",
    });
    expect(listedName("404 — Star History")).toBeUndefined();
    expect(listedName("not a repo - x")).toBeUndefined();
  });

  it("asks lowercased, with the trailing slash", () => {
    expect(pageUrl({ owner: "Microsoft", repo: "TypeScript" })).toBe(
      "https://www.star-history.com/microsoft/typescript/",
    );
    expect(pageUrl(react)).toBe(listed.request.url);
  });

  it("declares presence only, with no license claimed", () => {
    expect(STAR_HISTORY_INFO).toMatchObject({
      id: "star-history",
      license: { kind: "not-stated" },
    });
    expect(STAR_HISTORY_INFO).not.toHaveProperty("cadence");
  });
});

describe("Star History: lookup over a stubbed network", () => {
  it("a page: listed, presence only, never the rank number", async () => {
    const cache = new MemoryCache();
    const { fetch, calls } = answering(listed);
    const result = await starHistory.lookup(react, context(fetch, cache));
    expect(calls.map((c) => c.url)).toEqual(["https://www.star-history.com/react/react/"]);
    expect(result).toEqual({
      status: "ranked",
      entry: {
        metrics: [
          {
            kind: "membership",
            count: 1,
            noun: "Star History pages",
            items: [],
            presence: "Has a Star History page",
          },
        ],
        entryUrl: "https://www.star-history.com/react/react/",
        asOf: NOW,
        note: "Git Ranking checks only that the page exists; its chart and rank are on Star History.",
        listedAs: react,
      },
    });
    expect(JSON.stringify(result)).not.toContain("#22");
    expect(JSON.stringify(result)).not.toContain("Rank #");
  });

  it("asks lowercased and keeps Star History's casing", async () => {
    const { fetch, calls } = answering(listedCasing);
    const result = await starHistory.lookup(
      { owner: "microsoft", repo: "TypeScript" },
      context(fetch),
    );
    expect(calls[0]?.url).toBe("https://www.star-history.com/microsoft/typescript/");
    expect(result).toMatchObject({
      status: "ranked",
      entry: { listedAs: { owner: "microsoft", repo: "TypeScript" } },
    });
  });

  it("a soft 404 (200 with the 404 title) is not listed", async () => {
    const result = await starHistory.lookup(
      { owner: "octocat", repo: "Spoon-Knife" },
      context(answering(softNotFound).fetch),
    );
    expect(result).toEqual({ status: "unranked", checkedAt: NOW });
  });

  it("a real 404 is not listed", async () => {
    const result = await starHistory.lookup(
      { owner: "octocat", repo: "gr-definitely-not-a-repo-xyz" },
      context(answering(notFound).fetch),
    );
    expect(result).toEqual({ status: "unranked", checkedAt: NOW });
  });

  it("a 200 without a title in the first bytes is unreadable", async () => {
    const page = `<html><head>${"<meta>".repeat(HEAD_BYTES)}<title>late</title>`;
    const { fetch } = stubFetch(() => new Response(page, { status: 200 }));
    expect(await failure(starHistory.lookup(react, context(fetch)))).toBe(
      "Star History gave an answer Git Ranking could not read.",
    );
  });

  it("reads only the head of the page and cancels the rest", async () => {
    let pulled = 0;
    let cancelled = false;
    const encoder = new TextEncoder();
    const head = encoder.encode(listed.response.body);
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(pulled === 1 ? head : encoder.encode("<p>more</p>".repeat(1000)));
      },
      cancel() {
        cancelled = true;
      },
    });
    const { fetch } = stubFetch(() => new Response(stream, { status: 200 }));
    expect((await starHistory.lookup(react, context(fetch))).status).toBe("ranked");
    expect(pulled).toBeLessThanOrEqual(2);
    expect(cancelled).toBe(true);
  });
});

describe("Star History: edge cache", () => {
  it("keeps a page and a not-listed answer for a day, whatever max-age=0 says", async () => {
    for (const recording of [listed, softNotFound, notFound]) {
      const cache = new MemoryCache();
      const [, owner = "", repo = ""] = new URL(recording.request.url).pathname.split("/");
      const url = pageUrl({ owner, repo });
      await starHistory.lookup({ owner, repo }, context(answering(recording).fetch, cache));
      expect(cache.puts).toEqual([url]);
      expect(cache.cacheControl(url)).toBe(`max-age=${String(PRESENCE_TTL_SECONDS)}`);
    }
  });

  it("answers from the cache without the network, keeping the first check time", async () => {
    const cache = new MemoryCache();
    await starHistory.lookup(react, context(answering(listed).fetch, cache));
    const { fetch, calls } = stubFetch(() => new Response("", { status: 599 }));
    const again = await starHistory.lookup(react, context(fetch, cache, "2026-12-26T18:00:00Z"));
    expect(calls).toEqual([]);
    expect(again).toMatchObject({ status: "ranked", entry: { asOf: NOW, listedAs: react } });
  });

  it("still works when the cache fails", async () => {
    const result = await starHistory.lookup(react, context(answering(listed).fetch, brokenCache));
    expect(result.status).toBe("ranked");
  });
});

describeCommonFailures({
  source: starHistory,
  withTimeout: (timeoutMs) => createStarHistorySource({ timeoutMs }),
  repo: react,
  method: "GET",
});
