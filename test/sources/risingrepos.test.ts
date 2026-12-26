import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_TTL_SECONDS,
  MAX_TTL_SECONDS,
  ttlFromCacheControl,
} from "../../src/rankings/cache";
import { SourceUnavailableError } from "../../src/rankings/errors";
import { lookupAll, rankingSources } from "../../src/rankings/registry";
import {
  checkAnswerShape,
  createRisingReposSource,
  entryUrl,
  parseRepoAnswer,
  parseRepoAnswerText,
  repoAnswerUrl,
  REQUIRED_FIELDS,
  risingRepos,
  toEntry,
  userAgent,
} from "../../src/rankings/sources/risingrepos";
import type { RankingLookupContext, ResponseCache } from "../../src/rankings/types";
import {
  brokenCache,
  failingFetch,
  fixedClock,
  hangingFetch,
  MemoryCache,
  noFetch,
  RECORDINGS,
  replay,
  stubFetch,
} from "../support";

const NOW = "2026-12-26T04:00:00.000Z";
const LATER = "2026-12-26T04:30:00.000Z";
const flask = { owner: "pallets", repo: "flask" };

function context(fetchImpl: typeof fetch, cache: ResponseCache = new MemoryCache(), now = NOW) {
  return { env, fetch: fetchImpl, cache, now: fixedClock(now) } satisfies RankingLookupContext;
}

/** The message a lookup rejects with. */
async function failure(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(SourceUnavailableError);
    return (error as Error).message;
  }
  throw new Error("expected the lookup to fail");
}

describe("Rising Repos: parsing recorded answers", () => {
  it("reads a repo on one board", () => {
    expect(parseRepoAnswerText(RECORDINGS.onBoardSingle.response.body)).toEqual({
      fullName: "pallets/flask",
      history: [{ day: "2026-09-11", rank: 179 }],
      best: { day: "2026-09-11", rank: 179 },
      latest: { day: "2026-09-11", rank: 179 },
    });
  });

  it("reads the best rank (first day at it) and the latest board from a history", () => {
    const repo = parseRepoAnswerText(RECORDINGS.onBoardHistory.response.body);
    expect(repo?.best).toEqual({ day: "2026-10-04", rank: 52 });
    expect(repo?.latest).toEqual({ day: "2026-10-29", rank: 205 });
    expect(repo?.history).toHaveLength(2);
  });

  it("keeps the listed spelling when asked in another case", () => {
    expect(parseRepoAnswerText(RECORDINGS.oddCasing.response.body)?.fullName).toBe("pallets/flask");
  });

  it("rejects the 404 Markdown body and malformed JSON", () => {
    expect(parseRepoAnswerText(RECORDINGS.notOnBoard.response.body)).toBeNull();
    expect(parseRepoAnswerText("{not json")).toBeNull();
    expect(parseRepoAnswerText("")).toBeNull();
    expect(parseRepoAnswerText("null")).toBeNull();
    expect(parseRepoAnswerText("[]")).toBeNull();
  });

  it("ignores unexpected fields", () => {
    const json: unknown = JSON.parse(RECORDINGS.onBoardTop.response.body);
    const extended = {
      ...(json as object),
      format: 2,
      surprise: { nested: [1, 2, 3] },
      repository: {
        ...(json as { repository: object }).repository,
        new_field: "x",
        history: [{ board_day: "2026-12-25", rank: 1, extra: true }],
      },
    };
    expect(parseRepoAnswer(extended)).toMatchObject({
      fullName: "PycKamil/skyfall",
      best: { day: "2026-12-25", rank: 1 },
    });
  });

  it("skips invalid history entries and falls back to last_board_day/last_rank", () => {
    const answer = {
      repository: {
        full_name: "a/b",
        last_board_day: "2026-12-01",
        last_rank: 9,
        history: [
          { board_day: "2026-13-01", rank: 1 },
          { board_day: "2026-11-30", rank: 0 },
          { board_day: "2026-11-29", rank: 2.5 },
          { board_day: "2026-11-28", rank: "3" },
          "nope",
          null,
        ],
      },
    };
    expect(parseRepoAnswer(answer)).toEqual({
      fullName: "a/b",
      history: [{ day: "2026-12-01", rank: 9 }],
      best: { day: "2026-12-01", rank: 9 },
      latest: { day: "2026-12-01", rank: 9 },
    });
  });

  it("sorts history by day and takes the first day at the best rank", () => {
    const answer = {
      repository: {
        full_name: "a/b",
        history: [
          { board_day: "2026-12-03", rank: 4 },
          { board_day: "2026-12-01", rank: 4 },
          { board_day: "2026-12-02", rank: 10 },
        ],
      },
    };
    const repo = parseRepoAnswer(answer);
    expect(repo?.best).toEqual({ day: "2026-12-01", rank: 4 });
    expect(repo?.latest).toEqual({ day: "2026-12-03", rank: 4 });
  });

  it.each([
    ["no repository", { format: 1 }],
    ["repository not an object", { repository: "pallets/flask" }],
    ["missing full_name", { repository: { history: [{ board_day: "2026-12-01", rank: 1 }] } }],
    [
      "bad full_name",
      { repository: { full_name: "<script>/x", last_board_day: "2026-12-01", last_rank: 1 } },
    ],
    [
      "full_name with 3 parts",
      { repository: { full_name: "a/b/c", last_board_day: "2026-12-01", last_rank: 1 } },
    ],
    ["no valid board day", { repository: { full_name: "a/b", history: [] } }],
    ["history not an array", { repository: { full_name: "a/b", history: {} } }],
  ])("rejects an answer with %s", (_, answer) => {
    expect(parseRepoAnswer(answer)).toBeNull();
  });
});

