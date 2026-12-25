# Collection plans for the top 3 ranking sites

Date: 2026-12-24. This document builds on the 32-source survey in
[ranking-sources.md](ranking-sources.md) and does not repeat it. Every finding comes from a
request made on that date with `curl` (User-Agent `GitRankingResearch/0.1 (+https://gitranking.com)`,
no API keys, no sign-ups, a few requests per site), from a page fetched with WebFetch, or from
throwaway parse scripts run on those responses (since deleted). `unverified:` marks anything I
could not confirm, with the reason.

Nothing here is implemented. Which sources to ship, the storage choice and the permission
requests are decisions for the user (see [§7](#7-decisions-for-the-user)).

---

## 1. Picking the top 3

A "place that ranks GitHub repos" here means a site or list that **publishes a numbered position**
for a repository. Scores (OpenRank, Scorecard), percentiles (ecosyste.ms) and list membership
(awesome lists) don't count.

| Candidate                  | Publishes a position?                                                                 | Recognition                                                                                        | Coverage                                                              | Freshness                          | Maintained                             | Access without a key                            | Verdict                                                     |
| -------------------------- | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ---------------------------------- | -------------------------------------- | ----------------------------------------------- | ----------------------------------------------------------- |
| **GitHub Trending**        | Yes: #1–25 per list (period × language)                                               | Highest: built into GitHub itself                                                                  | ≤25 repos per list; 3 periods × "all" plus about 860 language filters | Continuous; no published timestamp | Yes (GitHub)                           | HTML only                                       | **Pick 1**                                                  |
| **Star History**           | Yes: "Global Rank #22" per repo, plus a GitHub Trending history ("best rank #1 on …") | Well known for star charts; its repo calls itself "The de facto GitHub star history graph" (9.9k★) | 13,342 ranked repos; dense down to about 5k stars                     | Daily (page dated 2026-12-24)      | Yes (Bytebase; repo pushed 2026-12-20) | JSON embedded in HTML and the JS bundle         | **Pick 2**                                                  |
| **EvanLi/Github-Ranking**  | Yes: top 100 by stars, top 100 by forks, top 100 in each of 34 languages              | 13,465★, cited widely as "Github Ranking"                                                          | 3,600 rows, 3,448 unique repos                                        | Daily, about 04:07 UTC             | Yes (daily commits)                    | One raw CSV per day, MIT                        | **Pick 3**                                                  |
| Trendshift                 | Yes: daily top 25 with weekly to yearly views, per language                           | Growing; `unverified:` no usage figures found                                                      | Large; history included                                               | Daily                              | Yes                                    | Paid API only ($9/month); ToS bars republishing | **Runner-up 1**: partnership only (survey §2.25)            |
| best-of-lists              | Yes: `projectrank_placing` within a category                                          | Niche, per ecosystem                                                                               | About 21 curated lists                                                | Weekly                             | Yes                                    | Raw CSV, CC BY-SA 4.0                           | **Runner-up 2**: next to add (survey §2.5)                  |
| GitHub Search-derived rank | We would compute it (`total_count` of `stars:>N`)                                     | n/a: it is ours, not an external site                                                              | Any repo                                                              | Live                               | n/a                                    | Official API (token advised)                    | **Not a pick.** Our own card, and the identity layer (§6.4) |

Why these three: GitHub Trending is the ranking every developer already knows. Star History is
the only maintained site that publishes a **global star position for an arbitrary repo**: Gitstar
Ranking is dead (survey §2.29) and OSS Insight shut down (§2.28). It also archives GitHub
Trending back to 2014 (§3.4). EvanLi is the most cited ranked list that is fully open (MIT, raw
data, daily). Trendshift would be a strong fourth, but only with a partnership: its paid API's ToS
forbids publishing the raw data without permission.

---

## 2. Summary of the three plans

| Source                | What we would show                                                          | Access                                               | Live or crawl                                         | ToS / permission                                           | Effort |
| --------------------- | --------------------------------------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------- | ---------------------------------------------------------- | ------ |
| EvanLi/Github-Ranking | "#22 of top 100 by stars", "#2 of top 100 JavaScript", "#35 by forks"       | `raw.githubusercontent.com` CSV, one file per day    | Crawl daily (04:30 UTC)                               | MIT: attribution only. Courtesy note optional              | **S**  |
| Star History          | "Star History global rank #22"; "Trended 22 days, best #1 on Oct 15, 2026"  | JSON in the JS bundle (full list); per-repo SSR JSON | Crawl daily (full list); history buckets need consent | No ToS published: **ask Bytebase first**                   | **M**  |
| GitHub Trending       | "#4 on GitHub Trending today (all languages)", "#2 this week in JavaScript" | HTML `github.com/trending[/<lang>]?since=…`          | Crawl every 6 h (daily lists), daily (weekly/monthly) | AUP §7 covers research/archival only: **ask GitHub first** | **M**  |

---

## 3. Source plan: Star History (https://www.star-history.com)

### 3.1 What is ranked

- A **global star rank** over the repos Star History has indexed. The per-repo page title reads
  `react/react - 251.5k Stars · Global Rank #22`, and the page shows "Nearby Ranks" (#12–#31).
- A **GitHub Trending history** per repo: date, language (or "All languages") and the position
  that day. For react: "Trended 22 days · best rank #1 on Oct 15, 2026".
- Weekly percentiles (stars, new stars, forks, contributors). These are scores, so we don't use
  them.

**Coverage caveat (measured).** The rank is a position within Star History's own index, not all
of GitHub. I compared it with GitHub Search counts (`GET /search/repositories?q=stars:>N`):

| Stars (from the bundle) | Star History rank | GitHub repos with more stars, + 1 | Coverage |
| ----------------------- | ----------------- | --------------------------------- | -------- |
| 251,533 (react/react)   | 22                | 22 (survey §2.1)                  | 100%     |
| 35,276                  | 1,000             | 1,009                             | 99%      |
| 13,460 (EvanLi)         | 4,036             | 4,110                             | 98%      |
| 10,420 (sharkdp/hexyl)  | 5,516             | 5,659                             | 97%      |
| 5,052                   | 12,000            | 13,091                            | 92%      |

Below rank about 12,000 the index thins out into repos that someone asked Star History to index:
rank 13,000 has 530 stars, and the last entry, #13,342, has 4 stars. The card must say "rank among
repos Star History tracks". Our design: show the position as Star History publishes it (that is
the product), add the note, and show no highlight for ranks past about 12,000.

### 3.2 Access

There is no documented API. robots.txt (`https://www.star-history.com/robots.txt`) is
`User-agent: * / Disallow: /embed`. `https://api.star-history.com/robots.txt` returns 404.

| Data                                             | Where                                                                                                                                                                                                                                                                                                           | Notes                                                                                                                                                                                                                                          |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Full global ranking (all 13,342 rows)            | Embedded in the site's JS bundle (`/assets/index-<hash>.js`, 1.59 MB, `Cache-Control: public, max-age=14400`) as `JSON.parse('[{"name":"codecrafters-io/build-your-own-x","stars_total":570729,"rank":1},…]')`. The bundle URL comes from the `<script type="module" src="/assets/index-…js">` tag on any page. | One request gives the whole list. The hash changes on every deploy. The client code looks a repo up in this array to get its rank and nearby repos.                                                                                            |
| Per-repo rank and trending history (server-side) | `https://www.star-history.com/{owner}/{repo}/` (no trailing slash: 308 to the slash form). The HTML contains `window.__STATIC_PROPS__={"repo":{…,"rank":22,…},"nearbyRepos":[…],"trending":[{"date":"2026-12-08","language":"javascript","rank":3},…]}`                                                         | Per-repo lookup works, but not every repo has a pre-rendered page. `EvanLi/Github-Ranking` is in the bundle at #4,036, yet its page rendered the 404 title.                                                                                    |
| Trending history, sharded                        | `https://www.star-history.com/trending-history/bucket-NNN.json`. NNN is `djb2(lowercase "owner/repo") % 256`, zero-padded to three digits (from the bundle: `e=5381; e=(e<<5)+e+charCode >>> 0`). react/react is in bucket 210. Shape: `{"repos":{"<owner/repo lowercase>":[["2026-12-08","javascript",3],…]}}` | Bucket 210 is 37 KB with 168 repos and 1,200 entries dated 2014-09-17 to 2026-12-24, so all 256 buckets come to about 9.5 MB. Languages seen: overall (`null`), python, javascript, typescript, cpp, go, coffeescript, rust. It has an `ETag`. |
| Repo metadata                                    | `https://api.star-history.com/repo/{owner}/{repo}` (JSON, `Cache-Control: public, s-maxage=3600`)                                                                                                                                                                                                               | Has **no** `rank` field. We don't need it.                                                                                                                                                                                                     |
| Official badge                                   | `https://api.star-history.com/badge?repo={owner}/{repo}&type=rank` (and `type=trending`)                                                                                                                                                                                                                        | SVG image. Showing it on our page needs `img-src` in our CSP widened to `api.star-history.com`, which is a user decision (AGENTS.md).                                                                                                          |

Sample from the embedded list (2026-12-24):

```json
[
  { "name": "torvalds/linux", "stars_total": 257726, "rank": 21 },
  { "name": "react/react", "stars_total": 251533, "rank": 22 },
  { "name": "multica-ai/andrej-karpathy-skills", "stars_total": 242823, "rank": 23 }
]
```

### 3.3 Terms, license, attribution, permission

- No terms page: `/terms` and `/terms-of-service` return 404 (survey §2.3). The page footer links
  only to `https://www.bytebase.com`. The code repo `star-history/star-history` is MIT, but the
  live site's rank and trending code and data are not in that repo. I searched its file tree: it
  has no rank or trending-history files, and the backend there only draws charts and badges.
- So there is no explicit license for the data and no stated prohibition. The endpoints above are
  internal to their front end and undocumented. Fetching the 9.5 MB history archive would be a
  bulk copy of a dataset they built.
- **Verdict: ask Bytebase for permission before we collect anything, and ask for a supported
  endpoint.** Until they answer, the only zero-risk option is a link to their page (plus the
  official badge, if the user accepts the CSP change).
- Attribution we would show either way: "Data from Star History (star-history.com)", linking to the
  repo's page there.

Draft request (do not send; the user sends it, from a project address, via a GitHub Discussion or
issue on `star-history/star-history` or Bytebase's contact page):

> **Subject: Permission to show Star History global ranks on gitranking.com**
>
> Hi Star History team,
>
> We're building gitranking.com, a free site where `github.com/<owner>/<repo>` becomes
> `gitranking.com/<owner>/<repo>`. It shows where a repository sits on the public rankings that
> track GitHub repos. Star History's global rank and GitHub Trending history are the most useful
> data of that kind we've found.
>
> Would you be OK with us showing a repo's Star History global rank and its trending history
> (best rank, days trended), credited to and linked back to its star-history.com page? We would
> fetch it once a day from a single scheduled job, never per visitor, and cache it on our side.
>
> If you prefer, we'd gladly use a documented JSON endpoint or a daily export instead of reading
> the data that ships with your site. And if you would rather we didn't, we'll only link to your
> pages.
>
> Thanks for building Star History!
> — the Git Ranking project (https://gitranking.com)

### 3.4 Collection design (if permitted)

- **Mode: scheduled crawl in GitHub Actions, daily at about 05:17 UTC** (off the hour; §6.1).
  Per-visitor fetches from the Worker would multiply load on their site and need HTML parsing
  inside the Worker. Their data is daily, so a daily crawl loses nothing.
- **Steps:**
  1. `GET https://www.star-history.com/` and find the `/assets/index-*.js` URL in the
     `<script type="module">` tag.
  2. If the URL equals the one stored from the last run, stop: the list is unchanged.
     Otherwise `GET` the bundle (1.6 MB).
  3. Find the literal by content, not by minified variable names: the regex
     `JSON\.parse\('\[\{"name":"[^"]+","stars_total":\d+,"rank":1\}`. Decode the single-quoted JS
     string without evaluating it, then `JSON.parse`. This worked in the probe: 13,342 rows, ranks
     sequential from 1, every `name` matched `owner/repo`.
  4. Normalize to rows `{source:"star-history", list:"global", repo_key: lower(name), full_name:name, rank, out_of: 13342, value: stars_total, as_of}`.
  5. Store: upsert into D1 `positions` (§6.3) and put the raw bundle slice, gzipped, in R2
     `raw/star-history/2026-12-24.json.gz`.
- **Trending history**, only if Bytebase agrees:
  - Do a one-time backfill of the 256 buckets (about 9.5 MB) at 1 request every 5 s, about 21
    minutes.
  - After that, run daily conditional `GET`s with `If-None-Match`. `unverified:` that their CDN
    answers 304; the headers showed an `ETag` and `max-age=0, must-revalidate`. Otherwise, take
    only today's entries for the repos in our own GitHub Trending crawl (§5).
  - Without permission, skip it and build our own history from §5.
- **Parser robustness:**
  - What breaks: a front-end rebuild that moves the list out of the bundle (lazy chunk, fetched
    JSON), renames fields, or changes the string-literal encoding. Any of these trips the
    "literal not found" or schema check.
  - Detection: fail the run if fewer than 10,000 rows, a non-sequential rank, a missing
    `react/react` or `torvalds/linux` in the top 100, or more than 20% of the top 1,000 moving 50+
    places in one day.
  - On failure, keep yesterday's data. It becomes stale after 48 h (§3.8).
- **Rate:** 2 requests per day, or 258 on backfill day. Back off on 429 or 5xx with `Retry-After`
  or exponential backoff (5, 25 and 125 s), then give up. A 403 or a Cloudflare challenge page
  stops the crawl with no retry, and the failure is reported (§6.6).
- **Storage fit:** D1. The Worker needs "rank for repo X" as one indexed lookup. 13,342 rows a day
  is about 40k D1 rows written, counting index writes (D1 pricing counts an index write as an extra
  row written:
  https://developers.cloudflare.com/d1/platform/pricing/), inside the free 100k/day.

### 3.5 Repo matching

- Rows carry `owner/repo` with GitHub's casing at the time of Star History's crawl. They carry no
  numeric ID. Match on the lowercased `full_name`.
- Renames: react appears as `react/react`, so the list follows renames once Star History
  refreshes. A visitor who types an old name (`facebook/react`) is resolved to the canonical name
  first (§6.4).
- Forks are indexed only if someone requests them. Never give a fork its parent's rank.
- Map names to GitHub IDs in the crawl through the shared `repo_ids` cache (§6.4). Only new names
  need a lookup.

### 3.6 History

- Global rank: Star History shows only today's rank, so we store weekly snapshots ourselves
  (§6.3) to show "was #N on …".
- Trending: their archive, daily since 2014, is the best history there is. Use it only with
  permission (§3.4).

### 3.7 Mapping to `ResultsPageModel` (`src/results/model.ts`)

```ts
{
  source: { id: "star-history", name: "Star History", homepage: "https://www.star-history.com",
            attribution: "Data from Star History (star-history.com)", cadence: "daily" },
  measured: "Stars on GitHub",
  status: "ranked",
  metrics: [
    { kind: "rank", rank: 22, outOf: 13342, scope: { kind: "global", label: "Repos tracked by Star History" } },
    // only with the trending-history permission:
    { kind: "rank", rank: 1, scope: { kind: "period", label: "Best GitHub Trending day (Oct 15, 2026)" } },
    { kind: "count", value: 22, label: "days on GitHub Trending" },
  ],
  freshness: { asOf: "2026-12-24", stale: false },
  entryUrl: "https://www.star-history.com/react/react",
  note: "Rank among the repositories Star History tracks, not all of GitHub.",
}
```

- `license`: omitted, since none is published. State "used with permission" once Bytebase agrees.
- Stale rule: cadence daily, so stale when `asOf` is more than 48 h old.

### 3.8 Failure modes and what the page shows

| Condition                                                     | Card                                                                                             |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Repo in the list                                              | `ranked`, as above                                                                               |
| Repo not in the list, last crawl OK                           | `unranked`, note "Star History doesn't track this repository yet", `freshness.asOf` = last crawl |
| Last good crawl older than 48 h                               | Last known rank with `stale: true` ("as of Dec 20"); `unranked` cards also get `stale: true`     |
| Never crawled, or the source is disabled (permission refused) | No card, or `pending` "Coming soon" if the user wants to show it as planned                      |
| D1 unreachable at request time                                | `error`, "Couldn't load Star History data right now"                                             |

### 3.9 Effort and risks

- **Effort:** **M** for the global rank (bundle discovery, decoder, checks). **L** if we add
  trending-history backfill and incremental sync.
- **Risks:**
  - Permission refused, or no answer.
  - Front-end refactors break the bundle parse with no warning (mitigated by the checks).
  - The "global" label overstates coverage below about 12k.
  - The bundle updates only when they deploy. Their per-repo page said "Dec 24, 2026", and
    `unverified:` that the bundle is rebuilt daily. The crawler records the bundle hash, so we can
    measure it.

---

## 4. Source plan: EvanLi/Github-Ranking (https://github.com/EvanLi/Github-Ranking)

### 4.1 What is ranked

- 36 lists of 100: `top-100-stars`, `top-100-forks`, and the top 100 by stars for each of 34
  languages. The `item` values are ActionScript, C, CSharp, CPP, Clojure, CoffeeScript, CSS, Dart,
  DM, Elixir, Go, Groovy, Haskell, HTML, Java, JavaScript, Julia, Kotlin, Lua, MATLAB,
  Objective-C, Perl, PHP, PowerShell, Python, R, Ruby, Rust, Scala, Shell, Swift, TeX, TypeScript
  and Vim-script.
- 3,600 rows, 3,448 unique repos (probe of `github-ranking-2026-12-24.csv`, 717,494 bytes).

Columns: `rank,item,repo_name,stars,forks,language,repo_url,username,issues,last_commit,description`.

```csv
22,top-100-stars,react,251494,51937,JavaScript,https://github.com/react/react,react,894,2026-12-23T23:45:59Z,The library for web and native user interfaces.
35,top-100-forks,react,251494,51937,JavaScript,https://github.com/react/react,react,894,2026-12-23T23:45:59Z,The library for web and native user interfaces.
2,JavaScript,react,251494,51937,JavaScript,https://github.com/react/react,react,894,2026-12-23T23:45:59Z,The library for web and native user interfaces.
```

### 4.2 Access

- `https://raw.githubusercontent.com/EvanLi/Github-Ranking/master/Data/github-ranking-YYYY-MM-DD.csv`:
  HTTP 200, `Cache-Control: max-age=300`, with an `ETag`. No API or key needed.
- Only full lists exist; there is no per-repo lookup.
- Cadence: one "auto update YYYY-MM-DD" commit a day at 04:07 UTC ±1 min (commits API, last 8
  days). The README shows `Last Automatic Update Time: 2026-12-24T04:07:45Z`.
- History upstream: `Data/` holds 2,645 daily CSVs from `github-ranking-2018-12-18.csv` to
  today, with gaps (for example 268 files in 2021).
- Human-readable views: `Top100/<List>.md` (for example `Top100/JavaScript.md`,
  `Top100/Top-100-stars.md`).

### 4.3 Terms, license, attribution

- The repo is MIT (`LICENSE`: "Copyright (c) 2018 Evan Li"; the GitHub API reports `MIT`). The
  data is public GitHub metadata compiled by their script.
- MIT permits use, copying and publishing as long as the copyright and permission notice
  accompany copies or "substantial portions". Showing a repo's few positions is not a copy of the
  dataset. We still credit it on every card, and include the notice wherever we republish a list
  or a dataset.
- Fetching from `raw.githubusercontent.com` is GitHub content delivery: one request a day is not
  "excessive automated bulk activity" (GitHub AUP §4). `unverified:` raw.githubusercontent.com
  has no published rate limit that I found.
- **Verdict: no permission needed.** A courtesy note is optional:

> Hi Evan, thanks for Github-Ranking! We're building gitranking.com, which shows where a repository
> sits on public rankings. We'd like to show positions from your daily CSV (for example "#2 of the
> top 100 JavaScript repos"), credited and linked to your repo under the MIT license. We'll fetch
> the CSV once a day after your 04:07 UTC update. Please tell us if you'd prefer otherwise.

### 4.4 Collection design

- **Mode: daily crawl in GitHub Actions at 04:41 UTC**, about 30 minutes after their commit. A live
  lookup isn't possible (list-only), and the survey found parsing 717 KB needs more CPU than the
  Workers Free plan gives.
- **Steps:**
  1. `GET` today's CSV (UTC date). On 404, fall back to yesterday's file and mark the run
     `partial`.
  2. Parse it with an RFC 4180 parser. Descriptions contain quoted commas; the probe found quoted
     fields, and all 3,600 rows had 11 columns.
  3. Validate:
     - exactly 36 lists of 100;
     - `rank` 1–100 in each list;
     - `repo_url` matches `^https://github\.com/[^/]+/[^/]+$` (3,600 of 3,600 passed);
     - `top-100-stars` sorted by `stars` descending.
  4. Normalize to
     `{source:"evanli", list:item, repo_key: lower(owner/repo from repo_url), full_name, rank, out_of:100, value:stars (forks for top-100-forks), as_of: date of the file}`.
  5. Store: upsert the 3,600 rows into D1, delete the rows that dropped out, write a weekly
     history snapshot, and archive the gzipped CSV in R2.
- **Parser robustness:** a header change, a list count other than 36, or a file name change (for
  example a move to JSON) fails validation, and yesterday's data stays and goes stale. The CSV
  header is part of the check, so a renamed column fails loudly.
- **Rate:** 1 request a day, 2 on fallback.
- **Storage fit:** D1. That is about 3,600 × 3 ≈ 11k rows written a day, counting indexes.

### 4.5 Repo matching

- Use `repo_url`, not `repo_name`: `repo_name` is the bare name and `username` is the owner.
  Their script builds both from the GitHub API daily, so renames show up the next day: react
  appears as `react/react`.
- Case: lowercase the key and keep the published casing for display.
- Forks: `unverified:` whether their search excludes forks. Their language lists match GitHub's
  `language` field. Either way we match on exact identity only.
- No numeric ID in the file, so it goes through the shared `repo_ids` cache (§6.4).

### 4.6 History

- The source keeps 8 years of daily files, so we don't need to store every day.
- Keep D1 snapshots weekly (Mondays), which gives about 187k rows a year. A one-off backfill of
  weekly points from `Data/` is possible later (about 400 files): "Top 100 JavaScript since 2019".

### 4.7 Mapping to `ResultsPageModel`

```ts
{
  source: { id: "evanli-github-ranking", name: "Github-Ranking (EvanLi)",
            homepage: "https://github.com/EvanLi/Github-Ranking",
            license: { name: "MIT", url: "https://github.com/EvanLi/Github-Ranking/blob/master/LICENSE" },
            attribution: "Data from EvanLi/Github-Ranking (MIT)", cadence: "daily" },
  measured: "Stars and forks on GitHub (top 100 lists)",
  status: "ranked",
  metrics: [
    { kind: "rank", rank: 22, outOf: 100, scope: { kind: "global", label: "Top 100 by stars" } },
    { kind: "rank", rank: 2, outOf: 100, scope: { kind: "language", label: "JavaScript" } },
    { kind: "rank", rank: 35, outOf: 100, scope: { kind: "global", label: "Top 100 by forks" } },
  ],
  freshness: { asOf: "2026-12-24T04:07:45Z", stale: false },
  entryUrl: "https://github.com/EvanLi/Github-Ranking/blob/master/Top100/JavaScript.md",
}
```

- Display labels map from the `item` codes: CPP → "C++", CSharp → "C#", Vim-script → "Vim Script".
- `unranked` note: "Only the top 100 repositories overall and in 34 languages are listed."
- Stale after 48 h.

### 4.8 Failure modes

| Condition                     | Card                                                                                                               |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Listed                        | `ranked` (best position first)                                                                                     |
| Not listed                    | `unranked` with the note above and `asOf` = file date                                                              |
| Upstream skipped a day        | Fallback file, run `partial`; the card is still fresh while under 48 h                                             |
| Upstream stops or is archived | Goes `stale` after 48 h; after 14 days the crawler opens an issue (§6.6) and the user decides whether to retire it |
| D1 error                      | `error`                                                                                                            |

### 4.9 Effort and risks

- **Effort:** **S**.
- **Risks:**
  - Depends on one maintainer's daily job: the data has gaps, 2,645 files over about 2,928 days.
  - It covers only the top 100 per list, so most repos are "not listed".

---

## 5. Source plan: GitHub Trending (https://github.com/trending)

### 5.1 What is ranked

- GitHub's own trending lists. URL pattern: `https://github.com/trending[/<language-slug>]?since=daily|weekly|monthly`
  (also `spoken_language_code=`).
- About 860 language slugs are linked from the page (`/trending/<slug>?since=daily`, for example
  `javascript` or `1c-enterprise`).
- Lists are short and vary in length: today's overall daily list had 18 entries, JavaScript weekly
  had 16, and the survey saw 23. `unverified:` the maximum; GitHub doesn't document it, and 25 is
  the commonly cited cap.
- The order is GitHub's own, not "stars gained": overall #1 had 1,251 stars today and #4 had
  1,669. The page carries no timestamp and no history.

Per row (parsed from `<article class="Box-row">`):

```json
{"rank":1,"full_name":"nextlevelbuilder/ui-ux-pro-max-skill","repo_id":1106996539,"language":"Python","stars":170068,"period_stars":1251,"period":"today"}
{"rank":2,"full_name":"mrdoob/three.js","repo_id":576201,"language":"JavaScript","stars":122561,"period_stars":1090,"period":"this week"}
```

(First line from `/trending`, second from `/trending/javascript?since=weekly`.)

### 5.2 Access

- HTML only; GitHub has no API for Trending.
- `https://github.com/robots.txt`: the `User-agent: *` group does not disallow `/trending`. Named
  AI crawlers get `Crawl-delay: 1`. The file says: "If you would like to crawl GitHub contact us
  via https://support.github.com?tags=dotcom-robots".
- Every row embeds the GitHub numeric repo ID: `record_id` / `repository_id` in the
  `data-hydro-click` JSON attribute.

### 5.3 Terms and permission

- GitHub AUP §7, Information Usage Restrictions
  (https://docs.github.com/en/site-policy/acceptable-use-policies/github-acceptable-use-policies):
  - It allows information to be used, "regardless of whether the information was scraped", by
    "Researchers … for research purposes, only if any publications … are open access" and by
    "Archivists … for archival purposes".
  - It forbids spam and "selling personal information".
  - §4 forbids "excessive automated bulk activity".
  - A public product that re-displays trending positions is neither clearly allowed nor clearly
    forbidden.
- Privacy: rows include "Built by" contributor avatars and logins. We drop them and store only
  repo-level fields, which also keeps us within "comply with the GitHub Privacy Statement".
- **Verdict: ask GitHub before going live.** Building the parser and storing data privately while
  we wait is low risk. Publishing waits for an answer or for the user's own legal judgment.

Draft request (do not send; the user sends it via https://support.github.com?tags=dotcom-robots,
as the robots.txt suggests):

> **Subject: Crawling github.com/trending for a public rankings site**
>
> Hello,
>
> We run gitranking.com, a free site that shows where a GitHub repository sits on public
> rankings (`github.com/<owner>/<repo>` → `gitranking.com/<owner>/<repo>`). We'd like to include
> GitHub Trending: for example "#4 on GitHub Trending today" or "#2 this week in JavaScript",
> linking back to github.com/trending.
>
> We plan to fetch `/trending` and `/trending/<language>` for daily, weekly and monthly, for about
> 20 languages: roughly 60–70 sequential requests a day, at most one every 3 seconds, from a single
> scheduled GitHub Actions job, with an identifying User-Agent. We would store only repository
> names, IDs and positions (no user data), and keep our own history of past positions.
>
> Is this acceptable under the Acceptable Use Policies, or is there an API or dataset you would
> prefer we use instead? We're happy to adjust the frequency or scope.
>
> Thank you,
> the Git Ranking project (https://gitranking.com)

### 5.4 Collection design

- **Mode: scheduled crawl in GitHub Actions.** Lists change during the day, so the cadence
  follows how often the data moves, kept polite:
  - **Every 6 hours** (`23 */6 * * *`): `since=daily` for "all" plus the top 20 languages. That
    is 21 requests.
  - **Once a day** (`53 5 * * *`): `since=weekly` and `since=monthly` for the same 21 lists. That
    is 42 requests.
  - Total: about 126 requests a day, sent one at a time with a 3 s gap (about 1 minute per run).
  - The language set comes from config: start with GitHub's most-used languages and review
    quarterly.
  - A live per-visitor fetch is ruled out: it would multiply load on GitHub and could not answer
    "is repo X trending in any language" without fetching many pages.
- **Steps:**
  1. Fetch each list.
  2. Parse each `article.Box-row`:
     - `h2 a[href="/owner/repo"]` gives the name;
     - `data-hydro-click` → `record_id` gives the numeric ID;
     - `itemprop="programmingLanguage"` gives the language;
     - the `/stargazers` link text gives the stars;
     - `N stars today|this week|this month` gives the period gain.
  3. Normalize to
     `{source:"github-trending", list:"<period>:<lang|all>", repo_key, repo_id, rank, out_of: rows on page, value: period_stars, as_of: fetch time}`.
  4. Store: replace the current rows per list in D1, append to `position_history`, and archive the
     raw HTML, gzipped, in R2 so we can re-parse after a markup change.
  5. The probe parsed 18 of 18 and 16 of 16 rows with no missing field. It used string and regex
     matching; production can use a small HTML parser in Actions, and adding one needs the user's
     approval because it is a dependency.
- **Robustness and detection:**
  - Check that `<title>` matches `Trending <Lang> repositories on GitHub <today|this week|this month>`.
  - Fail the list on 0 rows, on more than 30 rows, or on any row without name, ID or period
    stars.
  - Fail the run if more than 25% of lists fail.
  - A markup change usually yields 0 rows or missing fields, so it fails loudly instead of storing
    junk. The archived HTML makes fixing and re-parsing cheap.
- **Rate and backoff:**
  - Sequential requests, 3 s apart, with User-Agent `GitRankingBot/1.0 (+https://gitranking.com/about)`.
    The `/about` page doesn't exist yet; add it, or point the URL at the repo.
  - On 429 or 5xx, honour `Retry-After`, otherwise back off for 30 s, then 120 s, then skip the
    list.
  - A 403, a login wall or a challenge page **stops the run**, with no retry and no workaround,
    and is reported (§6.6).
  - `unverified:` whether GitHub rate-limits or blocks unauthenticated HTML fetches from Actions
    runners at this volume; nothing observed in 3 probe requests.
- **Storage fit:** D1 is tiny here: about 21 lists × 25 rows × (4 + 2) runs a day ≈ 3k rows a day,
  plus indexes.

### 5.5 Repo matching

- The best of the three: each row has GitHub's numeric `repo_id`, so a repo renamed after it
  trended still matches by ID.
- Lowercased `full_name` is the second key. Seed `repo_ids` with these IDs for free.
- Forks: `unverified:` whether Trending ever lists forks. Match by ID only either way.

### 5.6 History

- GitHub keeps none. Store every snapshot in `position_history` from day one; it is small. That
  enables "Trended 9 days; best #1 (daily, all languages) on 2027-01-12".
- Star History's archive (§3.4) goes back to 2014 but is a backfill option only with Bytebase's
  permission. It is also derived from GitHub's page, so GitHub's answer covers it too.

### 5.7 Mapping to `ResultsPageModel`

Illustrative values (a mix of the probe rows above):

```ts
{
  source: { id: "github-trending", name: "GitHub Trending", homepage: "https://github.com/trending",
            attribution: "Positions from github.com/trending, collected by Git Ranking", cadence: "every 6 hours" },
  measured: "Momentum on GitHub (GitHub's trending order)",
  status: "ranked",
  metrics: [
    { kind: "rank", rank: 4, outOf: 18, scope: { kind: "period", label: "Today · all languages" } },
    { kind: "rank", rank: 2, outOf: 16, scope: { kind: "period", label: "This week · JavaScript" } },
    { kind: "count", value: 1669, label: "stars today" },
  ],
  freshness: { asOf: "2026-12-24T06:23:00Z", stale: false },
  entryUrl: "https://github.com/trending/javascript?since=weekly",
  note: "Trended 9 days since we started tracking; best #1 on 2027-01-12.",
}
```

- `Scope` has a single `kind`, so period and language are combined in `label`. A future
  `secondary` scope would help; that is for whoever owns `src/results/` to decide.
- Stale rule: 2 × 6 h, so stale after 12 h (daily lists).
- `unranked`: "Not on GitHub Trending right now (we check all languages plus 20 popular ones every
  6 hours)", plus "Last trended on …" when history exists.

### 5.8 Failure modes

| Condition                               | Card                                                                                                            |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Currently on one or more lists          | `ranked`, best position first                                                                                   |
| Not trending now, has history           | `unranked` with "Last trended …"                                                                                |
| Never trended                           | `unranked`                                                                                                      |
| Crawl failing, data older than 12 h     | Last positions with `stale: true` ("as of 14 h ago")                                                            |
| Blocked by GitHub, or permission denied | Source disabled; no card (or `pending`). Stored history is kept but not shown unless the user decides otherwise |

### 5.9 Effort and risks

- **Effort:** **M**: the HTML parser, list config, history table and checks.
- **Risks:**
  - ToS ambiguity: the biggest risk of the three.
  - Undocumented markup.
  - The possibility of being blocked.
  - A list's length and order are GitHub's choice and can change.

---

## 6. Cross-cutting design

### 6.1 One crawler workflow in GitHub Actions

- A new workflow, `.github/workflows/crawl.yml`, separate from `ci.yml`. Triggers:
  - `schedule` entries per source: EvanLi `41 4 * * *`, Star History `17 5 * * *`, Trending
    `23 */6 * * *` and `53 5 * * *`. All are off the hour: GitHub notes the schedule "can be
    delayed during periods of high loads", for example at the top of each hour
    (https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows).
  - `workflow_dispatch` with a `source` input for manual re-runs.
- One job per source (a matrix filtered by trigger), `concurrency: crawl-<source>`, a 15-minute
  timeout and `permissions: contents: read`. It runs on Node 24, like CI, with no new npm
  dependencies for EvanLi and Star History.
- Code location (proposal, a layout decision for the user): `crawler/<source>.ts` holds the pure
  fetch → parse → normalize functions, unit-tested with recorded fixtures in `test/`, the same way
  `src/rankings/sources` would be. A thin `crawler/run.ts` writes the SQL batch and the raw file.
  Pure parsers could live in `src/rankings/parse/` so the Worker and the crawler share types.
  `unverified:` how to run the TypeScript in Actions; Node's built-in type stripping is one option
  if the pinned Node supports it, otherwise compile with `tsc`.
- Each run writes:
  - one SQL file (upserts plus a `crawl_runs` row), applied with
    `npx wrangler d1 execute <db> --remote --file=batch.sql`, the documented bulk path (at most
    5 GiB; remove `BEGIN`/`COMMIT`:
    https://developers.cloudflare.com/d1/best-practices/import-export-data/);
  - one raw file, uploaded with `wrangler r2 object put`.
- **60-day rule:** this repo is public (`gh repo view`: `PUBLIC`), and "in a public repository,
  scheduled workflows are automatically disabled when no repository activity has occurred in 60
  days" (same docs page). Crawls don't commit, so a quiet repo would silently stop the crawls.
  The stale cards would show it, and §6.6 should alert on it.

### 6.2 Auth from Actions to Cloudflare

- The user creates a **separate API token** for crawling, scoped to D1 edit and R2 edit on this
  account only, with no Workers deploy rights. They store it as `CLOUDFLARE_CRAWL_API_TOKEN` plus
  `CLOUDFLARE_ACCOUNT_ID` in a GitHub environment `crawl`, separate from `production`.
  - `unverified:` whether Cloudflare tokens can be scoped to a single D1 database or R2 bucket; I
    did not check the token permission docs.
- Agents never create tokens or touch the account (AGENTS.md). Creating the D1 database and the
  R2 bucket is a user step, as is adding the `d1_databases` and `r2_buckets` bindings (then
  `npm run types`).
- Rejected alternative: a Worker "ingest" endpoint with a shared secret. It avoids a Cloudflare
  token in Actions, but it adds a public write endpoint and puts write traffic on Worker CPU.

### 6.3 Storage recommendation: D1 for positions, R2 for raw snapshots, no KV

- **D1** answers the one question the Worker asks: "all positions for repo X across sources", as
  one indexed query.
  - Writes: about 40k (Star History) + 11k (EvanLi) + 3k (Trending) ≈ 55k rows a day, counting
    index writes. That is inside the free tier's 100,000 rows written a day; the free tier also
    allows 5M rows read a day and 500 MB per database. Workers Paid allows 50M rows written a
    month and 10 GB per database
    (https://developers.cloudflare.com/d1/platform/pricing/,
    https://developers.cloudflare.com/d1/platform/limits/).
  - Leave headroom: if we add Star History trending history or more sources, Workers Paid becomes
    likely.
- **KV rejected:** a key per repo means more than 3,400 writes a day for EvanLi and more than
  13,000 for Star History, against the free tier's 1,000 writes a day to different keys
  (https://developers.cloudflare.com/kv/platform/limits/). Sharded blobs would fit, but they need
  read-modify-write logic and a full-blob parse per request.
- **R2:** the raw archive (CSV, bundle slice, HTML), gzipped and keyed
  `raw/<source>/<YYYY-MM-DD>[T<HH>]/<list>.<ext>.gz`. It enables re-parsing after a parser fix and
  backfilling history without asking upstream again.
- **Cache API** in the Worker in front of D1 for the finished page, for a few minutes.

Proposed schema (all tables `WITHOUT ROWID`, so the primary key is the only index written):

```sql
CREATE TABLE crawl_runs (
  source TEXT NOT NULL, run_id TEXT NOT NULL,          -- run_id = GitHub run id + attempt
  started_at TEXT NOT NULL, finished_at TEXT,
  source_as_of TEXT,                                   -- upstream data time (file date, bundle date, fetch time)
  status TEXT NOT NULL CHECK (status IN ('ok','partial','failed')),
  rows INTEGER, error TEXT, raw_key TEXT,              -- R2 key of the raw snapshot
  PRIMARY KEY (source, run_id)
) WITHOUT ROWID;

CREATE TABLE positions (                               -- current positions only
  repo_key TEXT NOT NULL,                              -- lower('owner/repo') as published
  source TEXT NOT NULL,                                -- 'evanli-github-ranking' | 'star-history' | 'github-trending'
  list TEXT NOT NULL,                                  -- 'top-100-stars', 'JavaScript', 'global', 'daily:all', 'weekly:javascript'
  rank INTEGER NOT NULL, out_of INTEGER,
  full_name TEXT NOT NULL, repo_id INTEGER,
  value INTEGER,                                       -- stars, forks or stars gained (source-specific)
  as_of TEXT NOT NULL,
  PRIMARY KEY (repo_key, source, list)
) WITHOUT ROWID;
CREATE INDEX positions_by_id ON positions (repo_id) WHERE repo_id IS NOT NULL;

CREATE TABLE position_history (                        -- Trending: every snapshot; others: weekly
  repo_key TEXT NOT NULL, source TEXT NOT NULL, list TEXT NOT NULL, as_of TEXT NOT NULL,
  rank INTEGER NOT NULL, repo_id INTEGER,
  PRIMARY KEY (repo_key, source, list, as_of)
) WITHOUT ROWID;

CREATE TABLE repo_ids (                                -- name → GitHub numeric id cache (§6.4)
  repo_key TEXT PRIMARY KEY, repo_id INTEGER NOT NULL, canonical TEXT NOT NULL, checked_at TEXT NOT NULL
) WITHOUT ROWID;
```

- Worker read path: resolve the canonical name and ID (§6.4), then
  `SELECT … FROM positions WHERE repo_key IN (?1, ?2) OR repo_id = ?3`, plus the latest `ok` row
  per source from `crawl_runs` for freshness and the "unranked as of" date.
- Clearing a list: with `positions` keyed by `(repo_key, source, list)`, a list is replaced by
  upserting the new rows and deleting `WHERE source = ? AND list = ? AND as_of < ?`.
  `unverified:` that deleted rows count as rows written; assume they do.

### 6.4 Repo identity and GitHub token needs

- **Request time:**
  - The visitor's `owner/repo` may be an old name, for example `facebook/react`.
    `GET https://api.github.com/repos/facebook/react` returned `301` to
    `/repositories/10270250`, which resolves to `react/react` (verified today).
  - The Worker resolves the canonical name and ID once and caches them for a day.
  - Unauthenticated calls allow 60 requests an hour per IP, so the Worker needs a token: a
    fine-grained PAT with public read-only access, or (better) a GitHub App installation token, as
    a Worker secret.
  - The survey already recommends this (§2.1, §4.3), and it also enables canonical-name redirects
    (open decision 7).
  - Without a token, fall back to a case-insensitive exact-name match. Old names then show
    "not listed".
- **Crawl time:**
  - Fill `repo_ids` for new names only. Trending rows bring IDs for free.
  - EvanLi and Star History: on day one, about 16.8k names. After that, only names not seen
    before, tens a day.
  - Actions' `GITHUB_TOKEN` allows 1,000 REST requests an hour per repository
    (https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api), so the first
    fill needs GraphQL batches of 100 aliases, or a few runs, or a PAT secret.
  - `unverified:` the GraphQL point cost and limit for `GITHUB_TOKEN`.
- **Rules:**
  - Lowercase keys and display the published casing.
  - Match forks only on exact identity.
  - When the ID matches but the name differs, show "listed as `facebook/react`".

### 6.5 Stale rule and the page

The card's `freshness.stale` is `now − asOf > 2 × cadence`:

| Source                | Cadence | Stale after |
| --------------------- | ------- | ----------- |
| EvanLi                | daily   | 48 h        |
| Star History          | daily   | 48 h        |
| Trending, daily lists | 6 h     | 12 h        |

`unranked` cards always carry the last successful crawl time, so "not listed" is never confused
with "no data".

### 6.6 Monitoring crawl failures

- Every run writes `crawl_runs` (`ok`, `partial` or `failed`, with the error), so the Worker can
  show staleness and a future status page can read it.
- A failed job fails the workflow. `unverified:` which user GitHub emails for scheduled-workflow
  failures. I believe it is the last person to edit the cron, but I did not check the docs.
- On failure, a final step opens or updates one GitHub issue per source, labelled
  `crawl-failure`, with the error and the run link. It is closed on the next success. This needs
  `issues: write` for that step only.
- A weekly "staleness" job alerts when any source's last `ok` run is older than 2 × cadence. That
  also catches the 60-day schedule disable, provided the weekly job itself is kept alive (for
  example by a manual dispatch reminder; the user decides).
- On a security-control response (403, challenge, auth rejection), the crawler stops, records
  `failed: blocked`, does not retry, and the issue asks the user how to proceed (AGENTS.md).

### 6.7 Legal and permission steps (in order)

1. EvanLi: no permission needed. Show the MIT credit on the card. Optionally send the courtesy
   note (§4.3).
2. Star History: the user sends the §3.3 request. Ship only after a yes. Meanwhile, decide whether
   to show the official badge (needs a CSP change) or just a link.
3. GitHub Trending: the user sends the §5.3 request via support. The parser and private storage
   can be built meanwhile; publish after a yes, or on the user's own call.
4. Before any public JSON API or dataset export, review share-alike and redistribution terms
   again (survey §4.6). None of the three is share-alike, but Star History's permission may limit
   re-export.

---

## 7. Decisions for the user

1. Approve the three picks, and whether Trendshift is worth a partnership approach.
2. Storage: **D1 + R2** (recommended) vs. alternatives. Create the database, bucket and
   crawl-scoped token yourself (agents can't).
3. Send the permission requests (Star History, GitHub), and decide whether Trending ships before
   GitHub answers.
4. Whether to relax the CSP for the Star History badge (`img-src https://api.star-history.com`).
5. A GitHub token for the Worker (a GitHub App is recommended, or a fine-grained PAT) for
   canonical names, and optionally a PAT secret for the first `repo_ids` fill.
6. Where crawler code lives (`crawler/` proposed) and whether an HTML-parser dependency is OK for
   Trending (string parsing works without one).
7. Workers Free vs. Paid: the plan fits the Free D1 limits for these three sources. Trending
   history backfill or more sources likely need Paid.
8. A User-Agent contact URL (`/about` page) and a project contact address for requests. Never a
   personal email.

---

## 8. Recommended build order

1. **Shared plumbing + EvanLi (S + M).**
   - D1 schema migration, `crawl.yml` with the EvanLi job, R2 archive and `crawl_runs`.
   - `src/rankings/sources/evanli-github-ranking.ts` reading D1 through an injected dependency.
   - Fixture tests. It needs no permission and proves the whole pipeline.
2. **GitHub Trending (M).** Build the parser and collect into private storage right away, so
   history accrues from day one. Turn on the card when GitHub answers, or on the user's call.
3. **Star History (M).** Only after Bytebase agrees. Trending-history backfill (L) comes last,
   only if they allow it.

**First concrete step** (an agent can do it without touching Cloudflare): on a `feat/` branch, add
a pure `parseEvanliCsv(text, fileDate)` that returns normalized rows. Test it against a trimmed
recorded fixture: the header plus a few rows with quoted commas, a `top-100-forks` row, and a
missing-list case. Add `crawl.yml` running it in **dry-run mode**, which uploads the normalized
JSON and the generated `batch.sql` as a workflow artifact and writes nothing to Cloudflare. The
user then creates the D1 database, R2 bucket and token, and we switch the job to `--remote`.

---

## 9. Unverified items

- Star History:
  - Whether the bundle (and so the rank list) is rebuilt daily.
  - Whether its trending-history buckets answer conditional requests with 304.
  - Why some indexed repos (`EvanLi/Github-Ranking`) render a 404 page.
- GitHub Trending:
  - The maximum list length (25 is commonly cited).
  - Whether GitHub throttles unauthenticated HTML fetches from Actions runners.
  - Whether a commercial site re-displaying Trending is acceptable under the AUP.
- EvanLi: whether its lists exclude forks. Also the rate limits of raw.githubusercontent.com.
- Cloudflare: whether API tokens can be scoped to one D1 database or R2 bucket, and whether D1
  deletes count as rows written.
- GitHub:
  - The GraphQL rate limit for `GITHUB_TOKEN`.
  - Who receives scheduled-workflow failure emails.
  - How to run TypeScript directly on the pinned Node version.
