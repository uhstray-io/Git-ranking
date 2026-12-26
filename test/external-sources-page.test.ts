/**
 * End-to-end: repo pages with every registered source (Rising Repos, EvanLi/Github-Ranking,
 * Star History, LibHunt, OpenSSF Scorecard, Ecosyste.ms Awesome) through `handleRequest`, with
 * each upstream stubbed from its recordings (by host), GitHub stubbed with made-up tokens, an
 * in-memory cache and a fixed clock: all sources answering, mixed failures, a page that
 * listing-only sources cannot make "ranked", the "See also" links, JSON, and the subrequest
 * budget of an uncached page.
 */
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { WorkerEnv } from "../src/env";
import { accessTokensUrl, InstallationTokens } from "../src/github-app";
import { repoApiUrl } from "../src/github-api";
import { type Dependencies, handleRequest } from "../src/index";
import { EDGE_TTL } from "../src/outcome";
import { rankingSources } from "../src/rankings/registry";
import { dailyFileUrl, resetMemo } from "../src/rankings/sources/evanli";
import awesomeInLists from "./fixtures/awesome-ecosystems/in-lists.json";
import awesomeNotFound from "./fixtures/awesome-ecosystems/not-found.json";
import evanLiDaily from "./fixtures/evanli/daily.json";
import evanLiNotYet from "./fixtures/evanli/not-yet.json";
import libHuntNotTracked from "./fixtures/libhunt/not-tracked.json";
import libHuntTracked from "./fixtures/libhunt/tracked-new-name.json";
import scorecardNotScored from "./fixtures/scorecard/not-scored.json";
import scorecardScored from "./fixtures/scorecard/scored.json";
import starListed from "./fixtures/star-history/listed.json";
import starSoft404 from "./fixtures/star-history/soft-404.json";
import {
  fixedClock,
  generateTestAppKey,
  GITHUB_RECORDINGS as GH,
  hangingFetch,
  MemoryCache,
  pageText,
  RECORDINGS,
  replay,
  stubFetch,
  withFields,
  type Recording,
} from "./support";

const ORIGIN = "https://example.test";
const NOW = "2026-12-26T10:00:00.000Z";
const PAT = "github_pat_TEST_ONLY_not_a_real_token";
const withToken: WorkerEnv = { ...env, GITHUB_TOKEN: PAT };
const CSP_UNSAFE = /<script|<style|\sstyle=|\son[a-z]+=/i;

/** A full daily CSV: the recorded rows plus enough made-up rows to be a usable file. */
const EVANLI_CSV = (() => {
  const rows = [evanLiDaily.response.body.trimEnd()];
  for (let n = 1; n <= 200; n += 1) {
    rows.push(`${String(n)},Rust,x,1,1,Rust,https://github.com/made-up-${String(n)}/repo,x,0,,x`);
  }
  return `${rows.join("\n")}\n`;
})();

type Answer =
  Recording | ((url: string, init: RequestInit | undefined) => Response | Promise<Response>);

/** Per-host answers; anything not stubbed is a 599. */
interface Upstreams {
  readonly rising?: Answer;
  readonly evanli?: Answer;
  readonly star?: Answer;
  readonly libhunt?: Answer;
  readonly scorecard?: Answer;
  readonly awesome?: Answer;
  readonly github?: Readonly<Record<string, Answer>>;
}

const EVANLI_TODAY: Answer = (url) =>
  url === dailyFileUrl("2026-12-26")
    ? new Response(EVANLI_CSV, { status: 200, headers: evanLiDaily.response.headers })
    : replay(evanLiNotYet);

function upstreamFetch(answers: Upstreams) {
  const byHost: Readonly<Record<string, Answer | undefined>> = {
    "risingrepos.com": answers.rising,
    "raw.githubusercontent.com": answers.evanli,
    "www.star-history.com": answers.star,
    "www.libhunt.com": answers.libhunt,
    "api.scorecard.dev": answers.scorecard,
    "awesome.ecosyste.ms": answers.awesome,
  };
  const github = new Map(
    Object.entries(answers.github ?? {}).map(([url, a]) => [url.toLowerCase(), a]),
  );
  return stubFetch((url, init) => {
    const host = new URL(url).host;
    const answer = host === "api.github.com" ? github.get(url.toLowerCase()) : byHost[host];
    if (answer === undefined) return new Response("no stub", { status: 599 });
    return typeof answer === "function" ? answer(url, init) : replay(answer);
  });
}

