# Architecture

Status: scaffold, deployed from `main` to https://gitranking.com (see [Deployment](#deployment)).
This document describes the intended shape. Anything under
[Open decisions](#open-decisions) is deliberately not implemented yet. How every repository
gets a page is planned in [plans/every-repo-page.md](plans/every-repo-page.md); Phase 1 is
implemented (see [Repo page outcomes](#repo-page-outcomes)).

## Request flow

```
Browser ── https://gitranking.com/<owner>/<repo>   (or www.gitranking.com/...)
   │
   ▼
Cloudflare edge: Custom Domains gitranking.com and www.gitranking.com
   │  (assets.run_worker_first = true: every request, assets included, reaches the Worker)
   ▼
Worker: src/index.ts  handleRequest()
   0. Host is www.<PUBLIC_ORIGIN host>? → 301 to PUBLIC_ORIGIN, same path and query
        (wwwRedirectTarget, src/router.ts; any method, any path including /styles.css)
   1. Method check: only GET and HEAD (anything else gets 405)
   2. matchRoute(url)                       src/router.ts  (pure)
        "/"               → home (lookup form, URL-swap explainer, examples)
        "/lookup?q=..."   → lookup: parseRepoInput(q), src/github.ts
                              valid   → 302 to /<owner>/<repo> (same origin as the request)
                              invalid → homepage re-rendered with an inline error (400)
        "/<owner>/<repo>" → repo  (validated by parseRepoPath, src/github.ts)
        "/<owner>/<repo>/<more>" → 301 to /<owner>/<repo>, same origin, query dropped
                            (parseDeepRepoPath: issues, tree/main/..., blob/...; no I/O)
        "/robots.txt"     → served by the Worker (src/seo.ts)
        "/__preview", "/__preview/results/<variant>"
                          → dev-only design previews with sample data, matched only when
                            env.PREVIEW_ROUTES === "true" ("false" in wrangler.jsonc, so 404
                            in production); src/preview/
        anything else     → a file in public/ via env.ASSETS.fetch (e.g. /styles.css),
                            or not-found (404) if there is none
   3. repo route: page cache first                       src/page-cache.ts
        key = PUBLIC_ORIGIN/<owner>/<repo> (typed casing) + html|json + version; the
        query string is never part of it. A hit is served with no upstream call.
   4. miss: lookupAll(repo, rankingSources, ctx, { deadline })   src/rankings/registry.ts
        ctx = { env, fetch, cache: caches.default, now } (all injectable via handleRequest)
        queries every RankingSource concurrently; one failing source becomes an
        "error" outcome with a visitor-safe message instead of failing the page. A source
        still running at the 2.5 s page deadline becomes "<name> did not answer in time."
        Today: Rising Repos only (see "Rising Repos" below)
   5. classify(outcomes) → ranked | unverified | unavailable      src/outcome.ts (pure)
      Render  buildResultsPage(repo, outcomes, now)   src/results/build.ts  (pure)
              renderResultsPage(model, { canonicalUrl, noindex })   src/results/render.ts
        or JSON ({ outcome, repo, rankings }) when the client sends Accept: application/json
        without text/html
      policyFor(outcome) sets the status, browser Cache-Control and X-Robots-Tag; the page
      is stored with the outcome's edge TTL (ctx.waitUntil)
   6. withSecurityHeaders(response)          src/security.ts
        on every response: pages, JSON, redirects, errors and static files
```

### Path rules

- `/<owner>/<repo>` with an optional single trailing slash. A trailing `.git` is stripped, so a
  pasted clone URL works.
- Owner: 1–39 ASCII letters, digits or single hyphens; no leading or trailing hyphen.
- Repo: 1–100 ASCII letters, digits, `.`, `-`, `_`; not `.` or `..`.
- Casing is preserved as typed (GitHub itself is case-insensitive).
- Deeper GitHub paths (`/<owner>/<repo>/issues`, `/tree/main/...`, anything after a valid
  owner and repo) get a 301 to `/<owner>/<repo>` on the same origin, without the query string
  (decision D3 of the plan). Static files, `/lookup` and `/__preview` are never redirected:
  their first segment is not a valid owner.
- Anything else gets 404 (`noindex`).

### Lookup form

The homepage form is a plain `GET` to `/lookup`, so it works without JavaScript. `parseRepoInput`
accepts `https://github.com/<owner>/<repo>` (also `http://` and `www.`), `github.com/<owner>/<repo>`
and `<owner>/<repo>`, each with an optional `.git` suffix, deeper path, query string or fragment,
and applies the same name rules as above. Other hosts are rejected. `/lookup` is a single path
segment, so it never shadows a repo page.

### Static assets vs. repo paths

The Worker runs before static files (`assets.run_worker_first: true`), so the www redirect and
the security headers cover asset paths too: matching files alone looks only at the path, never
the hostname
([docs](https://developers.cloudflare.com/workers/static-assets/binding/#run_worker_first)).
Routes win; a file is served through the `ASSETS` binding only when no route matched. Keep
assets at the top level of `public/` with a file extension (`/styles.css`, `/favicon.svg`,
`/fraunces-latin-var.woff2`).
Owner names cannot contain `.`, so those paths never collide with `/<owner>/<repo>`. Never add
asset sub-directories such as `/assets/...`: the repo route would take those paths.

Trade-off: static files are free and unlimited when served without the Worker; with
`run_worker_first` each one is a Worker request and counts toward Workers request limits
([docs](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)). There
are a handful of small files (the stylesheet, five font files, the favicon, the OFL texts),
cached by browsers, so this is accepted.

Assets are served with `Cache-Control: public, max-age=0, must-revalidate` and an `ETag`
(Workers Static Assets' default, checked with `wrangler dev`), so browsers revalidate them and
never keep an old stylesheet. Pages still link `/styles.css?v=<STYLES_VERSION>` (`src/pages.ts`;
the asset is matched by path, the query is ignored): bumping it gives new markup a new
stylesheet URL, so no cache that ignores `must-revalidate` can pair it with an old copy.
Rendered repo pages are edge-cached for up to an hour, so a markup change that needs new CSS
also bumps `PAGE_CACHE_VERSION`.

### Security headers

`src/security.ts` sets, on every response:

- `Content-Security-Policy: default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self';
base-uri 'none'; form-action 'self'; frame-ancestors 'none'`. Pages have no scripts, inline
  `<style>` or `style` attributes (a test checks every page type), so no `'unsafe-inline'` is
  needed. `font-src 'self'` (approved by the user with the Broadsheet redesign) allows only the
  self-hosted WOFF2 files in `public/`.
- `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`,
  `X-Frame-Options: DENY`, and a `Permissions-Policy` that turns off camera, microphone,
  geolocation, payment, USB and motion sensors.
- `Strict-Transport-Security: max-age=86400`: one day, no `includeSubDomains` (other hosts on
  the zone are not this site's to force onto HTTPS) and no `preload`. Raise `max-age` once the
  site has run cleanly on HTTPS for a while. Browsers ignore it over plain HTTP (local dev).

Cloudflare zone features that inject scripts into pages (for example Rocket Loader or Web
Analytics' automatic beacon) would be blocked by this policy; leave them off or extend the CSP
deliberately.

## Module boundaries

| Module                     | Responsibility                                         | May depend on                       |
| -------------------------- | ------------------------------------------------------ | ----------------------------------- |
| `src/github.ts`            | GitHub naming rules, `RepoRef`, path parsing           | nothing                             |
| `src/router.ts`            | URL → `Route` (pure, no I/O)                           | `github`                            |
| `src/outcome.ts`           | Page outcome, status/TTL/robots policy, canonical name | `github`, `rankings/types`          |
| `src/page-cache.ts`        | Edge cache of rendered repo pages                      | `outcome`, `rankings/types`         |
| `src/seo.ts`               | `robots.txt` text (pure)                               | `router`                            |
| `src/rankings/types.ts`    | `RankingSource` contract and result types              | `github`, `results/model` (types)   |
| `src/rankings/registry.ts` | List of sources, `lookupAll()` with failure isolation  | `rankings/*`                        |
| `src/rankings/cache.ts`    | Edge cache of upstream answers via `ResponseCache`     | `rankings/types`                    |
| `src/rankings/sources/*`   | One ranking source each; I/O only through `ctx`        | `rankings/*`, `github`              |
| `src/pages.ts`, `html.ts`  | Rendering only; every value escaped                    | `github`, `router`, types           |
| `src/results/`             | Results-page model, outcomes -> model, rules, renderer | `github`, `pages`, `outcome`, types |
| `src/preview/`             | Dev-only previews and SAMPLE fixtures                  | `results`, `pages`                  |
| `src/index.ts`             | Worker entry: HTTP concerns, wiring                    | everything above                    |

Rules: parsing and routing stay pure; network and storage access goes through dependencies
passed in (`RankingLookupContext`: `fetch`, `cache`, `now`), so tests never hit the network.
As a backstop, `vitest.config.ts` answers every real outbound request from tests with a 599.

## Where ranking sources plug in

```ts
// src/rankings/types.ts (abridged)
interface RankingSource extends SourceInfo /* id, name, homepage, license, attribution?, cadence? */ {
  readonly measured: string; // what it measures, shown under the name
  lookup(repo: RepoRef, ctx: RankingLookupContext): Promise<RankingLookup>;
}
type RankingLookup =
  | { status: "ranked"; entry: { metrics: [Metric, ...Metric[]]; entryUrl?; asOf; note? } }
  | { status: "unranked"; checkedAt: string }
  | { status: "pending"; note?: string };
// Failures are thrown: SourceUnavailableError(reason) shows its reason, anything else a generic one.
```

`SourceInfo`, `Metric`, `Scope` and `Cadence` are the results-page types from
`src/results/model.ts`, so a source declares exactly what its card shows.

To add a source (only once the user has chosen it):

1. Create `src/rankings/sources/<id>.ts` exporting an object that implements `RankingSource`.
   Use `ctx.fetch`, `ctx.cache` and `ctx.now`, never the globals. Send an identifying
   `User-Agent`, use a short timeout, and validate the answer defensively.
2. Add it to `rankingSources` in `src/rankings/registry.ts`.
3. Save real answers verbatim in `test/fixtures/<id>/` and add `test/sources/<id>.test.ts`
   that stubs `ctx.fetch` with them (parsing, errors, caching).
4. Any binding it needs (KV, D1, secrets) goes in `wrangler.jsonc`; then run `npm run types`.

Research on candidate sources: [docs/research/ranking-sources.md](research/ranking-sources.md).

## Rising Repos (first source)

[Rising Repos](https://risingrepos.com/) publishes a daily board of GitHub repositories gaining
stars faster than their own pace predicts. It is the user's own site, and the first source
connected (`src/rankings/sources/risingrepos.ts`). Facts below come from the local checkouts of
rising-repos-api (`src/route.rs`, `src/search.rs`, `src/render.rs`, `src/lib.rs`, README) and
rising-repos-site (`docs/agent-access.md`, `RUNBOOK.md`), and from live answers recorded on
2026-12-26 into `test/fixtures/risingrepos/`.

- **Lookup:** one live request per repo page,
  `GET https://risingrepos.com/api/repo/<owner>/<name>?format=json` (without `format=json` it
  answers Markdown). 200 gives `repository.full_name`, `last_board_day`, `last_rank` and
  `history: [{board_day, rank}]` (also `language`, `stars` and the owner's `description`,
  which are not shown). 404 (a Markdown body) means it was on no board. 503 means the service
  has not loaded its list.
- **Names:** the lookup ignores ASCII case, so we ask in lowercase (also the cache key) and keep
  the visitor's casing in the header. A repo is listed under the name it had on its last board:
  asking by an older or newer name answers 404, shown as "not listed".
- **Metrics:** best rank (the first board day it reached it) as a `rank` with a `period` scope,
  the latest board's rank when that was a different day, and the number of board days as a
  `count`. There is no board size in the answer, so no "of N". The note says a rank is a
  position on one day's board of star growth, not total stars.
- **Freshness:** `asOf` is when Rising Repos answered (so the card's "As of" is our check, not
  the board day, which is in the metric labels). Cadence: daily.
- **Entry link:** `https://risingrepos.com/api/go/<owner>/<name>` with the listed spelling. It
  302s to the board day of the best rank with the row opened. Rising Repos documents it as a
  permanent address (README cards use it) that may later lead to a page per repository; building
  the `/days/<day>/` URL ourselves would bypass that.
- **License:** none stated in the Rising Repos docs, so "License not stated"; credited as
  "Data from Rising Repos".
- **Requests:** `User-Agent: GitRanking/0.1 (+<PUBLIC_ORIGIN>)` (`userAgent()`, today
  `+https://gitranking.com`), `Accept: application/json`, `redirect: manual`, 3 s timeout
  (`AbortSignal.timeout`). The 2.5 s page deadline comes first, so a hung Rising Repos shows
  as "Rising Repos did not answer in time." after 2.5 s.
- **Failures** (all shown as an "Unavailable" card with a short reason, never cached): timeout,
  network error, 403, 429, 5xx, any other status (including redirects), an unreadable or
  unexpectedly shaped answer.
- **Caching:** `caches.default` (per Cloudflare data centre), keyed on the lowercased upstream
  URL. Successful and not-listed answers are stored with the upstream body, status and fetch
  time; TTL from the upstream `Cache-Control` (`s-maxage`, then `max-age`, capped at one day;
  `no-store`/`no-cache`/`private` are not stored), else one hour. `/api/repo` sends no
  `Cache-Control` today, so one hour applies. A cache failure never fails the lookup.
- **Access controls on risingrepos.com:** the zone rate limits `/api/` to 50 requests per
  10 seconds per IP and data centre (answering 429), and some clients without an identifying
  User-Agent got Cloudflare error 1010 (403). Cloudflare documents that Worker subrequests carry
  the `cf.worker.upstream_zone` field (header `CF-Worker`, value `gitranking.com`) and arrive
  with a fixed Worker client IP for cross-zone requests
  ([HTTP headers](https://developers.cloudflare.com/fundamentals/reference/http-headers/)). Not
  verified from production yet: whether the rate limit then counts all of Git Ranking's
  requests from a data centre as one visitor. The owner can exempt `cf.worker.upstream_zone eq
"gitranking.com"` in the Rising Repos zone's rules if it does.
- **Live contract check:** `npm run contract:risingrepos` (`vitest.contract.config.ts`,
  `test/contract/`) asks the real API about the recorded repos and checks status, case-insensitive
  lookup, and that every field Git Ranking reads is present with the right type
  (`REQUIRED_FIELDS` / `checkAnswerShape()` in the source); fields Rising Repos adds are ignored.
  Not part of `npm run check` or CI. Unit tests cover `checkAnswerShape()` without the network.

## Configuration

`wrangler.jsonc` holds all deploy configuration:

- `compatibility_date` is pinned to the date of the workerd runtime bundled with the pinned
  wrangler. Bump it deliberately with wrangler upgrades.
- `vars.PUBLIC_ORIGIN` = `https://gitranking.com`. Code reads this; the domain is not
  hardcoded anywhere else.
- `vars.PREVIEW_ROUTES` = `"false"`: the dev-only `/__preview` routes stay off (404) in
  production. Only the exact value `"true"` turns them on, locally via `npm run dev:preview` or
  `.dev.vars` (see `.dev.vars.example`).
- `assets`: `./public`, bound as `ASSETS`, with `run_worker_first: true` (see above).
- `routes`: Custom Domains `gitranking.com` and `www.gitranking.com`. `wrangler deploy`
  attaches them; Cloudflare creates their DNS records and certificates. With routes set and no
  `workers_dev` key, wrangler leaves the `*.workers.dev` URL disabled.
- Secrets: `.dev.vars` locally (git-ignored), `wrangler secret put` in production. None exist
  yet.

## Deployment

`.github/workflows/ci.yml`: on pull requests, `npm run check` only. On a push to `main` (or a
manual `workflow_dispatch` on `main`), after `npm run check` passes:

1. **Deploy preflight** checks that the repository secrets `CLOUDFLARE_API_TOKEN` and
   `CLOUDFLARE_ACCOUNT_ID` exist. If not, the deploy is skipped with a notice and a job summary,
   and the run still succeeds.
2. **Deploy to production** (GitHub environment `production`, concurrency group
   `deploy-production`, never cancelled mid-deploy, `contents: read`) runs `npm ci` and
   `npx wrangler deploy` with the wrangler locked in `package-lock.json`, the same version the
   tests and `npm run build` use.
3. A **Smoke test** retries `https://gitranking.com/`, `/react/react` (expects 200) and the www
   redirect (expects 301) for about eight minutes. It only warns on failure, because the deploy
   itself has succeeded and the first deploy's DNS records and certificates can take a while.

The user sets up the token and secrets once (README "Deploying"). Agents never deploy.

## Decided

- **Domain:** `gitranking.com` (confirmed by the owner; an active zone in their Cloudflare
  account). Lives in `wrangler.jsonc` and docs only.
- **Platform:** Cloudflare Workers with Workers Static Assets, configured via `wrangler.jsonc`.
- **Deployment:** automatic on every push to `main` through GitHub Actions, using the locked
  wrangler and an API token limited to this Worker and zone (see [Deployment](#deployment)).
- **`www`:** `www.gitranking.com` is a Custom Domain of the same Worker and answers every
  request with a 301 to `https://gitranking.com`, same path and query.
- **Go-live content:** the current "rankings coming soon" site, with the Preview badge.
- **Security headers:** strict CSP and the headers listed under
  [Security headers](#security-headers), on every response.
- **Language and tooling:** TypeScript, Vitest in workerd (`@cloudflare/vitest-plugin`),
  ESLint + Prettier, npm.
- **Scheduled crawls of list-only sources:** sources that publish only full lists (no per-repo
  lookup; see [the survey](research/ranking-sources.md), section 4) are crawled on a schedule by
  **GitHub Actions**, which pushes the results to Cloudflare storage for the Worker to read. This
  replaces Cron Triggers on Workers Paid, which the survey found would be needed to parse the
  larger lists within Workers CPU limits. Still open: which storage (KV, D1 or R2), and each
  source's schedule and processing (see open decisions 2 and 3).
- **Results page design** (`src/results/`; the live repo page uses it, and the dev-only previews
  show it with sample data). Rules live in `src/results/rules.ts` (pure; "now"
  is the model's `generatedAt`, never the clock); the view model holds facts only:
  - _At a glance:_ up to 4 tiles chosen by rule, never by hand, at most one per source, from
    fresh ranked cards only (not stale, unavailable, checking or not ranked). First one tile per
    metric kind, in priority order: the best position rank (broadest scope first: global,
    language, registry, topic, category, period; then lowest #; then the larger ranked set),
    the best percentile, the largest membership count, the best bounded score (`value / max`);
    each pick skips sources that already have a tile. Slots left over because a kind has no
    eligible metric go to the remaining sources' best metrics by the card priority, still one
    per source. Counts and open-ended scores are never highlighted. Ties go to the source name,
    then id. Tiles are listed in the order of the cards they link to.
  - _GitHub star rank threshold:_ highlighted only within the top 100,000 overall or the top
    10,000 in a language/topic (any narrower scope): `GITHUB_STAR_RANK_MAX_GLOBAL` and
    `GITHUB_STAR_RANK_MAX_SCOPED`. The card always shows every rank.
  - _Card order:_ fresh ranked cards by their best metric (same priority as the tiles; cards
    with nothing highlightable after them; then source name), then stale cards,
    then unavailable, then checking. All not-ranked sources collapse into one line, "Not listed
    in: A, B, C", each name linked to the source, with the checked date (one date if shared,
    else one per source). With nothing ranked, the page leads with the outcome as its headline
    (not ranked, or couldn't be checked) and that line follows under "Sources checked".
  - _Number formats:_ `#22` positions, "Top 0.01%" percentiles, `7.3 / 10` plus a bar for
    bounded scores, plain numbers for open-ended scores (with a "score, not a position" note),
    memberships as a count plus the largest lists.
  - _Stale:_ a ranked card is stale when `now - asOf > 2 × cadence`, with the cadence a
    duration per source (`{ every, unit }`; a month counts as 30 days, a year as 365). Exactly
    2× is not stale; no cadence is never stale. The copy is derived: "Usually updates weekly;
    last data is 52 days old."
  - _Attribution:_ every card keeps its credit line, and a "Sources & licenses" section at the
    bottom lists every source on the page (name and link, what it provides, license with link,
    attribution). The GitHub-derived rank reads "Computed by Git Ranking from GitHub API data"
    with a link to GitHub's Terms of Service, never presented as a data license. A source with
    no license found says "License not stated" and is still credited ("Data from <name>").
    Each card's source name carries a footnote number linking to its numbered note under
    "Sources & licenses" (notes in page order, each with a link back to its card).
  - _Top 3:_ rank metrics at positions 1–3 get a "Top 3" marker (`isTopRank`,
    `src/results/render.ts`); nothing else is marked.
  - _Mobile:_ below 960 px the columns stack (figures two per row, an odd last figure spans
    both); below 640 px figure lines stack value over label and the masthead keeps only the
    live-source link. No collapsible sections.
  - The header "Preview" badge and the footer "More ranking sources are coming soon." copy
    stay. Live pages add "Only 1 ranking source is connected so far; more are coming." under
    the summary line and never show the "Sample data" banner.
- **Theme: "Broadsheet"** (user decision, from the redesign mockups): editorial minimalism on
  every page. Fraunces (display, figures, italics), IBM Plex Sans (text) and IBM Plex Mono
  (paths), self-hosted as Latin-subset WOFF2 at the top level of `public/` (SIL OFL 1.1; sources,
  versions and licenses in the `@font-face` comment of `public/styles.css` and
  `public/OFL-*.txt`), `font-display: swap`, the two first-paint files preloaded. One accent
  (vermilion `#c2381b`, coral `#ff7b5c` in dark mode); light and dark follow
  `prefers-color-scheme`; text/background pairs meet WCAG AA (ratios in the stylesheet).
  The masthead links "How it works" (`/#how`) and "Sources" (`/#sources`) and shows
  "N source(s) live" with N = `rankingSources.length` (`liveSourcesLabel`, `src/pages.ts`).
  The homepage shows the hub → ranking swap as a proofreader's correction.
- **First source:** Rising Repos, looked up live per request with the Cache API (see
  [Rising Repos](#rising-repos-first-source)). The repo header shows owner/repo and "View on
  GitHub" only: no GitHub API call (no token yet), so no stars, description or topics.

## Repo page outcomes

Phase 1 of [plans/every-repo-page.md](plans/every-repo-page.md) (decisions D1–D4 and D7 with the
plan's defaults, approved by the user). `src/outcome.ts` classifies each page; `policyFor` is
the single table of statuses, lifetimes and robots directives:

| Outcome                                         | Status | Edge TTL   | Browser `Cache-Control` | Robots                            |
| ----------------------------------------------- | ------ | ---------- | ----------------------- | --------------------------------- |
| `ranked`, every source answered                 | 200    | 30 min     | `public, max-age=60`    | indexable, `rel=canonical`        |
| `ranked`, a source failed or timed out          | 200    | 60 s       | `no-store`              | indexable, `rel=canonical`        |
| `unverified` (every source: not listed)         | 200    | 1 h        | `public, max-age=60`    | `noindex` (meta + `X-Robots-Tag`) |
| `unavailable` (nothing ranked, a source failed) | 200    | 60 s       | `no-store`              | `noindex`                         |
| 404 (invalid path)                              | 404    | not stored | `public, max-age=60`    | `noindex`                         |
| 301 (deep GitHub path)                          | 301    | not stored | `public, max-age=3600`  | n/a                               |

- **Not ranked copy:** "Sorry, this repository has not been ranked yet.", the sources checked
  with their dates, why that is normal, a "View <owner>/<repo> on GitHub" link and, until a
  GitHub lookup exists (Phase 2), "We haven’t confirmed that github.com/<owner>/<repo> exists;
  check the spelling if you expected a page." The "Not listed in" line stays. A page where a
  source failed never says "not ranked": it says "<owner>/<repo> couldn’t be checked right now."
- **Canonical:** ranked pages link `rel=canonical` to `<PUBLIC_ORIGIN>/<owner>/<repo>` in the
  spelling the first ranking source lists (`RankingEntry.listedAs`) when it names the same repo
  ignoring case, else as typed. Phase 2 replaces this with a 301 to GitHub's `full_name`.
- **JSON** carries `"outcome"` and is always `X-Robots-Tag: noindex`. Repo responses send
  `Vary: Accept` and `X-Gitranking-Cache: hit|miss`.
- **Page cache:** `caches.default`, per data centre. Only repo pages are stored (404s and
  redirects need no I/O). A stored entry keeps the body, status and outcome; the visitor
  headers are rebuilt from the outcome on every hit. Cache failures count as a miss. Bump
  `PAGE_CACHE_VERSION` (`src/page-cache.ts`) when stored pages could no longer be served.
- **Page deadline:** 2.5 s (`PAGE_DEADLINE_MS`, `src/rankings/registry.ts`), through an
  injectable timer so tests use fake timers. The timer is cancelled once every source has
  answered.
- **robots.txt** (`src/seo.ts`): `User-agent: *`, `Disallow: /lookup$`, `Disallow: /lookup?`,
  `Disallow: /__preview`, `Allow: /`. `/lookup` is never a bare prefix, so owners named
  `lookup…` stay crawlable; repo paths are never disallowed (crawlers must see `noindex`). No
  `Sitemap:` line until the sitemap exists (Phase 3).

## Open decisions

1. **Ranking sources.** Rising Repos is connected (above). Which other external lists or sites to include, and how to get each one's data
   (official API, published dataset, scraping and its terms of use).
2. **Fetching model.** Scheduled crawls of list-only sources run in GitHub Actions (decided,
   above). Still open: the per-source plan (which sources, schedule, parsing, how Actions
   authenticates to push to Cloudflare). Per-repo APIs are looked up live per request with the
   Cache API (Rising Repos does this); whether to also precompute is still open.
3. **Caching and storage.** Where crawled results land (Workers KV, D1 or R2). Per-request
   lookups use the Cache API (decided with Rising Repos; one hour unless upstream says
   otherwise). Still open: TTLs for other sources, KV if a global cache is needed; how stale data and "last crawled" times
   are shown.
4. **Rate limits and abuse.** Limits toward upstream sources (and GitHub, if used) and for our
   own visitors; whether an API token is needed. Rising Repos rate limits `/api/` per IP
   (see [Rising Repos](#rising-repos-first-source)); each uncached page view is one request.
5. **UI approach.** Stay framework-free, or adopt a framework (for example Hono for routing,
   Astro or React for pages). Also the JSON API's shape and versioning. The homepage and shared
   layout are server-rendered strings in `src/pages.ts`; design tokens (colors, type, spacing as
   CSS custom properties, light and dark) and reusable components (`.section`, `.section-head`,
   `.smallcaps`, `.tag`, `.btn`, `.lookup`, `.entry`) live in `public/styles.css` (the
   Broadsheet theme, under "Decided"). The results-page design is decided (above,
   "Results page design") and can be viewed with sample data at the dev-only `/__preview` routes
   (README "Design previews"); it is wired into the production repo page.
6. **Deep GitHub paths.** Decided (plan D3): 301 to `/<owner>/<repo>`, see
   [Path rules](#path-rules).
7. **Name canonicalization.** Phase 1 (plan D4): `rel=canonical` to the source-listed spelling.
   Still open until Phase 2 (needs a GitHub token): the 301 to GitHub's `full_name` casing and
   following renamed repos.
8. **Legacy owner names.** The validator applies GitHub's current signup rules. If older
   accounts exist that break them (for example with consecutive hyphens; not verified), their
   pages would 404. Loosen the rule if that turns out to matter.
9. **`workers.dev`.** (`www` is decided, above.) The `*.workers.dev` URL is currently left
   disabled by wrangler's default when routes are set. Still open: whether to state
   `"workers_dev": false` explicitly, or enable it (or preview URLs) for testing.
10. **Observability.** Workers Logs / analytics settings. Source failures are shown on the
    page but not logged yet.
11. **Evals / regression suite.** Recorded-fixture tests per source and end-to-end repo-page
    tests now run in `npm run check` (so they gate every merge). Still open: what else to
    add, and whether live contract checks (`npm run contract:risingrepos`) run on a schedule.
