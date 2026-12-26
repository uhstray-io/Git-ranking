/**
 * SAMPLE DATA ONLY. Made-up results-page models for the dev-only design previews
 * (/__preview, enabled by PREVIEW_ROUTES="true") and for tests. Nothing here is a real
 * ranking: the repositories are fictional ("sample-org/...") and every number is invented.
 * Never import this from production code paths.
 *
 * The sources are the kinds surveyed in docs/research/ranking-sources.md, with their real
 * names, homepages and data licenses, so the design can be judged against what real cards
 * will need to show. None of them is connected (the live sources are in
 * src/rankings/registry.ts).
 */
import type { ResultsPageModel, SourceInfo, SourceResult } from "../results/model";
import { GITHUB_STAR_RANK_SOURCE_ID } from "../results/rules";
import { seeAlsoLinks } from "../results/see-also";

/** Fixed "now" for every sample page, so ages and staleness are stable. */
const GENERATED_AT = "2026-12-24T12:00:00Z";

const CC_BY_SA = {
  kind: "license",
  name: "CC BY-SA 4.0",
  url: "https://creativecommons.org/licenses/by-sa/4.0/",
} as const;

const DAILY = { every: 1, unit: "day" } as const;
const WEEKLY = { every: 1, unit: "week" } as const;

/** Source metadata as real cards would show it (names, links and licenses per the survey). */
export const SAMPLE_SOURCES = {
  githubStars: {
    id: GITHUB_STAR_RANK_SOURCE_ID,
    name: "GitHub star rank",
    homepage: "https://docs.github.com/en/rest/search/search",
    license: {
      kind: "computed",
      text: "Computed by Git Ranking from GitHub API data",
      terms: {
        name: "GitHub Terms of Service",
        url: "https://docs.github.com/en/site-policy/github-terms/github-terms-of-service",
      },
    },
    cadence: { every: 6, unit: "hour" },
  },
  evanLi: {
    id: "evanli-github-ranking",
    name: "EvanLi/Github-Ranking",
    homepage: "https://github.com/EvanLi/Github-Ranking",
    attribution: "Data from EvanLi/Github-Ranking",
    license: { kind: "license", name: "MIT", url: "https://opensource.org/license/mit" },
    cadence: DAILY,
  },
  awesome: {
    id: "awesome-ecosystems",
    name: "awesome.ecosyste.ms",
    homepage: "https://awesome.ecosyste.ms",
    attribution: "Data from ecosyste.ms",
    license: CC_BY_SA,
    cadence: DAILY,
  },
  packages: {
    id: "packages-ecosystems",
    name: "packages.ecosyste.ms",
    homepage: "https://packages.ecosyste.ms",
    attribution: "Data from ecosyste.ms",
    license: CC_BY_SA,
    cadence: DAILY,
  },
  scorecard: {
    id: "openssf-scorecard",
    name: "OpenSSF Scorecard",
    homepage: "https://scorecard.dev",
    attribution: "Data from OpenSSF Scorecard",
    license: {
      kind: "license",
      name: "CDLA Permissive 2.0",
      url: "https://cdla.dev/permissive-2-0/",
    },
    cadence: WEEKLY,
  },
  bestOf: {
    id: "best-of-lists",
    name: "best-of-lists",
    homepage: "https://github.com/best-of-lists/best-of",
    attribution: "Data from best-of-lists",
    license: CC_BY_SA,
    cadence: WEEKLY,
  },
  openDigger: {
    id: "opendigger-openrank",
    name: "OpenDigger OpenRank",
    homepage: "https://github.com/X-lab2017/open-digger",
    license: {
      kind: "license",
      name: "CC0 1.0",
      url: "https://creativecommons.org/publicdomain/zero/1.0/",
    },
    cadence: { every: 1, unit: "month" },
  },
  risingStars: {
    id: "js-rising-stars",
    name: "JavaScript Rising Stars",
    homepage: "https://risingstars.js.org",
    // The survey found no license on the data repo: "License not stated", credited by name.
    license: { kind: "not-stated" },
    cadence: { every: 1, unit: "year" },
  },
  ross: {
    id: "ross-index",
    name: "ROSS Index (Runa Capital)",
    homepage: "https://runacap.com/ross-index/",
    attribution: "Data from the ROSS Index by Runa Capital",
    license: {
      kind: "license",
      name: "CC BY-ND 4.0",
      url: "https://creativecommons.org/licenses/by-nd/4.0/",
    },
    cadence: { every: 3, unit: "month" },
  },
} as const satisfies Record<string, SourceInfo>;

