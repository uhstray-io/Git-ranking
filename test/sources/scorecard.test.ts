import { describe, expect, it } from "vitest";
import {
  createScorecardSource,
  parseScorecard,
  parseScorecardText,
  projectUrl,
  scorecard,
  SCORECARD_INFO,
  SCORECARD_TTL_SECONDS,
  viewerUrl,
} from "../../src/rankings/sources/scorecard";
import notScored from "../fixtures/scorecard/not-scored.json";
import scoredTimestamp from "../fixtures/scorecard/scored-timestamp.json";
import scored from "../fixtures/scorecard/scored.json";
import { brokenCache, MemoryCache, replay, stubFetch, type Recording } from "../support";
import { context, describeCommonFailures, failure, NOW } from "./common";

const facebookReact = { owner: "facebook", repo: "react" };

function answering(recording: Recording) {
  return stubFetch(() => replay(recording));
}

describe("OpenSSF Scorecard: parsing recorded answers", () => {
  it("reads the score, the date and Scorecard's name", () => {
    expect(parseScorecardText(scored.response.body)).toEqual({
      repo: facebookReact,
      score: 7.3,
      date: "2026-12-14",
    });
    expect(parseScorecardText(scoredTimestamp.response.body)).toEqual({
      repo: { owner: "microsoft", repo: "TypeScript" },
      score: 7,
      date: "2026-12-24T15:23:51Z",
    });
  });

  it.each([
    ["not JSON", "<html>"],
    ["no score", JSON.stringify({ date: "2026-12-14", repo: { name: "github.com/a/b" } })],
    [
      "score above 10",
      JSON.stringify({ date: "2026-12-14", score: 11, repo: { name: "github.com/a/b" } }),
    ],
    [
      "negative score",
      JSON.stringify({ date: "2026-12-14", score: -1, repo: { name: "github.com/a/b" } }),
    ],
    ["bad date", JSON.stringify({ date: "soon", score: 5, repo: { name: "github.com/a/b" } })],
    [
      "other host",
      JSON.stringify({ date: "2026-12-14", score: 5, repo: { name: "gitlab.com/a/b" } }),
    ],
    ["bad name", JSON.stringify({ date: "2026-12-14", score: 5, repo: { name: "github.com/a" } })],
  ])("rejects %s", (_, text) => {
    expect(parseScorecardText(text)).toBeNull();
  });

  it("ignores fields it does not read", () => {
    expect(
      parseScorecard({ date: "2026-12-14", score: 0, repo: { name: "github.com/a/b" }, x: 1 }),
    ).toEqual({ repo: { owner: "a", repo: "b" }, score: 0, date: "2026-12-14" });
  });

  it("asks in the exact spelling and links the viewer", () => {
    expect(projectUrl({ owner: "microsoft", repo: "TypeScript" })).toBe(
      scoredTimestamp.request.url,
    );
    expect(viewerUrl(facebookReact)).toBe(
      "https://scorecard.dev/viewer/?uri=github.com/facebook/react",
    );
  });

  it("declares its license, attribution and weekly cadence", () => {
    expect(SCORECARD_INFO).toMatchObject({
      id: "openssf-scorecard",
      license: { kind: "license", name: "CDLA-Permissive-2.0" },
      attribution: "Data from OpenSSF Scorecard (api.scorecard.dev), CDLA-Permissive-2.0",
      cadence: { every: 1, unit: "week" },
    });
  });
});

describe("OpenSSF Scorecard: lookup over a stubbed network", () => {
  it("a 200: a score out of 10, dated by the scan, linked to the viewer", async () => {
    const { fetch, calls } = answering(scored);
    expect(await scorecard.lookup(facebookReact, context(fetch))).toEqual({
      status: "ranked",
      entry: {
        metrics: [{ kind: "score", value: 7.3, max: 10, label: "Scorecard score" }],
        entryUrl: "https://scorecard.dev/viewer/?uri=github.com/facebook/react",
        asOf: "2026-12-14",
        note: "A score for security practices (automated checks), not a position in a ranking.",
        listedAs: facebookReact,
      },
    });
    expect(calls).toHaveLength(1);
    expect(new Headers(calls[0]?.init?.headers).get("accept")).toBe("application/json");
  });

  it("a renamed repo Scorecard files under its old name is not listed (one request)", async () => {
    const { fetch, calls } = answering(notScored);
    expect(await scorecard.lookup({ owner: "react", repo: "react" }, context(fetch))).toEqual({
      status: "unranked",
      checkedAt: NOW,
    });
    expect(calls.map((c) => c.url)).toEqual([
      "https://api.scorecard.dev/projects/github.com/react/react",
    ]);
  });

  it("a malformed 200 is unavailable", async () => {
    const { fetch } = stubFetch(() => new Response('{"score":"high"}', { status: 200 }));
    expect(await failure(scorecard.lookup(facebookReact, context(fetch)))).toBe(
      "OpenSSF Scorecard gave an answer Git Ranking could not read.",
    );
  });

  it("an oversized answer is unavailable", async () => {
    const { fetch } = stubFetch(
      () => new Response(`{"x":"${"a".repeat(1024 * 1024)}"}`, { status: 200 }),
    );
    expect(await failure(scorecard.lookup(facebookReact, context(fetch)))).toBe(
      "OpenSSF Scorecard gave an answer Git Ranking could not read.",
    );
  });
});

describe("OpenSSF Scorecard: edge cache", () => {
  it("keeps only the fields it uses, for a day", async () => {
    const cache = new MemoryCache();
    await scorecard.lookup(facebookReact, context(answering(scored).fetch, cache));
    const key = scored.request.url;
    expect(cache.puts).toEqual([key]);
    expect(cache.cacheControl(key)).toBe(`max-age=${String(SCORECARD_TTL_SECONDS)}`);
    expect(JSON.parse(cache.entries.get(key)?.body ?? "")).toEqual({
      date: "2026-12-14",
      repo: { name: "github.com/facebook/react" },
      score: 7.3,
    });
    const { fetch, calls } = stubFetch(() => new Response(null, { status: 599 }));
    const again = await scorecard.lookup(facebookReact, context(fetch, cache));
    expect(calls).toEqual([]);
    expect(again).toMatchObject({ status: "ranked", entry: { asOf: "2026-12-14" } });
  });

  it("keeps a 404 for a day too", async () => {
    const cache = new MemoryCache();
    await scorecard.lookup(
      { owner: "react", repo: "react" },
      context(answering(notScored).fetch, cache),
    );
    expect(cache.cacheControl(notScored.request.url)).toBe(
      `max-age=${String(SCORECARD_TTL_SECONDS)}`,
    );
  });

  it("never caches a malformed answer, and works with a broken cache", async () => {
    const cache = new MemoryCache();
    const { fetch } = stubFetch(() => new Response("{}", { status: 200 }));
    await failure(scorecard.lookup(facebookReact, context(fetch, cache)));
    expect(cache.puts).toEqual([]);
    expect(
      (await scorecard.lookup(facebookReact, context(answering(scored).fetch, brokenCache))).status,
    ).toBe("ranked");
  });
});

describeCommonFailures({
  source: scorecard,
  withTimeout: (timeoutMs) => createScorecardSource({ timeoutMs }),
  repo: facebookReact,
  method: "GET",
});
