# Architecture

Status: scaffold, deployed from `main` to https://gitranking.com (see [Deployment](#deployment)).
This document describes the intended shape. Anything under
[Open decisions](#open-decisions) is deliberately not implemented yet.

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
        "/__preview", "/__preview/results/<variant>"
                          → dev-only design previews with sample data, matched only when
                            env.PREVIEW_ROUTES === "true" ("false" in wrangler.jsonc, so 404
                            in production); src/preview/
        anything else     → a file in public/ via env.ASSETS.fetch (e.g. /styles.css),
                            or not-found (404) if there is none
   3. repo route: lookupAll(repo, rankingSources, ctx)   src/rankings/registry.ts
        queries every RankingSource concurrently; one failing source becomes an
        "error" outcome instead of failing the page
   4. Render                                src/pages.ts (HTML) or JSON
        JSON when the client sends Accept: application/json without text/html
   5. withSecurityHeaders(response)          src/security.ts
        on every response: pages, JSON, redirects, errors and static files
```

### Path rules

- `/<owner>/<repo>` with an optional single trailing slash. A trailing `.git` is stripped, so a
  pasted clone URL works.
- Owner: 1–39 ASCII letters, digits or single hyphens; no leading or trailing hyphen.
- Repo: 1–100 ASCII letters, digits, `.`, `-`, `_`; not `.` or `..`.
- Casing is preserved as typed (GitHub itself is case-insensitive).
- Anything else gets 404, including deeper GitHub paths such as `/<owner>/<repo>/issues`
  (see open decisions).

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
assets at the top level of `public/` with a file extension (`/styles.css`, `/robots.txt`).
Owner names cannot contain `.`, so those paths never collide with `/<owner>/<repo>`. Never add
asset sub-directories such as `/assets/...`: the repo route would take those paths.

Trade-off: static files are free and unlimited when served without the Worker; with
`run_worker_first` each one is a Worker request and counts toward Workers request limits
([docs](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)). There
are three small files, cached by browsers, so this is accepted.

### Security headers

`src/security.ts` sets, on every response:

- `Content-Security-Policy: default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none';
form-action 'self'; frame-ancestors 'none'`. Pages have no scripts, inline `<style>` or
  `style` attributes (a test checks this), so no `'unsafe-inline'` is needed.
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

| Module                     | Responsibility                                        | May depend on             |
| -------------------------- | ----------------------------------------------------- | ------------------------- |
| `src/github.ts`            | GitHub naming rules, `RepoRef`, path parsing          | nothing                   |
| `src/router.ts`            | URL → `Route` (pure, no I/O)                          | `github`                  |
| `src/rankings/types.ts`    | `RankingSource` contract and result types             | `github` (types)          |
| `src/rankings/registry.ts` | List of sources, `lookupAll()` with failure isolation | `rankings/types`          |
| `src/pages.ts`, `html.ts`  | Rendering only; every value escaped                   | `github`, `router`, types |
| `src/results/`             | Results-page model, pure display rules, renderer      | `github`, `pages`, types  |
| `src/preview/`             | Dev-only previews and SAMPLE fixtures                 | `results`, `pages`        |
| `src/index.ts`             | Worker entry: HTTP concerns, wiring                   | everything above          |

Rules: parsing and routing stay pure; network and storage access goes through dependencies
passed in (`RankingLookupContext`), so tests never hit the network.

## Where ranking sources plug in

```ts
// src/rankings/types.ts
interface RankingSource {
  readonly id: string; // stable slug
  readonly name: string; // display name
  readonly homepage: string; // URL of the list
  lookup(repo: RepoRef, ctx: RankingLookupContext): Promise<RankingEntry | null>;
}
```

To add a source (only once the user has chosen it):

1. Create `src/rankings/sources/<id>.ts` exporting an object that implements `RankingSource`.
   Use `ctx.fetch`, not the global `fetch`. Return `null` when the repo is not listed; throw on
   real failures.
2. Add it to `rankingSources` in `src/rankings/registry.ts`.
3. Add `test/sources/<id>.test.ts` that stubs `ctx.fetch` with recorded responses.
4. Any binding it needs (KV, D1, secrets) goes in `wrangler.jsonc`; then run `npm run types`.

Research on candidate sources happens separately (a survey is planned at
`docs/research/ranking-sources.md` on its own branch).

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
- **Results page design** (the draft in `src/results/`, viewable at the dev-only previews; the
  production repo page does not use it yet). Rules live in `src/results/rules.ts` (pure; "now"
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
    else one per source). With nothing ranked, that line follows a short empty-state card.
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
  - _Mobile:_ in the two-column grids (tiles, metrics) an odd last item spans both columns;
    cards use tighter padding and gaps below 30rem. No collapsible sections.
  - The header "Preview" badge and the footer "Rankings are coming soon" copy stay.

## Open decisions

1. **Ranking sources.** Which external lists or sites to include, and how to get each one's data
   (official API, published dataset, scraping and its terms of use).
2. **Fetching model.** Scheduled crawls of list-only sources run in GitHub Actions (decided,
   above). Still open: the per-source plan (which sources, schedule, parsing, how Actions
   authenticates to push to Cloudflare), and for sources with a per-repo API, whether to look up
   live per request with a cache or also precompute.
3. **Caching and storage.** Where crawled results land (Workers KV, D1 or R2), and the Cache
   API or KV for per-request lookups; TTLs per source; how stale data and "last crawled" times
   are shown.
4. **Rate limits and abuse.** Limits toward upstream sources (and GitHub, if used) and for our
   own visitors; whether an API token is needed.
5. **UI approach.** Stay framework-free, or adopt a framework (for example Hono for routing,
   Astro or React for pages). Also the JSON API's shape and versioning. The homepage and shared
   layout are server-rendered strings in `src/pages.ts`; design tokens (colors, type, spacing as
   CSS custom properties, light and dark) and reusable components (`.card`, `.badge`, `.tag`,
   `.button`, `.field-*`) live in `public/styles.css`. The results-page design is decided (above,
   "Results page design") and can be viewed with sample data at the dev-only `/__preview` routes
   (README "Design previews"); still open: wiring it into the production repo page.
6. **Deep GitHub paths.** Whether `/<owner>/<repo>/issues` and similar should redirect to
   `/<owner>/<repo>` instead of 404.
7. **Name canonicalization.** Whether to redirect to GitHub's canonical casing or follow
   renamed repos, which needs a GitHub lookup.
8. **Legacy owner names.** The validator applies GitHub's current signup rules. If older
   accounts exist that break them (for example with consecutive hyphens; not verified), their
   pages would 404. Loosen the rule if that turns out to matter.
9. **`workers.dev`.** (`www` is decided, above.) The `*.workers.dev` URL is currently left
   disabled by wrangler's default when routes are set. Still open: whether to state
   `"workers_dev": false` explicitly, or enable it (or preview URLs) for testing.
10. **Observability.** Workers Logs / analytics settings.
11. **Evals / regression suite.** What to add beyond `npm run check` once the site has real
    features (for example recorded-fixture tests per ranking source, end-to-end page checks),
    and when it becomes a merge gate.