describe("Rising Repos: required-field check used by the live contract", () => {
  /** A recorded on-board answer as a plain object, ready to modify. */
  function recorded(): { repository: Record<string, unknown> } & Record<string, unknown> {
    return JSON.parse(RECORDINGS.onBoardHistory.response.body) as {
      repository: Record<string, unknown>;
    };
  }

  it("lists every field the parser reads", () => {
    expect(REQUIRED_FIELDS.map((f) => f.path)).toEqual([
      "repository",
      "repository.full_name",
      "repository.last_board_day",
      "repository.last_rank",
      "repository.history",
      "repository.history[]",
      "repository.history[].board_day",
      "repository.history[].rank",
    ]);
  });

  it.each([
    ["on-board-single", RECORDINGS.onBoardSingle],
    ["on-board-history", RECORDINGS.onBoardHistory],
    ["on-board-top", RECORDINGS.onBoardTop],
    ["odd-casing", RECORDINGS.oddCasing],
  ])("accepts the recorded %s answer", (_, recording) => {
    expect(checkAnswerShape(JSON.parse(recording.response.body))).toEqual([]);
  });

  it("ignores fields Git Ranking does not read", () => {
    const answer = recorded();
    const history = answer.repository.history as Record<string, unknown>[];
    const extended = {
      ...answer,
      format: 2,
      brand_new: { nested: [1, 2, 3] },
      repository: {
        ...answer.repository,
        topics: ["x"],
        history: history.map((d) => ({ ...d, stars_gained: 12 })),
      },
    };
    expect(checkAnswerShape(extended)).toEqual([]);
  });

  it.each([
    ["full_name", "repository.full_name: missing (expected"],
    ["last_board_day", "repository.last_board_day: missing (expected"],
    ["last_rank", "repository.last_rank: missing (expected"],
    ["history", "repository.history: missing (expected"],
  ])("names a missing repository.%s", (key, message) => {
    const answer = recorded();
    answer.repository = Object.fromEntries(
      Object.entries(answer.repository).filter(([k]) => k !== key),
    );
    const problems = checkAnswerShape(answer);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(message);
  });

  it("names a missing or mistyped history field with its index", () => {
    const answer = recorded();
    answer.repository.history = [
      { board_day: "2026-10-04", rank: 52 },
      { board_day: "2026-10-29", rank: "205" },
      { rank: 3 },
      { board_day: "04/10/2026", rank: 0 },
    ];
    expect(checkAnswerShape(answer)).toEqual([
      "repository.history[2].board_day: missing (expected a YYYY-MM-DD date string)",
      'repository.history[3].board_day: expected a YYYY-MM-DD date string, got string "04/10/2026"',
      'repository.history[1].rank: expected an integer >= 1, got string "205"',
      "repository.history[3].rank: expected an integer >= 1, got number 0",
    ]);
  });

  it.each([
    ["full_name a number", "full_name", 42, "repository.full_name: expected"],
    ["last_rank a float", "last_rank", 2.5, "repository.last_rank: expected an integer >= 1"],
    ["history an object", "history", {}, "repository.history: expected a non-empty array"],
    ["history empty", "history", [], "repository.history: expected a non-empty array"],
    ["history items not objects", "history", ["x"], "repository.history[0]: expected an object"],
  ])("rejects %s", (_, key, value, message) => {
    const answer = recorded();
    answer.repository[key] = value;
    const problems = checkAnswerShape(answer);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(message);
  });

  it("rejects a body that is not an object or has no repository", () => {
    expect(checkAnswerShape([])).toEqual(["answer: expected a JSON object, got array []"]);
    expect(checkAnswerShape({ format: 1 })).toEqual(["repository: missing (expected an object)"]);
  });
});

