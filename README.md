# Git Ranking

See where a GitHub repository ranks across the web.

On any GitHub repository page, change **hub** to **ranking** in the address bar:

```
https://github.com/<owner>/<repo>
https://gitranking.com/<owner>/<repo>
```

Git Ranking shows the external websites and lists that rank GitHub repositories, and where that
repository sits on each one.

> **Status:** early preview. `/<owner>/<repo>` shows the repository's results page with one
> ranking source connected so far, [Rising Repos](https://risingrepos.com/). More are coming. See
> [docs/architecture.md](docs/architecture.md) for the design and open decisions.

## Quickstart

Requires [Node.js](https://nodejs.org/) 22.19 or newer (24 recommended) and npm. In PowerShell:

```powershell
npm ci          # install exact locked dependencies
npm run dev     # local server at http://localhost:8787
npm run check   # type-check, lint, format check and tests (what CI runs)
```

Open `http://localhost:8787/octocat/hello-world` in a browser, or ask for JSON:

```powershell
Invoke-RestMethod http://localhost:8787/octocat/hello-world -Headers @{ Accept = 'application/json' }
```

### Design previews (sample data)

The repository results page is still a design draft. To see it with made-up sample data, start
the dev server with the dev-only preview routes turned on:

```powershell
npm run dev:preview      # same as npm run dev, with PREVIEW_ROUTES=true
Start-Process http://localhost:8787/__preview
```

`/__preview` lists the variants: `/__preview/results/popular`, `/small`, `/none` and `/states`.
Or set the flag in a local `.dev.vars` file (git-ignored) and use `npm run dev`:

```powershell
Copy-Item .dev.vars.example .dev.vars   # contains PREVIEW_ROUTES=true
npm run dev
Remove-Item .dev.vars                   # before npm run check: types:check fails while it exists
```

Production keeps `PREVIEW_ROUTES` at `"false"` (`wrangler.jsonc`), so these paths return 404 on
https://gitranking.com.

Other scripts: `npm test`, `npm run typecheck`, `npm run lint`, `npm run format`,
`npm run types` (regenerate `worker-configuration.d.ts` after editing `wrangler.jsonc`) and
`npm run build` (bundle into `dist/` without deploying).

Note: npm may warn that install scripts for `esbuild` and `workerd` were blocked
(`allowScripts`). Wrangler, the dev server and the tests work without them. Approving them is
your call (`npm install-scripts approve <pkg>`).

## Deploying

Every push to `main` deploys automatically. The CI workflow (`.github/workflows/ci.yml`) runs
`npm run check` and, when it passes, a **Deploy to production** job runs `npx wrangler deploy`
(the wrangler version locked in `package-lock.json`) in the GitHub `production` environment.
Pull requests never deploy. Wrangler attaches the Worker to the Custom Domains `gitranking.com`
and `www.gitranking.com` (`routes` in `wrangler.jsonc`); the Worker answers `www` with a 301 to
`https://gitranking.com` on the same path and query.

Until the two repository secrets below exist, the deploy job is skipped with a "Deploy skipped"
notice and nothing is deployed. Agents never deploy and never touch the Cloudflare account.

### One-time setup (maintainer with access to the Cloudflare account)

1. **Check DNS on the `gitranking.com` zone.** In the Cloudflare dashboard, open **Domains** >
   `gitranking.com` > **DNS** > **Records**, and look for records named `gitranking.com` (`@`) or
   `www`:
   - Delete any **CNAME** record on either name: a Custom Domain cannot be created on a hostname
     that has one.
   - Delete any **A** or **AAAA** record on either name that you do not want replaced. In CI,
     wrangler deploys non-interactively and tells Cloudflare to override conflicting DNS records
     and Custom Domains attached to other Workers, so it will not stop to ask.
   - Cloudflare creates the DNS records and certificates for both names on the first deploy.

2. **Create a Cloudflare API token** that can deploy this Worker and nothing else. Preferably an
   account-owned token: **Manage account** > **Account API tokens** > **Create token** >
   **Custom token** (a user token from **My Profile** > **API Tokens** also works). Permissions:

   | Scope   | Permission          | Access         | Resources                                   |
   | ------- | ------------------- | -------------- | ------------------------------------------- |
   | Account | **Workers Scripts** | Edit (`Write`) | the account that holds `gitranking.com`     |
   | Zone    | **Workers Routes**  | Edit (`Write`) | **Specific zone** > `gitranking.com` (only) |

   Workers Scripts covers uploading the Worker and its static assets and attaching Custom
   Domains; Workers Routes is required, per zone, to add or change Routes or Custom Domains.
   The dashboard template **Edit Cloudflare Workers** includes both, plus KV, R2, Tail, account
   settings and user permissions this site does not need: if you start from it, remove those
   and restrict the zone to `gitranking.com`. Optionally set an expiry or IP filter. Copy the
   token: it is shown only once.

3. **Find the account ID:** **Workers & Pages** > **Account Details** > copy **Account ID**, or
   press `Ctrl+K` in the dashboard and run "Copy account ID".

4. **Add both as GitHub repository secrets.** In PowerShell, from a checkout of this repo
   (`gh` prompts for each value without echoing it):

   ```powershell
   gh auth status
   gh secret set CLOUDFLARE_API_TOKEN      # paste the API token at the prompt
   gh secret set CLOUDFLARE_ACCOUNT_ID     # paste the account ID at the prompt
   gh secret list                          # both names should be listed
   ```

   Or in the browser: the repository's **Settings** > **Secrets and variables** > **Actions** >
   **New repository secret**, once per name. Use repository secrets (not environment secrets):
   the deploy preflight job reads them before the `production` environment applies.

5. **Deploy and verify.** Push or merge to `main`, or deploy the current `main` by hand:

   ```powershell
   gh workflow run ci.yml --ref main
   gh run list --workflow ci.yml --limit 3     # note the run ID
   gh run watch <run-id> --exit-status
   ```

   A **Smoke test** step then checks that `https://gitranking.com/` and `/react/react` return
   200 and that `www` redirects. On the first deploy the domains' DNS records and certificates
   may need a few minutes, so that step only warns; if it warns, wait and run
   `gh workflow run ci.yml --ref main` again (re-running an older run redeploys that older
   commit). Check by hand:

   ```powershell
   curl.exe -sI https://gitranking.com/                  # 200, with Content-Security-Policy and Strict-Transport-Security
   curl.exe -sI https://gitranking.com/react/react       # 200
   curl.exe -sI "https://www.gitranking.com/react/react?x=1"  # 301, Location: https://gitranking.com/react/react?x=1
   curl.exe -sI https://www.gitranking.com/styles.css    # 301, Location: https://gitranking.com/styles.css
   ```

   In the dashboard, **Workers & Pages** > `git-ranking` > **Settings** > **Domains & Routes**
   should list both Custom Domains.

To roll back, revert the commit on `main` (the revert deploys). For an immediate rollback, use
**Workers & Pages** > `git-ranking` > **Deployments** > the `⋯` menu of an earlier version >
**Rollback**; the next push to `main` deploys again. `account_id` is intentionally not stored
in `wrangler.jsonc`; CI passes it as `CLOUDFLARE_ACCOUNT_ID`.

## Contributing

Humans and AI agents follow [AGENTS.md](AGENTS.md): layout, commands, conventions and git
policy.

## License

See [LICENSE](LICENSE).

The site self-hosts three typefaces, each under the SIL Open Font License 1.1: Fraunces
([public/OFL-Fraunces.txt](public/OFL-Fraunces.txt)), IBM Plex Sans
([public/OFL-IBMPlexSans.txt](public/OFL-IBMPlexSans.txt)) and IBM Plex Mono
([public/OFL-IBMPlexMono.txt](public/OFL-IBMPlexMono.txt)). The WOFF2 files in `public/` are the
Latin subsets served by Google Fonts; their source URLs and versions are listed at the top of
[public/styles.css](public/styles.css).
