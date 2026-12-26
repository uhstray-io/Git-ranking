import { describe, expect, it } from "vitest";
import { PRESENCE_TTL_SECONDS } from "../../src/rankings/cache";
import {
  createLibHuntSource,
  LIBHUNT_INFO,
  libHunt,
  pageUrl,
} from "../../src/rankings/sources/libhunt";
import notTracked from "../fixtures/libhunt/not-tracked.json";
import trackedNewName from "../fixtures/libhunt/tracked-new-name.json";
import tracked from "../fixtures/libhunt/tracked.json";
import { brokenCache, MemoryCache, replay, stubFetch, type Recording } from "../support";
import { context, describeCommonFailures, NOW } from "./common";

const react = { owner: "facebook", repo: "react" };

function answering(recording: Recording) {
  return stubFetch(() => replay(recording));
}

describe("LibHunt: source facts", () => {
  it("credits CC BY-SA 4.0 with an attribution line", () => {
    expect(LIBHUNT_INFO).toMatchObject({
      id: "libhunt",
      license: { kind: "license", name: "CC BY-SA 4.0" },
      attribution: "Listing from LibHunt (libhunt.com), CC BY-SA 4.0",
    });
  });

  it("links the repo's page as typed", () => {
    expect(pageUrl(react)).toBe("https://www.libhunt.com/r/facebook/react");
  });
});

describe("LibHunt: lookup over a stubbed network", () => {
  it("a 200 to HEAD: tracked, presence only, linked", async () => {
    const { fetch, calls } = answering(tracked);
    const result = await libHunt.lookup(react, context(fetch));
    expect(calls.map((c) => [c.url, c.init?.method])).toEqual([
      ["https://www.libhunt.com/r/facebook/react", "HEAD"],
    ]);
    expect(result).toEqual({
      status: "ranked",
      entry: {
        metrics: [
          {
            kind: "membership",
            count: 1,
            noun: "LibHunt pages",
            items: [],
            presence: "Tracked on LibHunt",
          },
        ],
        entryUrl: "https://www.libhunt.com/r/facebook/react",
        asOf: NOW,
        note: "Tracked means LibHunt has a page for it, not that it ranks it.",
      },
    });
  });

  it("a renamed repo is tracked under its current name too", async () => {
    const result = await libHunt.lookup(
      { owner: "react", repo: "react" },
      context(answering(trackedNewName).fetch),
    );
    expect(result).toMatchObject({
      status: "ranked",
      entry: { entryUrl: "https://www.libhunt.com/r/react/react" },
    });
  });

  it("a 404: not listed", async () => {
    const result = await libHunt.lookup(
      { owner: "octocat", repo: "gr-definitely-not-a-repo-xyz" },
      context(answering(notTracked).fetch),
    );
    expect(result).toEqual({ status: "unranked", checkedAt: NOW });
  });
});

describe("LibHunt: edge cache", () => {
  it("keeps tracked and not-listed answers for a day, one entry whatever the casing", async () => {
    const cache = new MemoryCache();
    await libHunt.lookup(
      { owner: "Facebook", repo: "React" },
      context(answering(tracked).fetch, cache),
    );
    const key = "https://www.libhunt.com/r/facebook/react";
    expect(cache.puts).toEqual([key]);
    expect(cache.cacheControl(key)).toBe(`max-age=${String(PRESENCE_TTL_SECONDS)}`);

    const { fetch, calls } = stubFetch(() => new Response(null, { status: 599 }));
    const again = await libHunt.lookup(react, context(fetch, cache, "2026-12-26T20:00:00Z"));
    expect(calls).toEqual([]);
    expect(again).toMatchObject({ status: "ranked", entry: { asOf: NOW } });

    const misses = new MemoryCache();
    await libHunt.lookup(
      { owner: "octocat", repo: "gr-definitely-not-a-repo-xyz" },
      context(answering(notTracked).fetch, misses),
    );
    expect(misses.puts).toHaveLength(1);
  });

  it("still works when the cache fails", async () => {
    expect(
      (await libHunt.lookup(react, context(answering(tracked).fetch, brokenCache))).status,
    ).toBe("ranked");
  });
});

describeCommonFailures({
  source: libHunt,
  withTimeout: (timeoutMs) => createLibHuntSource({ timeoutMs }),
  repo: react,
  method: "HEAD",
});
