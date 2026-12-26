/**
 * End-to-end: the live /<owner>/<repo> page with the real Rising Repos source (alone: the
 * other registered sources have their own end-to-end file, test/external-sources-page.test.ts),
 * the network stubbed with recorded answers, an in-memory cache and a fixed clock.
 */
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { type Dependencies, handleRequest } from "../src/index";
import { risingRepos } from "../src/rankings/sources/risingrepos";
import {
  failingFetch,
  fixedClock,
  hangingFetch,
  MemoryCache,
  RECORDINGS,
  replay,
  stubFetch,
} from "./support";

const ORIGIN = "https://example.test";
const NOW = "2026-12-26T04:00:00.000Z";

function page(path: string, deps: Partial<Dependencies>, init?: RequestInit): Promise<Response> {
  return handleRequest(new Request(`${ORIGIN}${path}`, init), env, {
    sources: [risingRepos],
    cache: new MemoryCache(),
    now: fixedClock(NOW),
    ...deps,
  });
}

function expectSafeHtml(body: string): void {
  expect(body).not.toMatch(/<script|<style|\sstyle=|\son[a-z]+=/i);
  expect(body).not.toContain("Sample data");
  expect(body).toContain('<span class="tag tag-preview">Preview</span>');
  expect(body).toContain("More ranking sources are coming soon.");
  expect(body).toContain("1 source is connected so far; more are coming.");
}

function expectSecurityHeaders(res: Response): void {
  expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  expect(res.headers.get("strict-transport-security")).toBe("max-age=86400");
}