const S = SAMPLE_SOURCES;

const MEASURED = {
  githubStars: "Stars on GitHub, ranked against every public repository",
  evanLi: "Top 100 repositories by stars, overall and per language",
  awesome: "Inclusion in curated “awesome” lists",
  packages: "Rank of its npm package among all npm packages",
  scorecard: "Automated security-practice checks, scored 0 to 10",
  bestOf: "Curated category ranking by projectrank",
  openDigger: "Influence in the open-source collaboration network",
  risingStars: "Stars added during the year, among JavaScript projects",
  ross: "Fastest-growing open-source startups by star growth",
} as const;

/** A source that was checked and does not list the repo, checked at `asOf`. */
function unranked(
  source: SourceInfo,
  measured: string,
  asOf = "2026-12-24T06:00:00Z",
): SourceResult {
  return { source, measured, status: "unranked", freshness: { asOf } };
}

const popular: ResultsPageModel = {
  sample: true,
  generatedAt: GENERATED_AT,
  repo: {
    owner: "sample-org",
    repo: "stellar-ui",
    description: "A fictional JavaScript UI library, used to preview a popular repository's page.",
    language: "JavaScript",
    stars: 248_310,
    topics: ["ui", "components", "frontend", "javascript"],
  },
  results: [
    {
      source: S.githubStars,
      measured: MEASURED.githubStars,
      status: "ranked",
      metrics: [
        { kind: "rank", rank: 22, scope: { kind: "global", label: "All of GitHub" } },
        { kind: "rank", rank: 3, scope: { kind: "language", label: "JavaScript" } },
        { kind: "rank", rank: 1, scope: { kind: "topic", label: "Topic: components" } },
      ],
      freshness: { asOf: "2026-12-24T09:00:00Z" },
    },
    {
      source: S.evanLi,
      measured: MEASURED.evanLi,
      status: "ranked",
      metrics: [
        { kind: "rank", rank: 22, outOf: 100, scope: { kind: "global", label: "Most stars" } },
        { kind: "rank", rank: 3, outOf: 100, scope: { kind: "language", label: "JavaScript" } },
      ],
      freshness: { asOf: "2026-12-24T00:00:00Z" },
      entryUrl: "https://github.com/EvanLi/Github-Ranking/tree/master/Top100",
    },
    {
      source: S.awesome,
      measured: MEASURED.awesome,
      status: "ranked",
      metrics: [
        {
          kind: "membership",
          count: 87,
          noun: "awesome lists",
          items: [
            { name: "awesome-react", detail: "66k stars" },
            { name: "awesome-javascript", detail: "34k stars" },
            { name: "awesome-ui-components", detail: "9.1k stars" },
          ],
          categories: ["UI Frameworks", "Component Libraries", "Front-end Development"],
        },
      ],
      freshness: { asOf: "2026-12-23T18:00:00Z" },
      note: "Being listed is not a position: lists are ordered by their own size.",
    },
    {
      source: S.packages,
      measured: MEASURED.packages,
      status: "ranked",
      metrics: [
        {
          kind: "percentile",
          topPercent: 0.01,
          basis: "downloads",
          scope: { kind: "registry", label: "npm" },
        },
        {
          kind: "percentile",
          topPercent: 0.02,
          basis: "dependent packages",
          scope: { kind: "registry", label: "npm" },
        },
        { kind: "count", value: 1_215_630_607, label: "downloads last month" },
        { kind: "count", value: 48_200, label: "dependent packages" },
      ],
      freshness: { asOf: "2026-12-23T00:00:00Z" },
    },
    {
      source: S.scorecard,
      measured: MEASURED.scorecard,
      status: "ranked",
      metrics: [{ kind: "score", value: 7.3, max: 10, label: "Scorecard score" }],
      freshness: { asOf: "2026-12-14T00:00:00Z" },
    },
    {
      source: S.bestOf,
      measured: MEASURED.bestOf,
      status: "ranked",
      metrics: [
        {
          kind: "rank",
          rank: 2,
          scope: { kind: "category", label: "best-of-react · UI Components" },
        },
        { kind: "score", value: 41, label: "projectrank" },
      ],
      freshness: { asOf: "2026-12-17T00:00:00Z" },
    },
    {
      source: S.openDigger,
      measured: MEASURED.openDigger,
      status: "ranked",
      metrics: [
        {
          kind: "score",
          value: 3708.21,
          label: "OpenRank",
          scope: { kind: "period", label: "2025" },
        },
        {
          kind: "score",
          value: 412.6,
          label: "OpenRank",
          scope: { kind: "period", label: "Nov 2026" },
        },
      ],
      freshness: { asOf: "2026-12-02T00:00:00Z" },
      note: "A score, not a position: higher means more influence.",
    },
    {
      source: S.risingStars,
      measured: MEASURED.risingStars,
      status: "ranked",
      metrics: [
        { kind: "rank", rank: 4, outOf: 165, scope: { kind: "period", label: "2025 overall" } },
        { kind: "rank", rank: 1, scope: { kind: "category", label: "2025 · UI Components" } },
        { kind: "count", value: 18_400, label: "stars added in 2025" },
      ],
      freshness: { asOf: "2026-01-06T00:00:00Z" },
    },
  ],
  seeAlso: seeAlsoLinks({ owner: "sample-org", repo: "stellar-ui" }, "JavaScript"),
};

