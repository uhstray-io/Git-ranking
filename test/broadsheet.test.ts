/**
 * The "Broadsheet" theme's guarantees across every page type: the masthead links and the live
 * source count (from the registry), nothing the CSP blocks, self-hosted fonts served with the
 * right type, the "Top 3" marker, and footnotes that match the "Sources & licenses" notes.
 * No test touches the network: stub sources, a stubbed fetch and an in-memory cache.
 */
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { type Dependencies, handleRequest } from "../src/index";
import {
  HOW_IT_WORKS_HREF,
  liveSourcesLabel,
  PRELOADED_FONTS,
  SOURCES_HREF,
  STYLESHEET_HREF,
} from "../src/pages";
import { findPreviewVariant, PREVIEW_VARIANTS } from "../src/preview/fixtures";
import { SourceUnavailableError } from "../src/rankings/errors";
import { rankingSources } from "../src/rankings/registry";
import type { RankingLookup, RankingSource } from "../src/rankings/types";
import type { Metric, ResultsPageModel } from "../src/results/model";
import { isTopRank, renderResultsPage } from "../src/results/render";
import { CONTENT_SECURITY_POLICY } from "../src/security";
import { fixedClock, MemoryCache, noFetch } from "./support";

const ORIGIN = "https://example.test";
const NOW = "2026-12-26T04:00:00.000Z";
const CSP_UNSAFE = /<script|<style|\sstyle=|\son[a-z]+=/i;

function stubSource(id: string, answer: () => Promise<RankingLookup>): RankingSource {
  return {
    id,
    name: `Source ${id}`,
    homepage: `https://${id}.example/`,
    measured: `What ${id} measures`,
    license: { kind: "not-stated" },
    lookup: () => answer(),
  };
}

const RANKED = stubSource("a", () =>
  Promise.resolve({
    status: "ranked",
    entry: {
      metrics: [{ kind: "rank", rank: 2, scope: { kind: "period", label: "Best day" } }],
      asOf: NOW,
    },
  }),
);
const UNRANKED = stubSource("b", () => Promise.resolve({ status: "unranked", checkedAt: NOW }));
const FAILING = stubSource("c", () => Promise.reject(new SourceUnavailableError("Down.")));

const previewsOn = { ...env, PREVIEW_ROUTES: "true" } as unknown as Env;

function get(
  path: string,
  sources: readonly RankingSource[] = [],
  e: Env = previewsOn,
): Promise<Response> {
  const deps: Partial<Dependencies> = {
    sources,
    cache: new MemoryCache(),
    fetch: noFetch(),
    now: fixedClock(NOW),
    sleep: () => new Promise(() => undefined),
  };
  return handleRequest(new Request(`${ORIGIN}${path}`), e, deps);
}

/** Every page type the site renders, with the status it must keep. */
const PAGES: readonly (readonly [string, string, readonly RankingSource[], number])[] = [
  ["home", "/", [], 200],
  ["lookup error", "/lookup?q=nope", [], 400],
  ["ranked repo", "/pallets/flask", [RANKED], 200],
  ["ranked repo, a source down", "/pallets/flask", [RANKED, FAILING], 200],
  ["not ranked (unverified)", "/octocat/hello-world", [UNRANKED], 200],
  ["unavailable", "/octocat/hello-world", [FAILING], 200],
  ["unavailable, no sources", "/octocat/hello-world", [], 200],
  ["404", "/nope", [], 404],
  ["preview index", "/__preview", [], 200],
  ...PREVIEW_VARIANTS.map(
    (v) => [`preview ${v.id}`, `/__preview/results/${v.id}`, [], 200] as const,
  ),
];

