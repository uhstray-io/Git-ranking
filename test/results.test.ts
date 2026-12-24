import { describe, expect, it } from "vitest";
import { findPreviewVariant, PREVIEW_VARIANTS, SAMPLE_SOURCES } from "../src/preview/fixtures";
import type { ResultsPageModel, SourceInfo, SourceResult } from "../src/results/model";
import { renderResultsPage } from "../src/results/render";

const CSP_UNSAFE = /<script|<style|\sstyle=|\son[a-z]+=/i;

function variant(id: string): ResultsPageModel {
  const found = findPreviewVariant(id);
  if (found === undefined) throw new Error(`no preview variant ${id}`);
  return found.model;
}

/** The HTML of one source card, by source id. */
function card(html: string, sourceId: string): string {
  const start = html.indexOf(`id="source-${sourceId}"`);
  expect(start, `card for ${sourceId}`).toBeGreaterThan(-1);
  return html.slice(start, html.indexOf("</article>", start));
}

describe("preview fixtures", () => {
  it("are all marked as sample data and use fictional repositories", () => {
    expect(PREVIEW_VARIANTS.map((v) => v.id)).toEqual(["popular", "small", "none", "states"]);
    for (const v of PREVIEW_VARIANTS) {
      expect(v.model.sample).toBe(true);
      expect(v.model.repo.owner).toBe("sample-org");
    }
  });

  it("give every source that requires attribution an attribution line", () => {
    const sources: readonly SourceInfo[] = Object.values(SAMPLE_SOURCES);
    for (const source of sources) {
      if (source.license?.name.startsWith("CC BY")) {
        expect(source.attribution, source.id).toBeTruthy();
      }
    }
  });
});

