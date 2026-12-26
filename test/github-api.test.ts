/**
 * The GitHub identity client (src/github-api.ts) against recorded answers
 * (test/fixtures/github/): parsing, redirects, the identity cache with ETag revalidation, the
 * budget guard, and the rule that only a definite 404 means "not found". No network.
 */
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  budgetCacheKey,
  BUDGET_LOW_FRACTION,
  BUDGET_STOP_REMAINING,
  budgetFromHeaders,
  budgetMode,
  checkRepositoryShape,
  fetchIdentity,
  GITHUB_API_VERSION,
  IDENTITY_KEEP_SECONDS,
  IDENTITY_TTL,
  identityCacheKey,
  MAX_DESCRIPTION_CHARS,
  parseRepository,
  repoApiUrl,
  resolveRepo,
  safeRedirectTarget,
  usableToken,
  type IdentityContext,
  type RateBudget,
} from "../src/github-api";
import type { ResponseCache } from "../src/rankings/types";
import {
  brokenCache,
  failingFetch,
  fixedClock,
  GITHUB_RECORDINGS as GH,
  hangingFetch,
  MemoryCache,
  noFetch,
  replay,
  stubGitHub,
  withFields,
  type Recording,
} from "./support";

const NOW = "2026-12-26T04:00:00.000Z";
const NOW_S = Date.parse(NOW) / 1000;
/** Made up; tests check it never leaks into the cache. */
const TOKEN = "github_pat_TEST_ONLY_not_a_real_token";

const hello = { owner: "octocat", repo: "Hello-World" };
const react = { owner: "facebook", repo: "react" };
const HELLO_URL = repoApiUrl(hello);
const REACT_URL = repoApiUrl(react);
const REACT_TARGET = "https://api.github.com/repositories/10270250";

function context(
  fetchImpl: typeof fetch,
  cache: ResponseCache = new MemoryCache(),
  now = NOW,
  token: string | undefined = TOKEN,
): IdentityContext {
  return { token, publicOrigin: env.PUBLIC_ORIGIN, fetch: fetchImpl, cache, now: fixedClock(now) };
}

function bodyOf(recording: Recording): unknown {
  return JSON.parse(recording.response.body);
}

/** An ISO time `seconds` after NOW. */
function after(seconds: number): string {
  return new Date(Date.parse(NOW) + seconds * 1000).toISOString();
}

/** Recording with a healthy (or given) budget in its rate-limit headers. */
function withBudget(recording: Recording, remaining = 4999, limit = 5000): Recording {
  return {
    ...recording,
    response: {
      ...recording.response,
      headers: {
        ...recording.response.headers,
        "x-ratelimit-limit": String(limit),
        "x-ratelimit-remaining": String(remaining),
        "x-ratelimit-reset": String(NOW_S + 1800),
      },
    },
  };
}

async function storeBudget(cache: MemoryCache, budget: RateBudget): Promise<void> {
  await cache.put(
    budgetCacheKey("pat"),
    new Response(JSON.stringify(budget), { headers: { "cache-control": "max-age=1800" } }),
  );
}

