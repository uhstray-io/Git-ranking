import { describe, expect, it } from "vitest";
import { findPreviewVariant, PREVIEW_VARIANTS, SAMPLE_SOURCES } from "../src/preview/fixtures";
import type { ResultsPageModel, SourceInfo, SourceResult } from "../src/results/model";
import { STYLESHEET_HREF } from "../src/pages";
import { NOT_RANKED_HEADLINE, renderResultsPage } from "../src/results/render";
import { pageText } from "./support";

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

/** The HTML between `<... class="<className>` and its closing tag `</<tag>>`. */
function block(html: string, className: string, tag: string): string {
  const start = html.indexOf(`class="${className}`);
  expect(start, className).toBeGreaterThan(-1);
  return html.slice(start, html.indexOf(`</${tag}>`, start));
}

/** Source ids of the cards, in page order. */
function cardOrder(html: string): string[] {
  return [...html.matchAll(/<article class="entry result-card [^"]*" id="source-([^"]+)"/g)].map(
    (m) => m[1] ?? "",
  );
}

/** Source ids the "At a glance" tiles link to, in order. */
function tileOrder(html: string): string[] {
  return [...html.matchAll(/<a class="figure" href="#source-([^"]+)"/g)].map((m) => m[1] ?? "");
}

/** The "Sources & licenses" entry for one source, by name. */
function credit(html: string, name: string): string {
  const section = block(html, "section sources-section", "section");
  const at = section.indexOf(`>${name}</`);
  expect(at, `credit for ${name}`).toBeGreaterThan(-1);
  const start = section.lastIndexOf('<li class="source-note"', at);
  return section.slice(start, section.indexOf("</li>", start));
}

describe("preview fixtures", () => {
  it("are all marked as sample data and use fictional repositories", () => {
    expect(PREVIEW_VARIANTS.map((v) => v.id)).toEqual([
      "popular",
      "small",
      "none",
      "states",
      "single",
      "not-ranked-listed",
      "unavailable",
    ]);
    for (const v of PREVIEW_VARIANTS) {
      expect(v.model.sample).toBe(true);
      expect(v.model.repo.owner).toBe("sample-org");
    }
  });

  it("give every source that requires attribution an attribution line", () => {
    const sources: readonly SourceInfo[] = Object.values(SAMPLE_SOURCES);
    for (const source of sources) {
      if (source.license.kind === "license" && source.license.name.startsWith("CC BY")) {
        expect(source.attribution, source.id).toBeTruthy();
      }
    }
  });

  it("hold no hand-picked highlights or stale flags", () => {
    for (const v of PREVIEW_VARIANTS) {
      expect(v.model).not.toHaveProperty("highlights");
      expect(JSON.stringify(v.model)).not.toMatch(/"(?:stale|highlights)"/);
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
      expect(html).toContain('<header class="masthead">');
      expect(html).toContain(`<link rel="stylesheet" href="${STYLESHEET_HREF}">`);
      expect(html).not.toMatch(CSP_UNSAFE);
      // No third-party resources: the only src/link-href values are same-origin.
      expect(html).not.toMatch(/\ssrc=/);
      expect(html).not.toMatch(/<link [^>]*href="(?:https?:)?\/\//);
    });

    it("keeps the Preview badge and the coming-soon footer", () => {
      expect(html).toContain('<span class="tag tag-preview">Preview</span>');
      expect(html).toContain("More ranking sources are coming soon.");
    });

    it("shows the repository header with a GitHub link", () => {
      const { owner, repo } = model.repo;
      expect(html).toContain(`<span class="repo-owner">${owner}/</span>${repo}</`);
      expect(html).toContain(`href="https://github.com/${owner}/${repo}"`);
    });

    it("renders a card per listed source and one not-listed line for the rest", () => {
      const listed = model.results.filter((r) => r.status !== "unranked");
      const unlisted = model.results.filter((r) => r.status === "unranked");
      expect(cardOrder(html)).toHaveLength(listed.length);
      for (const result of listed) {
        const c = card(html, result.source.id);
        expect(c).toContain(`href="${result.source.homepage}"`);
        expect(c).toContain(result.source.name);
        expect(c).toContain(result.measured);
        expect(c).toContain('<span class="credit">');
      }
      if (unlisted.length === 0) {
        expect(html).not.toContain("not-listed");
      } else {
        const line = block(html, "entry not-listed", "article");
        expect(line).toContain("Not listed in:</span>");
        for (const r of unlisted) {
          expect(line).toContain(`<a href="${r.source.homepage}">${r.source.name}</a>`);
          expect(html).not.toContain(`id="source-${r.source.id}"`);
        }
        expect(html.match(/class="entry not-listed"/g)).toHaveLength(1);
        expect(line).toContain('<p class="not-listed-checked">Checked');
      }
    });

    it("shows an as-of date on every ranked card", () => {
      for (const result of model.results.filter((r) => r.status === "ranked")) {
        expect(card(html, result.source.id)).toMatch(/As of <time datetime="[^"]+">/);
      }
    });

    it("links each highlight to a card on the page, in card order", () => {
      const tiles = tileOrder(html);
      for (const id of tiles) {
        expect(html).toContain(`id="source-${id}"`);
      }
      expect(tiles).toEqual(cardOrder(html).filter((id) => tiles.includes(id)));
    });

    it("credits every source on the page under Sources & licenses", () => {
      const section = block(html, "section sources-section", "section");
      expect(html).toContain('<h2 id="sources-title">Sources &amp; licenses</h2>');
      expect(section.match(/<li class="source-note"/g)).toHaveLength(model.results.length);
      for (const { source, measured } of model.results) {
        const c = credit(html, source.name);
        expect(c).toContain(`href="${source.homepage}"`);
        expect(c).toContain(`<dt>Provides</dt><dd>${measured}</dd>`);
        if (source.license.kind === "license") expect(c).toContain(source.license.name);
        if (source.attribution !== undefined) expect(c).toContain(source.attribution);
      }
    });
  });

  it("popular: orders cards and derives the highlights by rule", () => {
    const html = renderResultsPage(variant("popular"));
    // Membership and score-only cards list or score the repo without ranking it.
    expect(html).toContain(
      "Ranked in <strong>5</strong> of 8 sources &middot; 3 list or score it &middot; checked",
    );
    expect(cardOrder(html)).toEqual([
      "github-stars",
      "evanli-github-ranking",
      "js-rising-stars",
      "best-of-lists",
      "packages-ecosystems",
      "awesome-ecosystems",
      "openssf-scorecard",
      "opendigger-openrank",
    ]);
    // One tile per metric kind, not the four best ranks.
    expect(tileOrder(html)).toEqual([
      "github-stars",
      "packages-ecosystems",
      "awesome-ecosystems",
      "openssf-scorecard",
    ]);
    const tiles = block(html, "figures", "ul");
    expect(tiles).toContain(
      '<span class="figure-value"><span class="metric-hash">#</span>22</span><span class="figure-label">All of GitHub</span><span class="figure-source">GitHub star rank <span class="figure-jump" aria-hidden="true">&darr;</span></span>',
    );
    expect(tiles).toContain(
      '<span class="figure-value">Top 0.01%</span><span class="figure-label">by downloads · npm</span>',
    );
    expect(tiles).toContain(
      '<span class="figure-value">87</span><span class="figure-label">awesome lists</span>',
    );
    expect(tiles).toContain(
      '<span class="figure-value">7.3<span class="metric-max"> / 10</span></span>',
    );
    expect(tiles).not.toContain("EvanLi");
  });

  it("popular: keeps the number formats", () => {
    const html = renderResultsPage(variant("popular"));
    const stars = card(html, "github-stars");
    expect(stars).toContain('<span class="metric-hash">#</span>22</span>');
    expect(stars).toContain("All of GitHub");
    expect(stars).toContain("Topic: components");
    expect(stars).toContain("updated every 6 hours");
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
    expect(scorecard).toContain('<rect class="rule-bar-fill" width="73" height="6" rx="3"/>');
    const openRank = card(html, "opendigger-openrank");
    expect(openRank).toContain("3,708.2");
    expect(openRank).toContain("A score, not a position");
    expect(card(html, "js-rising-stars")).toContain("License not stated");
    expect(html).toContain(
      'As of <time datetime="2026-12-23T18:00:00Z">Dec 23, 2026</time> (1 day ago)',
    );
    expect(html).not.toContain("Stale data");
  });

  it("credits computed and unlicensed sources without inventing a license", () => {
    const html = renderResultsPage(variant("popular"));
    const tos = "https://docs.github.com/en/site-policy/github-terms/github-terms-of-service";
    const stars = credit(html, "GitHub star rank");
    expect(stars).toContain(
      `<dt>Terms</dt><dd>Computed by Git Ranking from GitHub API data. Not a data license: see the <a href="${tos}">GitHub Terms of Service</a>.</dd>`,
    );
    expect(stars).not.toContain("<dt>License</dt>");
    expect(card(html, "github-stars")).toContain(
      `<span class="credit">Computed by Git Ranking from GitHub API data &middot; <a href="${tos}">GitHub Terms of Service</a></span>`,
    );
    const rising = credit(html, "JavaScript Rising Stars");
    expect(rising).toContain("<dt>License</dt><dd>License not stated</dd>");
    expect(rising).toContain("<dt>Attribution</dt><dd>Data from JavaScript Rising Stars</dd>");
    expect(card(html, "js-rising-stars")).toContain(
      '<span class="credit">Data from JavaScript Rising Stars &middot; License not stated</span>',
    );
    expect(credit(html, "OpenDigger OpenRank")).toContain(
      "<dt>Attribution</dt><dd>None required</dd>",
    );
  });

  it("small: highlights only star ranks within the thresholds; collapses the rest", () => {
    const html = renderResultsPage(variant("small"));
    expect(html).toContain(
      "Ranked in <strong>1</strong> of 5 sources &middot; 1 lists or scores it &middot; 3 not ranked",
    );
    expect(cardOrder(html)).toEqual(["github-stars", "awesome-ecosystems"]);
    const stars = card(html, "github-stars");
    expect(stars).toContain('<span class="metric-hash">#</span>389,120');
    expect(stars).toContain('<span class="metric-hash">#</span>14,210');
    const tiles = block(html, "figures", "ul");
    expect(tileOrder(html)).toEqual(["github-stars", "awesome-ecosystems"]);
    expect(tiles).toContain('<span class="metric-hash">#</span>38</span>');
    expect(tiles).not.toContain("389,120");
    expect(tiles).not.toContain("14,210");
    const line = block(html, "entry not-listed", "article");
    expect(line).toMatch(
      /Not listed in:<\/span> <a [^>]+>EvanLi\/Github-Ranking<\/a>, <a [^>]+>OpenDigger OpenRank<\/a>, <a [^>]+>OpenSSF Scorecard<\/a><\/p>/,
    );
    // Checked on different days: one date per source.
    expect(line).toContain(
      'Checked: EvanLi/Github-Ranking <time datetime="2026-12-24T06:00:00Z">Dec 24, 2026</time> &middot; OpenDigger OpenRank <time datetime="2026-12-02T00:00:00Z">Dec 2, 2026</time>',
    );
  });

  it("none: a compact empty state, one not-listed line and no highlights", () => {
    const html = renderResultsPage(variant("none"));
    const empty = block(html, "outcome empty-state", "section");
    expect(empty).toContain("empty-state-not-ranked");
    expect(empty).toContain(
      '<h1 id="outcome-title" class="empty-state-title">Sorry, this repository has not been ranked <em>yet</em>.</h1>',
    );
    expect(empty).toContain(
      'We checked 6 sources: awesome.ecosyste.ms (checked <time datetime="2026-12-24T06:00:00Z">Dec 24, 2026</time>), best-of-lists (checked',
    );
    expect(empty).toContain(
      "Most rankings cover only the top few hundred or thousand repositories, so this is normal for smaller or newer projects.",
    );
    expect(empty).toContain(
      "We haven’t confirmed that github.com/sample-org/new-project exists; check the spelling if you expected a page.",
    );
    expect(empty).toContain(
      '<a class="btn" href="https://github.com/sample-org/new-project">View sample-org/new-project on GitHub <span aria-hidden="true">&#8599;</span></a>',
    );
    expect(html).not.toContain("isn’t ranked by any source yet.");
    expect(html).toContain("Sources checked</h2>");
    expect(html).not.toContain('class="figures"');
    expect(cardOrder(html)).toEqual([]);
    const line = block(html, "entry not-listed", "article");
    expect(line.match(/<a /g)).toHaveLength(6);
    // All checked the same day: a single date.
    expect(line).toContain(
      '<p class="not-listed-checked">Checked <time datetime="2026-12-24T06:00:00Z">Dec 24, 2026</time> (today)</p>',
    );
  });

  it("states: derives stale data and orders ranked, stale, unavailable, checking, not listed", () => {
    const html = renderResultsPage(variant("states"));
    expect(cardOrder(html)).toEqual([
      "github-stars",
      "best-of-lists",
      "openssf-scorecard",
      "packages-ecosystems",
    ]);
    expect(html.indexOf('id="source-packages-ecosystems"')).toBeLessThan(
      html.indexOf('class="entry not-listed"'),
    );
    const stale = card(html, "best-of-lists");
    expect(html).toContain('class="entry result-card result-ranked result-stale"');
    expect(stale).toContain('<span class="tag tag-warning">Stale data</span>');
    expect(stale).toContain('class="freshness freshness-stale"');
    expect(stale).toContain("(52 days ago)");
    expect(stale).toContain(
      '<p class="aside result-stale-note">Usually updates weekly; last data is 52 days old. The position may have changed.</p>',
    );
    expect(card(html, "github-stars")).not.toContain("Stale");
    // Stale cards never become highlights.
    expect(tileOrder(html)).toEqual(["github-stars"]);
    const error = card(html, "openssf-scorecard");
    expect(error).toContain('<span class="tag tag-danger">Unavailable</span>');
    expect(error).toContain("didn&#39;t respond in time");
    const pending = card(html, "packages-ecosystems");
    expect(html).toContain(
      'id="source-packages-ecosystems" aria-labelledby="source-packages-ecosystems-name" aria-busy="true"',
    );
    expect(pending).toContain('<span class="tag tag-muted">Checking</span>');
    expect(pending).toContain('<div class="skeleton" aria-hidden="true">');
    expect(block(html, "entry not-listed", "article")).toContain(
      '<span class="tag tag-muted">Not listed</span>',
    );
    expect(html).toContain("1 not ranked &middot; 1 still checking &middot; 1 unavailable");
  });

  it("measures staleness from generatedAt, not the clock", () => {
    const base = variant("states");
    const later = renderResultsPage({ ...base, generatedAt: "2026-11-16T00:00:00Z" });
    // best-of-lists (weekly) is exactly 14 days old: not stale yet.
    expect(later).not.toContain("Stale data");
    const justOver = renderResultsPage({ ...base, generatedAt: "2026-11-16T00:00:00.001Z" });
    expect(card(justOver, "best-of-lists")).toContain("Stale data");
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
    const source: SourceInfo = {
      id: "evil",
      name: x,
      homepage: `https://evil.example/"${x}`,
      attribution: x,
      license: { kind: "license", name: x, url: `https://license.example/"${x}` },
      cadence: { every: 1, unit: "day" },
    };
    const computed: SourceInfo = {
      id: "evil-computed",
      name: x,
      homepage: source.homepage,
      cadence: { every: 1, unit: "day" },
      license: { kind: "computed", text: x, terms: { name: x, url: `https://tos.example/"${x}` } },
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
      {
        source: { ...computed, id: "evil-stale" },
        measured: x,
        status: "ranked",
        metrics: [{ kind: "rank", rank: 3, scope: { kind: "topic", label: x } }],
        freshness: { asOf: "2026-01-01T00:00:00Z" },
        note: x,
      },
      { source: { ...source, id: "evil-2" }, measured: x, status: "unranked" },
      {
        source: { ...computed, id: "evil-5", license: { kind: "not-stated" } },
        measured: x,
        status: "unranked",
        freshness: { asOf: x },
      },
      { source: { ...source, id: "evil-3" }, measured: x, status: "error", message: x },
      { source: { ...computed, id: "evil-4" }, measured: x, status: "pending", note: x },
    ];
    const html = renderResultsPage({
      sample: true,
      generatedAt: "2026-12-24T12:00:00Z",
      repo: { owner: "o", repo: "r", description: x, language: x, topics: [x] },
      results,
    });
    // The payload's text survives (escaped), so check for live markup rather than CSP_UNSAFE.
    expect(html).not.toMatch(/<script|<style|<img/i);
    expect(html).not.toContain("onerror='");
    expect(html).not.toContain('"<');
    expect(html).toContain(escaped);
    expect(html).toContain(`href="https://evil.example/&quot;${escaped}"`);
    expect(html).toContain(`href="https://tos.example/&quot;${escaped}"`);
    // Every new place a value lands: highlight tile, stale card, not-listed line, credits.
    expect(block(html, "figures", "ul")).toContain(
      `<span class="figure-label">of 2 · ${escaped}</span><span class="figure-source">${escaped} <span class="figure-jump" aria-hidden="true">&darr;</span></span>`,
    );
    expect(card(html, "evil-stale")).toContain("Stale data");
    expect(block(html, "entry not-listed", "article")).toContain(`>${escaped}</a>, <a `);
    expect(block(html, "entry not-listed", "article")).toContain(
      `<time datetime="${escaped}">${escaped}</time>`,
    );
    const credits = block(html, "section sources-section", "section");
    expect(credits).toContain(`<dt>Provides</dt><dd>${escaped}</dd>`);
    expect(credits).toContain(`<dt>Attribution</dt><dd>${escaped}</dd>`);
    expect(credits).toContain(`<dt>Terms</dt><dd>${escaped}. Not a data license`);
    expect(credits).toContain(`<dt>Attribution</dt><dd>Data from ${escaped}</dd>`);
  });

  describe("when no source ranks the repo", () => {
    const base = variant("none");
    const [first, second] = base.results;
    if (first?.status !== "unranked" || second?.status !== "unranked") {
      throw new Error("expected unranked results");
    }

    it("lists one source in the singular, and a source without a check date by name", () => {
      const html = renderResultsPage({
        ...base,
        results: [{ source: first.source, measured: first.measured, status: "unranked" }],
      });
      expect(html).toContain(
        "We checked 1 source: EvanLi/Github-Ranking. Most rankings cover only",
      );
    });

    it("drops the unconfirmed line once GitHub has confirmed the repo exists", () => {
      const html = renderResultsPage({ ...base, repo: { ...base.repo, verified: true } });
      expect(pageText(html)).toContain(NOT_RANKED_HEADLINE);
      expect(html).not.toContain("We haven’t confirmed");
    });

    it("escapes source names in the checked line", () => {
      const html = renderResultsPage({
        ...base,
        results: [{ ...first, source: { ...first.source, name: "<b>x</b>" } }],
      });
      expect(html).toContain("We checked 1 source: &lt;b&gt;x&lt;/b&gt; (checked");
      expect(html).not.toContain("<b>x</b>");
    });

    it("never says not ranked when a source could not answer", () => {
      const html = renderResultsPage({
        ...base,
        results: [
          first,
          { source: second.source, measured: second.measured, status: "error", message: "Down." },
        ],
      });
      expect(pageText(html)).not.toContain(NOT_RANKED_HEADLINE);
      expect(html).toContain("sample-org/new-project couldn’t be checked right now.");
      expect(html).toContain(
        "Not every source could be checked right now, so this is not a final answer yet.",
      );
    });
  });

  it("adds a canonical link and noindex only when asked, never canonical on samples", () => {
    const real = { ...variant("small"), sample: false };
    const canonical = renderResultsPage(real, { canonicalUrl: "https://example.test/a/B" });
    expect(canonical).toContain('<link rel="canonical" href="https://example.test/a/B">');
    expect(canonical).not.toContain("noindex");
    const hidden = renderResultsPage(real, { noindex: true });
    expect(hidden).toContain('<meta name="robots" content="noindex">');
    expect(hidden).not.toContain("canonical");
    const sample = renderResultsPage(variant("small"), {
      canonicalUrl: "https://example.test/a/b",
    });
    expect(sample).not.toContain("canonical");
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
        {
          source: { ...first.source, id: "u", homepage: "javascript:alert(2)" },
          measured: "m",
          status: "unranked",
        },
      ],
    });
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("data:text");
    expect(html).toContain(`<span>${first.source.name}</span>`);
  });

  it("includes a lookup form on ranked pages and Try again on unavailable pages", () => {
    const rankedHtml = renderResultsPage(variant("popular"));
    expect(rankedHtml).toContain('action="/lookup"');
    expect(rankedHtml).toContain('href="#q"');

    const unavailableHtml = renderResultsPage(variant("unavailable"));
    expect(unavailableHtml).toContain(
      '<a class="btn" href="/sample-org/unreachable-demo">Try again</a>',
    );
    expect(unavailableHtml).not.toContain("Other sources on this page are unaffected.");
    expect(unavailableHtml).toContain("Try again in a moment.");
  });

  it("omits At a glance when no fresh highlight exists, and deduplicates license names in credits", () => {
    const staleOnly: ResultsPageModel = {
      sample: true,
      generatedAt: "2026-12-24T12:00:00Z",
      repo: { owner: "sample-org", repo: "stale-only" },
      results: [
        {
          source: {
            id: "dedup-source",
            name: "Dedup Source",
            homepage: "https://dedup.example/",
            attribution: "Data from Dedup Source, CC BY-SA 4.0",
            license: {
              kind: "license",
              name: "CC BY-SA 4.0",
              url: "https://creativecommons.org/licenses/by-sa/4.0/",
            },
            cadence: { every: 1, unit: "week" },
          },
          measured: "Weekly rankings",
          status: "ranked",
          metrics: [{ kind: "rank", rank: 5, scope: { kind: "global", label: "All" } }],
          freshness: { asOf: "2026-11-01T00:00:00Z" },
        },
      ],
    };
    const html = renderResultsPage(staleOnly);
    expect(html).not.toContain('class="glance"');
    expect(html).toContain(
      '<span class="credit">Data from Dedup Source, CC BY-SA 4.0 &middot; <a href="https://creativecommons.org/licenses/by-sa/4.0/">License terms</a></span>',
    );
    expect(html).not.toContain("CC BY-SA 4.0 &middot; License: <a");
  });

  it("shows GitHub metadata, role tags, and a jump link on verified not-ranked-listed pages", () => {
    const html = renderResultsPage(variant("not-ranked-listed"));
    expect(html).toContain('<p class="deck">');
    expect(html).toContain('<li class="repo-language">Rust</li>');
    expect(html).toContain('<span class="tag tag-info">Score</span>');
    expect(html).toContain('<span class="tag tag-info">Listed</span>');
    expect(html).toContain(
      '<a href="#results">See below <span aria-hidden="true">&darr;</span></a>',
    );
    expect(html).not.toContain("We haven’t confirmed");
  });
});
