# Git Ranking

See where a GitHub repository ranks across the web.

On any GitHub repository page, change **hub** to **ranking** in the address bar:

```
https://github.com/<owner>/<repo>
https://gitranking.com/<owner>/<repo>
```

Git Ranking shows the external websites and lists that rank GitHub repositories, and where that
repository sits on each one.

> **Status:** early preview. `/<owner>/<repo>` shows the repository's results page, checked
> live against five sources: [Rising Repos](https://risingrepos.com/),
> [EvanLi/Github-Ranking](https://github.com/EvanLi/Github-Ranking) (positions), and
> [Star History](https://www.star-history.com/), [OpenSSF Scorecard](https://scorecard.dev/)
> and [Ecosyste.ms Awesome](https://awesome.ecosyste.ms/) (listed or scored, not ranked).
> LibHunt is integrated but disabled (it answers HTTP 403 to the Worker). See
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
`npm run types` (regenerate `worker-configuration.d.ts` after editing `wrangler.jsonc`),
`npm run build` (bundle into `dist/` without deploying), and the live upstream checks
(network, a handful of requests each; not part of `npm run check`):
`npm run contract:risingrepos`, `contract:evanli`, `contract:star-history`,
`contract:libhunt`, `contract:scorecard`, `contract:awesome` and `contract:github`.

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

## GitHub token

Repo pages can ask the GitHub API whether a repository exists, under which name, and for its
description, stars and archived state. That needs GitHub credentials: the site's
[GitHub App](#github-app) (active since 2026-12-26, preferred) or a personal access token stored
as the Worker secret `GITHUB_TOKEN`. **The token is now a fallback only**: the Worker uses it
when the App's secrets are missing or malformed, or for a minute after the App failed to get a
token. Removing it (and revoking the token on GitHub) is an open decision for the maintainer
([plan §11.3](docs/plans/every-repo-page.md#113-github-app-as-built)). Without any credentials
the site works as before: no GitHub calls, and pages where no source ranks the repository say
"We haven’t confirmed that github.com/<owner>/<repo> exists". With credentials, renamed or
differently cased names get a 301 to GitHub's name, names GitHub doesn't know get a 404, and
real repositories that no source ranks get the plain "not ranked yet" page.

Agents never create or store this token. The steps below are for the maintainer.

1. **Create a fine-grained personal access token** on GitHub (profile picture > **Settings** >
   **Developer settings** > **Personal access tokens** > **Fine-grained tokens** > **Generate
   new token**):
   - **Token name:** `git-ranking` (any name works).
   - **Expiration:** set a date, for example 90 days, and note it somewhere: when it expires
     the site quietly falls back to "unverified" pages until you store a new token (step 2).
   - **Description:** optional, for example "Read public repository metadata for
     gitranking.com".
   - **Resource owner:** your own account.
   - **Repository access:** public repositories only (read-only). GitHub's docs say "Tokens
     always include read-only access to all public repositories on GitHub", which is all this
     site needs. If the page offers **Public repositories**, pick it; otherwise pick **Only
     select repositories** and select one of your public repositories. Never grant access to
     private repositories.
   - **Permissions:** add none.
   - Select **Generate token** and copy it. The site never shows, logs or caches it.

   Calls with this token count against your personal 5,000 requests an hour; the site stops
   using it for repos no source ranks when less than 20 % is left, and entirely at 0 until the
   hour resets.

2. **Store it as the Worker secret.** In PowerShell, from a checkout of this repository:

   ```powershell
   npx wrangler login                     # once: authorizes Wrangler with your Cloudflare account in the browser
   npx wrangler secret put GITHUB_TOKEN   # paste the token at the hidden "Enter a secret value:" prompt
   npx wrangler secret list               # GITHUB_TOKEN is listed; values are never shown
   ```

   What `wrangler secret put` does: it needs a logged-in Wrangler (`wrangler login`, or a
   `CLOUDFLARE_API_TOKEN` in the environment), uploads the value for the Worker named in
   `wrangler.jsonc` (`git-ranking`), and "creates a new version of the Worker and deploys it
   immediately" (https://developers.cloudflare.com/workers/configuration/secrets/): the code
   already deployed starts using the secret at once, without a push. Later deploys from CI keep
   it ("Secrets are never deleted by a deployment"). Code without the secret, or the secret
   without the code, both behave as before; still, push pending code first, so the secret's new
   version is built from the latest code (see the dashboard note below). `account_id` is not in
   `wrangler.jsonc`; unverified: if your login can see several accounts, Wrangler asks which
   one, or set `$env:CLOUDFLARE_ACCOUNT_ID` first.

   Or in the dashboard: **Workers & Pages** > `git-ranking` > **Settings** > **Variables and
   Secrets** > **Add**; choose type **Secret** (never a plain-text variable: see
   [GitHub App](#github-app) step 4), enter **Variable name** `GITHUB_TOKEN` and the token as
   **Value**, then select **Deploy** (this also deploys a new version at once). Open or reload
   that page only after the latest push has deployed.

   To replace an expired token, create a new one and run `npx wrangler secret put GITHUB_TOKEN`
   again. To turn the GitHub lookups off, `npx wrangler secret delete GITHUB_TOKEN`.

3. **Optional: use it locally.** Put it in a `.dev.vars` file (git-ignored), then run the dev
   server or the live GitHub contract check:

   ```powershell
   Copy-Item .dev.vars.example .dev.vars
   notepad .dev.vars          # uncomment the GITHUB_TOKEN= line and paste the token after "="
   npm run dev                # http://localhost:8787/facebook/react now redirects to /react/react
   npm run contract:github    # live check of the GitHub API, authenticated (never prints the token)
   Remove-Item .dev.vars      # before npm run check: types:check fails while it exists
   ```

   `npm run contract:github` also reads `GITHUB_TOKEN` from the environment, and without any
   token runs unauthenticated (5 requests).

4. **Verify** after storing the secret. Pages built before it existed stay in the edge cache for
   up to an hour, so check names nobody has visited yet as well:

   ```powershell
   curl.exe -sI https://gitranking.com/facebook/react                      # 301, Location: https://gitranking.com/react/react
   curl.exe -sI https://gitranking.com/octocat/this-repo-does-not-exist-1  # 404
   curl.exe -s https://gitranking.com/octocat/Hello-World -H "Accept: application/json"  # 200, includes "github": { "fullName": "octocat/Hello-World", ... }
   ```

   If `facebook/react` still answers 200, that is the page cached before the secret existed:
   wait up to an hour. If uncached names keep showing "We haven’t confirmed …" instead of a 404
   or the plain "not ranked yet" page, GitHub rejected the token (expired, revoked or mistyped):
   store it again.

## GitHub App

The GitHub lookups run as the site's own **GitHub App** (`git-ranking-site`) instead of your
personal token, so they use the App installation's allowance and not your personal 5,000
requests an hour. The Worker uses the App when all three secrets below are set and
well-formed; otherwise it falls back to `GITHUB_TOKEN`, and without either it makes no GitHub
calls (as before). If the App cannot get a token (bad key, GitHub down), the Worker waits a
minute before trying again and uses `GITHUB_TOKEN` meanwhile, if set.

| Secret                       | Value                                                                                                   |
| ---------------------------- | ------------------------------------------------------------------------------------------------------- |
| `GITHUB_APP_ID`              | The App's **Client ID** (preferred by GitHub, e.g. `Iv23li...`) or its numeric **App ID**; either works |
| `GITHUB_APP_INSTALLATION_ID` | The numeric id of the App's installation on your account                                                |
| `GITHUB_APP_PRIVATE_KEY`     | The App's private key: the whole `.pem` file GitHub downloads                                           |

**Status:** active since 2026-12-26. The App code was deployed that day (CI run 51925577770,
version `71ee8edf-79a7-4cda-80f7-81e745649ca5`) and the three secrets were stored afterwards.
In a live check (09:12–09:13 UTC), 23 uncached GitHub lookups by the site left the
maintainer's personal rate-limit counter unchanged, so the site calls GitHub as the App, not
with `GITHUB_TOKEN`, and the App's allowance is separate. The App installation's own usage was
not measured, and `npm run contract:github-app` has not been run with real credentials. Details
and the open follow-ups: [plan §11.3](docs/plans/every-repo-page.md#113-github-app-as-built).

Agents never create, read or store these. The steps below are for the maintainer.

1. **Register and install the App.** Done: `git-ranking-site`, on your personal account,
   installed with no repository permissions and no selected repositories. GitHub's docs say "The
   app will always have at least read-only access to all public repositories on GitHub"
   (https://docs.github.com/en/apps/using-github-apps/installing-your-own-github-app), which is
   all the site reads. The repos API page adds that `GET /repos/{owner}/{repo}` "can be used
   without authentication or the aforementioned permissions if only public resources are
   requested" (https://docs.github.com/en/rest/repos/repos?apiVersion=2026-03-10#get-a-repository).
   The registration and installation settings:
   - **GitHub App name:** `git-ranking-site`.
   - **Homepage URL:** unverified: `https://gitranking.com`.
   - **Callback URL:** none (unverified).
   - **Request user authorization (OAuth) during installation:** off (unverified).
   - **Enable Device Flow:** off (unverified).
   - **Webhook:** inactive.
   - **Permissions:** none (no repository permissions).
   - **Where can this GitHub App be installed?:** only on this account.
   - **Installed:** on your personal account, with no repositories selected.

2. **Find the ids.**
   - Client ID and App ID: on the App's settings page (**Settings** > **Developer settings** >
     **GitHub Apps** > `git-ranking-site` > **General**; unverified: exact labels).
   - Installation ID: the number at the end of `https://github.com/settings/installations/<id>`
     (open **Settings** > **Applications** > **Installed GitHub Apps** > `git-ranking-site` >
     **Configure**; unverified), or the `id` from `GET /users/<your-username>/installation`
     called with the App's JWT.

3. **Generate a private key** on the App's settings page (**Private keys** > **Generate a
   private key**). GitHub downloads a `.pem` file (`BEGIN RSA PRIVATE KEY`, PKCS#1); the Worker
   reads that format as it is (and PKCS#8 too).

4. **Push the code first**, then store the secrets. Each `wrangler secret put` (and each save
   or delete in the dashboard) deploys a new version of the Worker at once, using the code
   already deployed.

   **All three must be type Secret**, never plain-text variables, and so must `GITHUB_TOKEN`.
   Besides hiding the value, this keeps it: Wrangler's config schema
   (`node_modules/wrangler/config-schema.json`, `keep_vars`) says "If you change your vars in
   the dashboard, wrangler _will_ override/delete them on its next deploy". `wrangler.jsonc` has
   no `keep_vars`, and every push to `main` runs `wrangler deploy`, so a dashboard variable
   disappears on the next push. Secrets survive it (a CI redeploy kept `GITHUB_TOKEN`).
   `wrangler secret put` always stores a Secret; in the dashboard, pick type **Secret**.

   In the dashboard, keep this order: **push, wait for the deploy, reload the Variables and
   Secrets page, then save.** A form opened before a push and saved after it deploys a new
   version from the code the form was opened with, which rolls production back. This happened
   on 2026-12-26 and was fixed by rerunning CI's deploy job.

   In PowerShell, from a checkout of this repository:

   ```powershell
   npx wrangler login                                  # once
   npx wrangler secret put GITHUB_APP_ID               # paste the Client ID (or App ID) at the prompt
   npx wrangler secret put GITHUB_APP_INSTALLATION_ID  # paste the installation id
   Get-Content -Raw .\app.pem | npx wrangler secret put GITHUB_APP_PRIVATE_KEY
   npx wrangler secret list                            # all three listed; values are never shown
   ```

   The key is piped, not pasted, because it spans several lines. Wrangler's docs say
   `secret put` "can also receive piped input"
   (https://developers.cloudflare.com/workers/wrangler/commands/workers/#secret-put); per the
   research notes, Wrangler 4.177.0 keeps the inner line breaks and trims only trailing
   whitespace (not checked by this branch's author). Pasting the key into the dashboard
   (**Workers & Pages** > `git-ranking` > **Settings** > **Variables and Secrets**) also works:
   whether the form keeps the line breaks is unverified, and the Worker reads the key either
   way (line breaks, spaces, `\n` escapes or none). In the dashboard, keep the order above:
   push, reload the page, then save.

   Then keep the `.pem` somewhere safe (a password manager) or delete it; never commit it.

5. **Optional: check it live from your machine.** Without writing the key into a file in the
   repository, set the secrets for this PowerShell session only and run the contract check:

   ```powershell
   $env:GITHUB_APP_ID = "Iv23li..."                     # your Client ID or App ID
   $env:GITHUB_APP_INSTALLATION_ID = "12345678"         # your installation id
   $env:GITHUB_APP_PRIVATE_KEY = Get-Content -Raw .\app.pem
   $env:GITHUB_TOKEN = "github_pat_..."                 # optional: also compares the two allowances
   npm run contract:github-app
   Remove-Item Env:GITHUB_APP_ID, Env:GITHUB_APP_INSTALLATION_ID, Env:GITHUB_APP_PRIVATE_KEY
   Remove-Item Env:GITHUB_TOKEN -ErrorAction SilentlyContinue
   ```

   It mints a token, reads `torvalds/linux` and `octocat/Hello-World` with it, checks a 304, a
   404 and a 301, and (with `GITHUB_TOKEN`) whether App calls move your personal counter. It
   prints statuses, rate-limit headers and token lengths, never a token, the JWT or the key.
   Without the three App secrets it skips and says why.

6. **Rotating the key.** Per GitHub's docs (quoted in the research notes, not re-read here),
   App keys "do not expire and instead need to be manually revoked", and an App can have up
   to 25. To rotate: generate a new key, store it (step 4), check a page,
   then delete the old key on the App's settings page. To stop using the App, delete the three
   secrets (`npx wrangler secret delete GITHUB_APP_ID`, and so on); the Worker falls back to
   `GITHUB_TOKEN`.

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
