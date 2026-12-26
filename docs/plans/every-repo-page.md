# Plan: a page for every GitHub repository

Date: 2026-12-25. Status: **approved 2026-12-26** (keep `gitranking.com`; D1–D4 and D7 with the
recommended defaults). **Phase 1 implemented** (see [§11.1](#111-phase-1-as-built)). **Phase 2
implemented** (see [§11.2](#112-phase-2-as-built)) and **active in production since
2026-12-26**, calling GitHub as the site's GitHub App with the `GITHUB_TOKEN` Worker secret as a
fallback only (see [§11.3](#113-github-app-as-built), "Rolled out"). Without either credential
every page behaves as in Phase 1. Phases 3–4 not started. This plan covers how
`<PUBLIC_ORIGIN>/<owner>/<repo>` answers for every repository that exists on GitHub. It builds
on [architecture.md](../architecture.md), the [source survey](../research/ranking-sources.md) and
the [collection plans](../research/collection-plans-top3.md), and does not repeat them.

Conventions: current behaviour is cited by file path (and line where useful); external facts by
URL, read on 2026-12-25. `unverified:` marks anything not confirmed from a primary source, with
the reason. The domain is written as `<PUBLIC_ORIGIN>` (today `https://gitranking.com`,
`wrangler.jsonc` `vars.PUBLIC_ORIGIN`), because the name may change (see
[§10](#10-if-the-domain-changes)).

The requirement, in the user's words (paraphrased): someone takes their repo link, swaps the
`hub` in `github.com`, and gets a page. If the repo is ranked, they see the ranked page; if not,
"Sorry, this repository has not been ranked yet."

---

## 1. Core approach

1. **Render on request, never pre-generate.** Every valid `/<owner>/<repo>` URL is resolved at
   request time by the Worker, which already happens today (`src/index.ts`, `case "repo"`).
2. **One cheap lookup per source per page**: live-API sources through the Cache API (as Rising
   Repos does now), crawled sources through **one indexed D1 query** keyed by the normalized
   repo key and the GitHub numeric id. A GitHub API check (cached) tells a real repo from a
   typo.
3. **Three outcomes**: ranked (indexed page), real but not ranked (the "Sorry" page, `noindex`),
   doesn't exist (404). Every rendered page is edge-cached with a TTL by outcome, so repeat and
   bot traffic costs no upstream calls.

---

## 2. Why dynamic rendering, not a page per repo

| Factor           | Pre-generating a page per repo                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Rendering on request (this plan)                                                                                                                   |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Scale            | GitHub's Octoverse 2025 (published 2025-10-28): "630M total repositories" (public and private), of which "395M public and open source repositories" (https://github.blog/news-insights/octoverse/octoverse-a-new-developer-joins-github-every-second-as-ai-leads-typescript-to-1/). The 2026 Octoverse (2026-10-28) gives no new total that I could find (https://github.blog/news-insights/octoverse/octoverse-commits-pushes-reach-new-highs-in-2026-as-developers-build-with-agents/). | Irrelevant: the Worker handles any name. Only ranked repos (tens of thousands, §5) are stored.                                                     |
| Discovery        | We'd need the full list of public repos, which GitHub publishes nowhere as a file; enumerating 395M via the API at 5,000 requests an hour (§4.4) is not feasible. New repos (+121M in 2025, same Octoverse page, all visibilities) would always be missing.                                                                                                                                                                                                                               | Nothing to enumerate. A repo created a minute ago works.                                                                                           |
| Storage and cost | Even at 5 KB of HTML per page, 395M pages ≈ 2 TB, rebuilt whenever any source changes. Cloudflare static assets have per-deployment file-count limits far below that (`unverified:` exact figure not re-read today; it is orders of magnitude smaller).                                                                                                                                                                                                                                   | Storage holds positions only: about 20k–32k ranked repos (§5.3), a few MB in D1.                                                                   |
| Freshness        | Stale between rebuilds; Trending changes every few hours.                                                                                                                                                                                                                                                                                                                                                                                                                                 | Each page is at most one cache TTL old (§7). Crawled data is as fresh as its last crawl, and the page says so (`src/results/rules.ts` stale rule). |
| SEO              | Hundreds of millions of thin pages invite index bloat.                                                                                                                                                                                                                                                                                                                                                                                                                                    | Only ranked pages are indexable and in the sitemap (§6).                                                                                           |

**What "a page for every repo" means concretely:** every URL that passes the name rules
(`src/github.ts` `parseRepoPath`: owner 1–39 chars, repo 1–100 chars) resolves at request time to
exactly one of the outcomes in §4, with a deliberate status code, copy, cache TTL and robots
directive. No URL that a GitHub repo can have returns an error page because of us.

---

## 3. Request flow per page

```
GET <PUBLIC_ORIGIN>/<owner>/<repo>[/<anything>][?query]
 │
 0. www / old-domain host → 301 to PUBLIC_ORIGIN (today: wwwRedirectTarget, src/router.ts)
 1. Method check (GET/HEAD; today src/index.ts)
 2. Parse + normalize (pure, src/router.ts + src/github.ts)
      invalid name                    → outcome C (404), no I/O at all
      /<o>/<r>/<deeper path>          → 301 to /<o>/<r>   (decision D3; today 404)
      repo key = lower("<o>/<r>"); query string dropped from the cache key
 3. Page cache lookup (Cache API, key = PUBLIC_ORIGIN + "/" + exact path + representation)
      fresh hit → return it (no upstream calls)
 4. In parallel, each with its own timeout, under one page deadline (2.5 s):
      a. GitHub identity  (Phase 2+)  cache → GET api.github.com/repos/<o>/<r>      1.5 s
           found     → { id, full_name, description, stars, archived, ... }
           renamed   → 301 from GitHub → follow once → canonical full_name
           not found → 404 from GitHub
           unknown   → timeout, 5xx, rate limited, budget guard (§8) → treat as unverified
      b. Live sources (Rising Repos today)  cache → fetch                            2 s
      c. Crawled sources (Phase 3+)  ONE D1 query for every crawled source           1 s
           SELECT … FROM positions WHERE repo_key = ?1
           UNION ALL SELECT … FROM positions WHERE repo_id = ?2 AND repo_key <> ?1
           + latest ok crawl_runs row per source (freshness, "checked" date)
 5. Decide (pure): canonical ≠ typed?  → 301 to /<canonical owner>/<canonical repo>
                   outcome A | B | B′ | C   (§4)
 6. Build model → render (pure: src/results/build.ts, src/results/render.ts)
 7. withSecurityHeaders (src/security.ts) + X-Robots-Tag + Cache-Control by outcome
 8. ctx.waitUntil(cache.put(page))     (needs ExecutionContext; the handler ignores it today)
```

### 3.1 Latency budget and failure isolation

| Step                     | Budget                        | On timeout / failure                                                                                                                                                                                                   |
| ------------------------ | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Page-cache hit           | a few ms of Worker time       | Cache error = miss (same rule as `src/rankings/cache.ts` `readCached`)                                                                                                                                                 |
| GitHub identity          | 1.5 s                         | Outcome falls back to "unverified" (B′ wording). **Never** a 404 on uncertainty: only a definite GitHub 404 gives C.                                                                                                   |
| Each live source         | 2 s (Rising Repos: 3 s today) | "Unavailable" card, as today (`src/rankings/registry.ts` `lookupAll` turns a throw into an `error` outcome; Rising Repos uses `AbortSignal.timeout(3000)`, `src/rankings/sources/risingrepos.ts` `DEFAULT_TIMEOUT_MS`) |
| D1 query                 | 1 s                           | Every crawled source shows "Unavailable"; live sources still render                                                                                                                                                    |
| Whole page               | 2.5 s hard deadline           | Whatever has not answered becomes "didn't answer in time"; the page still renders                                                                                                                                      |
| Render + security header | well under the CPU limit      | `unverified:` CPU per render not measured; measure before relying on the Free plan's 10 ms (§7.3)                                                                                                                      |

Rule: **a page is never failed by a source.** Partial pages are cached briefly (§7.1) so a
recovered source shows up within a minute. Upstream calls in the request path never retry.

---

## 4. The three outcomes

### 4.1 Behaviour

| Outcome                                                                 | When                                                                                                                                         | Status                                    | Copy (headline, then body)                                                                                                                                                                                                                                                                                                                                                             | Edge TTL                                           | Robots                                                                                                                                                                  |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. Ranked**                                                           | At least one source returns `ranked` (stale cards count)                                                                                     | 200                                       | Today's results page (`src/results/render.ts`), plus a repo header with description and stars from GitHub (Phase 2)                                                                                                                                                                                                                                                                    | 30 min                                             | indexable; `<link rel="canonical">`; in the sitemap                                                                                                                     |
| **B. Real repo, not ranked**                                            | GitHub says it exists; every source answered `unranked`                                                                                      | 200                                       | **"Sorry, this repository has not been ranked yet."** Then: "We checked <N> ranking source(s): Rising Repos (checked Dec 25, 2026), …. Most rankings cover only the top few hundred or thousand repositories, so this is normal for smaller or newer projects." Link: "View <owner>/<repo> on GitHub". The "Not listed in" line stays (`renderNotListed`).                             | 1 h                                                | `noindex` (meta + `X-Robots-Tag`); not in sitemap                                                                                                                       |
| **B′. Unverified** (before a token exists, or when GitHub can't answer) | Sources answered `unranked`, GitHub not consulted or not answering                                                                           | 200                                       | Same headline, plus one honest line: "We haven't confirmed that github.com/<owner>/<repo> exists; check the spelling if you expected a page." (Phase 1 shows this for every not-ranked repo.)                                                                                                                                                                                          | 1 h (Phase 1); 5 min when GitHub failed (Phase 2+) | `noindex`                                                                                                                                                               |
| **B″. Couldn't check**                                                  | No source ranked it and at least one source failed (today's "couldn't be checked right now" copy in `src/results/render.ts` `renderResults`) | 200                                       | Today's copy: "<owner>/<repo> couldn't be checked right now." with the unavailable cards. Never "not ranked" when we don't know.                                                                                                                                                                                                                                                       | 60 s                                               | `noindex`                                                                                                                                                               |
| **C. Doesn't exist / invalid**                                          | Name fails `parseRepoPath`, or GitHub answers 404                                                                                            | 404                                       | Invalid: today's `renderNotFound()` (`src/pages.ts`). GitHub 404: "We couldn't find <owner>/<repo> on GitHub. It may be misspelled, private or deleted." plus the lookup form. `unverified:` that GitHub answers 404 (not 403) for private repos without access; the API reference lists only "404 Resource not found" (https://docs.github.com/en/rest/repos/repos#get-a-repository). | 1 h                                                | 404 status (Google doesn't process newly found 404s) + `noindex`                                                                                                        |
| Renamed / wrong case                                                    | GitHub's `full_name` differs from the path                                                                                                   | 301 to `/<full_name>` (same query string) | none                                                                                                                                                                                                                                                                                                                                                                                   | 1 day                                              | Google treats a 301 as "a strong signal that the redirect target should be processed" (https://developers.google.com/search/docs/crawling-indexing/http-network-errors) |

Why B is **200 + `noindex`** and not 404: the repository exists, so a 404 would be wrong for
people, link previews and the JSON API. Google flags error-looking 200 pages as soft 404s
(same Google page), which is harmless once the page carries `noindex`. The robots directive must
not be paired with a `robots.txt` block, or Google never sees it: "If the page is blocked by a
robots.txt file … the crawler will never see the `noindex` rule"
(https://developers.google.com/search/docs/crawling-indexing/block-indexing).

The JSON representation (`Accept: application/json`, today `wantsJson` in `src/index.ts`) gets
the same status codes and an explicit `"outcome": "ranked" | "not-ranked" | "unverified" |
"unavailable" | "not-found"` field, plus `X-Robots-Tag: noindex`.

### 4.2 Telling B from C

- Today there is no GitHub call (`src/results/build.ts`, "No GitHub lookup yet"; architecture.md
  "First source"), so a typo looks the same as an unranked repo. Phase 1 therefore shows B′ for
  both, with the "haven't confirmed" line, and never claims the repo exists.
- Phase 2 adds `GET https://api.github.com/repos/{owner}/{repo}` with a token. Statuses listed by
  GitHub: 200, 301 "Moved permanently", 403, 404
  (https://docs.github.com/en/rest/repos/repos#get-a-repository). Mapping: 200 → exists; 301 →
  follow once, then 301 our URL to the canonical name; 404 → C; 403, 5xx, timeout or rate limit →
  B′ ("unknown", 5-minute cache). `unverified:` the status for repos disabled by GitHub (for
  example DMCA); treated as unknown.
- **Rate limits** (https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api):
  unauthenticated 60 requests an hour; a personal access token 5,000 an hour; a GitHub App
  installation at least 5,000, plus 50 an hour per repository above 20 installed repositories,
  capped at 12,500. Secondary: at most 100 concurrent requests and 900 REST points a minute.
  Unauthenticated use from Workers is out: 60 an hour, and the egress IP is shared.
- **Conditional requests are free:** "Making a conditional request does not count against your
  primary rate limit if a `304` response is returned", when authorized
  (https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api). So
  the identity cache stores the `ETag` and revalidates with `If-None-Match` after expiry.
- **Identity cache:** per data centre via the Cache API (Phase 2): found 24 h, renamed 24 h under
  the old name, not found 1 h (a repo created later appears within the hour), unknown 5 min.
  Phase 4 adds a global layer in D1 (`repo_ids`, collection plans §6.3) because the Cache API
  "do[es] not replicate outside of the originating data center"
  (https://developers.cloudflare.com/workers/runtime-apis/cache/), so a popular repo costs one
  GitHub call per data centre per day otherwise.
- **Renames:** the collection plans verified that `GET /repos/facebook/react` answered `301` to
  `/repositories/10270250`, which resolves to `react/react` (collection-plans-top3.md §6.4). The
  Worker follows that one redirect and answers `301` to `<PUBLIC_ORIGIN>/react/react`. Crawled
  rows also match by numeric `repo_id`, so a repo listed under an old name still shows as ranked
  ("listed as `facebook/react`").
- **Case:** GitHub names are case-insensitive and the path keeps the visitor's casing
  (`src/github.ts` header comment). Phase 1: lookups and keys use lowercase (Rising Repos already
  does, architecture.md "Names"), and ranked pages carry `rel=canonical` to the source-listed
  spelling. Phase 2: a 301 to GitHub's `full_name` casing, so each repo has one URL.
- **Reserved GitHub paths** such as `github.com/features/copilot` pass the name rules. Phase 1
  shows B′ for them; Phase 2 gets C from GitHub. An optional deny-list of GitHub's own top-level
  paths could answer 404 without I/O (`unverified:` GitHub publishes no list I found; low
  priority).

---

## 5. Data layout so every lookup is O(1)

### 5.1 Keys

- `repo_key` = `lower(owner) + "/" + lower(repo)`, ASCII only (names are ASCII, `src/github.ts`).
  Pure function next to `parseRepoPath`.
- `repo_id` = GitHub's numeric id (`id`, int64 in the API schema), which survives renames.
  Trending rows carry it; EvanLi and Star History rows get it from the `repo_ids` cache at crawl
  time (collection plans §6.4).

### 5.2 Tables (D1, Phase 3)

The collection plans' schema (§6.3: `crawl_runs`, `positions`, `position_history`, `repo_ids`,
all `WITHOUT ROWID`) stays. This plan adds one roll-up table:

```sql
CREATE TABLE ranked_repos (            -- one row per repo ranked by any crawled or imported source
  repo_key TEXT PRIMARY KEY,           -- lower('owner/repo'), newest known name
  repo_id INTEGER,                     -- GitHub numeric id when known
  full_name TEXT NOT NULL,             -- published casing, for the sitemap URL
  sources TEXT NOT NULL,               -- comma-separated source ids, e.g. 'evanli-github-ranking,star-history'
  last_as_of TEXT NOT NULL             -- newest data time across its rows: the sitemap <lastmod>
) WITHOUT ROWID;
CREATE INDEX ranked_repos_by_id ON ranked_repos (repo_id) WHERE repo_id IS NOT NULL;
```

- The crawl rebuilds it at the end of each run from `positions` (plus the Rising Repos import
  below), in the same SQL batch.
- It serves the sitemap (§6) and a cheap "ranked anywhere?" check by key or id. The page itself
  still queries `positions` for the detail; both are primary-key or index lookups.
- **One query for all crawled sources:** the registry runs the `positions` query once per page and
  hands each crawled source its rows (a memoized loader in `RankingLookupContext`), instead of one
  D1 call per source. Use `UNION ALL` of two indexed lookups rather than `repo_key IN (…) OR
repo_id = ?` so the planner never falls back to a scan; a test checks `EXPLAIN QUERY PLAN`
  (`unverified:` D1 exposes `EXPLAIN QUERY PLAN` as SQLite does; check in the test pool).
- Rows read: D1 says "Defining indexes … reduces the number of rows read by a query when
  filtering on that indexed field" (https://developers.cloudflare.com/d1/platform/pricing/). A
  page reads roughly the repo's own rows (0 to about 30), not the table.

### 5.3 How live sources fit

- Live per-repo APIs (Rising Repos today) stay live through the Cache API: the freshest answer,
  and their negative answers are already cached for an hour (architecture.md "Caching").
- For the sitemap and the "ranked anywhere" roll-up, Rising Repos also publishes
  `https://risingrepos.com/repos.tsv`: "every repository that has been on a board, once by its
  GitHub id, under its newest name" (rising-repos-site `README.md`). Fetched 2026-12-25: 13,516
  lines (2 header lines), 2.79 MB. A daily import job writes those names into `ranked_repos` only;
  cards still come from the live API. This needs the owner's agreement (the user owns both
  sites; decision D10).

### 5.4 Size estimates

| Source                     | Current rows                                                    | Unique repos          | Basis                                       |
| -------------------------- | --------------------------------------------------------------- | --------------------- | ------------------------------------------- |
| EvanLi/Github-Ranking      | 3,600                                                           | 3,448                 | collection plans §4.1                       |
| Star History (global)      | 13,342                                                          | 13,342                | collection plans §2, §3.1                   |
| GitHub Trending (current)  | ≤ 63 lists × 25 = 1,575                                         | `unverified:` ≈ 1,000 | 21 lists × 3 periods, collection plans §5.4 |
| Rising Repos (import)      | n/a (live)                                                      | 13,514                | `repos.tsv`, fetched 2026-12-25             |
| **`ranked_repos` (union)** | **≤ 31,900 before overlap**; `unverified:` overlap not measured |                       | sum of the above                            |
| `positions`                | ≈ 18,500                                                        |                       | first three rows                            |
| `position_history`         | ≈ 187k a year (EvanLi weekly) + Trending every snapshot         |                       | collection plans §4.6                       |

At a few hundred bytes a row, this is single-digit MB against D1's 500 MB per database on Free
and 10 GB on Paid (https://developers.cloudflare.com/d1/platform/limits/). One sitemap file holds
it all (§6).

---

## 6. SEO and crawlers

| Page                    | Index?               | In sitemap?                                  | Canonical                                                   |
| ----------------------- | -------------------- | -------------------------------------------- | ----------------------------------------------------------- |
| Home `/`                | yes                  | yes                                          | `<PUBLIC_ORIGIN>/`                                          |
| A. Ranked               | yes                  | yes, `<lastmod>` = `ranked_repos.last_as_of` | `<PUBLIC_ORIGIN>/<full_name>` (GitHub's, else the source's) |
| B / B′ / B″ not ranked  | no (`noindex`)       | no                                           | none needed                                                 |
| C. 404                  | no (404 + `noindex`) | no                                           | none                                                        |
| `/lookup`, `/__preview` | no                   | no                                           | n/a                                                         |

- **Why `noindex` the not-ranked pages:** hundreds of millions of near-identical "not ranked"
  pages are thin content. They stay reachable for people, but only ranked pages (tens of
  thousands) compete in search. A repo that drops out of every ranking flips to `noindex` and
  leaves the sitemap; one that becomes ranked appears in the next sitemap.
- **Sitemap:** generated by the Worker from `ranked_repos` (Phase 3), cached for a day. Google:
  "All supported formats limit a single sitemap to 50MB (uncompressed) or 50,000 URLs", with
  sitemap index files for more, and `<lastmod>` is used "if it's consistently and verifiably"
  accurate (https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap).
  Serve `/sitemap.xml` as an index from day one, with `/sitemap-1.xml` holding up to 50,000 URLs,
  so growth needs no URL change.
- **robots.txt:** today a static file, `User-agent: *` / `Allow: /` (`public/robots.txt`). Serve
  it from the Worker instead so the `Sitemap:` line uses `PUBLIC_ORIGIN` (AGENTS.md: no
  hardcoded domain). Disallow `/lookup` (it only redirects) and `/__preview`. Never disallow
  repo paths: that would hide the `noindex`.
- **Lesson from Rising Repos:** its own research found "This site has no `sitemap.xml` and a
  `robots.txt` with no rules, so today nothing tells any index that the site exists beyond links
  from elsewhere" (rising-repos-site `docs/research/2026-11-26-crawlers-and-ai-answers.md`). Its
  steps apply here: a sitemap named in `robots.txt`, a verified Google Search Console and Bing
  Webmaster Tools property with the sitemap submitted (user steps), and no rule that blocks
  `Googlebot`, `bingbot`, `OAI-SearchBot`, `Claude-SearchBot` or `PerplexityBot` (same document).
- **Titles and descriptions** on ranked pages name the best position ("react/react: #22 by stars
  on Star History …") so a search snippet says something; today it is the generic "Where
  <owner>/<repo> ranks across the web." (`src/results/render.ts` `renderResultsPage`).

---

## 7. Caching and cost

### 7.1 Page cache

- **What:** the rendered response (HTML or JSON) in `caches.default`, keyed by
  `<PUBLIC_ORIGIN>/<exact path>` plus the representation (`html` or `json`), with the query string
  dropped so `?x=<random>` cannot bypass it.
- **TTL by outcome** (stored `Cache-Control: max-age`; `put()` "respects the `Cache-Control`
  header", Cache API docs above):

  | Outcome                         | Edge TTL | Browser `Cache-Control` |
  | ------------------------------- | -------- | ----------------------- |
  | A. Ranked, all sources answered | 30 min   | `public, max-age=60`    |
  | B / B′ not ranked               | 1 h      | `public, max-age=60`    |
  | B″ / any source failed          | 60 s     | `no-store`              |
  | C. 404                          | 1 h      | `public, max-age=60`    |
  | 301 rename / casing             | 1 day    | `public, max-age=3600`  |

  Short browser TTLs keep a bad deploy fixable; the edge carries the load.

- **Stale-while-revalidate:** the Cache API does not support it ("`stale-while-revalidate`: Not
  supported with `cache.put` or `cache.match`", same docs). Do it by hand: store with a long
  `max-age` (for example 6 h) and an `x-generated-at` header; past the soft TTL above, serve the
  stored page and rebuild it in `ctx.waitUntil`. Phase 4, only if miss latency matters.
- **Limits of this cache:** per data centre, no global purge through the Cache API, and
  "`cache.put` … is not compatible with tiered caching" (same docs). So a crawl's new data shows
  up within one TTL, per data centre. Acceptable at ≤ 1 h; the card's "As of" date stays honest.
- **Upstream caches stay:** Rising Repos answers 1 h (`src/rankings/cache.ts`
  `DEFAULT_TTL_SECONDS`), GitHub identity as in §4.2.

### 7.2 What one uncached page costs

| Item                | Count                                                                                               |
| ------------------- | --------------------------------------------------------------------------------------------------- |
| Worker request      | 1 (+1 each for `/styles.css`, `/favicon.svg` on a first visit: `run_worker_first`, architecture.md) |
| Cache API calls     | ≈ 6 (page, identity, Rising Repos: match + put each)                                                |
| `fetch` subrequests | ≤ 1 GitHub (2 for a rename) + 1 per live source                                                     |
| D1 queries          | 1–2 (positions, freshness)                                                                          |
| D1 rows read        | ≈ the repo's own rows + one per crawled source                                                      |

A page-cache hit is 1 Worker request and 1 Cache API call.

### 7.3 Cloudflare limits that matter (read 2026-12-25)

| Limit                     | Workers Free                                                   | Workers Paid                                                   | Source                                                                                                                  |
| ------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Requests                  | 100,000 a day, reset at midnight UTC                           | 10M a month included, then $0.30 a million; $5 a month minimum | https://developers.cloudflare.com/workers/platform/limits/, https://developers.cloudflare.com/workers/platform/pricing/ |
| Over the daily Free limit | Error 1027 (fail closed) or the Worker is bypassed (fail open) | n/a                                                            | limits page                                                                                                             |
| CPU per request           | 10 ms                                                          | 30 s default, up to 5 min; 30M CPU ms a month included         | limits and pricing pages                                                                                                |
| Subrequests per request   | 50                                                             | 10,000                                                         | limits page ("Cloudflare services like R2, KV, or D1" count)                                                            |
| Cache API calls           | 50 a request (shares the subrequest quota)                     | 1,000                                                          | limits page                                                                                                             |
| D1 rows read              | 5M a day                                                       | 25 billion a month included                                    | https://developers.cloudflare.com/d1/platform/pricing/                                                                  |
| D1 rows written           | 100,000 a day                                                  | 50M a month included                                           | D1 pricing                                                                                                              |
| D1 database size          | 500 MB                                                         | 10 GB                                                          | https://developers.cloudflare.com/d1/platform/limits/                                                                   |
| D1 queries per invocation | 1,000                                                          | 10,000 default                                                 | D1 limits                                                                                                               |

- Cache hits still count as requests ("requests served from the Worker's cache are billed at the
  same per-request rate"; CPU "only billed when the Worker runs (on a cache miss or bypass)",
  pricing page). Caching saves CPU, subrequests and upstream budget, not request count.
- **Free is enough for Phases 1–2 at low traffic.** The binding constraint is 100,000 requests a
  day (≈ 33k first-visit page views with two assets). A search-engine crawl of 30k ranked pages
  alone could use a third of a day. Recommend Paid before Phase 3 or any launch publicity
  (decision D8). `unverified:` which plan the account is on today; the user knows.
- `unverified:` render CPU fits 10 ms; measure with Workers observability once logs are on
  (architecture.md open decision 10).

---

## 8. Abuse and bots

Threat: a script requests `/<random>/<random>` at speed. Each unique name costs one GitHub call,
one Rising Repos call and a D1 read, and could exhaust the 5,000-an-hour GitHub budget in
minutes or trip Rising Repos' own limit of 50 requests per 10 s per IP (architecture.md
"Access controls on risingrepos.com").

| Control                           | What it does                                                                                                                                                                                                                                                                                                                                                                                            | Phase                  |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| Page cache, query string ignored  | Repeat URLs cost nothing upstream                                                                                                                                                                                                                                                                                                                                                                       | 1                      |
| Negative caching                  | Not ranked and not found are cached (1 h), at the upstream and page level                                                                                                                                                                                                                                                                                                                               | 1 (page), 2 (identity) |
| Fixed fan-out, no retries         | At most 1 GitHub call (2 on rename) and 1 call per live source per page; the page deadline bounds time                                                                                                                                                                                                                                                                                                  | 1–2                    |
| GitHub budget guard               | Read `x-ratelimit-remaining`/`x-ratelimit-reset` from each answer (`unverified:` exact header names not re-read today). Below 20 % left: skip the GitHub call for repos no source ranks (show B′), keep it for ranked ones. At 0: no calls until reset, cached as a per-data-centre flag                                                                                                                | 2                      |
| Cloudflare WAF rate limiting rule | Free plan: 1 rule, counting by IP, 10 s period, 10 s mitigation (https://developers.cloudflare.com/waf/rate-limiting-rules/). Starting point: block an IP above 50 requests per 10 s on the zone. Dashboard step for the user                                                                                                                                                                           | 1 or 4                 |
| Workers Rate Limiting binding     | Count only **uncached** repo lookups per IP: `limit` per `period` of 10 or 60 s, "local to the Cloudflare location", "approximate" (https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/). Starting point: 20 uncached lookups per 60 s; above it, answer 429 with `Retry-After` and a friendly page, while cached pages still serve. `unverified:` availability on Workers Free | 4                      |
| Global identity cache (D1)        | One GitHub call per repo per day worldwide instead of per data centre                                                                                                                                                                                                                                                                                                                                   | 4                      |
| Rising Repos exemption            | The owner exempts `cf.worker.upstream_zone eq "<zone>"` in the Rising Repos zone, if production shows our subrequests share one rate-limit bucket (architecture.md)                                                                                                                                                                                                                                     | when seen              |
| Token hygiene                     | Token only as a Worker secret, read-only public scope, never logged or rendered, an expiry date set                                                                                                                                                                                                                                                                                                     | 2                      |

---

## 9. What changes in the code

No code is changed by this plan. Expected modules:

| Module                                                   | Change                                                                                                                                                      | Phase |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| `src/github.ts`                                          | `repoKey(ref)`                                                                                                                                              | 1     |
| `src/router.ts`                                          | Deep-path route (301 target, if D3), `/robots.txt`, `/sitemap.xml`, `/sitemap-<n>.xml` routes before the assets fallback                                    | 1, 3  |
| new `src/outcome.ts` (pure)                              | `classify(identity, outcomes)` → A / B / B′ / B″ / C / redirect, and a policy table: status, TTL, browser cache, robots                                     | 1     |
| new `src/page-cache.ts`                                  | Page cache key, read/write, TTL by outcome (reuse the `ResponseCache` interface from `src/rankings/types.ts`)                                               | 1     |
| `src/rankings/registry.ts`                               | Page deadline: a source that doesn't settle in time becomes an `error` outcome                                                                              | 1     |
| `src/results/build.ts`, `model.ts`                       | Outcome kind, canonical URL, optional GitHub metadata in the repo header                                                                                    | 1, 2  |
| `src/results/render.ts`, `src/pages.ts`                  | "Sorry, this repository has not been ranked yet." copy, B′ line, `rel=canonical` in `layout()`, the GitHub-404 page, `noindex` for B/C                      | 1, 2  |
| `src/index.ts`                                           | Accept `ExecutionContext` (`waitUntil`), page cache, `X-Robots-Tag`, redirects, JSON `outcome` field                                                        | 1, 2  |
| new `src/seo.ts` (pure)                                  | `robots.txt` and sitemap rendering from rows; `public/robots.txt` removed                                                                                   | 1, 3  |
| new `src/github-api.ts`                                  | `resolveRepo()` through injected `fetch`/`cache`: timeout, ETag revalidation, budget guard, defensive parsing; recorded fixtures in `test/fixtures/github/` | 2     |
| `src/rankings/types.ts`                                  | `RankingLookupContext` gains the identity (`repo_id`) and a memoized `positions()` loader over D1                                                           | 3     |
| `src/rankings/sources/<id>.ts`                           | One per crawled source, mapping `positions` rows to cards (collection plans §8)                                                                             | 3     |
| `src/rankings/sources/risingrepos.ts`                    | `USER_AGENT` derived from `PUBLIC_ORIGIN` instead of the hardcoded `gitranking.com` (line 35)                                                               | 1     |
| `migrations/`, `crawler/`, `.github/workflows/crawl.yml` | D1 schema incl. `ranked_repos`; crawlers and the Rising Repos import (collection plans §6.1)                                                                | 3     |
| `wrangler.jsonc`, `worker-configuration.d.ts`            | `d1_databases`, `ratelimits` bindings, secret names; then `npm run types`                                                                                   | 2–4   |
| `test/`                                                  | See the gates per phase below                                                                                                                               | all   |

---

## 10. If the domain changes

The plan reads the domain only from `PUBLIC_ORIGIN`. A move would involve:

| Step                 | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                           | Who                            |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------ |
| New zone             | Register the domain, add it as an active zone in the same Cloudflare account. Custom Domains need "An active Cloudflare zone", can't be created "on a hostname with an existing CNAME DNS record", and don't support wildcards (https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)                                                                                                                                 | user                           |
| Custom Domains       | Add the new apex and `www` to `wrangler.jsonc` `routes`; **keep** the old two attached to the same Worker ("You can add multiple Custom Domains", same page)                                                                                                                                                                                                                                                                                     | agent, then deploy via `main`  |
| Config               | `vars.PUBLIC_ORIGIN`; `.github/workflows/ci.yml` `environment.url` and `SITE_ORIGIN` (lines 80, 90, "Must match vars.PUBLIC_ORIGIN"); the Rising Repos `USER_AGENT` (§9)                                                                                                                                                                                                                                                                         | agent                          |
| Old-domain redirects | Generalize `wwwRedirectTarget` to a list of redirect hosts (for example a `REDIRECT_HOSTS` var): every request to the old apex or `www` gets a 301 to the new origin, same path and query. Google: use permanent redirects and keep them "generally at least 1 year", and submit a Change of Address in Search Console (https://developers.google.com/search/docs/crawling-indexing/site-move-with-url-changes). Keep the old domain registered. | agent; user for Search Console |
| Search and sitemaps  | New Search Console and Bing properties, sitemap resubmitted                                                                                                                                                                                                                                                                                                                                                                                      | user                           |
| Upstream allow-rules | Update any `cf.worker.upstream_zone` exemption on Rising Repos (§8)                                                                                                                                                                                                                                                                                                                                                                              | user                           |
| HSTS                 | Starts afresh on the new host (`src/security.ts`, one day)                                                                                                                                                                                                                                                                                                                                                                                       | none                           |
| The "swap" premise   | The homepage explainer highlights `ranking` inside the host (`src/pages.ts` `renderUrlSwap`/`highlightIn`). The product's trick needs a domain that is `github.com` with one word swapped (`git<word>.com`); with any other shape the copy needs rewriting, and the highlight silently disappears                                                                                                                                                | user (naming), agent (copy)    |

---

## 11. Phased build order

| Phase                               | Scope                                                                                                                                                                                                                                                                                                                 | User must                                                                                                                                                                                                                          | Effort  | Gating tests / evals (all inside `npm run check` unless stated)                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Now, no new accounts** (done)  | "Sorry, this repository has not been ranked yet." page (B′ wording), `noindex` + `X-Robots-Tag` on not-ranked, `rel=canonical` on ranked, page cache with TTL by outcome and query-stripped keys, page deadline, JSON `outcome`, Worker-served `robots.txt`, deep-path 301 (if D3), `USER_AGENT` from `PUBLIC_ORIGIN` | Approve the copy and decisions D1–D4, D7. Optional: the WAF rate limiting rule in the dashboard                                                                                                                                    | **S–M** | End-to-end tests (`exports.default.fetch` / `handleRequest` with stubs): each outcome's status, copy, robots meta and header, `Cache-Control`; second request served from the fake cache with no upstream call; `?x=1` hits the same entry; a hanging stub source still yields a 200 page within the deadline (fake timers); failed-source pages get the 60 s TTL; `robots.txt` uses `PUBLIC_ORIGIN`. Update the existing assertions on "isn’t ranked by any source yet." (`test/repo-page.test.ts:81`, `test/results.test.ts:280`) |
| **2. GitHub token**                 | `src/github-api.ts`: existence, 404 page (C), 301 for renames and casing, repo header (description, stars, archived), identity cache with ETag, budget guard                                                                                                                                                          | Create the credential (D5) and store it with `wrangler secret put GITHUB_TOKEN` (agents never do), and put one in a local `.dev.vars` for manual checks. Agree the GitHub attribution line                                         | **M**   | Recorded GitHub fixtures (200, 301 rename chain, 404, 403 rate-limited, 5xx, malformed); budget-guard thresholds; redirect never loops (typed = canonical → no 301); unknown never yields 404; escaping of description. Live `npm run contract:github` outside `npm run check`, like `contract:risingrepos`                                                                                                                                                                                                                         |
| **3. D1, crawled sources, sitemap** | Migrations with `ranked_repos`, crawl workflow (EvanLi first, collection plans §8), one-query `positions` loader, Rising Repos `repos.tsv` import (D10), sitemap index from `ranked_repos`, `Sitemap:` line                                                                                                           | Create the D1 database, R2 bucket and crawl-scoped API token, the `crawl` GitHub environment; send the Star History and GitHub Trending permission requests; Workers Paid (D8); verify Search Console and Bing, submit the sitemap | **L**   | Migrations applied in the vitest pool (`unverified:` D1 migration support in `@cloudflare/vitest-plugin`, check its docs); `EXPLAIN QUERY PLAN` uses the primary key / `repo_id` index; old-name match via `repo_id`; crawler parser fixtures; sitemap: only ranked repos, ≤ 50,000 URLs per file, XML-escaped, `lastmod` from data; D1 failure leaves live sources rendering                                                                                                                                                       |
| **4. Scale and abuse hardening**    | Workers Rate Limiting binding on uncached lookups, global identity cache in D1, manual stale-while-revalidate, logging and metrics (outcome counts, GitHub budget left, source failures), GitHub App if the PAT budget is shared or tight (done early, §11.3)                                                         | Approve the limits; enable Workers Logs (open decision 10); create the GitHub App if chosen                                                                                                                                        | **M**   | Synthetic eval: 1,000 random names through `handleRequest` with stub upstreams asserts ≤ 1 upstream call per name per TTL and none beyond the per-IP limit; 429 page carries `Retry-After`; SWR serves stale and refreshes once. Scheduled live contract checks (open decision 11)                                                                                                                                                                                                                                                  |

### 11.1 Phase 1 as built

Implemented as scoped above; [architecture.md](../architecture.md#repo-page-outcomes) describes
the result. Where the plan left room, Phase 1 chose:

- **No `Sitemap:` line in `robots.txt` yet.** There is no sitemap until Phase 3, and naming a
  missing one only produces crawler errors, so the "`robots.txt` uses `PUBLIC_ORIGIN`" gate
  moves to Phase 3 with the sitemap. `/lookup` is disallowed as `/lookup$` and `/lookup?`,
  not as a bare prefix, so owners named `lookup…` stay crawlable.
- **Only repo pages go through the page cache.** 404s and deep-path 301s need no I/O, so they
  carry the browser `Cache-Control` from §7.1 but are not stored (a cache lookup would cost
  more than rendering them).
- **Deep-path 301s drop the query string** (`?plain=1` belongs to the GitHub page; the repo
  page ignores queries) and stay on the request's origin, like `/lookup`.
- **Page cache key** uses the parsed `/<owner>/<repo>` in the visitor's casing, so `/o/r`,
  `/o/r/` and `/o/r.git` share an entry, plus `as=html|json` and a format version.
- **A ranked page with a failed source** stays indexable (outcome A) with the 60 s / `no-store`
  lifetimes of §7.1; only B″ (nothing ranked, a source failed) is `noindex`. No sources at all
  counts as B″, never as "not ranked".
- **Rising Repos keeps its 3 s request timeout**; the 2.5 s page deadline cuts in first.
- **Copy:** "We haven’t confirmed …" uses the site's typographic apostrophe.

### 11.2 Phase 2 as built

Implemented as scoped above in `src/github-api.ts` (client, identity cache, budget guard),
`src/outcome.ts`, `src/index.ts` and `src/pages.ts`;
[architecture.md](../architecture.md#github-identity) describes the result. Facts re-read on
2026-12-26 (URLs in `src/github-api.ts`): API version `2026-03-10` (newest supported; the
default without the header is `2022-11-28`); `x-ratelimit-limit`, `-remaining`, `-used`,
`-reset` (UTC epoch seconds) and `-resource`; primary and secondary limits both answer 403
or 429; a 304 is free only "while correctly authorized with an `Authorization` header" (an
unauthenticated 304 did use one of the 60 anonymous requests when recorded); GitHub answers
404 for private repositories it hides; `GET /repos/OCTOCAT/hello-world` answers 200 with
`full_name` `octocat/Hello-World`, not a redirect, so casing is caught by comparing
`full_name`. Where the plan left room, Phase 2 chose:

- **Secret typing:** `GITHUB_TOKEN` is typed in `src/env.ts` (`WorkerEnv extends Env`), not in
  `wrangler.jsonc` `secrets.required`, which would fail `wrangler deploy` while it is unset
  and stop `wrangler dev` loading undeclared `.dev.vars` keys (Cloudflare's advice for
  optional secrets).
- **Budget guard:** stored per data centre only once it limits calls (no extra write while
  healthy). Low = under 20 % of the limit: GitHub is asked only after the sources have
  answered and only if one ranks the repo, still inside the 2.5 s page deadline. Stop = 0
  left. Also pauses after `retry-after` (secondary limit), 60 s after a 429 or
  secondary-limit 403 without it, and 5 min after a 401 (expired or revoked token).
- **Stale-if-error:** a found answer is kept a week; when its 24 h revalidation fails (or the
  budget forbids it) the last found answer is used instead of "unknown".
- **Redirects:** one hop, only to an api.github.com repository URL, never to a URL already
  visited; the answer is also stored under the new name, so the new page costs no call.
- **The 301 to `/<full_name>` drops the query string** (the §4.1 table said "same query
  string"), like the Phase 1 deep-path 301s: repo pages ignore queries, and the stored 301 is
  shared by every query.
- **Disabled repositories** (`disabled: true`) and HTTP 451 count as unknown, as planned.
- **TTLs:** the 301 and the GitHub 404 page go through the page cache (1 day, 1 h). "GitHub
  could not answer" pages are kept 5 min whether ranked or not; a ranked page where a source
  failed stays at 60 s.
- **404 page:** "Not found" headline, the plan's sentence with the name in mono, the lookup
  form prefilled with the name under "Check the spelling", and for D6 "Previously listed by
  <source>.".
- **Attribution:** verified pages add a "GitHub" note under "Sources & licenses": "Repository
  details from GitHub API data. Not a data license: see the GitHub Terms of Service", the same
  form as computed GitHub data (`license.kind: "computed"`).
- **JSON:** adds `"github": { id, fullName, description, stars, archived, url }` when GitHub
  confirmed the repo; a rename answers 301 with `{"outcome": "redirect", "location"}`. Without
  a token the JSON is unchanged.
- **Cache versions:** `PAGE_CACHE_VERSION` 3; stylesheet `?v=broadsheet-2`.
- **Known limit:** a rename A → B → A within a day can leave a stored 301 pointing the wrong way
  in one data centre until its 1-day TTL ends.

### 11.3 GitHub App as built

D5 moved to a GitHub App ahead of Phase 4, so the site stops drawing on the owner's personal
allowance. `src/github-app.ts` and [architecture.md](../architecture.md#github-app) describe
it; README "GitHub App" has the maintainer's steps. Choices:

- **Credential order:** the App when `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID` and
  `GITHUB_APP_PRIVATE_KEY` are all set and well-formed; else `GITHUB_TOKEN`; else Phase 1.
  Partial or malformed App secrets are ignored, never an error.
- **`iss`:** the secret as given, Client ID (GitHub's recommendation) or numeric App ID.
- **Key formats:** PKCS#1 (GitHub's download) wrapped for Web Crypto; PKCS#8 as is; pasted line
  breaks in any form.
- **Mint:** no request body (the installation has no permissions to narrow to); token in
  isolate memory only, reused until 5 minutes before expiry, one shared mint per isolate, 60 s
  backoff after a failure (`GITHUB_TOKEN` meanwhile, if set).
- **401:** re-mint once per request; a second 401 pauses the App only.
- **Budgets:** per credential kind (`budget-v2&cred=app|pat`); `BUDGET_LOW_FRACTION` and
  `BUDGET_STOP_REMAINING` unchanged (their values are still the user's to decide). A spent
  App budget falls back to `GITHUB_TOKEN`.
- **Identity cache:** shared by both credentials (public data), unchanged.
- **Page cache:** `PAGE_CACHE_VERSION` stays 3: stored pages do not depend on which credential
  produced them, and markup is unchanged.
- **Open, answered by `npm run contract:github-app`:** whether App calls on repositories it is
  not installed on count against the installation's bucket (and leave the personal one
  alone), whether a 304 stays free with an App token, and whether ETags match across
  credentials. The rollout check below shows that they leave the personal bucket alone; the
  rest is still open (the contract check has not been run with real credentials).

#### Rolled out (2026-12-26)

- **Registration.** The App `git-ranking-site` is registered on the maintainer's personal
  GitHub account and installed there with no repository permissions and no selected
  repositories; webhook inactive; installable only on that account (README "GitHub App" lists
  the settings). GitHub's docs say an installed app "will always have at least read-only access
  to all public repositories on GitHub"
  (https://docs.github.com/en/apps/using-github-apps/installing-your-own-github-app), and that
  `GET /repos/{owner}/{repo}` "can be used without authentication or the aforementioned
  permissions if only public resources are requested"
  (https://docs.github.com/en/rest/repos/repos?apiVersion=2026-03-10#get-a-repository).
- **Deploy.** Commits `6b25869`..`b5dfd63` were pushed; CI run 51925577770 passed and deployed
  version `71ee8edf-79a7-4cda-80f7-81e745649ca5` at 09:04:51 UTC.
- **Secrets.** Afterwards the maintainer stored `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID`
  and `GITHUB_APP_PRIVATE_KEY` through a freshly loaded Cloudflare dashboard form.
  `GITHUB_TOKEN` stays set, as a fallback only.
- **Plain-text variables get deleted.** The two IDs were first saved as plain-text variables.
  Wrangler's config schema (`node_modules/wrangler/config-schema.json`, `keep_vars`) says "If
  you change your vars in the dashboard, wrangler _will_ override/delete them on its next
  deploy"; `wrangler.jsonc` has no `keep_vars`, and every push to `main` runs
  `wrangler deploy`. Both were re-saved as type Secret; secrets survive `wrangler deploy`
  (observed: a CI redeploy kept `GITHUB_TOKEN`). Rule: all three App values and `GITHUB_TOKEN`
  are type Secret, never plain-text variables.
- **Stale dashboard form.** Earlier the same day, a secret form opened before a push and saved
  after it created version `8467b1a5` ("Add secret: GITHUB_TOKEN") from the pre-push code,
  rolling production back from Wrangler version `e71cd1fa`. Rerunning CI's deploy job fixed it
  (version `151a23a9`). Rule: push first, then reload the Variables and Secrets page, then
  save. Every secret save or delete deploys a new version.
- **Verification of App selection and a separate allowance** (09:12–09:13 UTC; no secrets
  needed). Method: the maintainer's personal `core` counter was read with `gh api rate_limit`
  (which does not itself count) before and after the site made 23 uncached GitHub lookups: 10
  random nonexistent names (each a fresh 404, `x-gitranking-cache: miss`), 5 large public
  repositories and 8 small `octocat` repositories (200 with GitHub's `fullName`, or 404).
  Result: personal `used` stayed 13 (remaining 4,987), with the same reset time across all
  four readings. Conclusion: the site calls GitHub as the App, not with `GITHUB_TOKEN`, whose
  requests "count towards your personal rate limit of 5,000 requests per hour"
  (https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api), and the
  App's allowance is separate from the personal one.
- **Limits of the evidence.** It relies on GitHub's docs that the PAT and the `gh` login share
  one counter, and assumes the obscure repositories were not already in the identity cache.
  The App installation's own limit and usage were not measured (that needs the App's token).
  `npm run contract:github-app` has not been run with real credentials.
- **Smoke checks** after the secret change, all as expected: `/` 200; `/facebook/react` 301 to
  `/react/react`; `/OCTOCAT/hello-world` 301 to `/octocat/Hello-World`;
  `/octocat/this-repo-does-not-exist-1` 404; `/datalab-to/lift` 200; `/x` 404; `/robots.txt`
  200; `/styles.css` 200; `www.gitranking.com/react/react` 301 to the apex.
- **Open decisions for the maintainer:**
  - Remove `GITHUB_TOKEN` and revoke the PAT, which would leave the personal allowance fully
    untouched. Recommended after a few days of the App working; deleting the secret also
    deploys.
  - `BUDGET_STOP_REMAINING`: with the App as primary, 0 is fine; it matters only while the PAT
    fallback exists.
  - The GitHub credit line under Sources & licenses.
  - An optional non-secret response header naming the credential kind (not built).

---

## 12. Decisions for the user

| #   | Decision                                                                                 | Recommended default                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Not-ranked page: status and copy                                                         | 200, `noindex`, headline "Sorry, this repository has not been ranked yet.", the sources checked with dates, and a GitHub link                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| D2  | Wording before a GitHub token exists                                                     | Same page plus "We haven't confirmed that github.com/<owner>/<repo> exists"; never claim it exists                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| D3  | Deep GitHub paths (`/<o>/<r>/issues`, `/tree/main/...`; architecture.md open decision 6) | 301 to `/<o>/<r>`: people swapping the domain on a file or issue page should land on the repo page                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| D4  | Canonical URL casing (open decision 7)                                                   | Phase 1 `rel=canonical` to the source-listed spelling; Phase 2 301 to GitHub's `full_name`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| D5  | GitHub credential                                                                        | **Decided and active since 2026-12-26: the site's GitHub App (`git-ranking-site`), with `GITHUB_TOKEN` as fallback only ([§11.3](#113-github-app-as-built), "Rolled out"; whether to remove the token is still open there); GitHub's docs say an installed App "will always have at least read-only access to all public repositories on GitHub" (https://docs.github.com/en/apps/using-github-apps/installing-your-own-github-app).** Originally: a fine-grained PAT with read-only access to public repositories and an expiry date, used only by this Worker; move to a GitHub App in Phase 4 if traffic grows. Caveat: a PAT shares the user's personal 5,000-an-hour budget. It was open whether an App installation token can read arbitrary public repos (the docs say it "cannot be granted access to repositories that the installation was not granted access to", https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-as-a-github-app-installation); the rollout check (§11.3) saw the site answer public repos with GitHub's `fullName` while the personal counter stayed still, within the limits listed there. A single-account App gets 5,000 an hour too, so its gain is a separate budget, not a bigger one |
| D6  | Repo ranked by a source but GitHub says 404 (deleted or private)                         | 404 status with the C copy and a short "previously listed by <source>" line, `noindex`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| D7  | Edge TTLs                                                                                | Ranked 30 min, not ranked 1 h, 404 1 h, partial 60 s, redirects 1 day (§7.1)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| D8  | Workers plan                                                                             | Free through Phase 2; Paid ($5 a month) before Phase 3 or any publicity                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| D9  | Sitemap scope                                                                            | Home plus ranked repos only, as a sitemap index                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| D10 | Import Rising Repos' `repos.tsv` into `ranked_repos`                                     | Yes, daily, for the sitemap and the roll-up only; cards stay live                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| D11 | Rate limits                                                                              | WAF rule: 50 requests per 10 s per IP, 10 s block. Worker binding (Phase 4): 20 uncached lookups per 60 s per IP. Tune from logs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| D12 | Owner pages (`/<owner>`, from `github.com/<owner>`)                                      | Out of scope; keep today's 404 with the lookup form                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| D13 | Domain                                                                                   | Keep `gitranking.com` until decided; this plan is domain-agnostic, and §10 lists what a move involves                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

---

## 13. Unverified items

- The current public repo count: no 2026 figure found; 395M public is the Octoverse 2025 figure.
- Cloudflare static-asset file-count limit per deployment (not re-read).
- Render CPU against the Free plan's 10 ms; which Workers plan the account is on.
- GitHub: status for disabled repos (treated as unknown); the App installation's own rate
  limit and usage (not measured, §11.3). (404 for private repos and the rate-limit header names
  were confirmed for Phase 2, §11.2; the App reading arbitrary public repos was observed in
  the rollout check, §11.3, within its limits.)
- Workers Rate Limiting binding on the Free plan.
- D1: `EXPLAIN QUERY PLAN` and migrations inside `@cloudflare/vitest-plugin`.
- Overlap between the sources' repo sets (so the `ranked_repos` total), and the Trending unique
  count.
