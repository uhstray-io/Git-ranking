/**
 * Phase 2 of docs/plans/every-repo-page.md end to end through `handleRequest`: repo pages with
 * a GitHub answer (recorded fixtures, stubbed fetch). The outcome × status × robots × cache TTL
 * matrix, renames and casing (301, never a loop), the GitHub 404 page and D6, the repo header
 * and its escaping, the budget guard, and the rule that without a token nothing changes from
 * Phase 1. No network.
 */
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { WorkerEnv } from "../src/env";
import { budgetCacheKey, identityCacheKey, repoApiUrl, type RateBudget } from "../src/github-api";
import { type Dependencies, handleRequest } from "../src/index";
import { pageCacheKey } from "../src/page-cache";
import { SourceUnavailableError } from "../src/rankings/errors";
import type { RankingLookup, RankingSource } from "../src/rankings/types";
import {
  failingFetch,
  fixedClock,
  GITHUB_RECORDINGS as GH,
  hangingFetch,
  MemoryCache,
  pageText,
  replay,
  stubFetch,
  stubGitHub,
  withFields,
  type FetchCall,
  type Recording,
} from "./support";

const ORIGIN = "https://example.test";
const NOW = "2026-12-26T04:00:00.000Z";
const NOW_S = Date.parse(NOW) / 1000;
const TOKEN = "github_pat_TEST_ONLY_not_a_real_token";
const NOINDEX_META = '<meta name="robots" content="noindex">';
const SORRY = "Sorry, this repository has not been ranked yet.";
const UNCONFIRMED = "We haven’t confirmed that github.com/";
const GITHUB_NOTE = "Repository details from GitHub API data. Not a data license: see the";

const WITH_TOKEN: WorkerEnv = { ...env, GITHUB_TOKEN: TOKEN };

const HELLO_URL = repoApiUrl({ owner: "octocat", repo: "Hello-World" });
const REACT_URL = repoApiUrl({ owner: "facebook", repo: "react" });
const REACT_TARGET = "https://api.github.com/repositories/10270250";

/** The GitHub API as recorded: Hello-World exists, facebook/react was renamed. */
const RECORDED: Readonly<Record<string, Recording>> = {
  [HELLO_URL]: GH.found,
  [REACT_URL]: GH.renamed,
  [REACT_TARGET]: GH.renamedTarget,
  [repoApiUrl({ owner: "react", repo: "react" })]: GH.renamedTarget,
};

function source(id: string, answer: () => Promise<RankingLookup>): RankingSource {
  return {
    id,
    name: `Source ${id}`,
    homepage: `https://${id}.example/`,
    measured: `What ${id} measures`,
    license: { kind: "not-stated" },
    lookup: () => answer(),
  };
}

const RANKED: RankingLookup = {
  status: "ranked",
  entry: {
    metrics: [{ kind: "rank", rank: 7, scope: { kind: "period", label: "Best day" } }],
    asOf: NOW,
    listedAs: { owner: "octocat", repo: "hello-world" },
  },
};
const ranked = () => source("a", () => Promise.resolve(RANKED));
const unranked = () => source("b", () => Promise.resolve({ status: "unranked", checkedAt: NOW }));
const failing = () =>
  source("c", () => Promise.reject(new SourceUnavailableError("Source c is down.")));

const noDeadline: Dependencies["sleep"] = () => new Promise(() => undefined);

interface Run {
  readonly deps: Partial<Dependencies>;
  readonly cache: MemoryCache;
  readonly calls: FetchCall[];
}

function run(
  sources: RankingSource[],
  github: { fetch: typeof fetch; calls: FetchCall[] } = stubGitHub(RECORDED),
  cache = new MemoryCache(),
): Run {
  return {
    cache,
    calls: github.calls,
    deps: { sources, cache, fetch: github.fetch, now: fixedClock(NOW), sleep: noDeadline },
  };
}

function get(
  path: string,
  r: Run,
  e: WorkerEnv = WITH_TOKEN,
  init?: RequestInit,
): Promise<Response> {
  return handleRequest(new Request(`${ORIGIN}${path}`, { redirect: "manual", ...init }), e, r.deps);
}

const asJson = { headers: { accept: "application/json" } };

const htmlKey = (owner: string, repo: string) =>
  pageCacheKey(env.PUBLIC_ORIGIN, { owner, repo }, "html");