describe("parseRepository (recorded answers)", () => {
  it("reads the fields the page uses from a 200", () => {
    expect(parseRepository(bodyOf(GH.found))).toEqual({
      kind: "public",
      repo: {
        owner: "octocat",
        repo: "Hello-World",
        id: 1296269,
        description: "My first repository on GitHub!",
        stars: 4386,
        archived: false,
        htmlUrl: "https://github.com/octocat/Hello-World",
      },
    });
  });

  it("gives GitHub's spelling when asked in other casing", () => {
    const parsed = parseRepository(bodyOf(GH.foundOtherCasing));
    expect(parsed).toMatchObject({ repo: { owner: "octocat", repo: "Hello-World" } });
  });

  it("reads the rename target under its new name", () => {
    expect(parseRepository(bodyOf(GH.renamedTarget))).toMatchObject({
      kind: "public",
      repo: { owner: "react", repo: "react", id: 10270250 },
    });
  });

  it("every recorded repository has every field Git Ranking reads", () => {
    for (const recording of [GH.found, GH.foundOtherCasing, GH.renamedTarget]) {
      expect(checkRepositoryShape(bodyOf(recording))).toEqual([]);
    }
    expect(checkRepositoryShape(bodyOf(GH.malformed))).toEqual([
      'full_name: missing (expected an "owner/name" string with valid GitHub names)',
      "disabled: missing (expected a boolean)",
      "stargazers_count: mistyped (expected an integer >= 0)",
      "description: missing (expected a string or null)",
      "html_url: missing (expected an https://github.com/ URL)",
      "language: missing (expected a string or null)",
    ]);
  });

  it("keeps GitHub's primary language when there is one", () => {
    expect(parseRepository(bodyOf(GH.renamedTarget))).toMatchObject({
      repo: { language: "JavaScript" },
    });
    // found.json has "language": null: no language at all, not an empty one.
    const parsed = parseRepository(bodyOf(GH.found));
    expect(parsed?.kind === "public" && "language" in parsed.repo).toBe(false);
    for (const language of ["", "   ", 42, "x".repeat(65)]) {
      const odd = parseRepository(bodyOf(withFields(GH.found, { language })));
      expect(odd?.kind === "public" && "language" in odd.repo).toBe(false);
    }
    expect(parseRepository(bodyOf(withFields(GH.found, { language: " C++ " })))).toMatchObject({
      repo: { language: "C++" },
    });
  });

  it("treats private repositories as private and disabled ones as disabled", () => {
    expect(parseRepository(bodyOf(withFields(GH.found, { private: true })))).toEqual({
      kind: "private",
    });
    expect(parseRepository(bodyOf(withFields(GH.found, { disabled: true })))).toEqual({
      kind: "disabled",
    });
  });

  it.each([
    ["not an object", []],
    ["malformed fixture", bodyOf(GH.malformed)],
    ["no private flag", { ...(bodyOf(GH.found) as object), private: "no" }],
    ["three-part name", { ...(bodyOf(GH.found) as object), full_name: "a/b/c" }],
    ["invalid owner", { ...(bodyOf(GH.found) as object), full_name: "-bad/x" }],
    ["negative stars", { ...(bodyOf(GH.found) as object), stargazers_count: -1 }],
    ["zero id", { ...(bodyOf(GH.found) as object), id: 0 }],
    ["archived as text", { ...(bodyOf(GH.found) as object), archived: "false" }],
  ])("refuses %s", (_, json) => {
    expect(parseRepository(json)).toBeNull();
  });

  it("drops empty or non-text descriptions, cuts long ones, and keeps html_url on github.com", () => {
    const of = (fields: Record<string, unknown>) =>
      parseRepository(bodyOf(withFields(GH.found, fields)));
    expect(of({ description: null })).not.toHaveProperty("repo.description");
    expect(of({ description: "   " })).not.toHaveProperty("repo.description");
    expect(of({ description: 42 })).not.toHaveProperty("repo.description");
    const long = of({ description: "x".repeat(MAX_DESCRIPTION_CHARS + 50) });
    expect(long).toHaveProperty("repo.description", `${"x".repeat(MAX_DESCRIPTION_CHARS)}…`);
    expect(of({ html_url: "javascript:alert(1)" })).toHaveProperty(
      "repo.htmlUrl",
      "https://github.com/octocat/Hello-World",
    );
  });
});

describe("safeRedirectTarget", () => {
  it.each([
    [GH.renamed.response.headers.location, REACT_TARGET],
    ["/repositories/10270250", REACT_TARGET],
    ["https://api.github.com/repositories/10270250?x=1#y", REACT_TARGET],
    ["https://api.github.com/repos/react/react", "https://api.github.com/repos/react/react"],
  ])("follows %j", (location, target) => {
    expect(safeRedirectTarget(location, REACT_URL)).toBe(target);
  });

  it.each([
    null,
    "https://evil.example/repositories/1",
    "http://api.github.com/repositories/1",
    "https://user:pass@api.github.com/repositories/1",
    "https://api.github.com:8443/repositories/1",
    "https://api.github.com/user",
    "https://api.github.com/repositories/1/contents",
    "https://api.github.com.evil.example/repositories/1",
    "//evil.example/repositories/1",
  ])("refuses %j", (location) => {
    expect(safeRedirectTarget(location, REACT_URL)).toBeNull();
  });
});