describe("Rising Repos: mapping to metrics", () => {
  it("shows the best rank, the latest rank when it differs, and the board-day count", () => {
    const repo = parseRepoAnswerText(RECORDINGS.onBoardHistory.response.body);
    if (repo === null) throw new Error("fixture did not parse");
    expect(toEntry(repo, NOW)).toEqual({
      metrics: [
        {
          kind: "rank",
          rank: 52,
          scope: { kind: "period", label: "Best daily board · Oct 4, 2026" },
        },
        {
          kind: "rank",
          rank: 205,
          scope: { kind: "period", label: "Latest board · Oct 29, 2026" },
        },
        { kind: "count", value: 2, label: "days on a board" },
      ],
      entryUrl: "https://risingrepos.com/api/go/datalab-to/lift",
      asOf: NOW,
      note: "A rank is a position on one day's board of repositories gaining stars faster than their own pace predicts, not a ranking by total stars. First on a board Oct 4, 2026.",
      listedAs: { owner: "datalab-to", repo: "lift" },
    });
  });

  it("omits the latest rank when the best day is the latest", () => {
    const repo = parseRepoAnswerText(RECORDINGS.onBoardTop.response.body);
    if (repo === null) throw new Error("fixture did not parse");
    expect(toEntry(repo, NOW).metrics).toEqual([
      {
        kind: "rank",
        rank: 1,
        scope: { kind: "period", label: "Best daily board · Dec 25, 2026" },
      },
      { kind: "count", value: 1, label: "day on a board" },
    ]);
  });

  it("builds the request and entry URLs", () => {
    expect(repoAnswerUrl({ owner: "PALLETS", repo: "Flask" })).toBe(
      "https://risingrepos.com/api/repo/pallets/flask?format=json",
    );
    expect(repoAnswerUrl({ owner: "vercel", repo: "next.js" })).toBe(
      "https://risingrepos.com/api/repo/vercel/next.js?format=json",
    );
    expect(entryUrl("PycKamil/skyfall")).toBe("https://risingrepos.com/api/go/PycKamil/skyfall");
  });

  it("declares its license, attribution and cadence", () => {
    expect(risingRepos).toMatchObject({
      id: "risingrepos",
      name: "Rising Repos",
      homepage: "https://risingrepos.com/",
      license: { kind: "not-stated" },
      attribution: "Data from Rising Repos",
      cadence: { every: 1, unit: "day" },
    });
    expect(rankingSources).toContain(risingRepos);
  });
});