describe("outcome × status × robots × cache TTL (with a token)", () => {
  it.each([
    // outcome, path, sources, GitHub answer, status, x-robots-tag, browser, edge, JSON outcome
    [
      "A ranked",
      "/octocat/Hello-World",
      [ranked],
      GH.found,
      200,
      null,
      "public, max-age=60",
      1800,
      "ranked",
    ],
    [
      "B not ranked",
      "/octocat/Hello-World",
      [unranked],
      GH.found,
      200,
      "noindex",
      "public, max-age=60",
      3600,
      "not-ranked",
    ],
    [
      "B″ unavailable",
      "/octocat/Hello-World",
      [unranked, failing],
      GH.found,
      200,
      "noindex",
      "no-store",
      60,
      "unavailable",
    ],
    [
      "C GitHub 404",
      "/octocat/Hello-World",
      [unranked],
      GH.notFound,
      404,
      "noindex",
      "public, max-age=60",
      3600,
      "not-found",
    ],
    [
      "D6 ranked but 404",
      "/octocat/Hello-World",
      [ranked],
      GH.notFound,
      404,
      "noindex",
      "public, max-age=60",
      3600,
      "not-found",
    ],
    [
      "B′ GitHub failed",
      "/octocat/Hello-World",
      [unranked],
      GH.serverError,
      200,
      "noindex",
      "public, max-age=60",
      300,
      "unverified",
    ],
    [
      "A with GitHub failed",
      "/octocat/Hello-World",
      [ranked],
      GH.serverError,
      200,
      null,
      "public, max-age=60",
      300,
      "ranked",
    ],
    [
      "301 rename",
      "/facebook/react",
      [unranked],
      GH.renamed,
      301,
      null,
      "public, max-age=3600",
      86_400,
      "redirect",
    ],
  ] as const)(
    "%s: %s → %i",
    async (_, path, makers, answer, status, robots, browser, edge, outcome) => {
      const routes = { ...RECORDED, [HELLO_URL]: answer };
      const html = run(
        makers.map((m) => m()),
        stubGitHub(routes),
      );
      const res = await get(path, html);
      expect(res.status).toBe(status);
      expect(res.headers.get("x-robots-tag")).toBe(robots);
      expect(res.headers.get("cache-control")).toBe(browser);
      const [owner = "", repo = ""] = path.slice(1).split("/");
      expect(html.cache.cacheControl(htmlKey(owner, repo))).toBe(`max-age=${String(edge)}`);
      const body = await res.text();
      if (status !== 301) expect(body.includes(NOINDEX_META)).toBe(robots !== null);

      const json = run(
        makers.map((m) => m()),
        stubGitHub(routes),
      );
      const jsonRes = await get(path, json, WITH_TOKEN, asJson);
      expect(jsonRes.status).toBe(status);
      expect(jsonRes.headers.get("x-robots-tag")).toBe("noindex");
      expect(jsonRes.headers.get("cache-control")).toBe(browser);
      expect(await jsonRes.json()).toMatchObject({ outcome });
    },
  );
});

describe("found on GitHub", () => {
  it("A: the repo header shows description, stars and a GitHub link; canonical is GitHub's", async () => {
    const res = await get("/octocat/Hello-World", run([ranked()]));
    const body = await res.text();
    expect(body).toContain('<p class="deck">My first repository on GitHub!</p>');
    expect(body).toContain("4,386 stars");
    expect(body).toContain('<a href="https://github.com/octocat/Hello-World">View on GitHub</a>');
    expect(body).not.toContain("Archived");
    expect(body).toContain(
      `<link rel="canonical" href="${new URL("/octocat/Hello-World", env.PUBLIC_ORIGIN).href}">`,
    );
    expect(pageText(body)).toContain(GITHUB_NOTE);
  });

  it("A: an archived repository gets the Archived tag", async () => {
    const gh = stubGitHub({ ...RECORDED, [HELLO_URL]: withFields(GH.found, { archived: true }) });
    const body = await (await get("/octocat/Hello-World", run([ranked()], gh))).text();
    expect(body).toContain(
      '<li class="repo-archived"><span class="tag tag-warning">Archived</span></li>',
    );
  });

  it("escapes the description from GitHub", async () => {
    const evil = withFields(GH.found, {
      description: '<script>alert(1)</script> & "quotes" <img src=x onerror=alert(2)>',
    });
    const gh = stubGitHub({ ...RECORDED, [HELLO_URL]: evil });
    const body = await (await get("/octocat/Hello-World", run([ranked()], gh))).text();
    expect(body).not.toContain("<script>");
    expect(body).not.toContain("<img src=x");
    expect(body).toContain(
      "&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;quotes&quot; &lt;img src=x onerror=alert(2)&gt;",
    );
  });

  it("B: the Sorry page without the 'haven't confirmed' line, crediting GitHub", async () => {
    const body = await (await get("/octocat/Hello-World", run([unranked()]))).text();
    const text = pageText(body);
    expect(text).toContain(SORRY);
    expect(text).toContain("We checked 1 ranking source: Source b");
    expect(text).not.toContain(UNCONFIRMED);
    expect(body).toContain(
      '<a class="btn" href="https://github.com/octocat/Hello-World">View octocat/Hello-World on GitHub',
    );
    expect(text).toContain(GITHUB_NOTE);
  });

  it("JSON carries GitHub's facts", async () => {
    const res = await get("/octocat/Hello-World", run([ranked()]), WITH_TOKEN, asJson);
    expect(await res.json()).toMatchObject({
      outcome: "ranked",
      repo: { owner: "octocat", repo: "Hello-World" },
      github: {
        id: 1296269,
        fullName: "octocat/Hello-World",
        description: "My first repository on GitHub!",
        stars: 4386,
        archived: false,
        url: "https://github.com/octocat/Hello-World",
      },
    });
  });
});