const small: ResultsPageModel = {
  sample: true,
  generatedAt: GENERATED_AT,
  repo: {
    owner: "sample-org",
    repo: "tiny-toml",
    description: "A fictional TOML parser for Rust, used to preview a small repository's page.",
    language: "Rust",
    stars: 412,
    topics: ["toml", "parser"],
  },
  results: [
    {
      source: S.githubStars,
      measured: MEASURED.githubStars,
      status: "ranked",
      metrics: [
        // The first two are past the GitHub star rank highlight thresholds (100,000 overall,
        // 10,000 per language or topic): shown here, but only the topic rank is highlighted.
        { kind: "rank", rank: 389_120, scope: { kind: "global", label: "All of GitHub" } },
        { kind: "rank", rank: 14_210, scope: { kind: "language", label: "Rust" } },
        { kind: "rank", rank: 38, scope: { kind: "topic", label: "Topic: toml" } },
      ],
      freshness: { asOf: "2026-12-24T09:00:00Z" },
    },
    {
      source: S.awesome,
      measured: MEASURED.awesome,
      status: "ranked",
      metrics: [
        {
          kind: "membership",
          count: 2,
          noun: "awesome lists",
          items: [
            { name: "awesome-rust", detail: "52k stars" },
            { name: "awesome-toml", detail: "310 stars" },
          ],
          categories: ["Parsing", "Configuration"],
        },
      ],
      freshness: { asOf: "2026-12-23T18:00:00Z" },
    },
    unranked(S.evanLi, MEASURED.evanLi),
    unranked(S.scorecard, MEASURED.scorecard),
    // A monthly source, last crawled earlier in the month: the "checked" line lists each date.
    unranked(S.openDigger, MEASURED.openDigger, "2026-12-02T00:00:00Z"),
  ],
  seeAlso: seeAlsoLinks({ owner: "sample-org", repo: "tiny-toml" }, "Rust"),
};

