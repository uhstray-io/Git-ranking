# Ranking sources for Git Ranking: research survey

Date: 2026-12-24. Every finding comes from a request made on that date, either a page fetched or an API call made with `curl` (no API keys, no sign-ups). Probe URLs are cited inline.

Notation:

- **Per-repo lookup**: **Y** means you can query a given `owner/repo` directly. **N** means only full lists exist, so we would have to pre-crawl them and index them ourselves.
- **Feasibility** is rated for a Cloudflare Worker:
  - **Easy**: fetch on request, then cache.
  - **Medium**: needs a scheduled pre-crawl into KV/D1, or a mapping step.
  - **Hard**: needs a paid tier, HTML scraping of undocumented markup, or a large crawl.
  - **Not viable**: dead, blocked, or forbidden.
- `unverified:` marks a claim I could not confirm from a primary source, with the reason.

**Addendum (2026-12-26): Rising Repos.** This survey left out [Rising Repos](https://risingrepos.com/),
the user's own site: daily boards of GitHub repositories gaining stars faster than their own pace
predicts. It has a per-repo lookup (**Y**, `GET /api/repo/<owner>/<name>?format=json`, no auth;
404 when the repo was on no board), states no data license, and is **Easy**. It was added as Git
Ranking's first source; details in
[architecture.md, "Rising Repos"](../architecture.md#rising-repos-first-source).

**Addendum (2026-12-26): five more sources integrated.** Chosen by the user and wired in as
live, per-request sources with only the Cache API (no database, no cron); facts re-checked live
the same day with a few requests per site. Details in
[architecture.md, "External sources"](../architecture.md#external-sources-live-per-request).

- **EvanLi/Github-Ranking:** the daily CSV is fetched live (today's, else yesterday's; it is
  committed at about 04:07 UTC), cached 6 h under one key, and indexed once per isolate. Its
  ranks are `rank` metrics ("#22 of 100 · Most stars on GitHub"). Contrary to item 4 below,
  parsing it fits the Free plan: reading only rank, item and repo_url with `indexOf` takes
  about 1 ms of CPU in workerd (measured locally; first parse up to 3 ms).
- **Star History:** presence only (`GET /<owner>/<repo>/`, lowercased; the `<title>` tells a
  page from a soft 404, which other casing gets). The rank number is not shown.
- **LibHunt:** presence only, by `HEAD /r/<owner>/<repo>` (200 or 404, no body). Disabled the
  same day: it answers HTTP 403 to every request from the Worker (200 from a home machine), so
  the user took it off the live site; the code stays.
- **OpenSSF Scorecard:** the aggregate score per repo; not rename-aware, case-sensitive.
- **awesome.ecosyste.ms:** presence via the read-only `/projects/<slug>/lists?per_page=1`
  (a lookup-created record has no lists; no total count is given, so "at least one list").
  `/projects/lookup` creates records and is never called.
- **GitHub Trending:** not fetched (the Acceptable Use question is the user's); a "See also"
  link to the language's trending page instead.

---

## 1. Summary table

| #   | Source                                    | What it ranks                                                                                     | Per-repo lookup                    | Access method                             | Auth                   | Feasibility                              |
| --- | ----------------------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------- | ----------------------------------------- | ---------------------- | ---------------------------------------- |
| 1   | GitHub REST Search API (derived rank)     | Global, per-language and per-topic rank by stars (we compute it)                                  | Y                                  | Official REST API                         | Token strongly advised | Easy                                     |
| 2   | GitHub Trending (github.com/trending)     | Daily, weekly and monthly trending, overall and per language (up to 25)                           | N                                  | HTML only                                 | None                   | Medium (cron scrape, ToS caveat)         |
| 3   | Star History (star-history.com)           | Global star rank plus per-repo GitHub Trending history                                            | Y                                  | HTML (`<title>`) plus official SVG badge  | None                   | Easy to embed the badge, Medium to parse |
| 4   | EvanLi/Github-Ranking                     | Top 100 by stars and forks, plus top 100 for each of 34 languages, daily                          | N (one CSV)                        | Raw CSV on GitHub                         | None                   | Easy (daily cron)                        |
| 5   | best-of-lists (best-of.org)               | About 21 curated lists, each with a category and a "projectrank" score                            | N (per-list CSV)                   | Raw YAML/CSV on GitHub                    | None                   | Medium (weekly cron)                     |
| 6   | awesome.ecosyste.ms                       | Which "awesome" lists include the repo, and under which categories                                | Y                                  | Official REST API                         | None (5000/h anon.)    | Easy                                     |
| 7   | packages.ecosyste.ms                      | Percentile rank within each package registry (downloads, dependents, stars) and a "critical" flag | Y (by repo URL)                    | Official REST API                         | None (5000/h anon.)    | Easy                                     |
| 8   | OpenSSF Scorecard                         | Security-practices score from 0 to 10                                                             | Y                                  | Official REST API                         | None                   | Easy                                     |
| 9   | deps.dev (Google)                         | Stars, Scorecard, linked packages, 30-day downloads                                               | Y                                  | Official REST API                         | None                   | Easy                                     |
| 10  | OpenSSF Best Practices badge              | Badge level (passing, silver or gold) and a percentage                                            | Y (by repo URL)                    | JSON endpoint                             | None                   | Easy                                     |
| 11  | OpenDigger / OpenRank (X-lab)             | OpenRank influence score, monthly and yearly (a score, not a rank)                                | Y                                  | Static JSON files                         | None                   | Easy                                     |
| 12  | JavaScript Rising Stars                   | Yearly JS ranking by stars added, overall and per tag                                             | N (one JSON per year)              | Raw JSON on GitHub                        | None                   | Easy (yearly cron)                       |
| 13  | Runa ROSS Index                           | Fastest-growing OSS startups by star growth, quarterly                                            | N (one CSV per quarter)            | Raw CSV on GitHub                         | None                   | Easy (quarterly cron)                    |
| 14  | Best of JS (bestofjs.org)                 | JS projects ranked by stars and by star trends (daily to yearly), per tag                         | N (lookup is by slug)              | HTML and `.md` pages                      | None                   | Medium/Hard                              |
| 15  | CNCF Landscape                            | Category membership and CNCF maturity level (graduated, incubating, sandbox)                      | N (one YAML/JSON file)             | Raw file plus JSON                        | None                   | Medium (cron)                            |
| 16  | CLOMonitor (CNCF)                         | Repository-health score from 0 to 100 plus a letter rating                                        | Y (by foundation and project name) | Official API                              | None                   | Medium (needs mapping via landscape)     |
| 17  | Homebrew analytics                        | Install rank over 30, 90 and 365 days, among about 23.6k formulae                                 | N (one list)                       | Official JSON                             | None                   | Medium (cron plus mapping)               |
| 18  | hugovk/top-pypi-packages                  | Top 15,000 PyPI packages by monthly downloads                                                     | N (one JSON)                       | Static JSON                               | None                   | Medium (monthly cron plus mapping)       |
| 19  | npm downloads API                         | Download counts (no rank)                                                                         | Y (by package)                     | Official API                              | None                   | Easy, but no rank                        |
| 20  | pypistats.org                             | PyPI download counts (no rank)                                                                    | Y (by package)                     | Official API                              | None                   | Easy, but rate-limited and no rank       |
| 21  | crates.io                                 | Download counts; you can sort by downloads                                                        | Y (by crate)                       | Official API plus daily DB dump           | None (UA required)     | Medium                                   |
| 22  | lib.rs                                    | Crate rank within each category (for example "#21 in Encoding")                                   | Y (by crate)                       | HTML only                                 | None                   | Hard                                     |
| 23  | LibHunt                                   | Mentions, activity score, and "alternatives" ranking                                              | Y (`/r/owner/repo`)                | HTML only                                 | None                   | Hard                                     |
| 24  | Hacker News (Algolia API)                 | HN stories linking the repo, with points                                                          | Y                                  | Official API                              | None                   | Easy (buzz, not a rank)                  |
| 25  | Trendshift                                | Trending score, daily to yearly, with history and per-language rank                               | Y (paid API only)                  | Paid REST API; HTML keyed by numeric ID   | Bearer token, $9/mo    | Hard (ToS bars redistribution)           |
| 26  | Snyk (security.snyk.io, formerly Advisor) | Package health score out of 100                                                                   | Y (by package)                     | HTML only                                 | None                   | Hard                                     |
| 27  | ClickHouse GitHub events / GH Archive     | You build your own rankings with SQL over GitHub events                                           | Y (via SQL)                        | Public SQL playground                     | None                   | Hard (data gaps)                         |
| 28  | OSS Insight                               | (formerly) trending, collections and per-repo analytics                                           | —                                  | API returns `410 Gone`                    | —                      | **Not viable (shut down 2026-12-04)**    |
| 29  | Gitstar Ranking                           | (formerly) global star rank                                                                       | —                                  | DNS fails; repo archived                  | —                      | **Not viable**                           |
| 30  | npms.io                                   | (formerly) npm quality and popularity scores                                                      | Y                                  | API frozen since 2023                     | —                      | **Not viable (stale)**                   |
| 31  | Libraries.io (SourceRank)                 | (formerly) SourceRank                                                                             | Y                                  | Site redirects to Sonar; API key required | Key                    | **Not viable for MVP**                   |
| 32  | Others checked                            | OpenSauced, Papers with Code, Criticality Score, Open Hub, Socket.dev, OSSRank, GitHut            | —                                  | —                                         | —                      | **Not viable** (see §3)                  |

---

## 2. Per-source details

### 2.1 GitHub REST API, as a derived rank (the backbone)

- **What:** GitHub has no "rank" endpoint. You can compute a global star rank as the `total_count` of `GET /search/repositories?q=stars:>N`, plus 1. Adding `language:X` or `topic:Y` gives per-language or per-topic rank.
  - I probed `q=stars:>100000` and it returned `total_count: 151`.
  - Cross-check: `react/react` has 251,494 stars and is ranked #22 by both EvanLi's CSV and Star History.
- **Per-repo:** Y. One `GET /repos/{owner}/{repo}` call, then one search call for each dimension.
  - Renames redirect: `facebook/react` now resolves to `react/react`. ecosyste.ms (a 301) and LibHunt ("Moved to") both show this.
- **Limits:**
  - Primary: unauthenticated 60 requests/hour; a PAT or GitHub App gets 5,000/hour; GitHub Apps scale up to 12,500/hour, or 15,000/hour on Enterprise Cloud. Source: https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api.
  - Secondary: no more than 100 concurrent requests and 900 REST points per minute (same page).
  - Search: 30/min authenticated and 10/min unauthenticated, with at most 1,000 results per query. Source: https://docs.github.com/en/rest/search/search. Only `total_count` matters for rank, so the 1,000-result cap does not affect us.
  - Observed: `GET https://api.github.com/rate_limit` returned `core.limit: 60` and `search.limit: 10` unauthenticated, and `graphql.limit: 0` (GraphQL requires auth).
- **ToS:** "Abuse or excessively frequent requests to GitHub via the API may result in the temporary or permanent suspension". Also: "You may not share API tokens to exceed GitHub's rate limitations." Source: https://docs.github.com/en/site-policy/github-terms/github-terms-of-service (section H). API use is not "scraping" under the AUP. Source: https://docs.github.com/en/site-policy/acceptable-use-policies/github-acceptable-use-policies.
- **Freshness:** live.
- **Feasibility:** **Easy**, if we use a token (preferably a GitHub App) and cache derived ranks in KV for hours. Unauthenticated calls from Workers would share Cloudflare egress IPs, so we should not rely on them. `unverified:` I did not measure IP sharing; this is a design precaution.

### 2.2 GitHub Trending (https://github.com/trending)

- **What:** repos trending daily, weekly or monthly, overall and per language. One probe on 2026-12-24 returned 23 `<article class="Box-row">` items, each with "stars today".
- **Per-repo:** N. Only the current list exists, and there is no history. History is available from Star History (2.3) and the Trendshift API (2.25).
- **Access:** HTML only. There is no official API.
  - https://github.com/robots.txt does not disallow `/trending` for `User-agent: *`. It sets `Crawl-delay: 1` for named AI bots.
  - The AUP defines scraping and allows it for "Researchers … for research purposes" (only if publications are open access) and for "Archivists … for archival purposes". It forbids using scraped data for spam or for selling personal info. Source: https://docs.github.com/en/site-policy/acceptable-use-policies/github-acceptable-use-policies.
  - `unverified:` whether a public commercial site re-displaying trending positions falls within "research/archival". The AUP is silent on that case, so get legal review or ask GitHub.
- **Freshness:** continuous.
- **Feasibility:** **Medium.** An hourly cron would fetch the overall page and the top N languages, then store a history table in D1. The markup is undocumented and can break.

### 2.3 Star History (https://www.star-history.com)

- **What:**
  - A per-repo page `/{owner}/{repo}` whose `<title>` reads, for example, `react/react - 251.6k Stars · Global Rank #22`.
  - The page body shows "Nearby Ranks" and a "GitHub Trending History" (for example "Trended 22 days · best rank # 1 on Oct 15, 2026", with per-language entries such as "JavaScript # 3").
  - The homepage has Weekly and All-time top-20 leaderboards.
  - Probe: https://www.star-history.com/react/react.
- **Per-repo:** Y, by HTML.
  - An official badge exists at `https://api.star-history.com/badge?repo=react/react`. It is SVG with `Cache-Control: public, s-maxage=86400`, and the rank is drawn as paths, so the number cannot be parsed from it.
  - There is also `https://api.star-history.com/svg?repos=…` for charts.
- **Access:** robots.txt disallows only `/embed`. No API docs or ToS page: `/terms` and `/terms-of-service` both returned 404. The site is maintained by Bytebase, according to the homepage. The repo `star-history/star-history` was last pushed 2026-12-20.
- **Feasibility:** **Easy** to embed the official badge. **Medium** to parse the rank and trending history from HTML, which is undocumented and fragile.
  - Recommendation: ask Bytebase for permission or a JSON endpoint before parsing.

### 2.4 EvanLi/Github-Ranking (https://github.com/EvanLi/Github-Ranking)

- **What:** top 100 by stars, top 100 by forks, and top 100 per language for 34 languages (36 lists, 3,600 rows).
  - The repo description says "Automatically update daily".
  - Repo: MIT license, 13.4k stars, pushed 2026-12-24, not archived.
- **Access:** one raw CSV per day:
  - `https://raw.githubusercontent.com/EvanLi/Github-Ranking/master/Data/github-ranking-YYYY-MM-DD.csv` (2026-12-24 was 717 KB and returned HTTP 200).
  - Columns: `rank,item,repo_name,stars,forks,language,repo_url,username,issues,last_commit,description`.
  - Markdown views are in `/Top100/*.md`.
- **Per-repo:** N, but one file covers everything.
- **Feasibility:** **Easy.** A daily cron parses the CSV and upserts into D1, keyed by `repo_url`. Only about 3k repos ever appear.

### 2.5 best-of-lists (https://github.com/best-of-lists/best-of, https://best-of.org)

- **What:** curated, auto-updated "best-of" lists. The index links about 21 lists, for example best-of-python, best-of-ml-python, best-of-web-python, best-of-react, best-of-jupyter and best-of-scala.
  - Each project has a `category` and a computed `projectrank` with `projectrank_placing`.
  - Lists are CC-BY-SA-4.0 (best-of-python and best-of-ml-python, from the GitHub API license field). best-of-python was pushed 2026-12-17.
- **Access:**
  - Each list repo has `projects.yaml` (curation) and weekly snapshots in `history/YYYY-MM-DD_projects.csv`. best-of-python had 410 history files; the latest was `2026-11-19_projects.csv`.
  - The snapshot columns include `github_id, category, star_count, projectrank, projectrank_placing, pypi_monthly_downloads, npm_monthly_downloads, trending`.
  - Example: https://raw.githubusercontent.com/lukasmasuch/best-of-python/main/history/2026-11-19_projects.csv
- **Per-repo:** N.
- **Feasibility:** **Medium.** A weekly cron must find the newest history CSV in each list, which means one GitHub contents-API call per list (or the git trees API), then fetch the raw CSV. Attribution and share-alike apply.

### 2.6 awesome.ecosyste.ms (https://awesome.ecosyste.ms)

- **What:** an index of "awesome" lists and the projects listed in them, with the category and sub-category headings the project sits under.
- **Per-repo:** Y.
  - `GET https://awesome.ecosyste.ms/api/v1/projects/lookup?url=https://github.com/{owner}/{repo}` returns the project with `categories` and `sub_categories`, plus `lists_url`.
  - `GET …/projects/github.com%2F{owner}%2F{repo}/lists` returns each list, with its URL, `projects_count` and the list repo's stars.
  - Probe: ripgrep appears in 87 lists, including alebcay/awesome-shell (38k★).
- **Limits:**
  - Response headers: `x-ratelimit-limit: 5000` and `x-ratelimit-tier: anonymous`.
  - A "polite pool" applies if you identify with an email (`mailto` parameter, User-Agent or `From` header). Source: https://ecosyste.ms/api.
- **License:** data is CC BY-SA 4.0 and code is AGPL-3. Commercial licences are available. Source: https://ecosyste.ms/, https://ecosyste.ms/api.
- **Feasibility:** **Easy.** Fetch on request and cache for about a day.
  - Note: membership is not a rank. We can rank lists by their own stars ("listed in N awesome lists, the largest being …").

### 2.7 packages.ecosyste.ms (https://packages.ecosyste.ms)

- **What:** package metadata across registries (npm, PyPI, crates, Maven, Ubuntu, …).
  - Each package has `rankings`, which are percentiles within the registry. Lower is better: for npm `react`, `rankings.downloads: 0.0024` and `average: 0.017`.
  - Each package also has `downloads` (with `downloads_period: last-month`), dependent package and repo counts, and `critical: true`.
- **Per-repo:** Y.
  - `GET https://packages.ecosyste.ms/api/v1/packages/lookup?repository_url=https://github.com/{owner}/{repo}` returns every package that links to the repo (100 for facebook/react, many of them repackagings such as Maven webjars or Ubuntu packages).
  - Also `GET /api/v1/registries/npmjs.org/packages/{name}`.
- **Limits and license:** same as 2.6 (5000/h anonymous, CC BY-SA 4.0).
- **Feasibility:** **Easy.** One call per repo. We should filter to the "primary" package or packages: same registry as the repo language, or the highest downloads.
- The companion `repos.ecosyste.ms` (`/api/v1/hosts/GitHub/repositories/{owner}%2F{repo}`) redirects on renames. It returned 301 to `react%2Freact`, so we must follow redirects.

### 2.8 OpenSSF Scorecard (https://scorecard.dev)

- **What:** an automated security-practices score from 0 to 10, made of per-check scores.
- **Per-repo:** Y.
  - `GET https://api.securityscorecards.dev/projects/github.com/{owner}/{repo}`, also at `api.scorecard.dev`.
  - Probe: facebook/react returned `score: 7.3`, dated 2026-12-14, scorecard `v5.7.0`, with `Cache-Control: max-age=600`.
- **Coverage and freshness:** "scans more than 1.3 million repositories every week". Results are cached on Fastly. Three checks are omitted at scale. The BigQuery public dataset "is no longer available". Source: https://github.com/ossf/scorecard#public-data.
  - Repos outside the scanned set have no data. `unverified:` the exact response code for an unscanned repo; I did not probe one.
- **License:** "Data provided by the REST API is licensed under the CDLA Permissive 2.0" (same README). No rate limit is stated.
- **Feasibility:** **Easy.** Fetch on request and cache for 1 day.

### 2.9 deps.dev (https://deps.dev, API https://api.deps.dev/v3)

- **What:**
  - Project metadata: `GET /v3/projects/github.com%2F{owner}%2F{repo}` returns `starsCount`, `forksCount`, `license` and `scorecard`. The embedded Scorecard was dated 2026-08-24, older than 2.8.
  - Linked packages: `GET /v3/projects/{id}:packageversions` (max 1,500).
  - 30-day downloads: `GET /v3/systems/{npm|pypi|…}/packages/{name}:downloadStats`. npm `react` returned `downloads30Days: 1215630607`.
- **Terms:**
  - "Use of the deps.dev API is subject to the Google API Terms of Service"
  - "Clients are expressly permitted to cache data served by the API"
  - Generated data is CC-BY 4.0.
  - Source: https://docs.deps.dev/api/v3/. No rate limit is stated.
  - Responses carry `access-control-allow-origin: *` and `cache-control: public, max-age=3600`.
- **Feasibility:** **Easy.** Useful mainly to map a repo to its packages and to fetch download counts. No rank is provided.

### 2.10 OpenSSF Best Practices badge (https://www.bestpractices.dev)

- **What:** a self-certified best-practices badge with levels passing, silver or gold, plus `tiered_percentage`.
- **Per-repo:** Y. `GET https://www.bestpractices.dev/en/projects.json?url=https%3A%2F%2Fgithub.com%2F{owner}%2F{repo}`. For curl/curl it returned `badge_level: gold`, `tiered_percentage: 300`.
  - robots.txt disallows only `/users` paths.
- **License:** `unverified:` the data license; I did not locate a statement.
- **Feasibility:** **Easy**, but coverage is small: only projects that applied.

### 2.11 OpenDigger / OpenRank (https://github.com/X-lab2017/open-digger)

- **What:** OpenRank, a collaboration-network influence score. It is published per repo by month and by year, alongside other metrics such as activity.
- **Per-repo:** Y. Static files:
  - `https://oss.open-digger.cn/github/{owner}/{repo}/openrank.json`. For react/react the 2025 value was 3708.21. Last-Modified was 2026-12-02, which suggests monthly updates.
  - `meta.json` holds labels, for example `Tech-0: Web Frameworks`.
  - The older host `oss.x-lab.info` serves files frozen at 2024-11.
- **License:** data is CC0 1.0. "Anyone may copy, modify, redistribute, and use the data commercially". Source: README, https://github.com/X-lab2017/open-digger.
- **Rank caveat:** these are scores, not positions. The OpenRank leaderboard at `https://open-leaderboard.x-lab.info/` failed with a TLS handshake error (curl exit 35, schannel). `unverified:` whether a leaderboard dataset with positions exists.
- **Feasibility:** **Easy.** Fetch on request and cache for about a week.

### 2.12 JavaScript Rising Stars (https://risingstars.js.org)

- **What:** a yearly ranking of JS projects by stars added, overall and per tag.
- **Access:** `https://raw.githubusercontent.com/bestofjs/javascript-risingstars/develop/data/{year}.json`, available for 2016 to 2025.
  - `2025.json` is dated 2026-01-06 and has 165 projects, with fields `full_name`, `stars`, `delta`, `monthly[]` and `tags`.
  - `unverified:` the repo has no detected license (`license: null` from the GitHub API).
- **Feasibility:** **Easy.** Load each year once into D1.

### 2.13 Runa Capital ROSS Index (https://runacap.com/ross-index/)

- **What:** a quarterly ranking of "top trending open-source startups" by GitHub star growth. The latest edition listed is Q3 2026.
- **Access:** `https://raw.githubusercontent.com/RunaCapital/ROSS-Index/main/2026/Q3/ross-index-2026-q3.csv`, with 20 rows.
  - Columns include `Repo ID, Repo Name, Company Name, …, Stars Growth (x)`.
  - The repo was pushed 2026-10-13.
- **License:** CC-BY-ND-4.0 (`LICENSE.md`). We can display a repo's position with attribution and a link. `unverified:` whether re-presenting rows counts as a "derivative"; get legal review.
- **Feasibility:** **Easy.** A quarterly cron loads the data. The CSV includes the GitHub numeric repo ID.

### 2.14 Best of JS (https://bestofjs.org)

- **What:** about 3,701 curated JS and web projects (from the `.md` listing), ranked by total stars and by star trends (daily, weekly, monthly, quarterly, yearly), with tags. The README says "Everyday a scheduled task checks project data from GitHub". The repo `bestofjs/bestofjs` was pushed 2026-12-23.
- **Access:**
  - Markdown variants of the pages exist. The listing is `https://bestofjs.org/projects.md?page=1&limit=100&sort=most-stars&scope=all`. Project pages look like `https://bestofjs.org/projects/react.md` and give the repository, stars and trends.
  - The listing does not include the GitHub repo, so mapping repo to slug needs one fetch per project page.
  - The old static API `https://bestofjs-static-api.vercel.app/projects-full.json` still responds, but its payload is `"date":"2024-08-10…"`. It is stale; do not use it.
  - robots.txt: `Allow: /`.
- **Feasibility:** **Medium/Hard.** We need a one-time crawl of about 3.7k `.md` pages to build the mapping, then daily listing crawls. Asking the maintainers for a JSON export would be better.

### 2.15 CNCF Landscape (https://landscape.cncf.io, https://github.com/cncf/landscape)

- **What:** cloud-native projects by category and sub-category, with the CNCF maturity level (`project: graduated`, `incubating` or `sandbox`).
- **Access:**
  - `https://raw.githubusercontent.com/cncf/landscape/master/landscape.yml` is 1.18 MB and has 1,084 `repo_url` entries, 41 of them graduated.
  - `https://landscape.cncf.io/data/full.json` is 4 MB.
  - Entries also carry `clomonitor_name`.
- **License:** the repo is Apache-2.0. `unverified:` the license for landscape data specifically.
- **Feasibility:** **Medium.** A daily cron would parse the file and index it by `repo_url`. Parsing 4 MB needs Workers Paid CPU (see §4).

### 2.16 CLOMonitor (https://clomonitor.io)

- **What:** a repository-health score (`score.global`) and a letter rating. Example: kubernetes scored 77.85 with rating "a".
- **Access:** `GET https://clomonitor.io/api/projects/{foundation}/{project}` (with `cache-control: max-age=300`), plus `/badge`. It is keyed by foundation and project name, not by repo, so we map via `clomonitor_name` from the landscape (2.15).
- **License:** `unverified:` ToS and license, not found. The robots.txt URL served the SPA HTML instead of a robots file.
- **Feasibility:** **Medium.**

### 2.17 Homebrew analytics (https://formulae.brew.sh/analytics/)

- **What:** an install rank for formulae.
  - `https://formulae.brew.sh/api/analytics/install-on-request/30d.json` returned 23,593 items for 2026-11-24 to 2026-12-24, starting `{"number":1,"formula":"gh",…}`. 90-day and 365-day variants exist.
  - Formula JSON (`/api/formula/{name}.json`) gives `homepage` and `urls.head.url`, which are GitHub URLs for many formulae. For ripgrep it gives `https://github.com/BurntSushi/ripgrep`.
- **Terms:** "Aggregate reports and their JSON representations are available from the Homebrew analytics site". Source: https://docs.brew.sh/Analytics. No license or terms statement was found (`unverified:`).
- **Feasibility:** **Medium.** A daily cron fetches the analytics file plus the formula index, then maps formulae to GitHub repos.

### 2.18 hugovk/top-pypi-packages (https://hugovk.dev/top-pypi-packages/)

- **What:** "A monthly dump of the 15,000 most-downloaded packages from PyPI", updated on the 1st of each month by GitHub Actions. `top-pypi-packages.min.json` has `last_update 2026-12-01`, 15,000 rows, and #1 is boto3.
  - `unverified:` the license; the GitHub API reports no license.
- **Feasibility:** **Medium.** A monthly cron loads the rank by package. The package-to-repo mapping comes from 2.7 or 2.9.

### 2.19 npm downloads API (https://api.npmjs.org)

- `GET https://api.npmjs.org/downloads/point/last-month/{pkg}` returned react at 1,230,818,642 downloads for 2026-11-23 to 2026-12-22. It gives counts only, with no rank.
- `unverified:` rate limits, since I did not fetch the npm docs.
- **Feasibility:** **Easy**, but 2.7 already provides a percentile rank.

### 2.20 pypistats.org (https://pypistats.org/api/)

- Counts only. "IP-based rate limiting is imposed application-wide". A response header showed `X-Ratelimit-Limit: 60`.
- The site asks you to cache: "you should not need to fetch results from the same API endpoint more than once per day". For bulk work it says use BigQuery.
- **Feasibility:** **Easy** for occasional use. It is superseded by 2.7 and 2.18.

### 2.21 crates.io

- **What:** `GET https://crates.io/api/v1/crates/{name}` returns `downloads`, `recent_downloads` and `repository` (for serde: 2,002,868,247 total downloads). Listing with `?sort=downloads` gives the rank order; `meta.total` was 422,387.
- **Policy:** RFC 3463 says: "maximum of 1 request per second", a user-agent "that allows us to uniquely identify your application", and a database dump every 24 hours. Source: https://rust-lang.github.io/rfcs/3463-crates-io-policy-update.html.
  - The crates.io `/data-access` page is a SPA, so WebFetch got only its title. `unverified:` that the live page matches the RFC text exactly.
- **Feasibility:** **Medium.** Fetching per crate works, but getting a rank means paging the sorted list or importing the dump. 2.7 gives percentiles without that work.

### 2.22 lib.rs (https://lib.rs)

- **What:** crates are sorted "by their overall quality score", and each crate page shows its category rank, for example `https://lib.rs/crates/serde` shows "#21 in Encoding". Source: https://lib.rs/about.
- **Access:** HTML only. robots.txt allows `/crates/{name}` but disallows `/search`, `/keywords/` and other paths. No API or export is documented on /about.
- **Feasibility:** **Hard.** It needs HTML scraping and mapping repo to crate. `unverified:` its ToS on automated reuse.

### 2.23 LibHunt (https://www.libhunt.com)

- **What:** a per-repo page `https://www.libhunt.com/r/{owner}/{repo}` with mentions (2,062 for react), stars, an activity score (9.8), and #1–21 "alternatives" ranked by co-mention.
- **Terms:** content "contributed directly to LibHunt are licensed under" CC BY-SA 4.0. Reuse of HTML, CSS or JS design is forbidden. There is no scraping clause (last updated 2021-01-02). Source: https://www.libhunt.com/terms.
  - robots.txt is empty (comment only). `/api` returns 404.
  - It showed stale stars (245,808 versus about 251.5k live).
- **Feasibility:** **Hard.** HTML only and a fragile parse.

### 2.24 Hacker News via Algolia (https://hn.algolia.com/api)

- **What:** stories that link to the repo, with points. For example, `search?query="github.com/astral-sh/uv"&restrictSearchableAttributes=url&tags=story` returned 19 hits, the top one with 753 points.
- **Limits:** `unverified:` the docs page is JS-rendered, so I could not read the rate limit.
- **Feasibility:** **Easy.** It measures community buzz, not a ranking.

### 2.25 Trendshift (https://trendshift.io)

- **What:** a "daily momentum ranking" (top 25 per day) with weekly, monthly and yearly views.
  - Each repo page `/repositories/{numericId}` shows the daily overall rank, per-language rank, medals, and momentum (stars, forks, merged PRs).
  - The ranking formula is not published.
- **API:** a paid "Signal" plan at $9/month includes the REST API. Source: https://trendshift.io/signal.
  - The OpenAPI spec at https://api.trendshift.io/openapi.json (v0.5.1) includes `/v1/repositories?full_names=…`, `/v1/trending/{daily|weekly|monthly|yearly}` and `/v1/github-trending/{date}`, which archives github.com/trending.
  - Auth is `Authorization: Bearer ts_live_…`. The limit is "100 requests per minute" per token, and responses are cached per token for 15 minutes.
- **ToS:** "The raw data returned by the MCP server and the API is licensed for use within your own products and analysis." Raw data may not be redistributed, resold or published without permission. Effective 2026-12-22. Source: https://trendshift.io/tos.
  - robots.txt disallows `/api/`.
  - HTML repo URLs use numeric IDs. `/repositories/{owner}/{repo}` returned 404, and the sitemap lists no repo pages.
- **Feasibility:** **Hard.** It needs a paid token, and publishing ranks per repo looks like "publishing raw data", which requires their permission. It is a good partnership candidate.

### 2.26 Snyk (https://security.snyk.io/package/{eco}/{pkg})

- `https://snyk.io/advisor/npm-package/react` returns 301 to `security.snyk.io`. The page says its database was "upgraded with data you may have seen previously within Snyk Advisor".
- It shows a "Package Health Score" (react: 95/100), popularity, maintenance and community.
- HTML only, and no API is mentioned. `unverified:` ToS.
- **Feasibility:** **Hard.** Avoid it.

### 2.27 ClickHouse GitHub events (https://ghe.clickhouse.tech/) and GH Archive

- **What:** a public SQL playground (`https://play.clickhouse.com/?user=play`) over the `github_events` table. Any star or fork ranking can be computed from it.
- **Data quality:** the ClickHouse page says the dataset is "exactly as complete as the GH Archive feed". It also says that since mid-2025 that feed reports almost only `PushEvent`, so stars, forks, issues and PRs are undercounted for 2025–2026.
  - On 2026-12-24, `max(created_at)` returned 2026-12-16 14:59:58, about 8 days of lag.
- **Feasibility:** **Hard.** The data gap and lag make it unreliable for star rankings, and no SLA or terms are stated.

### 2.28 OSS Insight (https://ossinsight.io): shut down

- `GET https://api.ossinsight.io/v1/trends/repos/` returns `410 Gone` with the body `"The OSSInsight API was shut down on December 4, 2026."` and the headers `Sunset: Fri, 04 Dec 2026` and `Deprecation`.
- The site is a read-only archive. The data, cut off at 2026-11-30, is offered as Parquet on Hugging Face via https://ossinsight.io/data. Source: https://ossinsight.io/blog/ossinsight-is-shutting-down. The post does not state a data license.
- **Not viable** as a live source. A one-off historical import is possible, but the license is unknown.

### 2.29 Gitstar Ranking: dead

- DNS for `gitstar-ranking.com` fails. Cloudflare DoH returned `Status 2`, "No Reachable Authority … returned REFUSED".
- The repo `k0kubun/gitstar-ranking` is `archived: true`.
- **Not viable.**

### 2.30 npms.io: stale

- `https://api.npms.io/v2/package/react` returns `analyzedAt: 2023-01-13` with react version 18.2.0.
- **Not viable.**

### 2.31 Libraries.io (SourceRank): effectively unavailable

- `https://libraries.io/` and `/api` return 302 to a SonarSource product page. `/npm/react` returns 403, and `/api/npm/react` returns 401 without a key. The GitHub repo `librariesio/libraries.io` is still pushed (2026-12-16).
- `unverified:` whether the API works with a key; I did not sign up, by design.
- **Not viable for MVP.** ecosyste.ms (2.6, 2.7) covers the same ground under an open license.

### 2.32 Others checked and rejected

- **OpenSauced:** `open-sauced/app` is archived, last pushed 2025-03-21.
- **Papers with Code:** `paperswithcode.com` returns 302 to `huggingface.co/papers/trending`.
- **OpenSSF Criticality Score:** the README says public infrastructure "has not been running since May 2026, with the last successful run completing in July 2025". GCS and BigQuery have been gone since Aug 2026. Only `data/20250725_all.csv.gz` (30 MB) remains in the repo. This is stale, so do not use it. Source: https://github.com/ossf/criticality_score.
- **Open Hub (openhub.net)** and **Socket.dev** HTML: both returned 403 with a Cloudflare "Just a moment..." challenge. Per instructions I did not attempt to bypass it. Socket's keyed API was not evaluated.
- **OSSRank (ossrank.com):** DNS resolves to 66.241.124.96, but the TLS handshake failed twice (curl exit 35, schannel). I did not investigate further. `unverified:` whether this is a site outage or a local network issue.
- **GitHut 2.0** (madnight.github.io/githut): ranks languages, not repos. Out of scope.
- **GitHub Octoverse:** an annual blog post, now at `blog.github.com/news-insights/octoverse/` (301). It is a static editorial list. At most, add it manually.

---

## 3. Recommendation

### MVP (launch with these 8)

1. **GitHub Search-derived star rank** (global, per language, per topic). This is the backbone. The API is official, the result is accurate (it matches EvanLi and Star History at #22 for react), and it works for any repo. It also gives us canonical-name resolution for renames.
2. **EvanLi/Github-Ranking.** One MIT-licensed CSV per day gives authoritative "Top 100 overall / in {language}" badges. The cron cost is trivial.
3. **awesome.ecosyste.ms.** It answers "listed in N awesome lists (under category X)" for any repo, with one keyless API call. It is CC BY-SA, so we must attribute.
4. **packages.ecosyste.ms.** It gives the percentile rank within npm, PyPI, crates and other registries by downloads and dependents, plus a "critical" flag. One keyless call covers every registry, which avoids four separate registry integrations.
5. **OpenSSF Scorecard.** It is the standard security-health score, per repo, with an open license (CDLA-P-2.0) and weekly updates.
6. **best-of-lists.** Its curated category rankings (projectrank and placing) fill the "category rank" slot the product needs. It is CC-BY-SA, with a weekly cron.
7. **OpenDigger OpenRank.** A CC0 per-repo influence score from static JSON, with no licensing friction. We present it as a score, not a rank.
8. **JS Rising Stars and ROSS Index** (bundled as "editorial annual and quarterly rankings"). Each is a tiny static file with a well-known, citable ranking, loaded once a year or once a quarter.

### Add later

- **Star History** (global rank plus trending history). Its data is unique and high value, but undocumented. Ask Bytebase for permission or a JSON endpoint; meanwhile, embedding their official badge is low risk.
- **GitHub Trending** (hourly cron history), after a ToS and legal check on the AUP's scraping clause.
- **CNCF Landscape and CLOMonitor** (maturity plus health score for cloud-native repos).
- **Homebrew analytics** and **top-pypi-packages**, which give absolute ranks rather than percentiles, once the package mapping is built.
- **Best of JS**, ideally after asking the maintainers for an export.
- **OpenSSF Best Practices badge** (small coverage, cheap) and **deps.dev** (package mapping and download fallback).
- **Hacker News**, as a "buzz" panel rather than a ranking.
- **Trendshift**, only through a partnership or explicit permission, given its no-redistribution ToS.

### Avoid

- **Dead or stale:** OSS Insight (410 since 2026-12-04), Gitstar Ranking (DNS dead, archived), npms.io (frozen 2023), OpenSauced, Papers with Code, Criticality Score (last run July 2025), and the bestofjs static API (frozen 2024-08).
- **Blocked or keyed:** Libraries.io (redirects to Sonar, key required), Open Hub and Socket.dev (Cloudflare challenge), OSSRank (unreachable).
- **Fragile or ToS-risky HTML:** LibHunt, lib.rs and Snyk. Their data overlaps with ecosyste.ms and Scorecard.
- **Data-quality risk:** ClickHouse and GH Archive-based star rankings, because event coverage collapsed in 2025 according to ClickHouse.

---

## 4. Cross-cutting architecture implications

1. **Two ingestion modes.**
   - **On-request with cache:** GitHub, awesome and packages ecosyste.ms, Scorecard, OpenDigger, deps.dev, Best Practices, HN.
     - Cache in KV or the Workers Cache API, with per-source TTLs: Scorecard about 1 day (weekly scans); OpenDigger about 7 days (monthly files); ecosyste.ms about 1 day (it sends `Cache-Control: max-age=86400`); GitHub ranks a few hours.
     - Fan out with `Promise.allSettled` so one slow source does not block the page.
   - **Cron pre-crawl into D1:** EvanLi (daily), best-of (weekly), Rising Stars (yearly), ROSS (quarterly), later CNCF, Homebrew, top-pypi and GitHub Trending.
     - Store `(source, list, rank, score, category, repo_id, full_name, fetched_at)` and index by lowercased `full_name` and by GitHub repo ID.
2. **Canonical repo identity.** Repos get renamed or transferred; `facebook/react` is now `react/react`, as seen across ecosyste.ms, LibHunt and Best of JS. On request:
   - Resolve `owner/repo` to the canonical name and numeric ID via GitHub `GET /repos` (which follows redirects).
   - Then query sources with the canonical name, and fall back to the requested name.
   - Store the repo ID in D1 wherever the source gives one (ROSS does; for EvanLi, use the URL).
3. **GitHub token is required.**
   - Unauthenticated access is 60 requests/hour per IP and 10 searches/min. Authenticated access is 5,000/hour and 30 searches/min.
   - Use a **GitHub App** installation token, stored as a Worker secret, which scales to 12,500/hour.
   - Each derived rank costs one search call. Cache the results, and batch-compute the top-N repos in cron to avoid search bursts on popular pages.
   - The ToS forbids sharing tokens to exceed limits, so do not pool tokens.
4. **Workers plan.** Free Workers allow 10 ms CPU per request or cron, and 50 subrequests per invocation. Paid allows up to 5 min CPU (15 min for crons at intervals of 1 hour or more) and 10,000 subrequests. Memory is 128 MB on both. Source: https://developers.cloudflare.com/workers/platform/limits/.
   - Parsing the 717 KB EvanLi CSV, about 21 best-of CSVs, or the 4 MB CNCF JSON in a cron **needs Workers Paid**.
   - An alternative is to pre-process in GitHub Actions and push to D1 or R2.
5. **Package mapping is its own subsystem.** Registry ranks (ecosyste.ms percentiles, top-pypi, Homebrew, crates) need repo-to-package mapping. Use `packages.ecosyste.ms …/lookup?repository_url=` or `deps.dev :packageversions`, and pick the primary package. It returned 100 packages for react, mostly repackagings.
6. **Licensing and attribution UI.**
   - Every result card must show the source name, a link, the license, and a fetched-at timestamp.
   - Licenses: CC BY-SA 4.0 (ecosyste.ms, best-of, LibHunt), CC-BY-ND-4.0 (ROSS), CDLA-Permissive-2.0 (Scorecard), CC-BY 4.0 (deps.dev generated data), CC0 (OpenDigger), MIT (EvanLi).
   - Share-alike may apply to any re-exported dataset or API we offer. Get legal review before launching a public API.
7. **Polite client identity.** Send a descriptive `User-Agent`, for example `GitRanking/1.0 (+https://gitranking.com/about)`, because crates.io requires one. Use a project contact address for the ecosyste.ms polite pool, never a personal email.
8. **No per-repo lookup for list sources.** EvanLi, best-of, Rising Stars, ROSS, GitHub Trending, Homebrew and top-pypi only offer full lists. The page should say "not ranked" rather than imply missing data. That needs a "last crawled" timestamp per source.
9. **Volatility of the ecosystem.** Three well-known sources died or froze in the last two years: OSS Insight, Gitstar and npms.io.
   - Build sources as isolated adapters behind a common interface, with health checks.
   - Disable an adapter automatically on sustained 4xx/5xx or stale data. For example, the stale `date` field in bestofjs-static-api would have fooled a naive integration.