describe("budget guard thresholds", () => {
  const nowMs = Date.parse(NOW);
  const budget = (remaining: number, limit = 5000, reset = NOW_S + 600): RateBudget => ({
    limit,
    remaining,
    reset,
  });

  it("reads GitHub's rate-limit headers", () => {
    expect(budgetFromHeaders(replay(GH.rateLimited).headers)).toEqual({
      limit: 5000,
      remaining: 0,
      reset: 1798259400,
    });
    expect(budgetFromHeaders(replay(GH.serverError).headers)).toBeUndefined();
    expect(budgetFromHeaders(new Headers({ "x-ratelimit-remaining": "x" }))).toBeUndefined();
  });

  it("is ok down to the low threshold, low below it, stopped at the floor", () => {
    expect(BUDGET_LOW_FRACTION).toBe(0.2);
    expect(BUDGET_STOP_REMAINING).toBe(0);
    expect(budgetMode(undefined, nowMs)).toBe("ok");
    expect(budgetMode(budget(5000), nowMs)).toBe("ok");
    expect(budgetMode(budget(1000), nowMs)).toBe("ok");
    expect(budgetMode(budget(999), nowMs)).toBe("low");
    expect(budgetMode(budget(1), nowMs)).toBe("low");
    expect(budgetMode(budget(0), nowMs)).toBe("stop");
  });

  it("forgets everything once the reset time has passed", () => {
    expect(budgetMode(budget(0, 5000, NOW_S), nowMs)).toBe("ok");
    expect(budgetMode(budget(10, 5000, NOW_S - 1), nowMs)).toBe("ok");
  });
});

describe("resolveRepo without a token (Phase 1 behaviour)", () => {
  it.each([undefined, "", "   ", "two words"])(
    "%j: unchecked, no network, no cache",
    async (token) => {
      const cache = new MemoryCache();
      const ctx: IdentityContext = { ...context(noFetch(), cache), token };
      const result = await resolveRepo(hello, ctx);
      expect(result).toEqual({ status: "unchecked" });
      expect(cache.matches).toEqual([]);
      expect(cache.puts).toEqual([]);
    },
  );

  it("trims a token pasted with a newline", () => {
    expect(usableToken(`${TOKEN}\n`)).toBe(TOKEN);
  });
});

