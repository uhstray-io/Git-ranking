/**
 * "See also" links (src/results/see-also.ts) and how the results page shows sources that list
 * or score a repo without ranking it (presence metrics, the not-ranked page's extra line).
 */
import { describe, expect, it } from "vitest";
import type { Metric, ResultsPageModel, SourceResult } from "../src/results/model";
import { NOT_RANKED_HEADLINE, renderResultsPage } from "../src/results/render";
import {
  GITHUB_TRENDING_URL,
  seeAlsoLinks,
  starHistoryChartUrl,
  trendingSlug,
  trendingUrl,
} from "../src/results/see-also";
import { pageText } from "./support";

const NOW = "2026-12-26T10:00:00.000Z";
const CSP_UNSAFE = /<script|<style|\sstyle=|\son[a-z]+=/i;

describe("trendingSlug (Linguist default_alias)", () => {
  it.each([
    ["TypeScript", "typescript"],
    ["C++", "c++"],
    ["C#", "c%23"],
    ["F#", "f%23"],
    ["Jupyter Notebook", "jupyter-notebook"],
    ["Objective-C", "objective-c"],
    ["Visual Basic .NET", "visual-basic-.net"],
    ["1C Enterprise", "1c-enterprise"],
  ])("%s -> %s", (language, slug) => {
    expect(trendingSlug(language)).toBe(slug);
  });

  it.each(["Ren'Py", "Graphviz (DOT)", "F*", "", " C", "Go/Lang", "<script>", "x?y=1"])(
    "is not certain for %j",
    (language) => {
      expect(trendingSlug(language)).toBeUndefined();
      expect(trendingUrl(language)).toBe(GITHUB_TRENDING_URL);
    },
  );

  it("falls back to all languages without a language", () => {
    expect(trendingUrl(undefined)).toBe("https://github.com/trending");
    expect(trendingUrl("Rust")).toBe("https://github.com/trending/rust");
  });
});

describe("seeAlsoLinks", () => {
  it("always offers the star chart and GitHub Trending, worded as pointers", () => {
    const links = seeAlsoLinks({ owner: "react", repo: "react" }, "JavaScript");
    expect(links).toEqual([
      {
        name: "Star history chart",
        url: "https://www.star-history.com/?repos=react%2Freact&type=date",
        note: "Its stars over time, drawn by Star History",
      },
      {
        name: "GitHub Trending: JavaScript",
        url: "https://github.com/trending/javascript",
        note: "JavaScript repositories trending on GitHub today; not a check of this repository",
      },
    ]);
    expect(seeAlsoLinks({ owner: "o", repo: "r" })[1]).toEqual({
      name: "GitHub Trending",
      url: "https://github.com/trending",
      note: "What is trending on GitHub today; not a check of this repository",
    });
  });

  it("encodes the repository in the chart URL", () => {
    expect(starHistoryChartUrl({ owner: "my-org", repo: "my.repo_x" })).toBe(
      "https://www.star-history.com/?repos=my-org%2Fmy.repo_x&type=date",
    );
  });
});

const PRESENCE: Metric = {
  kind: "membership",
  count: 1,
  noun: "Star History pages",
  items: [],
  presence: "Has a Star History page",
};

function listingResult(id: string, metric: Metric): SourceResult {
  return {
    source: {
      id,
      name: `Source ${id}`,
      homepage: `https://${id}.example/`,
      license: { kind: "not-stated" },
    },
    measured: `What ${id} shows`,
    status: "ranked",
    metrics: [metric],
    freshness: { asOf: NOW },
    entryUrl: `https://${id}.example/repo`,
  };
}

function unrankedResult(id: string): SourceResult {
  return {
    source: {
      id,
      name: `Source ${id}`,
      homepage: `https://${id}.example/`,
      license: { kind: "not-stated" },
    },
    measured: `What ${id} ranks`,
    status: "unranked",
    freshness: { asOf: NOW },
  };
}