describe("repo page with Rising Repos", () => {
  it("shows a ranked card with best and latest rank, board days, link and credit", async () => {
    const { fetch } = stubFetch(() => replay(RECORDINGS.onBoardHistory));
    const res = await page("/datalab-to/lift", { fetch });
    expect(res.status).toBe(200);
    expectSecurityHeaders(res);
    const body = await res.text();
    expectSafeHtml(body);

    expect(body).toContain('<span class="repo-owner">datalab-to/</span>lift</h1>');
    expect(body).toContain(
      'href="https://github.com/datalab-to/lift">View on GitHub <span aria-hidden="true">&#8599;</span></a>',
    );
    expect(body).toContain("Ranked in <strong>1</strong> of 1 source");
    // At a glance: the best rank only (one tile per source).
    expect(body).toMatch(
      /<a class="figure" href="#source-risingrepos"><span class="figure-kind">Best rank<\/span><span class="figure-value"><span class="metric-hash">#<\/span>52<\/span><span class="figure-label">Best daily board · Oct 4, 2026<\/span>/,
    );
    expect(body).toContain('id="source-risingrepos"');
    expect(body).toContain('<span class="metric-hash">#</span>205');
    expect(body).toContain("Latest board · Oct 29, 2026");
    expect(body).toContain("days on a board");
    expect(body).toContain(
      '<a class="result-entry" href="https://risingrepos.com/api/go/datalab-to/lift">View on Rising Repos <span aria-hidden="true">&#8599;</span></a>',
    );
    expect(body).toContain("Data from Rising Repos &middot; License not stated");
    expect(body).toContain("updated daily");
    expect(body).not.toContain("Stale data");
    // No stars, description or topics without a GitHub lookup.
    expect(body).not.toContain("repo-stars");
    expect(body).not.toContain("topic-list");
    expect(body).not.toContain("Extract structured data");
  });

  it("collapses a repo on no board into the not-listed line", async () => {
    const { fetch } = stubFetch(() => replay(RECORDINGS.notOnBoard));
    const res = await page("/octocat/hello-world", { fetch });
    expect(res.status).toBe(200);
    const body = await res.text();
    expectSafeHtml(body);
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    expect(body).toContain('<meta name="robots" content="noindex">');
    expect(body).toContain(
      '<h1 id="outcome-title" class="empty-state-title">Sorry, this repository has not been ranked <em>yet</em>.</h1>',
    );
    expect(body).toContain(
      'We checked 1 source: Rising Repos (checked <time datetime="2026-12-26T04:00:00.000Z">Dec 26, 2026</time>).',
    );
    expect(body).toContain(
      "We haven’t confirmed that github.com/octocat/hello-world exists; check the spelling if you expected a page.",
    );
    expect(body).toContain(
      '<a class="btn" href="https://github.com/octocat/hello-world">View octocat/hello-world on GitHub <span aria-hidden="true">&#8599;</span></a>',
    );
    expect(body).toMatch(
      /Not listed in:<\/span> <a href="https:\/\/risingrepos.com\/">Rising Repos<\/a>/,
    );
    expect(body).toContain('Checked <time datetime="2026-12-26T04:00:00.000Z">Dec 26, 2026</time>');
    expect(body).not.toContain('class="figures"');
  });

  it("keeps the casing the visitor typed in the header and links the listed spelling", async () => {
    const { fetch, calls } = stubFetch(() => replay(RECORDINGS.oddCasing));
    const body = await (await page("/PALLETS/Flask", { fetch })).text();
    expect(calls[0]?.url).toBe("https://risingrepos.com/api/repo/pallets/flask?format=json");
    expect(body).toContain('<span class="repo-owner">PALLETS/</span>Flask</h1>');
    // Canonical: the spelling Rising Repos lists (decision D4), on PUBLIC_ORIGIN.
    expect(body).toContain(
      `<link rel="canonical" href="${new URL("/pallets/flask", env.PUBLIC_ORIGIN).href}">`,
    );
    expect(body).not.toContain("noindex");
    expect(body).toContain('href="https://risingrepos.com/api/go/pallets/flask"');
    expect(body).toContain('<span class="metric-hash">#</span>179');
  });

  it.each([
    [
      "HTTP 500",
      () => stubFetch(() => new Response("", { status: 500 })).fetch,
      "Rising Repos is having trouble right now (HTTP 500).",
    ],
    [
      "HTTP 403",
      () => stubFetch(() => new Response("blocked", { status: 403 })).fetch,
      "Rising Repos refused the request (HTTP 403).",
    ],
    ["a network failure", failingFetch, "Rising Repos could not be reached right now."],
    [
      "malformed JSON",
      () => stubFetch(() => new Response("{", { status: 200 })).fetch,
      "Rising Repos gave an answer Git Ranking could not read.",
    ],
  ])("shows an unavailable card when upstream gives %s", async (_, makeFetch, message) => {
    const res = await page("/pallets/flask", { fetch: makeFetch() });
    expect(res.status).toBe(200);
    expectSecurityHeaders(res);
    const body = await res.text();
    expectSafeHtml(body);
    expect(body).toContain('<span class="tag tag-danger">Unavailable</span>');
    expect(body).toContain(`<p class="result-message result-message-error">${message}</p>`);
    expect(body).toContain("pallets/flask couldn’t be checked right now.");
    expect(body).toContain("1 unavailable");
    expect(body).not.toContain("Other sources on this page are unaffected.");
  });

  it("renders at the page deadline when upstream hangs", async () => {
    // The deadline timer fires at once (stubbed), so the test does not wait in real time.
    const res = await page("/pallets/flask", {
      fetch: hangingFetch(),
      sleep: () => Promise.resolve(),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.text();
    expect(body).toContain("Rising Repos did not answer in time.");
    expect(body).toContain("pallets/flask couldn’t be checked right now.");
  });

  it("escapes an upstream answer it cannot trust", async () => {
    const evil = JSON.stringify({
      repository: {
        full_name: "a/b",
        description: "<script>alert(1)</script>",
        history: [{ board_day: "2026-12-25", rank: 3 }],
        last_board_day: "<img src=x onerror=alert(1)>",
      },
    });
    const { fetch } = stubFetch(() => new Response(evil, { status: 200 }));
    const body = await (await page("/a/b", { fetch })).text();
    expectSafeHtml(body);
    expect(body).not.toContain("alert(1)");
    expect(body).toContain('<span class="metric-hash">#</span>3');
  });

  it("serves the second visit from the cache", async () => {
    const cache = new MemoryCache();
    const { fetch, calls } = stubFetch(() => replay(RECORDINGS.onBoardTop));
    await page("/PycKamil/skyfall", { fetch, cache });
    const body = await (await page("/pyckamil/SKYFALL", { fetch, cache })).text();
    expect(calls).toHaveLength(1);
    expect(body).toContain('<span class="metric-hash">#</span>1<');
  });

  it("answers HEAD without a body, with security headers", async () => {
    const { fetch } = stubFetch(() => replay(RECORDINGS.onBoardSingle));
    const res = await page("/pallets/flask", { fetch }, { method: "HEAD" });
    expect(res.status).toBe(200);
    expectSecurityHeaders(res);
    expect(await res.text()).toBe("");
  });

  it("returns the outcomes as JSON when asked", async () => {
    const { fetch } = stubFetch(() => replay(RECORDINGS.onBoardSingle));
    const res = await page(
      "/pallets/flask",
      { fetch },
      { headers: { accept: "application/json" } },
    );
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(await res.json()).toMatchObject({
      repo: { owner: "pallets", repo: "flask" },
      rankings: [
        {
          status: "ranked",
          source: { id: "risingrepos", license: { kind: "not-stated" } },
          entry: {
            metrics: [
              { kind: "rank", rank: 179 },
              { kind: "count", value: 1 },
            ],
            entryUrl: "https://risingrepos.com/api/go/pallets/flask",
            asOf: NOW,
          },
        },
      ],
    });
  });
});