describe("resolveRepo over the (stubbed) network", () => {
  it("sends an authorized, versioned, identifying request to api.github.com", async () => {
    const gh = stubGitHub({ [HELLO_URL]: GH.found });
    await resolveRepo({ owner: "OctoCat", repo: "HELLO-world" }, context(gh.fetch));
    expect(gh.calls).toHaveLength(1);
    const [call] = gh.calls;
    expect(call?.url).toBe("https://api.github.com/repos/octocat/hello-world");
    const headers = new Headers(call?.init?.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(headers.get("accept")).toBe("application/vnd.github+json");
    expect(headers.get("x-github-api-version")).toBe(GITHUB_API_VERSION);
    expect(headers.get("user-agent")).toBe(`GitRanking/0.1 (+${env.PUBLIC_ORIGIN})`);
    expect(headers.get("if-none-match")).toBeNull();
    expect(call?.init?.redirect).toBe("manual");
    expect(call?.init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("200: found, with GitHub's spelling; cached for a day across casings", async () => {
    const cache = new MemoryCache();
    const gh = stubGitHub({ [HELLO_URL]: GH.foundOtherCasing });
    const first = await resolveRepo(
      { owner: "OCTOCAT", repo: "hello-world" },
      context(gh.fetch, cache),
    );
    expect(first).toMatchObject({
      status: "found",
      repo: { owner: "octocat", repo: "Hello-World" },
    });
    expect(cache.cacheControl(identityCacheKey(hello))).toBe(
      `max-age=${String(IDENTITY_KEEP_SECONDS)}`,
    );
    const again = await resolveRepo(hello, context(gh.fetch, cache, after(IDENTITY_TTL.found - 1)));
    expect(again).toEqual(first);
    expect(gh.calls).toHaveLength(1);
  });

  it("301: follows the rename once, to the new name, and stores both names", async () => {
    const cache = new MemoryCache();
    const gh = stubGitHub({ [REACT_URL]: GH.renamed, [REACT_TARGET]: GH.renamedTarget });
    const result = await resolveRepo(react, context(gh.fetch, cache));
    expect(result).toMatchObject({ status: "found", repo: { owner: "react", repo: "react" } });
    expect(gh.calls.map((c) => c.url)).toEqual([REACT_URL, REACT_TARGET]);
    // The new name is known now: its own page costs no call.
    const renamed = await resolveRepo({ owner: "react", repo: "react" }, context(noFetch(), cache));
    expect(renamed).toEqual(result);
  });

  it("never follows more than one redirect, nor a loop, nor another host", async () => {
    const loop = stubGitHub({
      [HELLO_URL]: () => new Response(null, { status: 301, headers: { location: HELLO_URL } }),
    });
    expect(await fetchIdentity(hello, context(loop.fetch))).toMatchObject({
      identity: { status: "failed", reason: "unexpected" },
      requests: 1,
    });

    const chain = stubGitHub({
      [REACT_URL]: GH.renamed,
      [REACT_TARGET]: () =>
        new Response(null, {
          status: 301,
          headers: { location: "https://api.github.com/repositories/2" },
        }),
    });
    expect(await fetchIdentity(react, context(chain.fetch))).toMatchObject({
      identity: { status: "failed", reason: "unexpected" },
      requests: 2,
    });

    const away = stubGitHub({
      [HELLO_URL]: () =>
        new Response(null, {
          status: 301,
          headers: { location: "https://evil.example/repositories/1" },
        }),
    });
    expect(await fetchIdentity(hello, context(away.fetch))).toMatchObject({
      identity: { status: "failed" },
      requests: 1,
    });
    expect(away.calls.map((c) => c.url)).toEqual([HELLO_URL]);
  });

  it("404: not found, cached for an hour, then asked again", async () => {
    const cache = new MemoryCache();
    const gh = stubGitHub({ [HELLO_URL]: GH.notFound });
    expect(await resolveRepo(hello, context(gh.fetch, cache))).toEqual({ status: "not-found" });
    expect(cache.cacheControl(identityCacheKey(hello))).toBe("max-age=3600");
    await resolveRepo(hello, context(gh.fetch, cache, after(IDENTITY_TTL.notFound - 1)));
    expect(gh.calls).toHaveLength(1);
    await resolveRepo(hello, context(gh.fetch, cache, after(IDENTITY_TTL.notFound + 1)));
    expect(gh.calls).toHaveLength(2);
  });

  it("a private repository counts as not found", async () => {
    const gh = stubGitHub({ [HELLO_URL]: withFields(GH.found, { private: true }) });
    expect(await resolveRepo(hello, context(gh.fetch))).toEqual({ status: "not-found" });
  });

  it.each([
    ["403 rate limited", () => replay(GH.rateLimited), "rate-limited"],
    ["429 secondary limit", () => replay(GH.secondaryLimit), "rate-limited"],
    [
      "403 secondary limit without retry-after",
      () =>
        new Response('{"message":"You have exceeded a secondary rate limit."}', { status: 403 }),
      "rate-limited",
    ],
    ["403 forbidden", () => new Response('{"message":"Forbidden"}', { status: 403 }), "unexpected"],
    ["401 bad credentials", () => new Response("{}", { status: 401 }), "unauthorized"],
    ["503", () => replay(GH.serverError), "server-error"],
    ["malformed 200", () => replay(GH.malformed), "malformed"],
    ["200 that is not JSON", () => new Response("<html>", { status: 200 }), "malformed"],
    ["disabled repository", () => replay(withFields(GH.found, { disabled: true })), "disabled"],
    ["unexpected 304", () => replay(GH.notModified), "unexpected"],
    ["410", () => new Response("{}", { status: 410 }), "unexpected"],
  ] as const)("%s: unknown (%s), never not found, cached 5 min", async (_, respond, reason) => {
    const cache = new MemoryCache();
    const gh = stubGitHub({ [HELLO_URL]: respond });
    const result = await resolveRepo(hello, context(gh.fetch, cache));
    expect(result).toEqual({ status: "failed", reason });
    expect(cache.cacheControl(identityCacheKey(hello))).toBe("max-age=300");
  });

  it("network error and timeout: unknown, never not found", async () => {
    expect(await resolveRepo(hello, context(failingFetch()))).toEqual({
      status: "failed",
      reason: "network",
    });
    expect(await resolveRepo(hello, context(hangingFetch()), { timeoutMs: 10 })).toEqual({
      status: "failed",
      reason: "timeout",
    });
  });

  it("a broken cache costs a call, never the answer", async () => {
    const gh = stubGitHub({ [HELLO_URL]: GH.found });
    const ctx = { ...context(gh.fetch), cache: brokenCache };
    expect(await resolveRepo(hello, ctx)).toMatchObject({ status: "found" });
  });

  it("never stores or caches the token", async () => {
    const cache = new MemoryCache();
    const gh = stubGitHub({
      [HELLO_URL]: GH.found,
      [REACT_URL]: GH.renamed,
      [REACT_TARGET]: GH.renamedTarget,
    });
    await resolveRepo(hello, context(gh.fetch, cache));
    await resolveRepo(react, context(gh.fetch, cache));
    await resolveRepo({ owner: "a", repo: "b" }, context(stubGitHub({}).fetch, cache));
    expect(JSON.stringify([...cache.entries])).not.toContain(TOKEN);
  });
});

describe("ETag revalidation", () => {
  it("after a day, asks with If-None-Match; a 304 keeps the answer for another day", async () => {
    const cache = new MemoryCache();
    const etag = GH.found.response.headers.etag;
    const gh = stubGitHub({
      [HELLO_URL]: (init) =>
        new Headers(init?.headers).get("if-none-match") === etag
          ? replay(GH.notModified)
          : replay(GH.found),
    });
    const first = await resolveRepo(hello, context(gh.fetch, cache));
    const day = IDENTITY_TTL.found;
    const revalidated = await resolveRepo(hello, context(gh.fetch, cache, after(day + 60)));
    expect(revalidated).toEqual(first);
    expect(gh.calls).toHaveLength(2);
    expect(new Headers(gh.calls[1]?.init?.headers).get("if-none-match")).toBe(etag);
    // Fresh again: no call until another day has passed.
    await resolveRepo(hello, context(gh.fetch, cache, after(2 * day)));
    expect(gh.calls).toHaveLength(2);
  });

  it("revalidates a renamed repository on the hop the ETag belongs to", async () => {
    const cache = new MemoryCache();
    const etag = GH.renamedTarget.response.headers.etag;
    const gh = stubGitHub({
      [REACT_URL]: GH.renamed,
      [REACT_TARGET]: (init) =>
        new Headers(init?.headers).get("if-none-match") === etag
          ? new Response(null, { status: 304, headers: { etag } })
          : replay(GH.renamedTarget),
    });
    await resolveRepo(react, context(gh.fetch, cache));
    const later = await resolveRepo(react, context(gh.fetch, cache, after(IDENTITY_TTL.found + 1)));
    expect(later).toMatchObject({ status: "found", repo: { owner: "react", repo: "react" } });
    const conditional = gh.calls.map((c) => new Headers(c.init?.headers).get("if-none-match"));
    expect(conditional).toEqual([null, null, null, etag]);
  });

  it("when revalidation fails, the last known answer is used and kept", async () => {
    const cache = new MemoryCache();
    await resolveRepo(hello, context(stubGitHub({ [HELLO_URL]: GH.found }).fetch, cache));
    const down = stubGitHub({ [HELLO_URL]: GH.serverError });
    const result = await resolveRepo(
      hello,
      context(down.fetch, cache, after(IDENTITY_TTL.found + 1)),
    );
    expect(result).toMatchObject({ status: "found", repo: { repo: "Hello-World" } });
    expect(down.calls).toHaveLength(1);
  });
});

describe("budget guard", () => {
  it("an exhausted budget stops every call until the reset time", async () => {
    const cache = new MemoryCache();
    const limited = stubGitHub({ [HELLO_URL]: GH.rateLimited });
    await resolveRepo(hello, context(limited.fetch, cache));
    expect(cache.puts).toContain(budgetCacheKey("pat"));
    // reset 2026-12-26T04:30:00Z, 30 minutes after NOW
    expect(cache.cacheControl(budgetCacheKey("pat"))).toBe("max-age=1800");

    const other = stubGitHub({ [REACT_URL]: GH.renamed, [REACT_TARGET]: GH.renamedTarget });
    expect(await resolveRepo(react, context(other.fetch, cache, after(60)))).toEqual({
      status: "failed",
      reason: "budget",
    });
    expect(other.calls).toEqual([]);
    // After the reset (the real cache would have dropped the record; ours is read and ignored).
    expect(await resolveRepo(react, context(other.fetch, cache, after(1801)))).toMatchObject({
      status: "found",
    });
  });

  it("a secondary limit pauses calls for retry-after seconds", async () => {
    const cache = new MemoryCache();
    await resolveRepo(hello, context(stubGitHub({ [HELLO_URL]: GH.secondaryLimit }).fetch, cache));
    expect(cache.cacheControl(budgetCacheKey("pat"))).toBe("max-age=60");
  });

  it("a rejected token pauses calls for five minutes", async () => {
    const cache = new MemoryCache();
    const gh = stubGitHub({ [HELLO_URL]: () => new Response("{}", { status: 401 }) });
    await resolveRepo(hello, context(gh.fetch, cache));
    expect(cache.cacheControl(budgetCacheKey("pat"))).toBe("max-age=300");
  });

  it("a healthy budget writes no budget record", async () => {
    const cache = new MemoryCache();
    await resolveRepo(
      hello,
      context(stubGitHub({ [HELLO_URL]: withBudget(GH.found) }).fetch, cache),
    );
    expect(cache.puts).toEqual([identityCacheKey(hello)]);
  });

  it("a low budget is recorded from an answer's headers", async () => {
    const cache = new MemoryCache();
    const low = withBudget(GH.found, 999);
    await resolveRepo(hello, context(stubGitHub({ [HELLO_URL]: low }).fetch, cache));
    expect(cache.puts).toContain(budgetCacheKey("pat"));
  });

  it("below the low threshold, calls only when the caller says the repo is ranked", async () => {
    const cache = new MemoryCache();
    await storeBudget(cache, { limit: 5000, remaining: 999, reset: NOW_S + 1800 });
    const gh = stubGitHub({ [HELLO_URL]: withBudget(GH.found, 998) });
    expect(await resolveRepo(hello, context(gh.fetch, cache))).toEqual({
      status: "failed",
      reason: "budget",
    });
    const notRanked = () => Promise.resolve(false);
    expect(
      await resolveRepo(hello, context(gh.fetch, cache), { whenBudgetLow: notRanked }),
    ).toEqual({ status: "failed", reason: "budget" });
    expect(gh.calls).toEqual([]);
    const ranked = () => Promise.resolve(true);
    expect(
      await resolveRepo(hello, context(gh.fetch, cache), { whenBudgetLow: ranked }),
    ).toMatchObject({ status: "found" });
    expect(gh.calls).toHaveLength(1);
  });

  it("a fresh cached answer is served even when the budget is gone", async () => {
    const cache = new MemoryCache();
    await resolveRepo(hello, context(stubGitHub({ [HELLO_URL]: GH.found }).fetch, cache));
    await storeBudget(cache, { limit: 5000, remaining: 0, reset: NOW_S + 1800 });
    expect(await resolveRepo(hello, context(noFetch(), cache))).toMatchObject({
      status: "found",
    });
  });
});
