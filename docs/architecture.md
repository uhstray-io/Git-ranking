# Architecture

Status: scaffold. This document describes the intended shape. Anything under
[Open decisions](#open-decisions) is deliberately not implemented yet.

## Request flow

```
Browser ── https://gitranking.com/<owner>/<repo>
   │
   ▼
Cloudflare edge
   │
   ├─ path matches a file in public/ ──► Workers Static Assets serves it (Worker not invoked)
   │
   ▼
Worker: src/index.ts  handleRequest()
   1. Method check: only GET and HEAD (anything else gets 405)
   2. matchRoute(url)                       src/router.ts  (pure)
        "/"               → home (lookup form, URL-swap explainer, examples)
        "/lookup?q=..."   → lookup: parseRepoInput(q), src/github.ts
                              valid   → 302 to /<owner>/<repo> (same origin as the request)
                              invalid → homepage re-rendered with an inline error (400)
        "/<owner>/<repo>" → repo  (validated by parseRepoPath, src/github.ts)
        anything else     → not-found (404)
   3. repo route: lookupAll(repo, rankingSources, ctx)   src/rankings/registry.ts
        queries every RankingSource concurrently; one failing source becomes an
        "error" outcome instead of failing the page
   4. Render                                src/pages.ts (HTML) or JSON
        JSON when the client sends Accept: application/json without text/html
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

Static files are matched before the Worker runs, so an asset path would shadow a repo page with
the same path. Keep assets at the top level of `public/` with a file extension
(`/styles.css`, `/robots.txt`). Owner names cannot contain `.`, so those paths never collide
with `/<owner>/<repo>`. Never add asset sub-directories such as `/assets/...`.

## Module boundaries

| Module                     | Responsibility                                        | May depend on             |
| -------------------------- | ----------------------------------------------------- | ------------------------- |
| `src/github.ts`            | GitHub naming rules, `RepoRef`, path parsing          | nothing                   |
| `src/router.ts`            | URL → `Route` (pure, no I/O)                          | `github`                  |
| `src/rankings/types.ts`    | `RankingSource` contract and result types             | `github` (types)          |
| `src/rankings/registry.ts` | List of sources, `lookupAll()` with failure isolation | `rankings/types`          |
| `src/pages.ts`, `html.ts`  | Rendering only; every value escaped                   | `github`, `router`, types |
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
- `routes` (commented out): the `gitranking.com` Custom Domain, to be enabled at first deploy
  (see README "First deploy").
- Secrets: `.dev.vars` locally (git-ignored), `wrangler secret put` in production. None exist
  yet.

## Decided

- **Domain:** `gitranking.com` (confirmed by the owner; an active zone in their Cloudflare
  account). Lives in `wrangler.jsonc` and docs only.
- **Platform:** Cloudflare Workers with Workers Static Assets, configured via `wrangler.jsonc`.
- **Language and tooling:** TypeScript, Vitest in workerd (`@cloudflare/vitest-plugin`),
  ESLint + Prettier, npm.
- **Scheduled crawls of list-only sources:** sources that publish only full lists (no per-repo
  lookup; see [the survey](research/ranking-sources.md), section 4) are crawled on a schedule by
  **GitHub Actions**, which pushes the results to Cloudflare storage for the Worker to read. This
  replaces Cron Triggers on Workers Paid, which the survey found would be needed to parse the
  larger lists within Workers CPU limits. Still open: which storage (KV, D1 or R2), and each
  source's schedule and processing (see open decisions 2 and 3).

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
   `.button`, `.field-*`) live in `public/styles.css`. How ranking results are displayed is still
   open.
6. **Deep GitHub paths.** Whether `/<owner>/<repo>/issues` and similar should redirect to
   `/<owner>/<repo>` instead of 404.
7. **Name canonicalization.** Whether to redirect to GitHub's canonical casing or follow
   renamed repos, which needs a GitHub lookup.
8. **Legacy owner names.** The validator applies GitHub's current signup rules. If older
   accounts exist that break them (for example with consecutive hyphens; not verified), their
   pages would 404. Loosen the rule if that turns out to matter.
9. **`www` and `workers.dev`.** Whether to serve or redirect `www.gitranking.com`, and whether
   to disable the `*.workers.dev` URL after the custom domain is live.
10. **Observability.** Workers Logs / analytics settings.
11. **Evals / regression suite.** What to add beyond `npm run check` once the site has real
    features (for example recorded-fixture tests per ranking source, end-to-end page checks),
    and when it becomes a merge gate.