const none: ResultsPageModel = {
  sample: true,
  generatedAt: GENERATED_AT,
  repo: {
    owner: "sample-org",
    repo: "new-project",
    description: "A fictional brand-new repository, used to preview a page with no rankings.",
    stars: 3,
  },
  results: [
    unranked(S.evanLi, MEASURED.evanLi),
    unranked(S.awesome, MEASURED.awesome),
    unranked(S.packages, MEASURED.packages),
    unranked(S.scorecard, MEASURED.scorecard),
    unranked(S.bestOf, MEASURED.bestOf),
    unranked(S.openDigger, MEASURED.openDigger),
  ],
  seeAlso: seeAlsoLinks({ owner: "sample-org", repo: "new-project" }),
};

const states: ResultsPageModel = {
  sample: true,
  generatedAt: GENERATED_AT,
  repo: {
    owner: "sample-org",
    repo: "mixed-states",
    description:
      "A fictional Python tool, used to preview every per-source state on one page: ranked, stale, unavailable, checking and not ranked.",
    language: "Python",
    stars: 8_420,
    topics: ["cli", "developer-tools"],
  },
  results: [
    {
      source: S.githubStars,
      measured: MEASURED.githubStars,
      status: "ranked",
      metrics: [
        { kind: "rank", rank: 9_812, scope: { kind: "global", label: "All of GitHub" } },
        { kind: "rank", rank: 1_105, scope: { kind: "language", label: "Python" } },
      ],
      freshness: { asOf: "2026-12-24T09:00:00Z" },
    },
    {
      source: S.bestOf,
      measured: MEASURED.bestOf,
      status: "ranked",
      metrics: [
        {
          kind: "rank",
          rank: 14,
          scope: { kind: "category", label: "best-of-python · Developer Tools" },
        },
        { kind: "score", value: 22, label: "projectrank" },
      ],
      // Weekly source, 52.5 days old at GENERATED_AT: more than twice its cadence, so stale.
      freshness: { asOf: "2026-11-02T00:00:00Z" },
    },
    {
      source: S.scorecard,
      measured: MEASURED.scorecard,
      status: "error",
      message: "OpenSSF Scorecard didn't respond in time. Try again in a few minutes.",
    },
    {
      source: S.packages,
      measured: MEASURED.packages,
      status: "pending",
      note: "Matching this repository to its packages. Reload in a minute.",
    },
    unranked(S.evanLi, MEASURED.evanLi),
  ],
  seeAlso: seeAlsoLinks({ owner: "sample-org", repo: "mixed-states" }, "Python"),
};

const single: ResultsPageModel = {
  sample: true,
  generatedAt: GENERATED_AT,
  repo: {
    owner: "sample-org",
    repo: "fast-csv",
    verified: true,
    description: "A fictional streaming CSV parser in Go, ranked by one source.",
    language: "Go",
    stars: 12_480,
    topics: ["csv", "go", "streaming"],
  },
  results: [
    {
      source: S.evanLi,
      measured: MEASURED.evanLi,
      status: "ranked",
      metrics: [{ kind: "rank", rank: 64, outOf: 100, scope: { kind: "language", label: "Go" } }],
      freshness: { asOf: "2026-12-24T00:00:00Z" },
      entryUrl: "https://github.com/EvanLi/Github-Ranking/tree/master/Top100",
    },
    unranked(S.awesome, MEASURED.awesome),
    unranked(S.scorecard, MEASURED.scorecard),
    unranked(S.openDigger, MEASURED.openDigger),
  ],
  seeAlso: seeAlsoLinks({ owner: "sample-org", repo: "fast-csv" }, "Go"),
};

