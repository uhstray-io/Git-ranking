# AGENTS.md

Canonical instructions for AI coding agents (and humans) working in this repository.
`CLAUDE.md` imports this file; edit this file, not that one.

## Project

**Git Ranking** is a website on Cloudflare Workers. Take a GitHub repo URL,
`https://github.com/<owner>/<repo>`, replace `hub` with `ranking`, and
`https://gitranking.com/<owner>/<repo>` shows the external websites and lists that rank
GitHub repositories, and where that repo sits on each.

Status: a preview; every push to `main` deploys it to https://gitranking.com. Routing and
validation work, and **five sources are connected**, each looked up live per request with an
edge cache: Rising Repos (owned by the user) and EvanLi/Github-Ranking rank repos; Star History,
OpenSSF Scorecard and Ecosyste.ms Awesome list or score them (a page is "ranked" only on a
position, `ranksRepo` in `src/outcome.ts`). LibHunt is integrated but disabled (403 to the
Worker). Every valid `/<owner>/<repo>` gets a page: ranked,
"not ranked yet", "couldn't be checked", a 404 or a 301 to GitHub's name (Phases 1 and 2 of
[docs/plans/every-repo-page.md](docs/plans/every-repo-page.md) are done). Phase 2 is active in
production: since 2026-12-26 the Worker calls GitHub as the site's GitHub App
(`git-ranking-site`, the three `GITHUB_APP_*` secrets), with the `GITHUB_TOKEN` secret kept as
a fallback only (rollout and open follow-ups:
[plan §11.3](docs/plans/every-repo-page.md#113-github-app-as-built)). Which further sources
to use, how to fetch them, storage for crawled lists and the UI approach are open decisions,
listed in [docs/architecture.md](docs/architecture.md#open-decisions). Do not pick one of
those on your own: propose it to the user.

## Layout

```
src/
  index.ts              Worker entry: www redirect, method check, routing, assets fallback,
                        repo pages (page cache, page deadline, GitHub identity, 301s,
                        outcome headers)
  env.ts                WorkerEnv: the generated Env plus optional secrets (GITHUB_TOKEN,
                        GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID, GITHUB_APP_PRIVATE_KEY)
  router.ts             matchRoute(url, { previewRoutes }) -> home | lookup | repo |
                        repo-redirect | robots | preview-* | not-found, and
                        wwwRedirectTarget() (both pure)
  outcome.ts            classify(outcomes, identity) a repo page (ranked | not-ranked |
                        unverified | unavailable | not-found | redirect), ranksRepo() (a
                        position metric), policyFor(): status, edge TTL, browser
                        Cache-Control, robots (pure)
  page-cache.ts         Edge cache of rendered repo pages (key ignores the query string)
  seo.ts                renderRobotsTxt() (served at /robots.txt by the Worker)
  security.ts           Security headers (CSP, HSTS, ...) set on every response
  github.ts             GitHub owner/repo naming rules, parseRepoPath(), parseDeepRepoPath(),
                        parseRepoInput(), repoKey()
  github-api.ts         GitHub identity: resolveRepo() via GET /repos/{owner}/{repo}
                        (App token or GITHUB_TOKEN, identity cache with ETag, budget guard
                        per credential, one safe redirect)
  github-app.ts         GitHub App: PEM parsing (PKCS#1 wrapped as PKCS#8), RS256 JWT,
                        installation-token mint, InstallationTokens (memory only, shared
                        mint, refresh, backoff), appCredential()
  user-agent.ts         userAgent(PUBLIC_ORIGIN), sent to every upstream
  pages.ts              Server-rendered HTML pages and shared layout (no framework)
  html.ts               escapeHtml()
  rankings/
    types.ts            RankingSource contract, RankingLookup/RankingOutcome, ResponseCache
    registry.ts         rankingSources (the five below) and lookupAll() (failure isolation)
    errors.ts           SourceUnavailableError (visitor-safe reason) and the generic message
    cache.ts            Edge cache of upstream answers (TTL from Cache-Control, else 1 hour)
    upstream.ts         One upstream request (User-Agent, timeout, manual redirects), bounded
                        body reads, visitor-safe failure messages
    sources/
      risingrepos.ts    Rising Repos: /api/repo lookup, parser, metrics mapping
      evanli.ts         EvanLi/Github-Ranking: daily top-100 CSV, ranks per list
      starhistory.ts    Star History: has a repo page (presence; never its rank number)
      libhunt.ts        LibHunt: tracked or not (HEAD); not registered (403 to the Worker)
      scorecard.ts      OpenSSF Scorecard: score out of 10
      awesome.ts        Ecosyste.ms Awesome: in at least one awesome list (read-only /lists)
  results/              Results page (live repo page and previews)
    model.ts            ResultsPageModel view model (cards, metrics, freshness, licenses)
    build.ts            buildResultsPage(repo, outcomes, now): outcomes -> model (pure)
    rules.ts            Pure display rules: staleness, highlight selection, card order
    render.ts           renderResultsPage(model)
    see-also.ts         "See also" links: Star History chart, GitHub Trending (pointers only)
  preview/              Dev-only design previews (PREVIEW_ROUTES="true" only)
    fixtures.ts         SAMPLE results-page models; previews and tests only
    pages.ts            /__preview index and /__preview/results/<variant>
public/                 Static files, served through the ASSETS binding when no route matches:
                        styles.css (the "Broadsheet" theme: tokens, light/dark, components),
                        self-hosted WOFF2 fonts and their OFL-*.txt licenses, favicon.svg
test/                   Vitest tests (run inside workerd); own tsconfig.json
  support.ts            Test doubles: MemoryCache, stub fetches, fixed clock, RECORDINGS
  fixtures/risingrepos/ Recorded live Rising Repos answers (verbatim) used by the tests
  fixtures/github/      Recorded GitHub API answers (constructed ones say so in "note";
                        app-token-*.json are constructed mint answers)
  fixtures/<id>/        Recorded answers of each other source (any trimming noted in "note")
  external-sources-page.test.ts  Every source end to end, and the subrequest budget
  github-app*.test.ts   GitHub App unit tests and repo pages with the App (generated keys)
  sources/              One test file per ranking source
  contract/             Live contract checks (npm run contract:*; never in npm run check)
docs/architecture.md    Request flow, module boundaries, open decisions
docs/plans/             Approved plans (every-repo-page.md: a page for every repo, by phase)
docs/research/          Source survey and collection plans
.github/workflows/ci.yml  CI: npm run check on PRs and main; deploys main to production
wrangler.jsonc          Worker config (name, compat date, assets, vars, routes)
worker-configuration.d.ts  Generated by `npm run types`; committed; never hand-edit
```

## Commands

Requires Node.js >= 22.19 (CI uses Node 24, see `.nvmrc`) and npm.

| Task                                        | Command                                    |
| ------------------------------------------- | ------------------------------------------ |
| Install                                     | `npm ci` (or `npm install` to change deps) |
| Local dev server (http://localhost:8787)    | `npm run dev`                              |
| Dev server with design previews on          | `npm run dev:preview` (see `/__preview`)   |
| All checks (run before every commit)        | `npm run check`                            |
| Tests                                       | `npm test` (watch: `npm run test:watch`)   |
| Typecheck (src + test)                      | `npm run typecheck`                        |
| Lint (auto-fix: `npm run lint:fix`)         | `npm run lint`                             |
| Format (check only: `npm run format:check`) | `npm run format`                           |
| Regenerate Worker types                     | `npm run types`                            |
| Check generated types are current           | `npm run types:check`                      |
| Build bundle without deploying              | `npm run build` (writes `dist/`)           |
| Live Rising Repos contract check (network)  | `npm run contract:risingrepos`             |
| Live GitHub API contract check (network)    | `npm run contract:github`                  |
| Live checks of the other sources (network)  | `npm run contract:<id>` (see below)        |
| Live GitHub App contract check (network)    | `npm run contract:github-app`              |

`npm run check` = `types:check` + `typecheck` + `lint` + `format:check` + `test`. CI runs exactly
this. It must pass before you commit.

Deploys are automatic: every push to `main` runs CI, and when `npm run check` passes the
**Deploy to production** job runs `wrangler deploy` with the repository secrets
`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` (README "Deploying"). So pushing `main` is
deploying. Agents still never deploy: they must **not** run `wrangler login`, `wrangler deploy`
(without `--dry-run`), `wrangler secret ...`, or anything else that touches the Cloudflare
account, and must not read, set or print the deploy secrets.

The Worker secret `GITHUB_TOKEN` (README "GitHub token") is the user's: agents never create,
read, set or print it, and never put a real token in `.dev.vars.example`, fixtures, tests or
logs. Code reads it only as `env.GITHUB_TOKEN` (typed in `src/env.ts`, not in
`wrangler.jsonc`: it is optional) and passes it only to `src/github-api.ts`, which sends it
only to api.github.com and never caches or renders it. Everything must keep working without
it (Phase 1 behaviour), and tests use made-up tokens. `npm run contract:github` uses a token
from the environment or `.dev.vars` when one is set and must never print it; without one it
runs unauthenticated (a few requests against GitHub's 60-an-hour anonymous limit).

The GitHub App secrets `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID` and
`GITHUB_APP_PRIVATE_KEY` (README "GitHub App") follow the same rules: they are the user's, and
agents never create, read, set or print them, never generate or download an App key, and never
put a real value in `.dev.vars.example`, fixtures, tests or logs. Code reads them only from
`env` (typed in `src/env.ts`) and passes them only to `src/github-app.ts`. The private key
only signs the App's JWT; the JWT goes only to api.github.com's access-token endpoint; the
installation token is kept only in module memory and sent only to api.github.com. None of the
key, the JWT or a token may reach the Cache API, a response, a log, an error message or a
rendered page. Partial or malformed App secrets are ignored (fallback to `GITHUB_TOKEN`, then
Phase 1). Tests generate RSA keys at run time with `crypto.subtle`: **never commit a private
key file**, not even a test one (secret scanners flag them). `npm run contract:github-app`
reads the App secrets from the environment or `.dev.vars`, skips without them, and prints
token lengths only.

All four Worker values (`GITHUB_TOKEN` and the three `GITHUB_APP_*`) must be stored as type
**Secret**, never as dashboard plain-text variables: `wrangler.jsonc` has no `keep_vars`, so
the `wrangler deploy` that every push to `main` runs deletes dashboard vars (README "GitHub
App", step 4). Every secret save or delete deploys a new version from the code the dashboard
form was opened with, so the order is: push, wait for the deploy, reload the dashboard's
Variables and Secrets page, then save. When you write instructions for the user, keep both
rules in them; agents still never store secrets themselves.

## Conventions

- TypeScript, strict mode, ES modules. Runtime types come from `wrangler types`
  (`worker-configuration.d.ts`), not `@cloudflare/workers-types`. After changing bindings or
  `vars` in `wrangler.jsonc`, run `npm run types` and commit the regenerated file.
- No UI or routing framework yet (no Hono, Astro, React, ...). That choice is an open decision.
- Keep routing and parsing pure (no I/O) so it can be unit-tested; I/O goes behind injected
  dependencies (see `RankingLookupContext.fetch`).
- Every value interpolated into HTML goes through `escapeHtml`.
- Every response passes through `withSecurityHeaders` (`src/security.ts`). The
  Content-Security-Policy allows only same-origin styles, fonts and images: no `<script>`,
  inline `<style>`, `style="..."` attributes or `on*=` handlers in pages, and no third-party
  resources (fonts are self-hosted WOFF2 files in `public/`, never a font CDN). Relaxing the
  policy is a decision for the user.
- Look: the "Broadsheet" theme (Fraunces, IBM Plex Sans, IBM Plex Mono; one accent; light and
  dark via `prefers-color-scheme`). All CSS lives in `public/styles.css`, with colors as custom
  properties in `:root` (dark overrides in one media query); decorative SVG is inline markup
  with classes. When a markup change needs a new stylesheet, bump `STYLES_VERSION`
  (`src/pages.ts`, sent as `/styles.css?v=...`) and `PAGE_CACHE_VERSION`. A new font file
  needs its source URL, version and license recorded in the `@font-face` comment, its OFL text
  in `public/`, and the user's OK (it adds page weight).
- Do not hardcode the domain in code. Read `env.PUBLIC_ORIGIN` (set in `wrangler.jsonc`).
- Repo pages (`src/outcome.ts`): every outcome sets its status, browser `Cache-Control`, edge
  TTL and robots directive from `policyFor`; not-ranked, unavailable, 404 and all JSON responses
  are `noindex` (meta tag and `X-Robots-Tag`), ranked pages are indexable with
  `<link rel="canonical">`. Never claim a repo exists or is unranked when a source failed. The
  page cache key never includes the request's query string; bump `PAGE_CACHE_VERSION`
  (`src/page-cache.ts`) when stored pages could no longer be served correctly. Never disallow
  repo paths in `robots.txt` (crawlers would miss their `noindex`).
- Static assets go at the top level of `public/` with a file extension (`/styles.css`,
  `/fraunces-latin-var.woff2`). The
  Worker runs first for every request (`assets.run_worker_first`) and serves a file only when no
  route matched. GitHub owner names cannot contain `.`, so those paths never collide with
  `/<owner>/<repo>`. Do not add asset sub-directories: `/assets/x` matches the repo route, so
  the file would never be served.
- Design previews: `/__preview` and `/__preview/results/<variant>` render the results page
  from made-up fixtures in `src/preview/fixtures.ts`. They are matched only when the
  `PREVIEW_ROUTES` var is exactly `"true"`; `wrangler.jsonc` sets `"false"` (production), so
  there they get the normal 404. Never set it to `"true"` in `wrangler.jsonc`, never import the
  fixtures outside `src/preview/` and tests, and keep the "Sample data" banner on every preview.
  Turn them on locally with `npm run dev:preview`, or `PREVIEW_ROUTES=true` in `.dev.vars`
  (copy `.dev.vars.example`; while `.dev.vars` exists, `npm run types:check` fails because
  wrangler types it as `string`, so remove it before `npm run check`). Owner names cannot
  start with `_`, so `/__preview...` never collides with `/<owner>/<repo>`.
- Ranking sources: one file per source in `src/rankings/sources/<id>.ts` implementing
  `RankingSource` (declaring `measured`, `license`, `attribution`, `cadence`), registered in
  `src/rankings/registry.ts`. Use only the injected `ctx.fetch`, `ctx.cache` and `ctx.now`;
  send an identifying `User-Agent` and use a short timeout. Throw `SourceUnavailableError` with
  a visitor-facing reason for failures; never cache errors. Tests in `test/sources/<id>.test.ts`
  use recorded answers saved verbatim in `test/fixtures/<id>/`. No test may hit the network:
  `vitest.config.ts` answers every outbound request with 599. Live checks go in
  `test/contract/<id>.contract.ts` behind an `npm run contract:<id>` script, never in
  `npm run check`. Only add a source once the user has chosen it.
- GitHub identity (`src/github-api.ts`): only a definite GitHub 404 (or a private repository)
  may produce a 404 page; every other failure is "unknown" and renders as before. Never follow
  a redirect off api.github.com, and never follow one from the App's token endpoint. Budget
  records are per credential kind (`budgetCacheKey("app" | "pat")`); never let them mix. Tests stub GitHub with `stubGitHub` and the recordings in
  `test/fixtures/github/`; record new ones sparingly and keep only content, caching, location
  and rate-limit headers (no request ids, dates or anything identifying).
- Other live checks: `npm run contract:evanli`, `contract:star-history`, `contract:libhunt`,
  `contract:scorecard` and `contract:awesome` (a handful of requests each; never in
  `npm run check`).
- **GitHub Trending:** never fetch or parse github.com/trending (in code, tests or probes) until
  the user decides whether automated access fits GitHub's Acceptable Use Policies. It is only a
  "See also" link (`src/results/see-also.ts`); a real check would be a normal `RankingSource`.
- **ecosyste.ms:** never call `/api/v1/projects/lookup` (it creates a record for any URL), in
  code, tests or probes, and never send an email address (no polite pool).
- **Star History:** show presence and a link only, never its rank number, until the user has
  asked Star History.
- **LibHunt:** disabled (HTTP 403 to the Worker since 2026-12-26); never re-register it in
  `rankingSources` without the user's OK, and never work around the 403.
- **Subrequests:** an uncached page must stay under about 40 subrequests (Free plan: 50, Cache
  API calls included); `test/external-sources-page.test.ts` counts the worst case. Each source
  costs up to 3 (cache match, fetch, put).
- Rising Repos (`src/rankings/sources/risingrepos.ts`): the user's own site. Read its docs in the
  local checkouts `A:\Claude\rising-repos-api` and `A:\Claude\rising-repos-site` but never
  modify, commit to or build in them. Probe the live API sparingly (it rate limits /api/ per IP),
  and stop and report if it answers 403 or a bot challenge.
- Tests live in `test/*.test.ts` and run in the Workers runtime through
  `@cloudflare/vitest-plugin`. Use `exports.default.fetch` from `cloudflare:workers` for
  end-to-end Worker tests.
- Formatting is Prettier's (print width 100). Lint is ESLint flat config with
  `typescript-eslint` strict type-checked rules.
- Ask the user before adding any dependency.

## Git policy

- Work happens on feature branches (`feat/...`, `fix/...`, `chore/...`, `docs/...`), one per
  task, usually in a dedicated git worktree. Never commit directly to `main`.
- Agents MAY commit on their own feature branch without asking. Use small, logical commits with
  clear messages (Conventional Commits style: `feat:`, `fix:`, `chore:`, `docs:`, `test:`).
- Subagents report back to the orchestrating agent (the main chat), not to the user. Never
  merge your own branch.
- The orchestrator verifies a branch (re-runs `npm run check`) and, once it approves the work,
  merges it directly into `main` without asking the user (fast-forward or a normal merge
  commit; no squashing that rewrites published history), then removes the worktree.
- Still ask the user before: pushing (pushing `main` deploys to production), opening a pull
  request, tagging, releasing, or deploying.
- Never force-push, reset, or rewrite `main`.
- Never commit secrets, `.env*`, `.dev.vars*` (except `*.example` files), API keys or
  credential files. Local secrets belong in `.dev.vars` (git-ignored).

## Quality gates

- `npm run check` must pass before any merge into `main`.
- The first regression gate is in `npm run check`: recorded-fixture tests per ranking source
  (parsing, error handling, caching) and end-to-end repo-page tests with the network stubbed
  (`test/sources/`, `test/repo-page.test.ts`). What else to add, and live contract checks in CI,
  is open decision 11 in [docs/architecture.md](docs/architecture.md#open-decisions).

## Security controls: stop, do not work around

If a security control blocks an action, stop immediately. Examples: Windows Smart App Control /
code integrity (`os error 4551`), a blocked or unsigned executable, antivirus interception, a
permission/ACL denial, a firewall or network-policy block, an auth rejection, npm refusing
install scripts, or a tool permission rule.

- A subagent that hits a block reports what was blocked, the exact error and the control that
  caused it to the orchestrator. The orchestrator escalates to the user and waits for the
  user's explicit go-ahead.
- An agent working directly with the user reports the same details to the user and waits for
  their explicit go-ahead.

In either case, make no workaround attempts: do not disable the control, elevate, switch
toolchains or rephrase the command to get past it.
