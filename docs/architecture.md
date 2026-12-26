# Architecture

Status: scaffold, deployed from `main` to https://gitranking.com (see [Deployment](#deployment)).
This document describes the intended shape. Anything under
[Open decisions](#open-decisions) is deliberately not implemented yet. How every repository
gets a page is planned in [plans/every-repo-page.md](plans/every-repo-page.md); Phases 1 and 2
are implemented (see [Repo page outcomes](#repo-page-outcomes)). Phase 2 (GitHub identity) is
active in production since 2026-12-26 with the GitHub App's three `GITHUB_APP_*` secrets
(README "GitHub App"), with the `GITHUB_TOKEN` secret (README "GitHub token") kept as a
fallback only; rollout, verification and open follow-ups are in
[plan §11.3](plans/every-repo-page.md#113-github-app-as-built). Without either credential every
page behaves as in Phase 1.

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
   4. miss, in parallel under one 2.5 s page deadline:
      a. lookupAll(repo, rankingSources, ctx, { deadline })   src/rankings/registry.ts
        ctx = { env, fetch, cache: caches.default, now } (all injectable via handleRequest)
        queries every RankingSource concurrently; one failing source becomes an
        "error" outcome with a visitor-safe message instead of failing the page. A source
        still running at the deadline becomes "<name> did not answer in time."
        Today: Rising Repos, EvanLi/Github-Ranking, Star History, OpenSSF Scorecard,
        Ecosyste.ms Awesome (see "Rising Repos" and "External sources" below; LibHunt is
        integrated but not registered)
      b. resolveRepo(repo, { token: env.GITHUB_TOKEN, app, ... })   src/github-api.ts
        app = appCredential(env, installationTokens, ...)            src/github-app.ts
        no credential → "unchecked" at once, no I/O (Phase 1). Otherwise the identity cache,
        else an installation token (in memory, minted when needed) or GITHUB_TOKEN, and
        GET api.github.com/repos/<o>/<r> (1.5 s, one 301 hop) → found | not-found | failed.
        See "GitHub identity" and "GitHub App" below.
   5. GitHub spells the name differently (rename, transfer, casing) → 301 to /<full_name>
      classify(outcomes, identity) → ranked | not-ranked | unverified | unavailable |
                                     not-found                    src/outcome.ts (pure)
      Render  buildResultsPage(repo, outcomes, now, github)   src/results/build.ts  (pure)
              renderResultsPage(model, { canonicalUrl, noindex })   src/results/render.ts
              not-found: renderRepoNotFound(repo, rankedBy)   src/pages.ts
        or JSON ({ outcome, repo, github?, rankings }) when the client sends
        Accept: application/json without text/html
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
| `src/github-api.ts`        | GitHub identity: REST call, cache, ETag, budget guard  | `github`, `user-agent`, types       |
| `src/github-app.ts`        | GitHub App: key parsing, JWT, mint, in-memory tokens   | `github-api`, `user-agent`          |
| `src/env.ts`               | `WorkerEnv`: generated `Env` plus optional secrets     | nothing (types only)                |
| `src/user-agent.ts`        | The User-Agent sent to upstreams                       | nothing                             |
| `src/router.ts`            | URL → `Route` (pure, no I/O)                           | `github`                            |
| `src/outcome.ts`           | Page outcome, status/TTL/robots policy, canonical name | `github`, `rankings/types`          |
| `src/page-cache.ts`        | Edge cache of rendered repo pages                      | `outcome`, `rankings/types`         |
| `src/seo.ts`               | `robots.txt` text (pure)                               | `router`                            |
| `src/rankings/types.ts`    | `RankingSource` contract and result types              | `github`, `results/model` (types)   |
| `src/rankings/registry.ts` | List of sources, `lookupAll()` with failure isolation  | `rankings/*`                        |
| `src/rankings/cache.ts`    | Edge cache of upstream answers via `ResponseCache`     | `rankings/types`                    |
| `src/rankings/upstream.ts` | One request (UA, timeout, manual redirects), errors    | `rankings/*`, `user-agent`          |
| `src/rankings/sources/*`   | One ranking source each; I/O only through `ctx`        | `rankings/*`, `github`              |
| `src/pages.ts`, `html.ts`  | Rendering only; every value escaped                    | `github`, `router`, types           |
| `src/results/`             | Results-page model, outcomes -> model, rules, renderer | `github`, `pages`, `outcome`, types |
| `src/results/see-also.ts`  | "See also" links (star chart, GitHub Trending), pure   | `github`, `results/model` (types)   |
| `src/preview/`             | Dev-only previews and SAMPLE fixtures                  | `results`, `pages`                  |
| `src/index.ts`             | Worker entry: HTTP concerns, wiring                    | everything above                    |

Rules: parsing and routing stay pure; network and storage access goes through dependencies
passed in (`RankingLookupContext` and `IdentityContext`: `fetch`, `cache`, `now`), so tests
never hit the network.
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

## External sources (live, per request)

Five more sources, chosen by the user on 2026-12-26, plug into the same registry and results
model as Rising Repos: each is looked up live per uncached page, keeps only the Cache API copy
of its upstream answer (no database), and fails into an "Unavailable" card through
`lookupAll`. The shared request rules live in `src/rankings/upstream.ts`: Git Ranking's
User-Agent, `redirect: "manual"` (a 3xx is "an unexpected answer", never followed), a 3 s
timeout (the 2.5 s page deadline cuts in first), bounded body reads, and visitor-safe
messages ("<name> is limiting requests right now (HTTP 429)."). Errors are never cached. Facts
were re-checked live on 2026-12-26 with a few requests per site; each file's header comment
cites them.

**LibHunt is integrated but disabled.** In production (version b9c081af, 2026-12-26) LibHunt
answered HTTP 403 to every request from the Worker, so every page showed an "Unavailable"
LibHunt card; the same request from a home machine got 200. That is LibHunt's own access
control, so it is not worked around (no other User-Agent, headers, proxies or routes). The
user took LibHunt off the live site: it is not in `rankingSources`, so no request goes to
libhunt.com. `src/rankings/sources/libhunt.ts`, its tests, fixtures and
`npm run contract:libhunt` stay so it can come back; re-registering it needs the user's OK.
Four sources are live from this section.

| Source (`id`)                                   | Request (per uncached page)                                                                  | Shown                                                                    | Edge TTL            | License / credit                 |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------- | -------------------------------- |
| EvanLi/Github-Ranking (`evanli-github-ranking`) | `GET` raw.githubusercontent.com `Data/github-ranking-<day>.csv` (today, else yesterday)      | `rank` metrics: "#22 of 100 · Most stars on GitHub", forks, per language | 6 h, one fixed key  | MIT, "Data from …"               |
| Star History (`star-history`)                   | `GET https://www.star-history.com/<owner>/<repo>/` (lowercased), head only, until `</title>` | presence "Has a Star History page" and a link; never its rank number     | 1 day               | not stated; credited by name     |
| LibHunt (`libhunt`), **disabled** (403, above)  | `HEAD https://www.libhunt.com/r/<owner>/<repo>`                                              | presence "Tracked on LibHunt" and a link                                 | 1 day               | CC BY-SA 4.0, attribution        |
| OpenSSF Scorecard (`openssf-scorecard`)         | `GET https://api.scorecard.dev/projects/github.com/<owner>/<repo>` (exact case)              | `score` out of 10, dated by the scan; link to the Scorecard viewer       | 1 day (weekly data) | CDLA-Permissive-2.0, attribution |
| Ecosyste.ms Awesome (`awesome-ecosystems`)      | `GET https://awesome.ecosyste.ms/api/v1/projects/github.com%2F<o>%2F<r>/lists?per_page=1`    | presence "In at least one awesome list", the most-starred list, a link   | 1 day               | CC BY-SA 4.0, attribution        |

- **Names.** Every served page's path is GitHub's exact spelling whenever GitHub answered
  (other spellings get the 301 before any card renders), so sources ask with that name. Star
  History matches lowercased paths (other casing is a soft 404: 200 with the title
  "404 — Star History"); Scorecard is case-sensitive and not rename-aware (`facebook/react` is
  scored, `react/react` is not), so a repo it files under an old name shows "not listed";
  LibHunt and ecosyste.ms ignore case; EvanLi lists current names. The "if the canonical name
  is 404, try the requested one" fallback for Scorecard was left out: the two names only
  differ on a request that is answered with the 301, never rendered.
- **Star History:** the soft 404 is "not listed"; at most 16 KB of the page is read, the rest
  cancelled. No terms or data license found, so only presence and a link.
- **ecosyste.ms:** only the read-only `/lists` endpoint is used. `/api/v1/projects/lookup`
  creates a record for any URL and is never called (not in code, tests or contract checks). A
  record created by a lookup alone has no lists (404), so "listed" means a real list. Answers
  carry no total count, hence "at least one". No email is sent (no polite pool).
- **EvanLi:** the raw file is stored under `…/Data/github-ranking-latest.csv` (a cache key only;
  that URL is never fetched) with its day in a header, and parsed once per isolate (memoized
  by day and fetch time; a cache hit with the same stamp does not even read the body). The
  parser reads only rank, item and repo_url with `indexOf` (the quoted description is never
  parsed); a full-size file takes about 1 ms of CPU in workerd locally (first parse up to
  3 ms), measured by `test/sources/evanli.test.ts`.
- **GitHub Trending** is not fetched: whether automated access to github.com/trending fits
  GitHub's Acceptable Use Policies is the owner's decision. It appears only as a "See also"
  link (below); a real check would be a normal `RankingSource`.

### Ranked means a position

`ranksRepo` (`src/outcome.ts`): a source ranks a repo when its card has a `rank` or
`percentile` metric. Presence, membership, score and count cards ("listed or scored") render
as cards, but never make a page `ranked` (indexable): a repo only Star History, Scorecard or
ecosyste.ms know keeps the not-ranked (or unverified) outcome, with the line "N more sources
list or score it without ranking it: …" and their cards under "Sources checked". The tally
and summary count only ranking sources ("Ranked in 1 of 5 sources · 2 list or score it · 2
not ranked"). Presence metrics (`Metric.presence`) render as "Listed"
plus their text and are never "At a glance" tiles.

### See also

`src/results/see-also.ts` adds two links to every results page (ranked, not ranked,
unavailable), in a small "See also" section worded as pointers ("They are pointers, not
rankings: Git Ranking did not check them."): the Star History chart
(`https://www.star-history.com/?repos=<owner>%2F<repo>&type=date`) and GitHub Trending for
the repo's primary language (`language` from `GET /repos`; Linguist's `default_alias`,
`C++` -> `c++`, `C#` -> `c%23`), or `https://github.com/trending` when the language is
unknown or its slug uncertain. Plain escaped links, styles in `public/styles.css`.

### Subrequest budget

The Free plan allows 50 subrequests per request, Cache API calls included
([limits](https://developers.cloudflare.com/workers/platform/limits/)). Worst case for one
uncached page, measured by `test/external-sources-page.test.ts` (GitHub App with a 401 and a
re-mint, a rename 301, a low budget recorded, every source missing its cache, EvanLi's file
for today not out yet), with the five registered sources: **28** = 11 fetches (2 mints, 3
GitHub API calls, 6 source requests), plus 8 cache matches (page, identity, App budget, 5
sources), plus 9 cache puts (5 sources, 2 identity entries, budget, page). A 401 on the
rename target instead could add one more API call (29). A page-cache hit costs 1. Each new
source adds up to 3 (match, fetch, put); re-registering LibHunt would bring back 31.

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
- Secrets: `.dev.vars` locally (git-ignored), `wrangler secret put` in production. All are
  optional: `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID` and `GITHUB_APP_PRIVATE_KEY`
  (README "GitHub App"), and `GITHUB_TOKEN` (README "GitHub token"). They are typed in
  `src/env.ts`
  (`WorkerEnv extends Env`), not declared in `wrangler.jsonc`: Cloudflare's `secrets.required`
  would make `wrangler deploy` fail while the secret is unset and would stop `wrangler dev`
  loading undeclared `.dev.vars` keys, and its docs say to type optional secrets in "your own
  interface that extends your generated `Env`"
  (https://developers.cloudflare.com/workers/configuration/secrets/). So
  `worker-configuration.d.ts` does not mention them. In the dashboard they must be type
  Secret, never plain-text variables: `wrangler.jsonc` has no `keep_vars`, so each
  `wrangler deploy` deletes dashboard vars, while secrets survive it (README "GitHub App",
  step 4).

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
    stay. Live pages add "N ranking sources are connected so far; more are coming." under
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
  [Rising Repos](#rising-repos-first-source)). With GitHub credentials the repo header also shows
  GitHub's description, primary language, stars and an "Archived" tag (see
  [GitHub identity](#github-identity));
  without one, owner/repo and "View on GitHub" only.

## Repo page outcomes

Phases 1 and 2 of [plans/every-repo-page.md](plans/every-repo-page.md) (decisions D1–D7 with the
plan's defaults, approved by the user). `src/outcome.ts` classifies each page; `policyFor` is
the single table of statuses, lifetimes and robots directives:

| Outcome                                                          | Status | Edge TTL   | Browser `Cache-Control` | Robots                            |
| ---------------------------------------------------------------- | ------ | ---------- | ----------------------- | --------------------------------- |
| `ranked` (a position metric), every source answered              | 200    | 30 min     | `public, max-age=60`    | indexable, `rel=canonical`        |
| `ranked`, a source failed or timed out                           | 200    | 60 s       | `no-store`              | indexable, `rel=canonical`        |
| `ranked`, GitHub could not answer                                | 200    | 5 min      | `public, max-age=60`    | indexable, `rel=canonical`        |
| `not-ranked` (GitHub: exists; none ranks it)                     | 200    | 1 h        | `public, max-age=60`    | `noindex` (meta + `X-Robots-Tag`) |
| `unverified` (no token; none ranks it)                           | 200    | 1 h        | `public, max-age=60`    | `noindex`                         |
| `unverified`, GitHub could not answer                            | 200    | 5 min      | `public, max-age=60`    | `noindex`                         |
| `unavailable` (nothing ranked, a source failed)                  | 200    | 60 s       | `no-store`              | `noindex`                         |
| `not-found`: GitHub 404 or private (also when a source lists it) | 404    | 1 h        | `public, max-age=60`    | `noindex`                         |
| `redirect`: GitHub's `full_name` differs from the path           | 301    | 1 day      | `public, max-age=3600`  | none (the target's apply)         |
| 404 (invalid path)                                               | 404    | not stored | `public, max-age=60`    | `noindex`                         |
| 301 (deep GitHub path)                                           | 301    | not stored | `public, max-age=3600`  | n/a                               |

- **Not ranked copy:** "Sorry, this repository has not been ranked yet.", the sources checked
  with their dates, why that is normal, a "View <owner>/<repo> on GitHub" link and, unless
  GitHub confirmed the repository (`not-ranked`), "We haven’t confirmed that
  github.com/<owner>/<repo> exists; check the spelling if you expected a page." The "Not listed
  in" line stays. Sources that list or score the repo without ranking it add "N more sources
  list or score it without ranking it: …. See below." and keep their cards (see
  [Ranked means a position](#ranked-means-a-position)). A page where a source failed never
  says "not ranked": it says
  "<owner>/<repo> couldn’t be checked right now."
- **GitHub 404 copy:** "We couldn’t find <owner>/<repo> on GitHub. It may be misspelled,
  private or deleted.", the lookup form prefilled with the name, and (D6) "Previously listed by
  <source>." when a source still ranks it. Only a definite 404 (or `private: true`) gives this
  page; a timeout, error or rate limit never does.
- **Canonical:** with a GitHub answer, a page is served only under GitHub's `full_name` (every
  other spelling gets the 301), so a ranked page's `rel=canonical` is that path. The redirect
  is decided only when the spelling differs, so the canonical path never redirects to itself.
  Without a GitHub answer: the spelling the first ranking source lists
  (`RankingEntry.listedAs`) when it names the same repo ignoring case, else as typed.
- **JSON** carries `"outcome"` and is always `X-Robots-Tag: noindex`. Repo responses send
  `Vary: Accept` and `X-Gitranking-Cache: hit|miss`.
- **Page cache:** `caches.default`, per data centre. Only repo pages are stored (invalid-path
  404s and deep-path redirects need no I/O), including GitHub 404s and the rename/casing 301s
  (the entry keeps the target path; the `Location` is built on the request's origin). A stored
  entry keeps the body, status and outcome; the visitor headers are rebuilt from the outcome on
  every hit. Each spelling of a path has its own entry. Cache failures count as a miss. Bump
  `PAGE_CACHE_VERSION` (`src/page-cache.ts`, now "4") when stored pages could no longer be
  served.
- **Page deadline:** 2.5 s (`PAGE_DEADLINE_MS`, `src/rankings/registry.ts`), through an
  injectable timer so tests use fake timers. GitHub's lookup races the same deadline (a late
  answer counts as "could not answer"). The timer is cancelled once everything has answered.
- **robots.txt** (`src/seo.ts`): `User-agent: *`, `Disallow: /lookup$`, `Disallow: /lookup?`,
  `Disallow: /__preview`, `Allow: /`. `/lookup` is never a bare prefix, so owners named
  `lookup…` stay crawlable; repo paths are never disallowed (crawlers must see `noindex`). No
  `Sitemap:` line until the sitemap exists (Phase 3).

## GitHub identity

`src/github-api.ts` (plan §4.2, §8; Phase 2). One call per repository to
`GET https://api.github.com/repos/<owner>/<repo>` (lowercased) with `Authorization: Bearer
<token>` (the GitHub App's installation token, else `GITHUB_TOKEN`; see
[GitHub App](#github-app)), `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2026-03-10`
(the newest supported version, https://docs.github.com/en/rest/about-the-rest-api/api-versions)
and the site's User-Agent (`src/user-agent.ts`, from `PUBLIC_ORIGIN`). 1.5 s for the whole
lookup, raced against the page deadline, no retries.

| GitHub answers                                      | Identity                  | Identity cache       |
| --------------------------------------------------- | ------------------------- | -------------------- |
| 200, public                                         | found (GitHub's spelling) | fresh 24 h, kept 7 d |
| 200, `private: true`                                | not found                 | 1 h                  |
| 200, `disabled: true`, or a body it cannot read     | failed (unknown)          | 5 min                |
| 301/302/307/308 to an api.github.com repository URL | followed once (renames)   | as the final answer  |
| 304 to `If-None-Match`                              | found (stored answer)     | fresh another 24 h   |
| 404                                                 | not found                 | 1 h                  |
| 401, 403, 429, 5xx, other, timeout, network error   | failed (unknown)          | 5 min                |

- **Identity cache:** Cache API, per data centre, keyed by the lowercased API URL plus
  `?gitranking=identity-v1` (so every casing shares one entry). It stores only the parsed
  fields (id, name, description, stars, archived, html_url), the ETag and its URL; never a
  token. It is shared by both credentials (public data); an ETag taken with one credential may
  not match under the other, which only costs a 200 instead of a 304. A rename also stores the answer under the new name. After 24 h a found answer is
  revalidated with `If-None-Match`; "Making a conditional request does not count against your
  primary rate limit if a `304` response is returned", when "correctly authorized with an
  `Authorization` header"
  (https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api).
  If revalidation fails, the last found answer (at most a week old) is used.
- **Budget guard:** `x-ratelimit-limit`, `-remaining` and `-reset` (UTC epoch seconds) from
  each answer are stored per data centre and per credential kind
  (`?gitranking=budget-v2&cred=app` or `&cred=pat`, so the two allowances never mix) once
  they limit calls. Below
  `BUDGET_LOW_FRACTION` (20 %) of the limit left, GitHub is asked only for repositories a
  source ranks (others show as unverified); at `BUDGET_STOP_REMAINING` (0) left, not at all
  until the reset. A `retry-after` (secondary limit) pauses calls for that long, a 429 or
  secondary-limit 403 without one for 60 s, a 401 (expired or revoked token) for 5 min. Each
  pause applies to the credential that got it: a spent App budget falls back to
  `GITHUB_TOKEN`, and the other way round.
- **Redirects:** only to `https://api.github.com/repositories/<id>` or `/repos/<o>/<r>` (no
  other host, port or credentials), at most `MAX_REDIRECTS` (1), never to a URL already
  visited.
- **Credit:** a page that shows what GitHub said (a verified page) adds a "GitHub" note under
  "Sources & licenses": "Repository details from GitHub API data. Not a data license: see the
  GitHub Terms of Service", the same form as computed GitHub data.
- **Tests:** recorded answers in `test/fixtures/github/` (200, other casing, the facebook/react
  → react/react 301 and its target, 404, 304; constructed 403 rate limit, 429 secondary limit,
  503 and malformed 200, each saying so in its note). `npm run contract:github` checks the live
  API (with `GITHUB_TOKEN` from the environment or `.dev.vars` when set, otherwise
  unauthenticated; never printed), outside `npm run check`.
- **Known limit:** a repository renamed A → B and back to A within a day can leave a stored
  301 in one data centre pointing the wrong way until its 1-day TTL ends (the identity cache
  heals itself, the page cache cannot be purged per entry).

## GitHub App

`src/github-app.ts`. When `GITHUB_APP_ID` (Client ID or App ID), `GITHUB_APP_INSTALLATION_ID`
and `GITHUB_APP_PRIVATE_KEY` are all set and well-formed, GitHub is asked with an
installation token of the site's App (`git-ranking-site`, installed with no permissions; every
App can read public repositories). Partial or malformed App secrets are ignored. Active in
production since 2026-12-26, with `GITHUB_TOKEN` as fallback only; see
[plan §11.3](plans/every-repo-page.md#113-github-app-as-built) ("Rolled out") for the
verification, its limits and the open follow-ups (removing `GITHUB_TOKEN`, the budget cutoff,
a GitHub credit line).

- **Key:** PKCS#1 (`BEGIN RSA PRIVATE KEY`, what GitHub downloads) is wrapped in a PKCS#8
  envelope with the rsaEncryption AlgorithmIdentifier, since Web Crypto imports only
  `pkcs8`; PKCS#8 is taken as is. Line breaks may be real, CRLF, literal `\n`, spaces or
  missing. Imported once per isolate, non-extractable.
- **JWT:** RS256, `iat` now - 60 s, `exp` now + 9 min, `iss` the secret as given (GitHub
  recommends the Client ID).
- **Mint:** `POST /app/installations/<id>/access_tokens` with no body (asking to narrow it to
  `metadata: read` would request a permission the installation lacks), 1.5 s, no redirect
  followed. Only a 201 with a non-empty `token` and a valid `expires_at` counts.
- **Storage:** the token stays in module memory, per isolate, never in the Cache API, a
  response, a log or an error; neither does the JWT or the key. Reused until 5 minutes before
  expiry; concurrent requests share one mint (bounded wait); after a failed mint, no new mint
  for 60 s, during which `GITHUB_TOKEN` is used if set, else the page is "unverified".
- **401:** a 401 to an App token drops it and re-mints once for that request; a second 401
  pauses the App's budget for 5 minutes (the token's budget is untouched).
- **Tests:** keys generated at test time (no key file in the repository), constructed mint
  answers in `test/fixtures/github/app-token-*.json`, `test/github-app.test.ts` and
  `test/github-app-pages.test.ts` (including checks that no token, JWT or key material reaches
  a cache entry, body or header). `npm run contract:github-app` checks the live App.

## Open decisions

1. **Ranking sources.** Connected: Rising Repos, EvanLi/Github-Ranking, Star History,
   OpenSSF Scorecard and Ecosyste.ms Awesome (above); LibHunt is integrated but disabled
   (HTTP 403 to the Worker; back only with the user's OK). Still open: further sources;
   fetching github.com/trending (link only until the user decides); asking Star History
   before showing its rank number.
2. **Fetching model.** Scheduled crawls of list-only sources run in GitHub Actions (decided,
   above). Still open: the per-source plan (which sources, schedule, parsing, how Actions
   authenticates to push to Cloudflare). Per-repo APIs are looked up live per request with the
   Cache API (Rising Repos does this); whether to also precompute is still open.
3. **Caching and storage.** Where crawled results land (Workers KV, D1 or R2). Per-request
   lookups use the Cache API (decided with Rising Repos; one hour unless upstream says
   otherwise). Still open: TTLs for other sources, KV if a global cache is needed; how stale data and "last crawled" times
   are shown.
4. **Rate limits and abuse.** Limits toward upstream sources and for our own visitors. GitHub
   has a budget guard (see [GitHub identity](#github-identity)). Rising Repos rate limits `/api/` per IP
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
7. **Name canonicalization.** Decided (plan D4): with GitHub credentials (the App, or
   `GITHUB_TOKEN`), a 301 to GitHub's `full_name` (casing and renames); without them,
   `rel=canonical` to the source-listed spelling.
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
    add, and whether live contract checks (`npm run contract:risingrepos`,
    `contract:evanli`, `contract:star-history`, `contract:libhunt`, `contract:scorecard`,
    `contract:awesome`, `npm run contract:github`) run on a schedule.