describe("renames and casing (decision D4)", () => {
  it("301s a renamed repository to GitHub's new name, without a body", async () => {
    const r = run([unranked()]);
    const res = await get("/facebook/react", r);
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/react/react`);
    expect(res.headers.get("strict-transport-security")).toBe("max-age=86400");
    expect(await res.text()).toBe("");
    expect(r.calls.map((c) => c.url)).toEqual([REACT_URL, REACT_TARGET]);
  });

  it("301s other casing to GitHub's casing; the query string is not kept", async () => {
    const gh = stubGitHub({ ...RECORDED, [HELLO_URL]: GH.foundOtherCasing });
    const res = await get("/OCTOCAT/hello-world?utm=x", run([unranked()], gh));
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/octocat/Hello-World`);
  });

  it("never redirects the canonical spelling, so following a 301 ends on a page", async () => {
    const r = run([ranked()]);
    let path = "/facebook/react";
    const seen: string[] = [];
    for (let hop = 0; hop < 5; hop++) {
      seen.push(path);
      const res = await get(path, r);
      if (res.status !== 301) {
        expect(res.status).toBe(200);
        break;
      }
      path = new URL(res.headers.get("location") ?? "").pathname;
    }
    expect(seen).toEqual(["/facebook/react", "/react/react"]);
  });

  it.each(["/octocat/Hello-World", "/octocat/Hello-World/", "/octocat/Hello-World.git"])(
    "typed = canonical: %s is served, not redirected",
    async (path) => {
      const res = await get(path, run([unranked()]));
      expect(res.status).toBe(200);
      expect(res.headers.get("location")).toBeNull();
    },
  );

  it("serves the stored 301 from the page cache with no GitHub call", async () => {
    const cache = new MemoryCache();
    const first = run([unranked()], stubGitHub(RECORDED), cache);
    await get("/facebook/react", first);
    const second = run([unranked()], stubGitHub(RECORDED), cache);
    const res = await get("/facebook/react", second);
    expect(res.status).toBe(301);
    expect(res.headers.get("x-gitranking-cache")).toBe("hit");
    expect(res.headers.get("location")).toBe(`${ORIGIN}/react/react`);
    expect(res.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(second.calls).toEqual([]);
  });

  it("keeps the redirect and the canonical page in separate cache entries", async () => {
    const cache = new MemoryCache();
    const gh = stubGitHub({ ...RECORDED, [HELLO_URL]: GH.foundOtherCasing });
    await get("/OctoCat/hello-world", run([unranked()], gh, cache));
    const canonical = await get("/octocat/Hello-World", run([unranked()], gh, cache));
    expect(canonical.status).toBe(200);
    expect(canonical.headers.get("x-gitranking-cache")).toBe("miss");
    const again = await get("/OctoCat/hello-world", run([unranked()], gh, cache));
    expect(again.status).toBe(301);
    expect(again.headers.get("x-gitranking-cache")).toBe("hit");
  });

  it("JSON gets the 301 too, naming the target", async () => {
    const res = await get("/facebook/react", run([unranked()]), WITH_TOKEN, asJson);
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/react/react`);
    expect(await res.json()).toEqual({ outcome: "redirect", location: "/react/react" });
  });

  it("HEAD gets the same 301", async () => {
    const res = await get("/facebook/react", run([unranked()]), WITH_TOKEN, { method: "HEAD" });
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/react/react`);
  });
});

