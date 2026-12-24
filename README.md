# Git Ranking

See where a GitHub repository ranks across the web.

On any GitHub repository page, change **hub** to **ranking** in the address bar:

```
https://github.com/<owner>/<repo>
https://gitranking.com/<owner>/<repo>
```

Git Ranking shows the external websites and lists that rank GitHub repositories, and where that
repository sits on each one.

> **Status:** early scaffold. The site routes and validates `/<owner>/<repo>` and returns a
> placeholder page. No ranking sources are connected yet. See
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

Other scripts: `npm test`, `npm run typecheck`, `npm run lint`, `npm run format`,
`npm run types` (regenerate `worker-configuration.d.ts` after editing `wrangler.jsonc`) and
`npm run build` (bundle into `dist/` without deploying).

Note: npm may warn that install scripts for `esbuild` and `workerd` were blocked
(`allowScripts`). Wrangler, the dev server and the tests work without them. Approving them is
your call (`npm install-scripts approve <pkg>`).

## First deploy

Done by a maintainer with access to the Cloudflare account that holds the `gitranking.com`
zone. Not automated; CI never deploys.

1. In `wrangler.jsonc`, uncomment the `routes` block so the Worker is attached to the
   `gitranking.com` Custom Domain. A Custom Domain can't be created on a hostname that already
   has a CNAME DNS record, so check DNS first.
2. Then, in PowerShell:

   ```powershell
   npx wrangler login                       # opens a browser to authorize Wrangler
   # Only if your login can see more than one account:
   # $env:CLOUDFLARE_ACCOUNT_ID = "<account id>"
   npm run check
   npx wrangler deploy
   ```

3. Open `https://gitranking.com/octocat/hello-world` to confirm.

`account_id` is intentionally not stored in `wrangler.jsonc`.

## Contributing

Humans and AI agents follow [AGENTS.md](AGENTS.md): layout, commands, conventions and git
policy.

## License

See [LICENSE](LICENSE).