describe("renderResultsPage", () => {
  describe.each(PREVIEW_VARIANTS.map((v) => [v.id, v.model] as const))("%s", (_, model) => {
    const html = renderResultsPage(model);

    it("shows the sample-data banner and asks not to be indexed", () => {
      expect(html).toContain('<p class="sample-banner" role="note">');
      expect(html).toContain("Sample data");
      expect(html).toContain("Not real rankings.");
      expect(html).toContain('<meta name="robots" content="noindex">');
      expect(html).toMatch(/<title>Sample · sample-org\//);
    });

    it("uses the shared layout and needs nothing the CSP blocks", () => {
      expect(html).toContain('<header class="site-header">');
      expect(html).toContain('<link rel="stylesheet" href="/styles.css">');
      expect(html).not.toMatch(CSP_UNSAFE);
      // No third-party resources: the only src/link-href values are same-origin.
      expect(html).not.toMatch(/\ssrc=/);
      expect(html).not.toMatch(/<link [^>]*href="(?:https?:)?\/\//);
    });

    it("shows the repository header with a GitHub link", () => {
      const { owner, repo } = model.repo;
      expect(html).toContain(`<span class="repo-owner">${owner}/</span>${repo}</h1>`);
      expect(html).toContain(`href="https://github.com/${owner}/${repo}"`);
    });

    it("renders one card per source, each with its link, what it measures and its license", () => {
      for (const result of model.results) {
        const c = card(html, result.source.id);
        expect(c).toContain(`href="${result.source.homepage}"`);
        expect(c).toContain(result.source.name);
        expect(c).toContain(result.measured);
        expect(c).toContain(result.source.license?.name ?? "License not stated");
        if (result.source.attribution !== undefined) expect(c).toContain(result.source.attribution);
      }
    });

    it("shows an as-of date on every ranked card", () => {
      for (const result of model.results.filter((r) => r.status === "ranked")) {
        expect(card(html, result.source.id)).toMatch(/As of <time datetime="[^"]+">/);
      }
    });

    it("links each highlight to a card on the page", () => {
      for (const h of model.highlights) {
        expect(html).toContain(`href="#source-${h.sourceId}"`);
        expect(html).toContain(`id="source-${h.sourceId}"`);
      }
    });
  });

  it("popular: shows ranks, percentiles, scores, memberships and counts", () => {
    const html = renderResultsPage(variant("popular"));
    expect(html).toContain("Ranked in <strong>8</strong> of 8 sources");
    expect(html).toContain('<span class="highlight-value">#22</span>');
    const stars = card(html, "github-stars");
    expect(stars).toContain('<span class="metric-hash">#</span>22</span>');
    expect(stars).toContain("All of GitHub");
    expect(stars).toContain("Topic: components");
    expect(card(html, "evanli-github-ranking")).toContain("of 100 · Most stars");
    const pkg = card(html, "packages-ecosystems");
    expect(pkg).toContain("Top 0.01%");
    expect(pkg).toContain("by downloads · npm");
    expect(pkg).toContain("1.2B");
    const awesome = card(html, "awesome-ecosystems");
    expect(awesome).toContain('<span class="metric-value">87</span>');
    expect(awesome).toContain("awesome-react");
    expect(awesome).toContain("UI Frameworks");
    expect(awesome).toContain("Data from ecosyste.ms");
    expect(awesome).toContain(
      'href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0',
    );
    const scorecard = card(html, "openssf-scorecard");
    expect(scorecard).toContain('7.3<span class="metric-max"> / 10</span>');
    expect(scorecard).toContain('<rect class="score-bar-fill" width="73" height="4"/>');
    expect(card(html, "opendigger-openrank")).toContain("3,708.2");
    expect(card(html, "js-rising-stars")).toContain("License not stated");
    expect(html).toContain(
      'As of <time datetime="2026-12-23T18:00:00Z">Dec 23, 2026</time> (1 day ago)',
    );
  });

  it("small: two ranked sources, the rest not ranked", () => {
    const html = renderResultsPage(variant("small"));
    expect(html).toContain("Ranked in <strong>2</strong> of 5 sources &middot; 3 not ranked");
    expect(html.match(/class="card result-card result-ranked/g)).toHaveLength(2);
    expect(html.match(/class="card result-card result-unranked/g)).toHaveLength(3);
    expect(card(html, "evanli-github-ranking")).toContain("Not listed in this source.");
  });

  it("none: shows the empty state and no highlights", () => {
    const html = renderResultsPage(variant("none"));
    expect(html).toContain('<div class="card empty-state">');
    expect(html).toContain("sample-org/new-project isn’t ranked by any source yet.");
    expect(html).toContain("We checked 6 sources");
    expect(html).toContain("Sources checked</h2>");
    expect(html).not.toContain('class="highlights"');
    expect(html).not.toContain("result-ranked");
  });

  it("states: shows stale, error, pending and not-ranked cards", () => {
    const html = renderResultsPage(variant("states"));
    const stale = card(html, "best-of-lists");
    expect(html).toContain('class="card result-card result-ranked result-stale"');
    expect(stale).toContain('<span class="badge badge-warning">Stale data</span>');
    expect(stale).toContain('class="freshness freshness-stale"');
    expect(stale).toContain("(52 days ago)");
    const error = card(html, "openssf-scorecard");
    expect(error).toContain('<span class="badge badge-danger">Unavailable</span>');
    expect(error).toContain("didn&#39;t respond in time");
    const pending = card(html, "packages-ecosystems");
    expect(html).toContain(
      'id="source-packages-ecosystems" aria-labelledby="source-packages-ecosystems-name" aria-busy="true"',
    );
    expect(pending).toContain('<span class="badge badge-soon">Checking</span>');
    expect(pending).toContain('<div class="skeleton" aria-hidden="true">');
    expect(card(html, "evanli-github-ranking")).toContain(
      '<span class="badge badge-muted">Not ranked</span>',
    );
    expect(html).toContain("1 not ranked &middot; 1 still checking &middot; 1 unavailable");
  });

  it("renders no banner and allows indexing for real (non-sample) data", () => {
    const html = renderResultsPage({ ...variant("small"), sample: false });
    expect(html).not.toContain("sample-banner");
    expect(html).not.toContain("noindex");
    expect(html).toMatch(/<title>sample-org\/tiny-toml · Git Ranking<\/title>/);
  });

  it("escapes every interpolated value", () => {
    const x = `<script>alert("x")</script><img src=x onerror='y'>&`;
    const escaped =
      "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;&lt;img src=x onerror=&#39;y&#39;&gt;&amp;";
    const source = {
      id: "evil",
      name: x,
      homepage: `https://evil.example/"${x}`,
      attribution: x,
      license: { name: x, url: `https://license.example/"${x}` },
      cadence: x,
    };
    const results: SourceResult[] = [
      {
        source,
        measured: x,
        status: "ranked",
        metrics: [
          { kind: "rank", rank: 1, outOf: 2, scope: { kind: "global", label: x } },
          { kind: "percentile", topPercent: 1, basis: x, scope: { kind: "registry", label: x } },
          { kind: "score", value: 1, max: 2, label: x, scope: { kind: "period", label: x } },
          {
            kind: "membership",
            count: 1,
            noun: x,
            items: [{ name: x, url: `https://list.example/"${x}`, detail: x }],
            categories: [x],
          },
          { kind: "count", value: 1, label: x },
        ],
        freshness: { asOf: x },
        entryUrl: `https://entry.example/"${x}`,
        note: x,
      },
      { source: { ...source, id: "evil-2" }, measured: x, status: "unranked", note: x },
      { source: { ...source, id: "evil-3" }, measured: x, status: "error", message: x },
      { source: { ...source, id: "evil-4" }, measured: x, status: "pending", note: x },
    ];
    const html = renderResultsPage({
      sample: true,
      generatedAt: x,
      repo: { owner: "o", repo: "r", description: x, language: x, topics: [x] },
      highlights: [{ value: x, label: x, sourceId: "evil" }],
      results,
    });
    // The payload's text survives (escaped), so check for live markup rather than CSP_UNSAFE.
    expect(html).not.toMatch(/<script|<style|<img/i);
    expect(html).not.toContain("onerror='");
    expect(html).not.toContain('"<');
    expect(html).toContain(escaped);
    expect(html).toContain(`href="https://evil.example/&quot;${escaped}"`);
  });

  it("does not link non-http(s) URLs from source data", () => {
    const base = variant("popular");
    const [first] = base.results;
    if (first?.status !== "ranked") throw new Error("expected a ranked first result");
    const html = renderResultsPage({
      ...base,
      results: [
        {
          ...first,
          source: { ...first.source, homepage: "javascript:alert(1)" },
          entryUrl: "data:text/html,hi",
        },
      ],
    });
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("data:text");
    expect(html).toContain(`<span>${first.source.name}</span>`);
  });
});