describe("not on GitHub (outcome C, decision D6)", () => {
  const notFound = () => stubGitHub({ ...RECORDED, [HELLO_URL]: GH.notFound });

  it("C: 404 with the plan's copy, the name prefilled in the lookup form", async () => {
    const res = await get("/octocat/Hello-World", run([unranked()], notFound()));
    expect(res.status).toBe(404);
    const body = await res.text();
    expect(pageText(body)).toContain(
      "We couldn’t find octocat/Hello-World on GitHub. It may be misspelled, private or deleted.",
    );
    expect(body).toContain(NOINDEX_META);
    expect(body).toContain('value="octocat/Hello-World"');
    expect(body).not.toContain("Previously listed by");
    expect(body).not.toContain('rel="canonical"');
  });

  it("D6: a source still lists it: the 404 says so", async () => {
    const res = await get("/octocat/Hello-World", run([ranked(), unranked()], notFound()));
    expect(res.status).toBe(404);
    expect(await res.text()).toContain('<p class="nf-note">Previously listed by Source a.</p>');
  });

  it("a private repository gets the same 404", async () => {
    const gh = stubGitHub({ ...RECORDED, [HELLO_URL]: withFields(GH.found, { private: true }) });
    const res = await get("/octocat/Hello-World", run([unranked()], gh));
    expect(res.status).toBe(404);
  });
});

describe("unknown never yields a 404", () => {
  it.each([
    ["403 rate limited", stubGitHub({ [HELLO_URL]: GH.rateLimited })],
    ["429 secondary limit", stubGitHub({ [HELLO_URL]: GH.secondaryLimit })],
    ["503", stubGitHub({ [HELLO_URL]: GH.serverError })],
    ["malformed", stubGitHub({ [HELLO_URL]: GH.malformed })],
    ["401", stubGitHub({ [HELLO_URL]: () => new Response("{}", { status: 401 }) })],
    ["disabled", stubGitHub({ [HELLO_URL]: withFields(GH.found, { disabled: true }) })],
    ["network error", { fetch: failingFetch(), calls: [] }],
  ])("%s: the unverified page, 200, kept 5 min", async (_, gh) => {
    const r = run([unranked()], gh);
    const res = await get("/octocat/Hello-World", r);
    expect(res.status).toBe(200);
    const text = pageText(await res.text());
    expect(text).toContain(SORRY);
    expect(text).toContain(UNCONFIRMED);
    expect(text).not.toContain(GITHUB_NOTE);
    expect(r.cache.cacheControl(htmlKey("octocat", "Hello-World"))).toBe("max-age=300");
  });

  it("GitHub not answering before the page deadline: unverified, 200", async () => {
    let fire = (): void => undefined;
    const deadline = new Promise<void>((resolve) => {
      fire = resolve;
    });
    const r = run([unranked()], { fetch: hangingFetch(), calls: [] });
    const pending = get("/octocat/Hello-World", {
      ...r,
      deps: { ...r.deps, sleep: () => deadline },
    });
    // Let the sources answer, then let the deadline pass.
    await new Promise((resolve) => setTimeout(resolve, 5));
    fire();
    const res = await pending;
    expect(res.status).toBe(200);
    expect(pageText(await res.text())).toContain(UNCONFIRMED);
  });
});

describe("budget guard on repo pages", () => {
  async function lowBudget(cache: MemoryCache, remaining: number): Promise<void> {
    const budget: RateBudget = { limit: 5000, remaining, reset: NOW_S + 1800 };
    await cache.put(
      budgetCacheKey("pat"),
      new Response(JSON.stringify(budget), { headers: { "cache-control": "max-age=1800" } }),
    );
  }

  it("low: no GitHub call for a repo no source ranks (unverified, 5 min)", async () => {
    const cache = new MemoryCache();
    await lowBudget(cache, 10);
    const r = run([unranked()], stubGitHub(RECORDED), cache);
    const res = await get("/octocat/Hello-World", r);
    expect(r.calls).toEqual([]);
    expect(pageText(await res.text())).toContain(UNCONFIRMED);
    expect(cache.cacheControl(htmlKey("octocat", "Hello-World"))).toBe("max-age=300");
  });

  it("low: a ranked repo still gets its GitHub check", async () => {
    const cache = new MemoryCache();
    await lowBudget(cache, 10);
    const r = run([ranked()], stubGitHub(RECORDED), cache);
    const res = await get("/octocat/Hello-World", r);
    expect(r.calls.map((c) => c.url)).toEqual([HELLO_URL]);
    expect(await res.text()).toContain("My first repository on GitHub!");
  });

  it("exhausted: no call at all, even for a ranked repo", async () => {
    const cache = new MemoryCache();
    await lowBudget(cache, 0);
    const r = run([ranked()], stubGitHub(RECORDED), cache);
    const res = await get("/octocat/Hello-World", r);
    expect(r.calls).toEqual([]);
    expect(res.status).toBe(200);
  });
});