function model(results: SourceResult[], extra: Partial<ResultsPageModel> = {}): ResultsPageModel {
  return {
    repo: { owner: "octocat", repo: "Hello-World" },
    results,
    generatedAt: NOW,
    sample: false,
    ...extra,
  };
}

describe("results page: listing-only sources", () => {
  it("keeps the not-ranked headline and still shows their cards", () => {
    const html = renderResultsPage(
      model([
        listingResult("pages", PRESENCE),
        listingResult("score", { kind: "score", value: 7.3, max: 10, label: "Scorecard score" }),
        unrankedResult("board"),
      ]),
    );
    const text = pageText(html);
    expect(text).toContain(NOT_RANKED_HEADLINE);
    expect(text).toContain("We checked 1 ranking source: Source board (checked");
    expect(text).toContain(
      "2 more sources list or score it without ranking it: Source pages, Source score. See below.",
    );
    expect(html).toContain('id="source-pages"');
    expect(html).toContain('id="source-score"');
    expect(text).toContain("Ranked in 0 of 3 sources · 2 list or score it · 1 not ranked");
    // A presence metric is a word, never a count.
    expect(html).toContain(
      '<li class="metric metric-membership metric-presence"><span class="metric-value">Listed</span><span class="metric-label">Has a Star History page</span></li>',
    );
    expect(html).not.toContain('<ul class="figures"');
    expect(html).not.toMatch(CSP_UNSAFE);
  });

  it("does not count a listing as a rank on a ranked page", () => {
    const rank: Metric = { kind: "rank", rank: 4, scope: { kind: "global", label: "All" } };
    const html = renderResultsPage(
      model([listingResult("pages", PRESENCE), listingResult("rank", rank)]),
    );
    const text = pageText(html);
    expect(text).toContain("Ranked in 1 of 2 sources · 1 lists or scores it");
    expect(text).toContain("1/2 source ranks it");
    expect(text).toContain("Rankings by source");
    // Presence is never a tile; the rank is.
    expect(
      [...html.matchAll(/<a class="figure" href="#source-([^"]+)"/g)].map((m) => m[1]),
    ).toEqual(["rank"]);
  });

  it("an unavailable page says so without claiming nothing answered", () => {
    const error: SourceResult = {
      source: {
        id: "down",
        name: "Down",
        homepage: "https://down.example/",
        license: { kind: "not-stated" },
      },
      measured: "x",
      status: "error",
      message: "Down did not answer in time.",
    };
    const text = pageText(renderResultsPage(model([listingResult("pages", PRESENCE), error])));
    expect(text).toContain("couldn’t be checked right now");
    expect(text).toContain("Not every source could be checked right now");
  });
});

describe("results page: See also", () => {
  it("renders the links on ranked and not-ranked pages, escaped, with no script or style", () => {
    const links = [
      { name: 'Chart "<b>"', url: "https://example.test/?a=1&b=<2>", note: "Note & <i>" },
      { name: "Bad", url: "javascript:alert(1)", note: "never a link" },
    ];
    for (const results of [[unrankedResult("board")], [listingResult("pages", PRESENCE)]]) {
      const html = renderResultsPage(model(results, { seeAlso: links }));
      const section = html.slice(html.indexOf('<section class="section see-also"'));
      expect(section).toContain(
        '<a class="see-also-name" href="https://example.test/?a=1&amp;b=&lt;2&gt;">Chart &quot;&lt;b&gt;&quot; <span aria-hidden="true">&#8599;</span></a>',
      );
      expect(section).toContain('<span class="list-item-detail">Note &amp; &lt;i&gt;</span>');
      expect(section).not.toContain("javascript:");
      expect(section).toContain("They are pointers, not rankings");
      expect(html).not.toMatch(CSP_UNSAFE);
    }
  });

  it("renders nothing without links", () => {
    expect(renderResultsPage(model([unrankedResult("board")]))).not.toContain("see-also");
  });
});