/** react/react on every source: what the recordings say about it. */
const REACT_UPSTREAMS: Upstreams = {
  rising: RECORDINGS.notOnBoard,
  evanli: EVANLI_TODAY,
  star: starListed,
  libhunt: libHuntTracked,
  scorecard: scorecardNotScored,
  awesome: awesomeInLists,
  github: { [repoApiUrl({ owner: "react", repo: "react" })]: GH.renamedTarget },
};

interface Run {
  readonly res: Response;
  readonly cache: MemoryCache;
  readonly calls: { url: string; init: RequestInit | undefined }[];
}

async function get(
  path: string,
  answers: Upstreams,
  {
    e = withToken,
    accept,
    deps = {},
  }: { e?: WorkerEnv; accept?: string; deps?: Partial<Dependencies> } = {},
): Promise<Run> {
  resetMemo();
  const cache = new MemoryCache();
  const { fetch, calls } = upstreamFetch(answers);
  const res = await handleRequest(
    new Request(`${ORIGIN}${path}`, {
      redirect: "manual",
      ...(accept === undefined ? {} : { headers: { accept } }),
    }),
    e,
    {
      sources: rankingSources,
      cache,
      fetch,
      now: fixedClock(NOW),
      appTokens: new InstallationTokens(),
      sleep: () => new Promise(() => undefined),
      ...deps,
    },
  );
  return { res, cache, calls };
}