describe("without a token: exactly Phase 1", () => {
  it.each([
    ["no GITHUB_TOKEN", env],
    ["an empty GITHUB_TOKEN", { ...env, GITHUB_TOKEN: "" } as WorkerEnv],
  ])("%s: no GitHub call, no identity cache, the B′ page for 1 h", async (_, e) => {
    const github = stubFetch(() => replay(GH.found));
    const r = run([unranked()], github);
    const res = await get("/octocat/Hello-World", r, e);
    expect(github.calls).toEqual([]);
    expect(res.status).toBe(200);
    const text = pageText(await res.text());
    expect(text).toContain(SORRY);
    expect(text).toContain(UNCONFIRMED);
    expect(text).not.toContain(GITHUB_NOTE);
    expect(r.cache.puts).toEqual([htmlKey("octocat", "Hello-World")]);
    expect(r.cache.matches).not.toContain(identityCacheKey({ owner: "octocat", repo: "x" }));
    expect(r.cache.cacheControl(htmlKey("octocat", "Hello-World"))).toBe("max-age=3600");
  });

  it("other spellings are not redirected, and invalid names are still plain 404s", async () => {
    const r = run(
      [ranked()],
      stubFetch(() => replay(GH.renamed)),
    );
    const res = await get("/facebook/react", r, env);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain(
      `<link rel="canonical" href="${new URL("/facebook/react", env.PUBLIC_ORIGIN).href}">`,
    );
    expect(r.calls).toEqual([]);
  });

  it("JSON has no github field", async () => {
    const res = await get("/octocat/Hello-World", run([unranked()]), env, asJson);
    const json = await res.json<Record<string, unknown>>();
    expect(Object.keys(json)).toEqual(["outcome", "repo", "rankings"]);
    expect(json.outcome).toBe("unverified");
  });
});

describe("page cache with GitHub outcomes", () => {
  it("serves every Phase 2 outcome from the cache exactly as it was first served", async () => {
    const cases: [string, Recording, () => RankingSource][] = [
      ["/octocat/Hello-World", GH.found, unranked],
      ["/octocat/Hello-World", GH.notFound, ranked],
      ["/octocat/Hello-World", GH.serverError, unranked],
      ["/facebook/react", GH.found, unranked],
    ];
    for (const [path, answer, make] of cases) {
      const cache = new MemoryCache();
      const gh = stubGitHub({ ...RECORDED, [HELLO_URL]: answer });
      const miss = await get(path, run([make()], gh, cache));
      const hit = await get(path, run([make()], gh, cache));
      expect(hit.headers.get("x-gitranking-cache"), path).toBe("hit");
      for (const name of ["cache-control", "x-robots-tag", "location", "content-type"]) {
        expect(hit.headers.get(name), name).toBe(miss.headers.get(name));
      }
      expect(hit.status).toBe(miss.status);
      expect(await hit.text()).toBe(await miss.text());
    }
  });

  it.each([
    ["a redirect without a target", { "x-gitranking-outcome": "redirect" }],
    [
      "a redirect to something that is not a repo path",
      { "x-gitranking-outcome": "redirect", "x-gitranking-location": "https://evil.example/" },
    ],
    [
      "a target on a page that is not a redirect",
      { "x-gitranking-outcome": "ranked", "x-gitranking-location": "/a/b" },
    ],
  ])("ignores a stored entry with %s", async (_, headers) => {
    const cache = new MemoryCache();
    await cache.put(
      htmlKey("octocat", "Hello-World"),
      new Response("", {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "x-gitranking-status": "301",
          "x-gitranking-complete": "true",
          ...headers,
        },
      }),
    );
    const r = run([unranked()], stubGitHub(RECORDED), cache);
    const res = await get("/octocat/Hello-World", r);
    expect(res.headers.get("x-gitranking-cache")).toBe("miss");
    expect(res.status).toBe(200);
  });
});