describe("Rising Repos: lookup over a stubbed network", () => {
  it("names the site from PUBLIC_ORIGIN in its User-Agent", () => {
    expect(userAgent("https://gitranking.com")).toBe("GitRanking/0.1 (+https://gitranking.com)");
    expect(userAgent("https://example.test/")).toBe("GitRanking/0.1 (+https://example.test)");
  });

  it("sends one identified JSON request with a timeout signal", async () => {
    const { fetch, calls } = stubFetch(() => replay(RECORDINGS.onBoardSingle));
    const result = await risingRepos.lookup(flask, context(fetch));
    expect(result.status).toBe("ranked");
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe("https://risingrepos.com/api/repo/pallets/flask?format=json");
    const headers = new Headers(call?.init?.headers);
    expect(headers.get("user-agent")).toBe(userAgent(env.PUBLIC_ORIGIN));
    expect(headers.get("user-agent")).toBe(
      `GitRanking/0.1 (+${new URL(env.PUBLIC_ORIGIN).origin})`,
    );
    expect(headers.get("accept")).toBe("application/json");
    expect(call?.init?.signal).toBeInstanceOf(AbortSignal);
    expect(call?.init?.redirect).toBe("manual");
  });

  it("asks in lowercase whatever case the visitor typed", async () => {
    const { fetch, calls } = stubFetch(() => replay(RECORDINGS.oddCasing));
    const result = await risingRepos.lookup({ owner: "PALLETS", repo: "Flask" }, context(fetch));
    expect(calls[0]?.url).toBe("https://risingrepos.com/api/repo/pallets/flask?format=json");
    expect(result).toMatchObject({
      status: "ranked",
      entry: {
        entryUrl: "https://risingrepos.com/api/go/pallets/flask",
        asOf: NOW,
        listedAs: { owner: "pallets", repo: "flask" },
      },
    });
  });

  it("maps a 404 to not ranked, checked now", async () => {
    const { fetch } = stubFetch(() => replay(RECORDINGS.notOnBoard));
    await expect(
      risingRepos.lookup({ owner: "octocat", repo: "hello-world" }, context(fetch)),
    ).resolves.toEqual({ status: "unranked", checkedAt: NOW });
  });

  it.each([
    [403, "Rising Repos refused the request (HTTP 403)."],
    [429, "Rising Repos is limiting requests right now (HTTP 429)."],
    [500, "Rising Repos is having trouble right now (HTTP 500)."],
    [503, "Rising Repos is having trouble right now (HTTP 503)."],
    [302, "Rising Repos gave an unexpected answer (HTTP 302)."],
    [400, "Rising Repos gave an unexpected answer (HTTP 400)."],
  ])("reports HTTP %i as unavailable", async (status, message) => {
    const { fetch } = stubFetch(() => new Response("<html>challenge</html>", { status }));
    expect(await failure(risingRepos.lookup(flask, context(fetch)))).toBe(message);
  });

  it("reports malformed JSON and unexpected shapes as unavailable", async () => {
    for (const body of ["{oops", '{"repository":{"full_name":"pallets/flask"}}', "<html>"]) {
      const { fetch } = stubFetch(() => new Response(body, { status: 200 }));
      expect(await failure(risingRepos.lookup(flask, context(fetch)))).toBe(
        "Rising Repos gave an answer Git Ranking could not read.",
      );
    }
  });

  it("reports a network failure as unavailable", async () => {
    expect(await failure(risingRepos.lookup(flask, context(failingFetch())))).toBe(
      "Rising Repos could not be reached right now.",
    );
  });

  it("gives up after the timeout", async () => {
    const source = createRisingReposSource({ timeoutMs: 20 });
    const started = Date.now();
    expect(await failure(source.lookup(flask, context(hangingFetch())))).toBe(
      "Rising Repos did not answer in time.",
    );
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("isolates failures in the registry with the visitor-facing reason", async () => {
    const { fetch } = stubFetch(() => new Response("", { status: 403 }));
    const [outcome] = await lookupAll(flask, [risingRepos], context(fetch));
    expect(outcome).toMatchObject({
      status: "error",
      message: "Rising Repos refused the request (HTTP 403).",
      source: { id: "risingrepos", measured: risingRepos.measured },
    });
  });
});

describe("Rising Repos: edge cache", () => {
  const key = "https://risingrepos.com/api/repo/pallets/flask?format=json";

  it("stores a ranked answer for an hour when upstream sends no Cache-Control", async () => {
    const cache = new MemoryCache();
    const { fetch, calls } = stubFetch(() => replay(RECORDINGS.onBoardSingle));
    const first = await risingRepos.lookup(flask, context(fetch, cache, NOW));
    expect(cache.puts).toEqual([key]);
    expect(cache.cacheControl(key)).toBe(`max-age=${String(DEFAULT_TTL_SECONDS)}`);

    // A hit: no second request, and the data keeps the time it was fetched.
    const second = await risingRepos.lookup(
      { owner: "Pallets", repo: "FLASK" },
      context(fetch, cache, LATER),
    );
    expect(calls).toHaveLength(1);
    expect(second).toEqual(first);
    expect(second).toMatchObject({ entry: { asOf: NOW } });
  });

  it("stores a not-ranked answer and keeps its checked time", async () => {
    const cache = new MemoryCache();
    const { fetch, calls } = stubFetch(() => replay(RECORDINGS.notOnBoard));
    const repo = { owner: "octocat", repo: "hello-world" };
    await risingRepos.lookup(repo, context(fetch, cache, NOW));
    const hit = await risingRepos.lookup(repo, context(fetch, cache, LATER));
    expect(calls).toHaveLength(1);
    expect(hit).toEqual({ status: "unranked", checkedAt: NOW });
  });

  it("takes the TTL from upstream Cache-Control", async () => {
    const cache = new MemoryCache();
    const { fetch } = stubFetch(() =>
      replay(RECORDINGS.onBoardSingle, { "cache-control": "public, max-age=600" }),
    );
    await risingRepos.lookup(flask, context(fetch, cache));
    expect(cache.cacheControl(key)).toBe("max-age=600");
  });

  it("does not store an answer upstream marks no-store", async () => {
    const cache = new MemoryCache();
    const { fetch } = stubFetch(() =>
      replay(RECORDINGS.onBoardSingle, { "cache-control": "no-store" }),
    );
    await expect(risingRepos.lookup(flask, context(fetch, cache))).resolves.toMatchObject({
      status: "ranked",
    });
    expect(cache.puts).toEqual([]);
  });

  it.each([
    ["HTTP 500", () => new Response("", { status: 500 })],
    ["HTTP 403", () => new Response("", { status: 403 })],
    ["malformed JSON", () => new Response("{", { status: 200 })],
  ])("never stores an error (%s)", async (_, respond) => {
    const cache = new MemoryCache();
    const { fetch, calls } = stubFetch(respond);
    await expect(risingRepos.lookup(flask, context(fetch, cache))).rejects.toThrow();
    await expect(risingRepos.lookup(flask, context(fetch, cache))).rejects.toThrow();
    expect(cache.puts).toEqual([]);
    expect(calls).toHaveLength(2);
  });

  it("never stores a network failure or timeout", async () => {
    const cache = new MemoryCache();
    await expect(risingRepos.lookup(flask, context(failingFetch(), cache))).rejects.toThrow();
    const quick = createRisingReposSource({ timeoutMs: 10 });
    await expect(quick.lookup(flask, context(hangingFetch(), cache))).rejects.toThrow();
    expect(cache.puts).toEqual([]);
  });

  it("answers from the cache without touching the network", async () => {
    const cache = new MemoryCache();
    const { fetch } = stubFetch(() => replay(RECORDINGS.onBoardHistory));
    const repo = { owner: "datalab-to", repo: "lift" };
    await risingRepos.lookup(repo, context(fetch, cache));
    await expect(risingRepos.lookup(repo, context(noFetch(), cache))).resolves.toMatchObject({
      status: "ranked",
      entry: { metrics: [{ rank: 52 }, { rank: 205 }, { value: 2 }] },
    });
  });

  it("still works when the cache itself fails", async () => {
    const { fetch } = stubFetch(() => replay(RECORDINGS.onBoardSingle));
    await expect(risingRepos.lookup(flask, context(fetch, brokenCache))).resolves.toMatchObject({
      status: "ranked",
    });
  });

  it("ignores a cache entry without its metadata", async () => {
    const cache = new MemoryCache();
    cache.entries.set(key, { body: "junk", init: { status: 200 } });
    const { fetch, calls } = stubFetch(() => replay(RECORDINGS.onBoardSingle));
    await expect(risingRepos.lookup(flask, context(fetch, cache))).resolves.toMatchObject({
      status: "ranked",
    });
    expect(calls).toHaveLength(1);
  });
});

describe("ttlFromCacheControl", () => {
  it.each([
    [null, DEFAULT_TTL_SECONDS],
    ["", DEFAULT_TTL_SECONDS],
    ["public", DEFAULT_TTL_SECONDS],
    ["public, max-age=3600", 3600],
    ["max-age=60, s-maxage=120", 120],
    ['max-age="90"', 90],
    ["max-age=abc", DEFAULT_TTL_SECONDS],
    ["max-age=999999999", MAX_TTL_SECONDS],
    ["max-age=0", null],
    ["no-store", null],
    ["no-cache", null],
    ["private, max-age=600", null],
    ["Public, MAX-AGE=30", 30],
  ])("%j -> %j", (header, ttl) => {
    expect(ttlFromCacheControl(header)).toBe(ttl);
  });
});
