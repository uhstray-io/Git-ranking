/**
 * "See also" links (pure): pages that exist for every repository, offered without any check.
 * They are pointers, never presence claims, so they are not ranking sources and never affect a
 * page's outcome.
 *
 * - Star History chart: `https://www.star-history.com/?repos=<owner>%2F<repo>&type=date`
 *   draws any public repository's stars over time (the chart is built in the visitor's
 *   browser; Git Ranking fetches nothing).
 * - GitHub Trending: the trending page of the repo's primary language, or the all-languages
 *   page. Git Ranking does not fetch github.com/trending (whether automated access fits
 *   GitHub's Acceptable Use Policies is the owner's decision, AGENTS.md). If that changes, a
 *   real trending check belongs in a normal `RankingSource` (src/rankings/sources/), and this
 *   link can stay as the pointer for repositories that are not trending.
 */
import type { RepoRef } from "../github";
import type { SeeAlsoLink } from "./model";

export const STAR_HISTORY_ORIGIN = "https://www.star-history.com";

export const GITHUB_TRENDING_URL = "https://github.com/trending";

/** The Star History chart of one repository. */
export function starHistoryChartUrl(repo: RepoRef): string {
  return `${STAR_HISTORY_ORIGIN}/?repos=${encodeURIComponent(`${repo.owner}/${repo.repo}`)}&type=date`;
}

/**
 * Language names whose Trending slug is certain: letters, digits, spaces and `+ # . -`.
 * Anything else (an apostrophe, parentheses, `*`, ...) gets the all-languages page.
 */
const SLUGGABLE_LANGUAGE = /^[A-Za-z0-9][A-Za-z0-9 +#.-]*$/;

/**
 * The github.com/trending/<slug> path segment for a Linguist language name, or `undefined`
 * when it is not certain. The slug is Linguist's `default_alias` (`name.downcase.gsub(/\s/,
 * '-')`, lib/linguist/language.rb), percent-encoded except `+`: "C++" -> "c++", "C#" ->
 * "c%23", "Jupyter Notebook" -> "jupyter-notebook" (checked against github.com/trending/c++,
 * /c%23 and /jupyter-notebook on 2026-12-26).
 */
export function trendingSlug(language: string): string | undefined {
  if (!SLUGGABLE_LANGUAGE.test(language)) return undefined;
  const alias = language.toLowerCase().replace(/\s/g, "-");
  return encodeURIComponent(alias).replace(/%2B/g, "+");
}

/** GitHub Trending for `language` when its slug is certain, else all languages. */
export function trendingUrl(language: string | undefined): string {
  const slug = language === undefined ? undefined : trendingSlug(language);
  return slug === undefined ? GITHUB_TRENDING_URL : `${GITHUB_TRENDING_URL}/${slug}`;
}

/** The "See also" links of a repo page. `language`: GitHub's primary language, if known. */
export function seeAlsoLinks(repo: RepoRef, language?: string): SeeAlsoLink[] {
  const slug = language === undefined ? undefined : trendingSlug(language);
  return [
    {
      name: "Star history chart",
      url: starHistoryChartUrl(repo),
      note: "Its stars over time, drawn by Star History",
    },
    {
      name:
        slug === undefined || language === undefined
          ? "GitHub Trending"
          : `GitHub Trending: ${language}`,
      url: trendingUrl(language),
      note:
        slug === undefined || language === undefined
          ? "What is trending on GitHub today; not a check of this repository"
          : `${language} repositories trending on GitHub today; not a check of this repository`,
    },
  ];
}