describe("every page type", () => {
  it.each(PAGES)(
    "%s: status, masthead, footer, CSP-safe markup",
    async (_, path, sources, status) => {
      const res = await get(path, sources);
      expect(res.status).toBe(status);
      const body = await res.text();
      expect(body).not.toMatch(CSP_UNSAFE);
      // Only same-origin resources (the canonical link is a URL, not a resource).
      expect(body).not.toMatch(/<link (?![^>]*rel="canonical")[^>]*href="(?:https?:)?\/\//);
      expect(body).not.toMatch(/\ssrc=/);
      expect(body).toContain('<a class="skip-link" href="#main">Skip to content</a>');
      expect(body).toContain('<main id="main" tabindex="-1">');
      expect(body).toContain('<header class="masthead">');
      expect(body).toContain('<nav class="nav" aria-label="Site">');
      expect(body).toContain(`<a href="${HOW_IT_WORKS_HREF}">How it works</a>`);
      expect(body).toContain(`<a href="${SOURCES_HREF}">Sources</a>`);
      const live = liveSourcesLabel(rankingSources.length);
      expect(body).toContain(
        `<a class="nav-live" href="${SOURCES_HREF}"><span class="live-dot" aria-hidden="true"></span><span class="live-long">${live.long}</span><span class="live-short">${live.short}</span></a>`,
      );
      expect(body).toContain('<span class="tag tag-preview">Preview</span>');
      expect(body).toContain('<footer class="site-footer">');
      expect(body).toContain("More ranking sources are coming soon.");
      expect(body).toContain(`<link rel="stylesheet" href="${STYLESHEET_HREF}">`);
      for (const font of PRELOADED_FONTS) {
        expect(body).toContain(
          `<link rel="preload" href="${font}" as="font" type="font/woff2" crossorigin>`,
        );
      }
    },
  );

  it("the masthead anchors exist on the homepage", async () => {
    const body = await (await get("/")).text();
    for (const href of [HOW_IT_WORKS_HREF, SOURCES_HREF]) {
      const id = href.slice(href.indexOf("#") + 1);
      expect(body).toContain(`id="${id}"`);
    }
  });
});

describe("live source count", () => {
  it("is worded from the number of sources", () => {
    expect(liveSourcesLabel(1)).toEqual({ long: "1 source live", short: "1 live" });
    expect(liveSourcesLabel(3)).toEqual({ long: "3 sources live", short: "3 live" });
    expect(liveSourcesLabel(0)).toEqual({ long: "0 sources live", short: "0 live" });
  });

  it("counts the registry, not the sources a page happened to ask", async () => {
    const expected = liveSourcesLabel(rankingSources.length).long;
    // Two stub sources on this page; the masthead still names the registry's count.
    const body = await (await get("/pallets/flask", [RANKED, UNRANKED])).text();
    expect(body).toContain(`<span class="live-long">${expected}</span>`);
    expect(rankingSources.length).toBeGreaterThan(0);
  });
});

describe("content security policy", () => {
  it("allows same-origin fonts and nothing else new", () => {
    expect(CONTENT_SECURITY_POLICY).toBe(
      "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    );
  });

  it("is sent with font-src 'self' on pages and on font files", async () => {
    for (const path of ["/", "/ibm-plex-sans-latin-var.woff2"]) {
      const res = await exports.default.fetch(new Request(`${ORIGIN}${path}`));
      expect(res.headers.get("content-security-policy")).toBe(CONTENT_SECURITY_POLICY);
    }
  });
});

describe("self-hosted fonts", () => {
  const cssText = async (): Promise<string> =>
    (await exports.default.fetch(new Request(`${ORIGIN}${STYLESHEET_HREF}`))).text();

  it("the versioned stylesheet URL serves the stylesheet", async () => {
    const res = await exports.default.fetch(new Request(`${ORIGIN}${STYLESHEET_HREF}`));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^text\/css/);
    expect(await res.text()).toContain("@font-face");
  });

  it("every @font-face file is a top-level same-origin WOFF2, served as font/woff2", async () => {
    const urls = [...(await cssText()).matchAll(/url\("([^"]+)"\)/g)].map((m) => m[1] ?? "");
    expect(urls.length).toBeGreaterThanOrEqual(3);
    for (const url of urls) {
      expect(url).toMatch(/^\/[a-z0-9-]+\.woff2$/);
      const res = await exports.default.fetch(new Request(`${ORIGIN}${url}`));
      expect(res.status, url).toBe(200);
      expect(res.headers.get("content-type"), url).toBe("font/woff2");
      const bytes = new Uint8Array(await res.arrayBuffer());
      expect(String.fromCharCode(...bytes.slice(0, 4)), url).toBe("wOF2");
    }
  });

  it("preloads only files the stylesheet uses", async () => {
    const css = await cssText();
    expect(PRELOADED_FONTS.length).toBeLessThanOrEqual(2);
    for (const font of PRELOADED_FONTS) expect(css).toContain(`url("${font}")`);
  });

  it.each(["/OFL-IBMPlexSans.txt", "/OFL-IBMPlexMono.txt"])(
    "ships the license text %s",
    async (path) => {
      const res = await exports.default.fetch(new Request(`${ORIGIN}${path}`));
      expect(res.status).toBe(200);
      expect(await res.text()).toContain("SIL OPEN FONT LICENSE Version 1.1");
    },
  );
});

describe("Top 3 marker", () => {
  const rank = (n: number): Metric => ({
    kind: "rank",
    rank: n,
    scope: { kind: "topic", label: `t${String(n)}` },
  });

  it("marks positions 1 to 3 only", () => {
    expect([0, 1, 2, 3, 4, 100].map((n) => isTopRank(rank(n)))).toEqual([
      false,
      true,
      true,
      true,
      false,
      false,
    ]);
    expect(
      isTopRank({
        kind: "percentile",
        topPercent: 1,
        basis: "x",
        scope: { kind: "registry", label: "npm" },
      }),
    ).toBe(false);
    expect(isTopRank({ kind: "membership", count: 2, noun: "lists", items: [] })).toBe(false);
  });

  it("renders the marker on rank lines #1–#3 and nowhere else", () => {
    const model: ResultsPageModel = {
      sample: true,
      generatedAt: NOW,
      repo: { owner: "o", repo: "r" },
      results: [
        {
          source: {
            id: "s",
            name: "S",
            homepage: "https://s.example",
            license: { kind: "not-stated" },
          },
          measured: "m",
          status: "ranked",
          metrics: [
            rank(1),
            rank(2),
            rank(3),
            rank(4),
            rank(12),
            { kind: "count", value: 3, label: "c" },
          ],
          freshness: { asOf: NOW },
        },
      ],
    };
    const html = renderResultsPage(model);
    expect(html.match(/<span class="top-marker">Top 3<\/span>/g)).toHaveLength(3);
    for (const n of [1, 2, 3]) {
      expect(html).toContain(
        `<li class="metric metric-rank metric-top"><span class="metric-value"><span class="metric-hash">#</span>${String(n)}</span><span class="metric-label">t${String(n)} <span class="top-marker">Top 3</span></span></li>`,
      );
    }
    for (const n of [4, 12]) {
      expect(html).toContain(
        `<li class="metric metric-rank"><span class="metric-value"><span class="metric-hash">#</span>${String(n)}</span><span class="metric-label">t${String(n)}</span></li>`,
      );
    }
  });

  it("appears on the popular preview's top ranks", () => {
    const html = renderResultsPage(findPreviewVariant("popular")?.model as ResultsPageModel);
    // GitHub star rank #3 and #1, EvanLi #3, JavaScript Rising Stars #1, best-of-lists #2.
    expect(html.match(/class="top-marker"/g)).toHaveLength(5);
  });
});

describe("footnotes and Sources & licenses", () => {
  it.each(PREVIEW_VARIANTS.map((v) => [v.id, v.model] as const))(
    "%s: every footnote names its note's number, notes are numbered 1..n in page order",
    (_, model) => {
      const html = renderResultsPage(model);
      const notes = [
        ...html.matchAll(
          /<li class="source-note" id="note-([^"]+)">\n<span class="note-margin"><span class="note-number">(\d+)<\/span>/g,
        ),
      ].map((m) => ({ id: m[1] ?? "", n: Number(m[2]) }));
      expect(notes.map((x) => x.n)).toEqual(notes.map((_x, i) => i + 1));
      expect(new Set(notes.map((x) => x.id)).size).toBe(model.results.length);

      const footnotes = [
        ...html.matchAll(
          /<a class="fn" href="#note-([^"]+)"><span class="visually-hidden">Sources &amp; licenses, note <\/span>(\d+)<\/a>/g,
        ),
      ].map((m) => ({ id: m[1] ?? "", n: Number(m[2]) }));
      // One footnote per card (every source except the collapsed not-listed ones).
      expect(footnotes).toHaveLength(model.results.filter((r) => r.status !== "unranked").length);
      for (const fn of footnotes) {
        expect(notes.find((x) => x.id === fn.id)?.n, fn.id).toBe(fn.n);
        // The footnote sits in the card of the same source, and the note links back to it.
        const card = html.indexOf(`id="source-${fn.id}"`);
        expect(card).toBeGreaterThan(-1);
        expect(html.indexOf(`href="#note-${fn.id}"`, card)).toBeLessThan(
          html.indexOf("</article>", card),
        );
        expect(html).toContain(`<a class="note-back" href="#source-${fn.id}">`);
      }
      // The cards' footnotes count up in card order: 1, 2, 3, ...
      expect(footnotes.map((f) => f.n)).toEqual(footnotes.map((_f, i) => i + 1));
    },
  );
});