const notRankedListed: ResultsPageModel = {
  sample: true,
  generatedAt: GENERATED_AT,
  repo: {
    owner: "sample-org",
    repo: "quiet-crypto",
    verified: true,
    description:
      "A fictional audited cryptography library, listed and scored without a position rank.",
    language: "Rust",
    stars: 1_940,
    topics: ["cryptography", "security", "rust"],
  },
  results: [
    {
      source: S.scorecard,
      measured: MEASURED.scorecard,
      status: "ranked",
      metrics: [{ kind: "score", value: 8.6, max: 10, label: "Scorecard score" }],
      freshness: { asOf: "2026-12-22T00:00:00Z" },
      entryUrl: "https://scorecard.dev/viewer/?uri=github.com/sample-org/quiet-crypto",
    },
    {
      source: S.awesome,
      measured: MEASURED.awesome,
      status: "ranked",
      metrics: [
        {
          kind: "membership",
          count: 1,
          noun: "awesome lists",
          presence: "In at least one awesome list",
          items: [{ name: "awesome-rust", detail: "52k stars" }],
        },
      ],
      freshness: { asOf: "2026-12-23T18:00:00Z" },
      entryUrl: "https://awesome.ecosyste.ms/",
    },
    unranked(S.evanLi, MEASURED.evanLi),
    unranked(S.bestOf, MEASURED.bestOf),
  ],
  seeAlso: seeAlsoLinks({ owner: "sample-org", repo: "quiet-crypto" }, "Rust"),
};

const unavailable: ResultsPageModel = {
  sample: true,
  generatedAt: GENERATED_AT,
  repo: {
    owner: "sample-org",
    repo: "unreachable-demo",
    description: "A fictional repository used to preview when no source can be reached.",
    language: "TypeScript",
    stars: 520,
  },
  results: [
    {
      source: S.evanLi,
      measured: MEASURED.evanLi,
      status: "error",
      message: "EvanLi/Github-Ranking did not answer in time.",
    },
    {
      source: S.scorecard,
      measured: MEASURED.scorecard,
      status: "error",
      message: "OpenSSF Scorecard is having trouble right now (HTTP 503).",
    },
    {
      source: S.awesome,
      measured: MEASURED.awesome,
      status: "error",
      message: "awesome.ecosyste.ms could not be reached right now.",
    },
  ],
  seeAlso: seeAlsoLinks({ owner: "sample-org", repo: "unreachable-demo" }, "TypeScript"),
};

export interface PreviewVariant {
  /** URL slug: /__preview/results/<id>. */
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly model: ResultsPageModel;
}

/** Every results-page preview, in the order the /__preview index lists them. */
export const PREVIEW_VARIANTS: readonly PreviewVariant[] = [
  {
    id: "popular",
    title: "Popular repository",
    description: "Ranked by eight sources: ranks, percentiles, scores and list memberships.",
    model: popular,
  },
  {
    id: "small",
    title: "Small repository",
    description:
      "Ranked by two sources (a star rank past the highlight thresholds); the rest collapse into one “Not listed in” line.",
    model: small,
  },
  {
    id: "none",
    title: "No rankings",
    description: "Checked six sources, none list the repository: the compact empty state.",
    model: none,
  },
  {
    id: "states",
    title: "Per-source states",
    description:
      "Ranked, stale data (derived from the cadence), unavailable (error), still checking, and not ranked.",
    model: states,
  },
  {
    id: "single",
    title: "Single ranking",
    description:
      "Ranked by one source with three unranked: tests the single-tile At a glance layout.",
    model: single,
  },
  {
    id: "not-ranked-listed",
    title: "Not ranked, but listed and scored",
    description:
      "Verified repository with no position rank, scored by OpenSSF Scorecard and listed on awesome.ecosyste.ms.",
    model: notRankedListed,
  },
  {
    id: "unavailable",
    title: "All sources unavailable",
    description:
      "Every source failed to respond: tests the unavailable outcome, Try again link and error copy.",
    model: unavailable,
  },
];

export function findPreviewVariant(id: string): PreviewVariant | undefined {
  return PREVIEW_VARIANTS.find((v) => v.id === id);
}