describe("repo page with every source answering", () => {
  it("ranks react/react on EvanLi and lists it on Star History, LibHunt and ecosyste.ms", async () => {
    const { res } = await get("/react/react", REACT_UPSTREAMS);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-robots-tag")).toBeNull();
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");
    const html = await res.text();
    expect(html).not.toMatch(CSP_UNSAFE);
    const text = pageText(html);
    expect(text).toContain(
      "Ranked in 1 of 6 sources · 3 list or score it · 2 not ranked · checked",
    );
    expect(text).toContain("1/6 source ranks it");
    expect(html).toContain('<link rel="canonical" href="https://gitranking.com/react/react">');
    // At a glance: the one rank; presence is never a tile.
    expect(
      [...html.matchAll(/<a class="figure" href="#source-([^"]+)"/g)].map((m) => m[1]),
    ).toEqual(["evanli-github-ranking"]);
    expect(text).toContain("#22of 100 · Most stars on GitHub");
    expect(text).toContain("#35of 100 · Most forks on GitHub");
    expect(text).toContain("#2of 100 · JavaScript · most stars Top 3");
    // Cards: the rank first, then the listings by name.
    expect(
      [...html.matchAll(/<article class="entry result-card [^"]*" id="source-([^"]+)"/g)].map(
        (m) => m[1],
      ),
    ).toEqual(["evanli-github-ranking", "awesome-ecosystems", "libhunt", "star-history"]);
    expect(text).toContain("ListedHas a Star History page");
    expect(text).toContain("ListedTracked on LibHunt");
    expect(text).toContain("ListedIn at least one awesome list");
    expect(html).toContain('href="https://github.com/enaqx/awesome-react"');
    expect(html).not.toContain("Global Rank");
    // The rest collapse into one line.
    expect(text).toContain("Not listed in: OpenSSF Scorecard, Rising Repos");
    // Credits for every source, attribution where the license asks for it.
    expect(text).toContain("Listing from LibHunt (libhunt.com), CC BY-SA 4.0");
    expect(text).toContain("Data from ecosyste.ms (awesome.ecosyste.ms), CC BY-SA 4.0");
    expect(text).toContain("Data from EvanLi/Github-Ranking (MIT License)");
    expect(text).toContain("Data from OpenSSF Scorecard (api.scorecard.dev), CDLA-Permissive-2.0");
    // GitHub's facts: the language in the header and in the Trending link.
    expect(html).toContain('<li class="repo-language">JavaScript</li>');
    expect(html).toContain(
      '<a class="see-also-name" href="https://www.star-history.com/?repos=react%2Freact&amp;type=date">Star history chart',
    );
    expect(html).toContain(
      '<a class="see-also-name" href="https://github.com/trending/javascript">GitHub Trending: JavaScript',
    );
  });

  it("returns every outcome as JSON", async () => {
    const { res } = await get("/react/react", REACT_UPSTREAMS, { accept: "application/json" });
    const json = await res.json<{
      outcome: string;
      github: { language: string };
      rankings: { source: { id: string }; status: string }[];
    }>();
    expect(json.outcome).toBe("ranked");
    expect(json.github.language).toBe("JavaScript");
    expect(json.rankings.map((r) => [r.source.id, r.status])).toEqual([
      ["risingrepos", "unranked"],
      ["evanli-github-ranking", "ranked"],
      ["star-history", "ranked"],
      ["libhunt", "ranked"],
      ["openssf-scorecard", "unranked"],
      ["awesome-ecosystems", "ranked"],
    ]);
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
  });

  it("a score with a date: Scorecard's card, dated by its scan", async () => {
    const { res } = await get("/facebook/react", {
      ...REACT_UPSTREAMS,
      scorecard: scorecardScored,
      github: {},
    });
    const html = await res.text();
    const text = pageText(html);
    expect(text).toContain("7.3 / 10Scorecard score");
    expect(text).toContain("As of Dec 14, 2026 (12 days ago) · updated weekly");
    expect(html).toContain('href="https://scorecard.dev/viewer/?uri=github.com/facebook/react"');
  });
});

describe("repo page with mixed failures", () => {
  it("renders what answered, an unavailable card per failure, and is kept only briefly", async () => {
    const { res } = await get(
      "/react/react",
      {
        ...REACT_UPSTREAMS,
        rising: () => new Response("down", { status: 503 }),
        libhunt: () => new Response(null, { status: 429 }),
        star: hangingFetch(),
      },
      { deps: { sleep: () => new Promise((resolve) => setTimeout(resolve, 50)) } },
    );
    expect(res.status).toBe(200);
    // Still ranked (EvanLi), but incomplete: never stored long, never cached by browsers.
    expect(res.headers.get("cache-control")).toBe("no-store");
    const text = pageText(await res.text());
    expect(text).toContain("Rising Repos is having trouble right now (HTTP 503).");
    expect(text).toContain("LibHunt is limiting requests right now (HTTP 429).");
    expect(text).toContain("Star History did not answer in time.");
    expect(text).toContain(
      "Ranked in 1 of 6 sources · 1 lists or scores it · 1 not ranked · 3 unavailable",
    );
  });

  it("listing-only answers plus a failure: unavailable, never 'not ranked'", async () => {
    const { res, cache } = await get("/octocat/Hello-World", {
      rising: RECORDINGS.notOnBoard,
      evanli: () => new Response("down", { status: 500 }),
      star: starSoft404,
      libhunt: libHuntTracked,
      scorecard: scorecardNotScored,
      awesome: awesomeNotFound,
      github: { [repoApiUrl({ owner: "octocat", repo: "Hello-World" })]: GH.found },
    });
    const text = pageText(await res.text());
    expect(text).toContain("couldn’t be checked right now");
    expect(text).toContain("Not every source could be checked right now");
    expect(text).not.toContain("Sorry, this repository has not been ranked yet.");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    const page = [...cache.entries.keys()].find((k) => k.startsWith(env.PUBLIC_ORIGIN));
    expect(page === undefined ? undefined : cache.cacheControl(page)).toBe(
      `max-age=${String(EDGE_TTL.partial)}`,
    );
  });
});

describe("repo page that only listing sources know", () => {
  const helloWorld: Upstreams = {
    rising: RECORDINGS.notOnBoard,
    evanli: EVANLI_TODAY,
    star: starSoft404,
    libhunt: libHuntTracked,
    scorecard: scorecardScored,
    awesome: awesomeNotFound,
    github: { [repoApiUrl({ owner: "octocat", repo: "Hello-World" })]: GH.found },
  };

  it("keeps the not-ranked outcome (noindex) and still shows the listing cards", async () => {
    const { res } = await get("/octocat/Hello-World", helloWorld);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    const html = await res.text();
    expect(html).not.toContain('rel="canonical"');
    expect(html).not.toMatch(CSP_UNSAFE);
    const text = pageText(html);
    expect(text).toContain("Sorry, this repository has not been ranked yet.");
    expect(text).toContain(
      "We checked 4 ranking sources: Ecosyste.ms Awesome (checked Dec 26, 2026), EvanLi/Github-Ranking (checked Dec 26, 2026), Rising Repos (checked Dec 26, 2026), Star History (checked Dec 26, 2026).",
    );
    expect(text).toContain(
      "2 more sources list or score it without ranking it: LibHunt, OpenSSF Scorecard. See below.",
    );
    expect(html).toContain('id="source-libhunt"');
    expect(html).toContain('id="source-openssf-scorecard"');
    // No language from GitHub: the all-languages Trending page.
    expect(html).toContain(
      '<a class="see-also-name" href="https://github.com/trending">GitHub Trending',
    );
    expect(text).toContain("They are pointers, not rankings");
  });

  it("escapes the language and only builds a Trending slug that is certain", async () => {
    for (const [language, href] of [
      ["C#", "https://github.com/trending/c%23"],
      ["C++", "https://github.com/trending/c++"],
      ['<img src=x onerror="1">', "https://github.com/trending"],
    ] as const) {
      const { res } = await get("/octocat/Hello-World", {
        ...helloWorld,
        github: {
          [repoApiUrl({ owner: "octocat", repo: "Hello-World" })]: withFields(GH.found, {
            language,
          }),
        },
      });
      const html = await res.text();
      expect(html).toContain(`<a class="see-also-name" href="${href}">`);
      expect(html).not.toContain("<img");
      expect(html).not.toMatch(CSP_UNSAFE);
    }
  });

  it("without GitHub: unverified, the same cards, Trending for all languages", async () => {
    const { res } = await get("/octocat/Hello-World", helloWorld, { e: env });
    const text = pageText(await res.text());
    expect(text).toContain("We haven’t confirmed that github.com/octocat/Hello-World exists");
    expect(text).toContain("2 more sources list or score it without ranking it");
  });
});

describe("subrequest budget (Free plan: 50 a request, Cache API calls included)", () => {
  it("an uncached page stays under 40 even in the worst case", async () => {
    // Worst case: the GitHub App mints a token, GitHub answers 401 (re-mint, retry), the name
    // is renamed (301, then the target), the budget is low (recorded), and every source
    // misses its cache; EvanLi's file for today is not out yet (yesterday's is fetched).
    const key = await generateTestAppKey();
    const installation = "12345678";
    const reactUrl = repoApiUrl({ owner: "facebook", repo: "react" });
    let reactCalls = 0;
    let mints = 0;
    const appEnv: WorkerEnv = {
      ...env,
      GITHUB_TOKEN: PAT,
      GITHUB_APP_ID: "Iv23liTESTONLY0000",
      GITHUB_APP_INSTALLATION_ID: installation,
      GITHUB_APP_PRIVATE_KEY: key.pkcs1Pem,
    };
    const lowBudget = {
      "x-ratelimit-limit": "5000",
      "x-ratelimit-remaining": "10",
      "x-ratelimit-reset": String(Math.floor(Date.parse(NOW) / 1000) + 600),
    };
    const { res, cache, calls } = await get(
      "/facebook/react",
      {
        rising: RECORDINGS.notOnBoard,
        evanli: (url) =>
          url === dailyFileUrl("2026-12-25")
            ? new Response(EVANLI_CSV, { status: 200 })
            : replay(evanLiNotYet),
        star: starSoft404,
        libhunt: libHuntNotTracked,
        scorecard: scorecardScored,
        awesome: awesomeInLists,
        github: {
          [accessTokensUrl(installation)]: () => {
            mints += 1;
            return Response.json(
              {
                token: `ghs_TEST_ONLY_not_a_real_token_${String(mints)}`,
                expires_at: "2026-12-26T11:00:00Z",
              },
              { status: 201 },
            );
          },
          [reactUrl]: () => {
            reactCalls += 1;
            return reactCalls === 1
              ? new Response('{"message":"Bad credentials"}', { status: 401 })
              : replay(GH.renamed, lowBudget);
          },
          "https://api.github.com/repositories/10270250": () => replay(GH.renamedTarget, lowBudget),
        },
      },
      { e: appEnv },
    );
    expect(res.status).toBe(301);
    expect(mints).toBe(2);
    const fetches = calls.length;
    const cacheCalls = cache.matches.length + cache.puts.length;
    const total = fetches + cacheCalls;
    console.log(
      `Subrequests for an uncached page (worst case): ${String(total)} = ${String(fetches)} fetches + ${String(cache.matches.length)} cache matches + ${String(cache.puts.length)} cache puts`,
    );
    // GitHub: 2 mints, 3 API calls; sources: 1 each, EvanLi 2.
    expect(calls.filter((c) => c.url.startsWith("https://api.github.com/")).length).toBe(5);
    expect(fetches).toBe(12);
    expect(total).toBeLessThan(40);
  });

  it("a page served from the page cache costs one subrequest", async () => {
    const cache = new MemoryCache();
    const { fetch, calls } = upstreamFetch(REACT_UPSTREAMS);
    const deps: Partial<Dependencies> = {
      sources: rankingSources,
      cache,
      fetch,
      now: fixedClock(NOW),
      appTokens: new InstallationTokens(),
      sleep: () => new Promise(() => undefined),
    };
    await handleRequest(new Request(`${ORIGIN}/react/react`), withToken, deps);
    const before = {
      fetches: calls.length,
      matches: cache.matches.length,
      puts: cache.puts.length,
    };
    const res = await handleRequest(new Request(`${ORIGIN}/react/react`), withToken, deps);
    expect(res.headers.get("x-gitranking-cache")).toBe("hit");
    expect(calls.length - before.fetches).toBe(0);
    expect(cache.matches.length - before.matches + cache.puts.length - before.puts).toBe(1);
  });
});
